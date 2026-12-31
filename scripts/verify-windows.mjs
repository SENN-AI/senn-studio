import assert from 'node:assert/strict'
import { setTimeout as sleep } from 'node:timers/promises'
import { testShortcut, until } from './desktop-harness.mjs'

export async function pickAppearance(page, id) {
  await page.getByRole('button', { name: '设置', exact: true }).click()
  await page.getByRole('button', { name: '外观与包装', exact: true }).click()
  const group = page.getByRole('group', { name: '界面外观' })
  await group.locator(`[data-option="${id}"]`).click()
  await page.locator(`.director[data-appearance="${id}"]`).waitFor()
}

export async function assertWideBanner(page, selector) {
  const nav = await page.locator('.top nav').boundingBox()
  const banner = await page.locator(selector).boundingBox()
  const canvas = await page.locator('.canvas').boundingBox()
  assert.equal(nav.width, 78)
  assert.equal(banner.x, 88)
  assert.equal(canvas.x, 88)
  assert(nav.x + nav.width <= banner.x, '宽窗侧栏不能遮挡 ' + selector)
  assert(banner.y + banner.height <= canvas.y, '横幅不能覆盖工作区')
}

const scheduleDialog = page => page.getByRole('dialog', { name: '编辑场次', exact: true })
async function openSchedule(page) {
  await page.locator('.day-tools').getByRole('button', { name: '编辑场次', exact: true }).click()
  await scheduleDialog(page).waitFor()
}
async function closeSchedule(page) {
  const dialog = scheduleDialog(page)
  await dialog.getByRole('button', { name: '关闭', exact: true }).click()
  await dialog.waitFor({ state: 'hidden' })
}

async function whileReplyPending(page, write, edit) {
  const network = await page.context().newCDPSession(page)
  let held
  const forwards = []
  network.on('Fetch.requestPaused', request => {
    if (!held && request.request.method === 'PUT') held = request
    else forwards.push(network.send('Fetch.continueRequest', { requestId: request.requestId }))
  })
  try {
    await network.send('Fetch.enable', { patterns: [{ urlPattern: '*/api/studio', requestStage: 'Response' }] })
    await write()
    await until(() => held, '等待本机保存回包')
    assert.equal(held.responseStatusCode, 200)
    await edit()
  } finally {
    if (held) await network.send('Fetch.continueRequest', { requestId: held.requestId })
    await network.send('Fetch.disable')
    await Promise.all(forwards)
    await network.detach()
  }
}

async function delayedDrafts({ w, monitor, call, log }) {
  const stage = w.getByLabel('阶段', { exact: true })
  const saveTime = async time => {
    const { revision, studio } = await call('studio')
    const event = studio.book.events[0]
    event.matches.find(m => m.id === event.currentId).time = time
    await call('studio', { revision, studio }, 'PUT')
  }
  const button = (page, name) => page.getByRole('button', { name, exact: true })
  const current = async () => (await call('studio')).studio.book.events[0]
  const read = async () => {
    const event = await current()
    return event.matches.find(m => m.id === event.currentId)
  }
  const before = await monitor()
  const original = await read()
  const count = (await current()).matches.length
  await whileReplyPending(w, () => stage.fill('第一笔已落盘'), async () => {
    await stage.fill('回包前继续输入')
    await saveTime('16:11')
    await until(async () => (await read()).time === '16:11', '并发保存时间')
    assert.equal((await read()).stage, '第一笔已落盘')
    await w.locator('.save-label[data-saving=true]').waitFor()
  })
  await until(async () => (await read()).stage === '回包前继续输入', '后续输入独立落盘')
  await w.locator('.save-label[data-saving=false]').waitFor()
  assert.equal((await read()).time, '16:11')
  const offline = route => route.request().method() === 'PUT' ? route.abort() : route.continue()
  await w.route('**/api/studio', offline)
  try {
    await stage.fill('重试后保留')
    await scheduleDialog(w).getByRole('alert').waitFor()
    assert.equal(await stage.inputValue(), '重试后保留')
    await closeSchedule(w)
    await button(w, '重试保存').waitFor()
    assert.equal((await read()).stage, '回包前继续输入')
  } finally {
    await w.unroute('**/api/studio', offline)
  }
  await button(w, '重试保存').click()
  await until(async () => (await read()).stage === '重试后保留', '失败后重试保存')
  await button(w, '导入赛程').click()
  const field = w.locator('.ss-split textarea')
  await field.fill('2026-12-12 19:45 星火 vs 北辰 BO3')
  await whileReplyPending(w, () => button(w, '合并 1 场').click(), async () => {
    assert.equal((await current()).matches.length, count + 1)
    await saveTime('16:12')
    await until(async () => (await read()).time === '16:12', '导入回包前并发保存')
  })
  await field.waitFor({ state: 'detached' })
  const rail = w.locator('.day-rail')
  await rail.getByLabel('比赛日').fill('2026-12-12')
  assert(await rail.locator('.day-list button').filter({ hasText: '19:45' }).filter({ hasText: '星火' }).isVisible())
  assert.equal((await current()).currentId, original.id)
  await button(w, '撤销').click()
  await until(async () => (await current()).matches.length === count, '单次撤销整批导入')
  assert.equal((await read()).time, '16:12')
  for (const expected of ['回包前继续输入', '第一笔已落盘', original.stage]) {
    await button(w, '撤销').click()
    await until(async () => (await read()).stage === expected, '按顺序撤销本窗编辑')
  }
  assert.equal((await read()).time, '16:12', '本机撤销不能覆盖独立写入')
  await saveTime(original.time)
  assert.deepEqual((await monitor()).live, before.live)
  await log('delayed-drafts', { save: true, retry: true, import: true, undo: true, liveUnchanged: true })
}

