import assert from 'node:assert/strict'
import { setTimeout as sleep } from 'node:timers/promises'
import { testShortcut, until } from './desktop-harness.mjs'

export async function pickAppearance(page, id) {
  await page.getByRole('button', { name: '设置', exact: true }).click()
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

async function editDuringReload(app, page, other) {
  const click = (name) => page.getByRole('button', { name, exact: true }).click()
  await click('导赛程')
  await click('载入最新')
  const release = Promise.withResolvers()
  let held
  const delay = (route) => {
    if (held || route.request().method() !== 'GET') return route.continue()
    held = release.promise.then(() => route.continue())
    return held
  }
  const field = page.locator('.ss-split textarea')
  const text = Array.from({ length: 12 }, (_, i) => '19:45 霓虹' + i + ' vs 阳光 BO3').join('\n')
  await page.route('**/api/studio', delay)
  try {
    await click('放弃并载入')
    await until(() => !!held, '正在读取最新草稿')
    await field.focus()
    await page.keyboard.insertText(text)
  } finally {
    release.resolve()
    await held
    await page.unroute('**/api/studio', delay)
  }
  await page.locator('.inline-message').filter({ hasText: '已取消载入' }).waitFor()
  assert.equal(await field.inputValue(), text)
  assert(await page.locator('.conflict').isVisible())
  const banner = await page.locator('.conflict').boundingBox()
  const canvas = await page.locator('.canvas').boundingBox()
  assert(banner.y + banner.height <= canvas.y, '冲突提示不能遮挡文件选择和赛程预检')
  assert(await page.locator('.transport .panic').evaluate((el) => el.getBoundingClientRect().bottom <= innerHeight))
  const appearance = await page.locator('.director').getAttribute('data-appearance')
  const window = await app.browserWindow(page)
  const size = await window.evaluate((win) => win.getContentSize())
  try {
    await window.evaluate((win) => win.setContentSize(1306, 784))
    await page.waitForFunction(() => innerWidth >= 1180 && innerHeight >= 630)
    for (const id of ['dark', 'light']) {
      await pickAppearance(other, id)
      await page.locator(`.director[data-appearance="${id}"]`).waitFor()
      await assertWideBanner(page, '.conflict')
      const nav = await page.locator('.top nav').boundingBox()
      const message = await page.locator('.conflict > span').boundingBox()
      assert(nav.x + nav.width <= message.x, '宽窗侧栏不能压住冲突提示文字')
    }
  } finally {
    await pickAppearance(other, appearance)
    await page.locator(`.director[data-appearance="${appearance}"]`).waitFor()
    await other.getByRole('button', { name: '赛程', exact: true }).click()
    await other.locator('.ss-panel').waitFor()
    await window.evaluate((win, previous) => win.setContentSize(...previous), size)
    await window.dispose()
  }
  await click('返回')
  await page.getByRole('alertdialog').getByRole('button', { name: '放弃输入' }).click()
  await field.waitFor({ state: 'detached' })
}

// Let the real server commit, then hold its first PUT response while both windows keep working.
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

export async function delayedDrafts({ w, monitor, call, log }, editor) {
  const stage = w.getByLabel('阶段', { exact: true })
  const time = editor.getByLabel('时间', { exact: true })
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
    await time.fill('16:11')
    await until(async () => (await read()).time === '16:11', '另一窗口保存时间')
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
    await button(w, '重试保存').waitFor()
    assert.equal(await stage.inputValue(), '重试后保留')
    assert.equal((await read()).stage, '回包前继续输入')
  } finally {
    await w.unroute('**/api/studio', offline)
  }
  await button(w, '重试保存').click()
  await until(async () => (await read()).stage === '重试后保留', '失败后重试保存')
  await button(w, '导赛程').click()
  const field = w.locator('.ss-split textarea')
  await field.fill('2026-12-12 19:45 星火 vs 北辰 BO3')
  await whileReplyPending(w, () => button(w, '合并 1 场').click(), async () => {
    assert.equal((await current()).matches.length, count + 1)
    await time.fill('16:12')
    await until(async () => (await read()).time === '16:12', '导入回包前另一窗口保存')
  })
  await field.waitFor({ state: 'detached' })
  assert.equal(await w.getByLabel('时间', { exact: true }).inputValue(), '19:45')
  await until(async () => (await w.locator('#tab-' + original.id + ' time').textContent()) === '16:12', '导入保留另窗时间')
  assert.equal((await current()).currentId, original.id)
  await button(w, '撤销').click()
  await until(async () => (await current()).matches.length === count, '单次撤销整批导入')
  assert.equal((await read()).time, '16:12')
  for (const expected of ['回包前继续输入', '第一笔已落盘', original.stage]) {
    await button(w, '撤销').click()
    await until(async () => (await read()).stage === expected, '按顺序撤销本窗编辑')
  }
  for (const expected of ['16:11', original.time]) {
    await button(editor, '撤销').click()
    await until(async () => (await read()).time === expected, '独立撤销编辑窗时间')
  }
  assert.deepEqual((await monitor()).live, before.live)
  await log('delayed-drafts', { save: true, retry: true, import: true, undo: true, liveUnchanged: true })
}

