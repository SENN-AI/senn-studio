import { spawn } from 'node:child_process'
import { verifyStaging, verifySyncedOutput } from './verify-staging.mjs'
import { verifyRecovery } from './verify-recovery.mjs'
import { assertWideBanner, pickAppearance, reopenMain, waitForRenderers } from './verify-windows.mjs'
import { verifyOperator } from './verify-operator.mjs'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { fixture, seed, until } from './desktop-harness.mjs'
import { readFile, writeFile } from 'node:fs/promises'
import { setTimeout as sleep } from 'node:timers/promises'
import assert from 'node:assert/strict'
import path from 'node:path'

async function switchKeys({ w, log }) {
  const result = await w.evaluate(async () => {
    const options = { enabled: false, external: false, startAtLogin: false, keys: {} }
    let base = await window.director.command('info')
    const enabled = { ...options, external: true }
    for (let i = 0; i < 12; i++) {
      const [first, second] = await Promise.all([
        window.director.command('settings', { base, edit: enabled }),
        window.director.command('settings', { base: enabled, edit: options }),
      ])
      if (!first.external || second.external) throw Error('密钥切换顺序错误')
      base = second
      if ((await window.director.command('info')).external) return true
    }
    await Promise.all([
      window.director.command('password', 'qa'.repeat(20000)),
      window.director.command('password', ''),
    ])
    return (await window.director.command('info')).passwordSet
  })
  assert.equal(result, false, '较早的密钥操作覆盖了关闭指令')
  await log('serialKeys', { external: result })
}

async function migrateImages({ w, log }) {
  const folder = (await w.evaluate(() => window.director.command('info'))).root
  const migrated = JSON.parse(await readFile(path.join(folder, 'data/state.json'), 'utf8'))
  assert.equal(migrated.live.bp.maps[0].image, '', '在播版本混入草稿图片')
  assert.equal(migrated.previousLive.bp.maps[0].image, '', '上一版混入草稿图片')
  assert.equal(migrated.previousLive.bp.maps[1].image, '/assets/old.png')
  assert.equal(migrated.studio.library.maps[0].image, '/assets/draft.png')
  await log('mapIsolation', { live: true, previous: true })
}

function closeMain(app) {
  return app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()
      .find((win) => win.webContents.getURL().endsWith('/studio'))
      .close(),
  )
}

async function uploadDuringClose(a, root) {
  const { app, w, log, call, monitor } = a
  const select = (name) => a.w.getByRole('button', { name, exact: true }).first().click()
  await select('素材')
  await select('音视频')
  // The seed has one pause track. Sorting requires two rows on the same page.
  const single = w.locator('.cspl-media-handle')
  await single.waitFor()
  assert.equal(await single.getAttribute('draggable'), 'false')
  // A slow runner can finish both throttled uploads while dismissing the exit
  // dialog. Hold the first real request across both closes, then let both save.
  const release = Promise.withResolvers()
  let held, uploading, clock
  const holdUpload = route => {
    held = release.promise.then(() => route.continue())
    return held
  }
  const folder = (await w.evaluate(() => window.director.command('info'))).root
  const savedTracks = async () => {
    const state = JSON.parse(await readFile(path.join(folder, 'data/state.json'), 'utf8'))
    return state.studio.book.events[0].profile.media.playlists.pause.length
  }
  await w.route('**/api/assets', holdUpload, { times: 1 })
  try {
    await w
      .getByLabel('上传暂停', { exact: true })
      .setInputFiles([path.join(root, 'data/assets/pause.wav'), path.join(root, 'data/assets/victory.wav')])
    await w.getByText('上传暂停 1/2').waitFor()
    await until(() => !!held, '首个音频上传请求在途')
    await select('直播台')
    await closeMain(app)
    const blocked = w.getByRole('alertdialog')
    await blocked.getByText('暂未退出').waitFor()
    await blocked.getByRole('button', { name: '知道了' }).click()
    clock = await call('clock', { action: 'start', seconds: 120 })
    await closeMain(app)
    await sleep(1900)
    assert(!w.isClosed(), '上传期间休眠销毁了窗口')
    uploading = await a.metrics()
    assert(uploading.memory.some((entry) => entry.role === 'main'))
    assert.equal(await savedTracks(), 1, '上传完成前不能写入新曲目')
  } finally {
    release.resolve()
    await held
    await w.unroute('**/api/assets', holdUpload)
  }
  await until(async () => (await savedTracks()) === 3, '隐藏窗口后完整上传并保存两首曲目', 18000)
  await until(() => w.isClosed(), '后台上传保存完成后释放主台渲染进程')
  const released = await waitForRenderers(a, [])
  const reopened = await reopenMain(a)
  const resumed = (await monitor()).clock
  assert.equal(resumed.status, 'running')
  assert.equal(resumed.endsAt, clock.endsAt)
  assert.equal((await call('studio')).studio.book.events[0].profile.media.playlists.pause.length, 3)
  await select('素材')
  await select('音视频')
  const handles = reopened.locator('.cspl-media-handle[draggable=true]')
  await handles.first().waitFor()
  await handles.nth(1).waitFor()
  assert.equal(await handles.first().evaluate((el) => getComputedStyle(el).cursor), 'grab')
  await select('直播台')
  await log('uploadDuringClose', { uploaded: 2, saved: true, uploading, released })
}