export async function windows(a) {
  const { w, app, call, monitor, log } = a
  const original = await monitor()
  await openSchedule(w)
  assert.equal(app.windows().length, 1)
  for (const key of ['mini', 'editor']) {
    await assert.rejects(w.evaluate(key => window.director.command(key), key))
    assert.equal(app.windows().length, 1)
  }
  await delayedDrafts(a)
  const event = (await call('studio')).studio.book.events[0]
  const second = event.matches[1]
  await w.getByLabel('比赛日').fill(second.date)
  const row = w.locator('.day-list button').filter({ hasText: second.teamA.name })
  await row.click()
  assert.equal(await scheduleDialog(w).count(), 0)
  await openSchedule(w)
  const note = w.getByLabel('内部备注', { exact: true })
  await note.fill('independent')
  await closeSchedule(w)
  await until(async () => (await call('studio')).studio.book.events[0].matches[1].note === 'independent', '同窗资料保存')
  await openSchedule(w)
  assert.equal(await note.inputValue(), 'independent')
  await closeSchedule(w)
  await w.getByLabel('比赛日').fill(event.matches[0].date)
  await w.locator('.day-list button').filter({ hasText: event.matches[0].teamA.name }).click()
  assert.deepEqual((await monitor()).live, original.live)
  await log('single-window', { editor: true, disabledCommands: ['mini', 'editor'], liveUnchanged: true })
}

export async function shortcuts(a) {
  const { w, origin, log } = a
  const command = (key, value) =>
    w.evaluate(({ key, value }) => window.director.command(key, value), { key, value })
  const settings = {
    enabled: true,
    external: true,
    startAtLogin: false,
    keys: { mute: testShortcut(23), stop: testShortcut(23) },
  }
  try {
    const saved = await command('settings', { base: await command('info'), edit: settings })
    assert(saved.conflicts.length >= 1)
    await command('rotateKey')
    const key = await command('showKey')
    assert(key.length >= 32)
    const trigger = async (secret) =>
      (
        await fetch(origin + '/api/trigger', {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: 'Bearer ' + secret },
          body: JSON.stringify({ action: 'hide' }),
        })
      ).status
    await until(async () => (await trigger(key)) === 200, '本机触发密钥')
    await command('rotateKey')
    await until(async () => (await trigger(key)) === 403, '旧密钥失效')
    await log('keys', { conflict: true, rotation: true })
  } finally {
    await command('settings', {
      base: await command('info'), edit: { enabled: false, external: false, startAtLogin: false, keys: {} },
    })
  }
}