export async function windows(a) {
  const { app, w, call, log } = a
  await w.getByRole('button', { name: '赛程', exact: true }).click()
  await w.getByRole('button', { name: '独立窗口' }).click()
  const editor = await until(() => app.windows().find((p) => p.url().includes('editor=1')), '独立编辑')
  editor.setDefaultTimeout(8000)
  const stage = (page) => page.getByLabel('阶段', { exact: true })
  await stage(editor).waitFor()
  await stage(w).waitFor()
  await delayedDrafts(a, editor)
  await editor.getByLabel('时间', { exact: true }).fill('16:02')
  await stage(w).fill('第一阶段')
  const read = async () => {
    const {
      studio: {
        book: {
          events: [event],
        },
      },
    } = await call('studio')
    return event.matches.find((item) => item.id === event.currentId)
  }
  await until(async () => {
    const current = await read()
    return current.stage === '第一阶段' && current.time === '16:02'
  }, '合并编辑')
  await w.getByRole('button', { name: '撤销' }).click()
  await until(async () => {
    const current = await read()
    return current.stage !== '第一阶段' && current.time === '16:02'
  }, '撤销只改本人字段')
  await until(async () => (await stage(editor).inputValue()) === (await stage(w).inputValue()), '双窗口读回')
  await Promise.all([stage(editor).fill('编辑窗口的值'), stage(w).fill('主窗口的值')])
  const conflicted = await until(async () => {
    for (const candidate of [w, editor]) if (await candidate.locator('.conflict').isVisible()) return candidate
  }, '同字段冲突')
  const intended = await stage(conflicted).inputValue()
  const decision = conflicted.getByRole('alertdialog')
  await conflicted.getByText('载入最新').click()
  await decision.getByRole('button', { name: '取消' }).click()
  assert.equal(await stage(conflicted).inputValue(), intended)
  await editDuringReload(app, conflicted, conflicted === w ? editor : w)
  assert.equal(await stage(conflicted).inputValue(), intended)
  const beforeExit = (await a.monitor()).live
  await w.evaluate(() => window.director.command('quit'))
  await w.getByRole('alertdialog').getByRole('button', { name: '退出导播台' }).click()
  await decision.getByText('暂未退出').waitFor()
  await decision.getByRole('button', { name: '知道了' }).click()
  assert.equal(await stage(conflicted).inputValue(), intended)
  assert.deepEqual((await a.monitor()).live, beforeExit)
  await conflicted.getByText('保留本窗修改').click()
  await decision.getByRole('button', { name: '保留并合并' }).click()
  await until(async () => (await read()).stage === intended, '人工确认冲突')
  await until(async () => (await stage(editor).inputValue()) === intended, '编辑窗收到冲突处理结果')
  await stage(editor).fill('收起后保留撤销')
  await until(async () => (await read()).stage === '收起后保留撤销', '编辑窗草稿保存')
  await editor.getByRole('button', { name: '赛事设置', exact: true }).click()
  const search = editor.getByLabel('检索参赛队')
  await search.fill('春雨')
  const settingsWindow = await app.browserWindow(editor)
  await settingsWindow.evaluate((win) => win.close())
  await settingsWindow.dispose()
  await sleep(2200)
  await w.getByRole('button', { name: '独立窗口' }).click()
  assert.equal(await search.inputValue(), '春雨')
  assert(await editor.getByRole('button', { name: '撤销' }).isEnabled())
  await editor.getByRole('button', { name: '返回', exact: true }).click()
  await stage(editor).waitFor()
  const editorHidden = await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows().find((win) => win.webContents.getURL().includes('editor=1'))
    win.close()
    return !win.isDestroyed() && !win.isVisible()
  })
  assert(editorHidden)
  await until(() => editor.isClosed(), '仅保留撤销记录的编辑窗释放渲染进程')
  const time = w.getByLabel('时间', { exact: true })
  await until(async () => (await stage(w).inputValue()) === '收起后保留撤销', '主台更新')
  await time.fill('16:07')
  await until(async () => (await read()).time === '16:07', '主台继续修改')
  await w.getByRole('button', { name: '独立窗口' }).click()
  const reopened = await until(() => app.windows().find((p) => p.url().includes('editor=1')), '重开独立编辑窗')
  reopened.setDefaultTimeout(8000)
  assert.equal(await stage(reopened).inputValue(), '收起后保留撤销')
  await reopened.getByRole('button', { name: '撤销' }).click()
  await until(async () => (await read()).stage === intended, '重开后撤销窗修改')
  assert.equal((await read()).time, '16:07')
  await until(async () => (await stage(w).inputValue()) === intended, '主台收到撤销结果')
  await w.getByRole('button', { name: '撤销' }).click()
  await until(async () => (await read()).time === '16:02', '主台有独立撤销记录')
  assert.equal((await read()).stage, intended)
  const handle = await app.browserWindow(reopened)
  await handle.evaluate((win) => win.close())
  await handle.dispose()
  await until(() => reopened.isClosed(), '再次收起独立编辑窗')
  await w.getByRole('button', { name: '直播台', exact: true }).click()
  await log('windows', { fieldMerge: true, undo: true, conflict: true, editDuringReload: true, exitBlocked: true, closeToTray: true, separateUndoAfterSleep: true, retainedTeamSearch: true })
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