async function mediaSleep(a, root) {
  const { app, w, log, call } = a
  // Exercise renderer sleep even if uploadDuringClose failed before starting its clock.
  const clock = await call('clock', { action: 'start', seconds: 120 })
  assert.equal(clock.status, 'running')
  await w.getByRole('button', { name: '素材', exact: true }).click()
  await w.getByRole('button', { name: '音视频', exact: true }).click()
  const victory = (page) => page.getByRole('group', { name: '媒体分类' }).getByRole('button', { name: /胜局/ })
  await victory(w).click()
  const search = w.getByLabel('搜索素材')
  await search.fill('victory')
  assert.equal(await w.locator('.cspl-media-panel').getAttribute('data-keep-awake'), 'true')
  await closeMain(app)
  await sleep(1900)
  assert(!w.isClosed(), '不应清空素材搜索')
  assert(await reopenMain(a, '.cspl-media-panel') === w)
  assert.equal(await search.inputValue(), 'victory')
  await search.fill('')
  const input = w.getByLabel('上传胜局', { exact: true })
  await input.setInputFiles({ name: 'invalid.txt', mimeType: 'text/plain', buffer: Buffer.from('test') })
  const error = w.locator('.cspl-media-message').filter({ hasText: '格式不支持' })
  await error.waitFor()
  await closeMain(app)
  await sleep(1900)
  assert(!w.isClosed(), '上传错误应留在原窗')
  assert(await reopenMain(a, '.cspl-media-panel') === w)
  await error.waitFor()
  await input.setInputFiles(path.join(root, 'data/assets/victory.wav'))
  await closeMain(app)
  await until(() => w.isClosed(), '上传成功后直接从素材页收起应释放主台')
  await waitForRenderers(a, [])
  const restored = await reopenMain(a, '.cspl-media-panel')
  assert(restored !== w && restored === a.w, '主台休眠后应切换到新窗口')
  assert.equal(await victory(restored).getAttribute('aria-pressed'), 'true')
  assert.equal((await call('studio')).studio.book.events[0].profile.media.playlists.victory.length, 2)
  assert.equal((await a.monitor()).clock.endsAt, clock.endsAt)
  await log('mediaSleep', { search: true, error: true, released: true, channel: 'victory' })
}