export async function verifyWindowFonts(a) {
  const fonts = (page, selector) => page.locator(selector).first().evaluate(async element => {
    await document.fonts.ready
    return {
      first: getComputedStyle(element).fontFamily.split(',')[0].replaceAll('"', ''),
      loaded: [...document.fonts].filter(font => font.status === 'loaded').length,
    }
  })
  const [desk, preview] = await Promise.all([fonts(a.w, '.director'), fonts(a.w, '.preview-frame')])
  await openSchedule(a.w)
  const schedule = await fonts(a.w, '.schedule-editor')
  await closeSchedule(a.w)
  await a.log('window-fonts', { desk, schedule, preview })
  assert.equal(preview.first, 'Noto Sans SC Variable')
  for (const ui of [desk, schedule]) assert.notEqual(ui.first, preview.first, '控制窗口不应优先加载播出字体')
}

export async function waitForRenderers(a, roles) {
  return until(async () => {
    const sample = await a.metrics()
    const tabs = sample.memory.filter((entry) => entry.type === 'Tab')
    return tabs.length === roles.length && roles.every((role) => tabs.some((tab) => tab.role === role)) && sample
  }, '等待控制台渲染进程变为 ' + (roles.join('、') || '零个'))
}

// Use the last, isolated holding fixture. Keep the normal desktop/tray samples independent of this stress case.
export async function verifyLargeHistory(a) {
  const { app, w, call, log } = a
  const { studio, revision } = await call('studio')
  const event = studio.book.events[0]
  const match = event.matches.find(item => item.id === event.currentId)
  for (let i = 0; i < 64; ++i)
    event.matches.push({ ...match, id: 'history-' + i, date: new Date(Date.UTC(2030, 0, 1 + Math.floor(i / 4))).toISOString().slice(0, 10), stage: '分组 ' + i })
  const count = 20
  assert(JSON.stringify(studio).length * count * 2 > 2_000_000, '赛程不足以复现重复撤销快照超限')
  await call('studio', { studio, revision }, 'PUT')
  const stage = page => page.getByLabel('阶段', { exact: true })
  const readStage = async () => {
    const saved = (await call('studio')).studio.book.events[0]
    return saved.matches.find(item => item.id === match.id).stage
  }
  await openSchedule(w)
  for (let i = 0; i < count; i++) await stage(w).fill('测试阶段 ' + i)
  await until(async () => await readStage() === '测试阶段 ' + (count - 1), '大赛程保存')
  await closeSchedule(w)
  const before = await waitForRenderers(a, ['main'])
  const win = await app.browserWindow(w)
  await win.evaluate(window => window.close())
  await win.dispose()
  await until(() => w.isClosed(), '大赛程主台应能休眠')
  const after = await waitForRenderers(a, [])
  const resumed = await reopenMain(a)
  for (let i = count - 1; i >= 0; --i) {
    await openSchedule(resumed)
    assert.equal(await stage(resumed).inputValue(), '测试阶段 ' + i)
    await closeSchedule(resumed)
    await resumed.getByRole('button', { name: '撤销', exact: true }).click()
  }
  await until(async () => await readStage() === match.stage, '重开后逐次撤销回原阶段')
  await log('large-history', { count, before, after })
}

export async function reopenMain(a, ready = '.live-grid') {
  const { app } = a
  await app.evaluate(({ app }) => app.emit(process.platform === 'darwin' ? 'activate' : 'second-instance'))
  const main = await until(() => app.windows().find((p) => !p.isClosed() && p.url().endsWith('/studio')), '从托盘重开主台')
  main.setDefaultTimeout(8000)
  await main.locator(ready).waitFor()
  a.useWindow(main)
  return main
}