export async function verifyWindowFonts(a, editor, mini) {
  const fonts = (page, selector) => page.locator(selector).first().evaluate(async element => {
    await document.fonts.ready
    return {
      first: getComputedStyle(element).fontFamily.split(',')[0].replaceAll('"', ''),
      loaded: [...document.fonts].filter(font => font.status === 'loaded').length,
    }
  })
  const [desk, schedule, compact, preview] = await Promise.all([
    fonts(a.w, '.director'), fonts(editor, '.ss-panel'), fonts(mini, '.mini'), fonts(a.w, '.preview-frame'),
  ])
  await a.log('window-fonts', { desk, schedule, compact, preview })
  assert.equal(preview.first, 'Noto Sans SC Variable')
  for (const ui of [desk, schedule, compact]) assert.notEqual(ui.first, preview.first, '控制窗口不应优先加载播出字体')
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
    event.matches.push({ ...match, id: 'history-' + i, stage: '分组 ' + i })
  const count = 20
  assert(JSON.stringify(studio).length * count * 2 > 2_000_000, '赛程不足以复现重复撤销快照超限')
  await call('studio', { studio, revision }, 'PUT')
  const stage = page => page.getByLabel('阶段', { exact: true })
  const readStage = async () => {
    const saved = (await call('studio')).studio.book.events[0]
    return saved.matches.find(item => item.id === match.id).stage
  }
  async function openEditor() {
    await w.getByRole('button', { name: '独立窗口' }).click()
    const page = await until(() => app.windows().find(p => !p.isClosed() && p.url().includes('editor=1')), '大赛程编辑窗')
    page.setDefaultTimeout(8000)
    await stage(page).waitFor()
    return page
  }
  await w.getByRole('button', { name: '赛程', exact: true }).click()
  const editor = await openEditor()
  for (let i = 0; i < count; i++) await stage(editor).fill('测试阶段 ' + i)
  await until(async () => await readStage() === '测试阶段 ' + (count - 1), '大赛程保存')
  const before = await waitForRenderers(a, ['main', 'editor'])
  const win = await app.browserWindow(editor)
  await win.evaluate(window => window.close())
  await win.dispose()
  await until(() => editor.isClosed(), '大赛程编辑窗应能休眠')
  const after = await waitForRenderers(a, ['main'])
  const resumed = await openEditor()
  for (let i = count - 1; i >= 0; --i) {
    assert.equal(await stage(resumed).inputValue(), '测试阶段 ' + i)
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
  await a.w.getByRole('button', { name: 'PGM 对比', exact: true }).click()
  await a.w.getByRole('button', { name: '并排监看', exact: true }).click()
  await a.w.locator('.screens.compare').waitFor()
  for (const reopen of [true, false]) {
    const page = a.w
    const gate = Promise.withResolvers()
    let held
    const pause = route => {
      held = gate.promise.then(() => route.continue())
      return held
    }
    await page.route('**/api/clock', pause)
    const timer = page.getByRole('button', { name: '计时', exact: true })
    if (await timer.getAttribute('aria-pressed') !== 'true') await timer.click()
    const start = page.getByRole('button', { name: '按分钟开始', exact: true })
    try {
      await start.click()
      await until(() => !!held, '计时请求在途')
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
      assert.equal(await resumed.getByRole('button', { name: '计时', exact: true }).getAttribute('aria-pressed'), 'true')
      assert.equal(await resumed.locator('.screens.compare > .screen').count(), 2)
      const after = await ack('action-reopen')
      assert.equal(after.clock.status, 'running')
      assert.equal(after.clock.configuredSeconds, 600)
      assert.deepEqual(after.live, before.live)
      assert.equal(app.windows().length, 1)
      await log('action-sleep', { released, reopened: true, timer: true, liveUnchanged: true })
    }
  }
  const pending = a.w
  const field = pending.getByLabel('自定义分钟', { exact: true })
  await field.fill('17')
  await a.w.evaluate(() => window.director.command('background'))
  await sleep(1800)
  assert.equal(await reopenMain(a), pending)
  assert.equal(await field.inputValue(), '17', '自定义计时输入不能丢失')
  await field.fill('10')
  await a.w.getByRole('button', { name: '混音', exact: true }).click()
  await a.w.evaluate(() => window.director.command('background'))
  await waitForRenderers(a, [])
  const mixer = await reopenMain(a)
  assert.equal(await mixer.getByRole('button', { name: '混音', exact: true }).getAttribute('aria-pressed'), 'true')
  await mixer.getByRole('button', { name: '单屏', exact: true }).click()
  await mixer.getByRole('button', { name: '现场', exact: true }).click()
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
  await main.locator('.transport .panic').click()
  await until(async () => {
    const status = await monitor()
    return !status.live.visible && status.media?.cold && status.epoch > before.epoch
  }, '重开后可急停')
  await log('tray-reopen', { draft: true, output: true, audio: true, timer: true, emergency: true })
}