async function serviceFailure(a) {
  const { app, call, log, errors } = a
  // Start this independent check from the current tray window after renderer replacement.
  const w = await reopenMain(a, '.canvas')
  const before = (await call('studio')).studio
  const win = await app.browserWindow(w)
  await win.evaluate((window) => window.setContentSize(1306, 784))
  await win.dispose()
  await w.waitForFunction(() => innerWidth >= 1180 && innerHeight >= 630)
  await call('service/stop', {})
  await w.locator('.offline').waitFor()
  assert.equal(app.windows().length, 1)
  for (const id of ['dark', 'light']) {
    await pickAppearance(w, id)
    await assertWideBanner(w, '.offline')
  }
  await w.locator('.offline').getByRole('button', { name: '重连' }).click()
  await w.locator('.offline').waitFor({ state: 'hidden' })
  assert.equal(w.isClosed(), false)
  assert.equal(app.windows()[0], w)
  assert.deepEqual((await call('studio')).studio, before)
  await Promise.all([
    app.waitForEvent('close', { timeout: 25000 }),
    app.evaluate(({ app }) => {
      setImmediate(() => {
        app.quit()
      })
    }),
  ])
  assert.deepEqual(errors, [])
  await log('serviceFailure', { inWindow: true, reconnected: true, closed: true })
}

async function rejectBrokenMigration(port) {
  const root = await fixture()
  await seed(root)
  const file = path.join(root, 'data/state.json')
  const old = JSON.parse(await readFile(file, 'utf8'))
  old.live.holding.sponsors[0].logo = null
  const text = JSON.stringify(old)
  await writeFile(file, text)
  const service = spawn(process.execPath, ['server/index.mjs'], {
    env: {
      ...process.env,
      CSPL_INSTALL_ROOT: root,
      CSPL_DESKTOP_TOKEN: randomUUID(),
      PORT: String(port),
      CSPL_TEST_LEGACY: '0',
    },
    stdio: ['ignore', 'ignore', 'pipe'],
    windowsHide: true,
  })
  let errors = ''
  service.stderr.on('data', (chunk) => {
    errors += chunk.toString()
  })
  try {
    await until(
      async () => service.exitCode !== null || JSON.parse(await readFile(file, 'utf8')).schema === 1,
      '损坏旧快照检查',
      10000,
    )
    assert((await readFile(file, 'utf8')) === text, '迁移提交了下一次启动时不可读的状态')
    assert.notEqual(service.exitCode, 0)
    assert.match(errors, /中场配置损坏/)
    console.log('PASS 损坏的旧播出快照在持久化和启用前被拒绝')
  } finally {
    if (service.exitCode === null) {
      const closed = once(service, 'close')
      service.kill()
      await closed
    }
  }
}