// Hold a real command across the first sleep check. A completed request must not
// strand a hidden renderer or close a window the operator has opened again.
export async function verifyActionSleep(a) {
  const { app, call, log, ack, action } = a
  await action('matchup')
  const before = await ack('action-sleep')
  assert.equal(await a.w.locator('.flight-monitors .screen:visible').count(), 2)
  for (const reopen of [true, false]) {
    const page = a.w
    const gate = Promise.withResolvers()
    let held
    const pause = route => {
      held = gate.promise.then(() => route.continue())
      return held
    }
    await page.route('**/api/clock', pause)
    if (!await page.locator('.timer-tools').isVisible()) await page.locator('.flight-actions [aria-haspopup=dialog]').click()
    const start = page.getByRole('button', { name: '按分钟开始', exact: true })
    try {
      await start.click()
      await until(() => !!held, '计时请求在途')
      await page.keyboard.press('Escape')
      await page.evaluate(() => window.director.command('background'))
      await sleep(1800)
      assert(!page.isClosed(), '计时请求完成前须保留窗口')
      if (reopen) assert.equal(await reopenMain(a), page)
    } finally {
      gate.resolve()
      await held
      await page.unroute('**/api/clock', pause)
    }
    if (reopen) {
      await until(async () => (await call('monitor')).clock.status === 'running', '计时已启动')
      await sleep(1700)
      assert(!page.isClosed(), '任务结束不能关闭重开的控制窗口')
    } else {
      await until(() => page.isClosed(), '计时完成后释放隐藏主台', 4500)
      const released = await waitForRenderers(a, [])
      const resumed = await reopenMain(a)
      assert.equal(await resumed.locator('.flight-monitors .screen').count(), 2)
      const after = await ack('action-reopen')
      assert.equal(after.clock.status, 'running')
      assert.equal(after.clock.configuredSeconds, 600)
      assert.deepEqual(after.live, before.live)
      assert.equal(app.windows().length, 1)
      await log('action-sleep', { released, reopened: true, timer: true, liveUnchanged: true })
    }
  }
  const pending = a.w
  await pending.locator('.flight-actions [aria-haspopup=dialog]').click()
  const field = pending.getByLabel('自定义分钟', { exact: true })
  await field.fill('17')
  await a.w.evaluate(() => window.director.command('background'))
  await sleep(1800)
  assert.equal(await reopenMain(a), pending)
  assert.equal(await field.inputValue(), '17', '自定义计时输入不能丢失')
  await field.fill('10')
  await a.w.keyboard.press('Escape')
  await a.w.evaluate(() => window.director.command('background'))
  await waitForRenderers(a, [])
  const mixer = await reopenMain(a)
  assert.equal(await mixer.locator('.cspl-media-strip:visible').count(), 6)
  assert.equal(await mixer.locator('.flight-monitors .screen:visible').count(), 2)
  await action('emergency')
}

export async function tray(a) {
  const { app, log, metrics, ack, call, monitor, action } = a
  const draft = (await call('studio')).studio
  await action('matchup')
  await ack('tray-matchup')
  await call('clock', { action: 'start', seconds: 120 })
  await action('pause')
  await until(async () => (await monitor()).media?.channels.pause?.state === 'playing', '托盘测试前开始播放')
  const before = await ack('tray-pause')
  await app.evaluate(({ BrowserWindow }) => {
    for (const win of BrowserWindow.getAllWindows()) win.close()
  })
  await metrics()
  await sleep(3000)
  assert(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().every((w) => !w.isVisible())))
  await log('tray', {
    ...(await metrics()),
    windows: await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length),
  })
  await until(() => app.windows().length === 0, '没有临时输入时释放全部控制窗口')
  await waitForRenderers(a, [])
  const main = await reopenMain(a)
  assert.equal(await main.locator('.director').getAttribute('data-appearance'), 'light')
  const after = await ack('tray-reopen')
  assert.deepEqual(after.live, before.live)
  assert.equal(after.clock.endsAt, before.clock.endsAt)
  assert.equal(after.clock.status, 'running')
  assert.equal(after.media.channels.pause?.id, before.media.channels.pause.id)
  await until(async () => (await monitor()).media?.channels.pause?.state === 'playing', '重开后继续播放暂停音乐')
  assert.deepEqual((await call('studio')).studio, draft)
  await main.locator('.flight-actions .panic').click()
  await until(async () => {
    const status = await monitor()
    return !status.live.visible && status.media?.cold && status.epoch > before.epoch
  }, '重开后可急停')
  await log('tray-reopen', { draft: true, output: true, audio: true, timer: true, emergency: true })
}

export async function selectObsSettings(page, name = 'OBS 联动') {
  await page.getByRole('button', { name: '开播连接', exact: true }).click()
  await page.getByRole('button', { name: 'OBS 连接与来源', exact: true }).click()
  await page.locator('.bcast-panel > select').selectOption(name)
}