async function reviewedChanges(startScenario) {
  const root = await fixture()
  await seed(root)
  const file = path.join(root, 'data/state.json')
  const old = JSON.parse(await readFile(file, 'utf8'))
  old.previousLive = { ...old.live, template: 'today', revision: 1 }
  delete old.previousLive.todayMatches
  await writeFile(file, JSON.stringify(old))
  const a = await startScenario('reviewed-changes', root)
  const { w, action, raw, call, monitor, log } = a
  await a.run(async () => {
    const broken = await monitor()
    assert(broken.restoreError && broken.previous === undefined)
    assert.equal((await raw('action', { action: 'restore', payload: { expected: 1 } })).status, 422)
    await action('matchup', { hidden: true })
    const initial = await call('studio')
    const update = (revision, studio) => call('studio', { revision, studio }, 'PUT')
    const { studio } = initial
    const event = studio.book.events[0]
    const send = (action, { revision, epoch }) => raw('action', { action, payload: { revision, epoch } })
    const stops = ['stop', 'mute', 'hide']
    event.profile.actions = stops.map((id) => ({ id, label: id, steps: [{ kind: 'local', action: 'show', delayMs: 0 }] }))
    const mapped = await update(initial.revision, studio)
    const approvals = new Map()
    for (const id of stops) {
      const stale = await send(id, initial)
      assert.equal(stale.status, 409)
      assert(!stale.data.approved)
      const current = await send(id, mapped)
      assert.equal(current.status, 409)
      assert(current.data.warnings.some((line) => line.includes('显示画面')))
      approvals.set(id, current.data.approved)
      assert(!(await monitor()).live.visible)
    }
    assert.equal((await send('emergency', initial)).status, 200)
    event.profile.actions = []
    const clean = await update(mapped.revision, studio)
    const before = await monitor()
    for (const action of stops) {
      const approved = approvals.get(action)
      for (const payload of [
        { approved },
        { approved, epoch: before.epoch, revision: clean.revision },
        { direct: false, epoch: before.epoch, revision: mapped.revision },
      ]) {
        assert.equal((await raw('action', { action, payload })).status, 409)
      }
    }
    assert.equal((await monitor()).signal, before.signal)
    event.matches[1].note = '另一窗口刚更新的备注'
    const noted = await update(clean.revision, studio)
    assert.equal((await send('pause', clean)).status, 200)
    const staleImport = await raw('studio', {
      revision: clean.revision, studio: clean.studio, importEvent: event.id,
    }, 'PUT')
    assert.equal(staleImport.status, 409)
    assert(staleImport.data.recheck)
    assert.equal((await call('studio')).studio.book.events[0].matches[1].note, event.matches[1].note)
    event.matches[0].teamB.name = '替补队'
    const changed = await update(noted.revision, studio)
    assert.equal((await send('pause', noted)).status, 409)
    await action('emergency')
    assert.equal((await send('pause', changed)).status, 409)
    const button = (name) => w.getByRole('button', { name, exact: true })
    await button('编辑场次').click()
    await button('重导 BP').click()
    const input = w.locator('[data-entry=bp] textarea')
    const text = '尚未导入的 BP'
    await input.fill(text)
    event.matches = []
    event.currentId = ''
    await update(changed.revision, studio)
    await w.getByRole('dialog', { name: '导入BP', exact: true }).locator('.panic').click()
    await w.getByText(/此场次已移除/).waitFor()
    assert.equal(await input.inputValue(), text)
    assert(await button('导入BP').isDisabled())
    await button('返回').click()
    const prompt = w.getByRole('alertdialog')
    await prompt.getByRole('button', { name: '取消' }).click()
    assert.equal(await input.inputValue(), text)
    await button('返回').click()
    await prompt.getByRole('button', { name: /放弃/ }).click()
    await input.waitFor({ state: 'detached' })
    assert(!(await monitor()).live.visible)
    await log('reviewed-changes', { staleStops: stops, missingSchedule: true, staleImport: true, cue: true, orphanBp: true })
  })
}

export async function isolation(port, startScenario) {
  await verifyOperator(startScenario)
  await verifyRecovery(startScenario)
  await verifySyncedOutput(startScenario)
  await verifyStaging(startScenario)
  await reviewedChanges(startScenario)
  await rejectBrokenMigration(port)
  const root = await fixture()
  await seed(root)
  const file = path.join(root, 'data/state.json')
  const old = JSON.parse(await readFile(file, 'utf8'))
  old.draft.bp.maps[0].image = '/assets/draft.png'
  old.live.template = 'bp'
  old.live.revision = 2
  old.live.bp.maps[0].image = ''
  old.previousLive = structuredClone(old.live)
  old.previousLive.revision = 1
  old.previousLive.bp.maps[1].image = '/assets/old.png'
  await writeFile(file, JSON.stringify(old))
  const a = await startScenario('isolation', root)
  const errors = []
  await a.run(async () => {
    for (const check of [migrateImages, switchKeys, uploadDuringClose, mediaSleep, serviceFailure]) {
      try {
        await check(a, root)
      } catch (e) {
        errors.push(e)
      }
    }
    if (errors.length) throw new AggregateError(errors, '隔离验收失败')
  })
}
