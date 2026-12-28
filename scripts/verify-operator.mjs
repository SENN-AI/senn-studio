import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import { fixture, seed, testShortcut, until } from './desktop-harness.mjs'
import { reopenMain, waitForRenderers } from './verify-windows.mjs'

const button = (page, name) => page.getByRole('button', { name, exact: true })
const key = (page, name) => page.locator('#setting-3').getByLabel(name, { exact: true })
const command = (page, name, value) =>
  page.evaluate(([name, value]) => window.director.command(name, value), [name, value])
async function openDetails(page, selector) {
  const details = page.locator(selector)
  if (!(await details.evaluate((el) => el.open))) await details.locator(':scope > summary').click()
}

async function staleDisplay({ w, action, raw, call, monitor }, editor) {
  const { revision, studio } = await call('studio')
  const { profile } = studio.book.events[0]
  profile.actions.push({
    id: 'custom:display', label: '恢复上屏', steps: [{ kind: 'local', action: 'show', delayMs: 0 }],
  })
  profile.pins = ['show', 'custom:display']
  await call('studio', { revision, studio }, 'PUT')
  for (const name of ['显示画面', '恢复上屏']) {
    await action('opening', { hidden: true })
    const original = (await monitor()).live
    const pin = button(w.locator('.pinned'), name)
    await pin.waitFor()
    await w.locator('.air-info').getByText(/赛事开场/).waitFor()
    // The real second window updates the live version between two monitor reads.
    await w.waitForResponse((r) => r.request().method() === 'GET' && new URL(r.url()).pathname === '/api/monitor')
    const next = await raw('action', { action: 'ending', payload: { hidden: true } }, 'POST', editor)
    assert.equal(next.status, 200)
    const [response, seen] = await Promise.all([
      w.waitForResponse((r) => r.url().endsWith('/api/action')),
      pin.evaluate((el) => {
        const label = document.querySelector('.air-info').textContent
        el.click()
        return label
      }),
    ])
    assert.match(seen, /赛事开场/)
    assert.equal(response.request().postDataJSON().payload.liveRevision, original.revision)
    assert.equal(response.status(), 409)
    assert(!(await monitor()).live.visible)
    await w.locator('.air-info').getByText(/赛事结束/).waitFor()
    await pin.click()
    await until(async () => (await monitor()).live.visible, '核对后显示最新版本')
    assert.equal((await monitor()).live.card, 'ending')
    await action('emergency')
  }
}

async function localSettings(w, editor) {
  const info = () => command(w, 'info')
  const save = (page) => button(page, '保存本机设置')
  const first = testShortcut(21)
  const second = testShortcut(22)
  const base = await info()
  const initial = { ...base, enabled: true, keys: { emergency: second, victory: first } }
  await command(editor, 'settings', { base, edit: initial })
  await editor.reload()
  for (const page of [w, editor]) {
    await button(page, '设置').click()
    await openDetails(page, '#setting-3')
    await until(async () => await key(page, '紧急停止').inputValue() === second, '共用初始快捷键')
  }
  const login = key(w, '开机启动')
  await login.check()
  await key(editor, '胜利').fill(second)
  await key(editor, '紧急停止').fill(first)
  await save(editor).click()
  await until(async () => await key(w, '紧急停止').inputValue() === first, '接受另一窗口的新键位')
  assert(await login.isChecked())
  await save(w).click()
  await until(async () => (await info()).startAtLogin, '只修改启动设置')
  const updated = await info()
  assert.deepEqual(updated.keys, { emergency: first, victory: second })
  const obsolete = { ...initial, keys: { emergency: 'Ctrl+Alt+Shift+F20' } }
  await assert.rejects(command(w, 'settings', { base: initial, edit: obsolete }), /另一窗口已更改快捷键/)
  assert.deepEqual((await info()).keys, updated.keys)
  await login.uncheck()
  await key(w, '紧急停止').fill(obsolete.keys.emergency)
  await key(editor, '紧急停止').fill('Ctrl+Alt+Shift+F19')
  await save(editor).click()
  await button(w, '载入最新快捷键').waitFor()
  assert(await save(w).isDisabled())
  assert.equal(await key(w, '紧急停止').inputValue(), obsolete.keys.emergency)
  await button(w, '载入最新快捷键').click()
  assert.equal(await key(w, '紧急停止').inputValue(), 'Ctrl+Alt+Shift+F19')
  assert(!(await login.isChecked()))
  const delay = w.getByLabel('延时 (ms)')
  await openDetails(w, '.broadcast-advanced')
  await delay.fill('101')
  const prompt = w.getByRole('alertdialog')
  await button(w, '直播台').click()
  assert.match(await prompt.innerText(), /动作编排[\s\S]*快捷键/)
  await button(prompt, '取消').click()
  assert.equal(await delay.inputValue(), '101')
  assert(!(await login.isChecked()))
  await button(w, '直播台').click()
  await button(prompt, '放弃修改').click()
  await w.locator('.live-grid').waitFor()
  assert((await info()).startAtLogin)
}

async function failedPrograms({ action, call, monitor, raw, log }, editor) {
  const { revision, studio } = await call('studio')
  const profile = studio.book.events[0].profile
  const tests = ['hide', 'victory', 'ending']
  for (const key of tests) {
    profile.actions.push({
      id: 'custom:' + key, label: '联动 ' + key,
      steps: [
        { kind: 'scene', scene: '隔离场景', delayMs: 0 },
        { kind: 'local', action: key, delayMs: 0 },
        { kind: 'local', action: 'show', delayMs: 0 },
      ],
    })
  }
  await call('studio', { revision, studio }, 'PUT')
  const failed = async (key) => {
    const failure = await raw('action', { action: 'custom:' + key })
    assert.equal(failure.status, 422)
    assert.match(failure.data.error, /联动未开启/)
    const m = await monitor()
    assert(m.obs.canRetry && m.obs.canLocal)
    return m
  }
  for (const key of tests) {
    await action('opening')
    await action('ending')
    const original = await failed(key)
    const response = await raw('action', {
      action: 'restore', payload: { expected: original.previous },
    }, 'POST', editor)
    assert.equal(response.status, 200)
    const restored = await monitor()
    assert(restored.live.visible && restored.live.card === 'opening')
    assert(restored.epoch > original.epoch && !restored.obs.canLocal && !restored.obs.canRetry)
    assert.equal(restored.obs.recoveryId, undefined)
    const payload = { recoveryId: original.obs.recoveryId }
    for (const mode of ['local-only', 'retry']) {
      const result = await raw('action', { action: mode, payload })
      assert.equal(result.status, 422)
      assert.match(result.data.error, /没有可恢复的动作/)
      const after = await monitor()
      assert.equal(after.signal, restored.signal)
      assert.deepEqual(after.live, restored.live)
      assert.deepEqual(after.media, restored.media)
    }
    const stale = { epoch: original.epoch }
    assert.equal((await raw('action', { action: 'ending', payload: stale })).status, 409)
    assert.deepEqual((await monitor()).live, restored.live)
    if (key === 'hide') {
      assert.equal((await raw('action', { action: 'hide', payload: stale })).status, 200)
      assert(!(await monitor()).live.visible)
    }
  }
  const previous = await failed('victory')
  const saved = await call('studio')
  saved.studio.book.events[0].matches[0].note = '另一窗口修改'
  await call('studio', { revision: saved.revision, studio: saved.studio }, 'PUT', editor)
  const stale = await raw('action', { action: 'local-only', payload: { recoveryId: previous.obs.recoveryId } })
  assert.equal(stale.status, 422)
  assert.equal((await monitor()).signal, previous.signal)
  const current = await failed('hide')
  const retry = await raw('action', { action: 'retry', payload: { recoveryId: current.obs.recoveryId } })
  assert.equal(retry.status, 422)
  assert.match(retry.data.error, /联动未开启/)
  const next = await monitor()
  assert(next.obs.canLocal && next.obs.recoveryId !== current.obs.recoveryId)
  await action('local-only', { recoveryId: next.obs.recoveryId })
  const resumed = await monitor()
  assert(resumed.live.visible && resumed.signal > next.signal && !resumed.obs.canLocal)
  await action('emergency')
  await log('receipts', { rejectedAfterRestore: tests, staleDraft: true, validRecovery: true })
}

async function partialProgram({ action, raw, call, monitor, log }, editor) {
  const { revision, studio } = await call('studio')
  const steps = (items) => items.map(([action, delayMs = 0]) => ({ kind: 'local', action, delayMs }))
  studio.book.events[0].profile.actions.push(
    { id: 'custom:partial', label: '部分执行', steps: steps([['hide'], ['replay'], ['victory']]) },
    { id: 'custom:delay', label: '延时切换', steps: steps([['show'], ['victory', 1600]]) },
  )
  await call('studio', { revision, studio }, 'PUT')
  await action('opening')
  await action('ending')
  assert.equal((await raw('action', { action: 'custom:partial' })).status, 422)
  const partial = await monitor()
  assert.deepEqual(partial.obs.receipt.steps.map((s) => s.state), ['success', 'failed', 'skipped'])
  assert(!partial.live.visible && partial.obs.canRetry && partial.obs.canLocal)
  const retry = await raw('action', { action: 'retry', payload: { recoveryId: partial.obs.recoveryId } })
  assert.equal(retry.status, 422)
  const next = await monitor()
  assert(next.obs.canLocal && next.signal === partial.signal && next.obs.recoveryId !== partial.obs.recoveryId)
  await call('action', { action: 'restore', payload: { expected: next.previous } }, 'POST', editor)
  const restored = await monitor()
  const stale = await raw('action', { action: 'local-only', payload: { recoveryId: next.obs.recoveryId } })
  assert.equal(stale.status, 422)
  const after = await monitor()
  assert.equal(after.signal, restored.signal)
  assert(!after.obs.canLocal && !after.live.visible && after.live.card === 'opening')
  const running = raw('action', { action: 'custom:delay' })
  const started = await until(async () => {
    const m = await monitor()
    return m.obs.busy && m.live.visible && m
  }, '等待延时步骤')
  const changed = await call('studio')
  changed.studio.book.events[0].matches[0].note = '延时期间修改'
  await call('studio', { revision: changed.revision, studio: changed.studio }, 'PUT', editor)
  const result = await running
  assert.equal(result.status, 422)
  assert.match(result.data.error, /已取消后续步骤/)
  const done = await monitor()
  assert.equal(done.signal, started.signal)
  assert(!done.obs.canLocal && !done.obs.canRetry)
  await action('emergency')
  await log('partialProgram', { restored: true, delayed: true })
}

async function pendingPassword(a) {
  const { w, call, raw, monitor, log } = a
  async function retainSettings(reason) {
    await button(w, '收进托盘').click()
    await sleep(1900)
    assert(!w.isClosed(), reason)
    assert(await reopenMain(a, '#setting-0') === w)
  }
  const base = await command(w, 'info')
  await command(w, 'settings', { base, edit: { ...base, enabled: false } })
  assert.equal((await raw('action', { action: 'custom:hide' })).status, 422)
  assert.match((await monitor()).obs.obsError, /联动未开启/)
  await button(w, '设置').click()
  const linked = w.getByLabel('启用联动')
  const password = w.locator('input[type=password]')
  const prompt = w.getByRole('alertdialog')
  const text = randomUUID()
  await linked.check()
  await until(async () => (await call('studio')).studio.obs.enabled, '等待联动配置保存')
  const obs = (await monitor()).obs
  assert.equal(obs.connected, false)
  assert.equal(obs.obsError, '')
  await w.locator('.bcast-panel [role=alert]').filter({ hasText: '联动未开启' }).waitFor({ state: 'hidden' })
  await password.fill(text)
  await linked.uncheck()
  await w.getByText(/密码尚未保存，仅保留在本窗口/).waitFor()
  await retainSettings('未保存的密码应保留在原窗')
  await linked.check()
  assert(await password.inputValue() === text)
  await button(w, '直播台').click()
  await prompt.getByText('放弃未存 OBS 密码？').waitFor()
  assert(!(await prompt.innerText()).includes(text))
  await button(prompt, '取消').click()
  assert(await password.inputValue() === text)
  await button(w, '直播台').click()
  await button(prompt, '放弃输入').click()
  await w.locator('.live-grid').waitFor()
  await button(w, '设置').click()
  await openDetails(w, '#setting-3')
  await openDetails(w, '.broadcast-advanced')
  assert.equal(await password.inputValue(), '')
  assert(!(await command(w, 'info')).passwordSet)
  assert(!JSON.stringify(await call('studio')).includes(text))
  await password.fill(text)
  const delay = w.getByLabel('延时 (ms)')
  const login = w.getByLabel('开机启动')
  await delay.fill('120')
  await login.uncheck()
  await retainSettings('动作和快捷键草稿应保留在原窗')
  await button(w, '直播台').click()
  assert.match(await prompt.innerText(), /密码[\s\S]*动作编排[\s\S]*快捷键/)
  assert(!(await prompt.innerText()).includes(text))
  await button(prompt, '取消').click()
  assert(await password.inputValue() === text)
  assert.equal(await delay.inputValue(), '120')
  assert(!(await login.isChecked()))
  await button(w, '直播台').click()
  await button(prompt, '放弃修改').click()
  await w.locator('.live-grid').waitFor()
  await button(w, '设置').click()
  await openDetails(w, '#setting-3')
  await openDetails(w, '.broadcast-advanced')
  assert.equal(await password.inputValue(), '')
  assert(await login.isChecked())
  assert.equal(await delay.inputValue(), '0')
  assert(!(await command(w, 'info')).passwordSet)
  assert(!JSON.stringify(await call('studio')).includes(text))
  await linked.uncheck()
  await until(async () => !(await call('studio')).studio.obs.enabled, '等待联动关闭保存')
  await openDetails(w, '#setting-6')
  await button(w, '开启遥控').waitFor()
  await retainSettings('手机配对区展开时应保留原窗')
  await w.locator('#setting-6[open] > summary').click()
  await button(w, '收进托盘').click()
  assert(await reopenMain(a, '#setting-0') === w)
  await sleep(1900)
  assert(!w.isClosed(), '立即重开应取消原来的休眠计时')
  const before = await waitForRenderers(a, ['main', 'editor'])
  await button(w, '收进托盘').click()
  await until(() => w.isClosed(), '设置没有未存输入时收进托盘应释放主台')
  const after = await waitForRenderers(a, ['editor'])
  const restored = await reopenMain(a, '#setting-0')
  assert(!(await restored.getByLabel('启用联动').isChecked()))
  assert(!(await command(restored, 'info')).passwordSet)
  assert(!JSON.stringify(await call('studio')).includes(text))
  await log('settingsSleep', { before, after, restored: true, remotePanelRetained: true, reopenCancelledSleep: true })
  await log('pendingPassword', { retained: true, discarded: true, persisted: false, combined: true, clearedError: true })
}

async function mappedShortcuts(a, editor) {
  const { w, app } = a
  const keys = {
    emergency: testShortcut(23), mute: testShortcut(21), hide: testShortcut(22), show: testShortcut(24),
  }
  const base = await command(w, 'info')
  // Keep native registration. Invoke the exact registered callback without sending keys to other apps.
  const bindings = await app.evaluateHandle(({ globalShortcut }) => {
    const register = globalShortcut.register
    const bound = new Map()
    globalShortcut.register = (key, callback) => {
      const ok = register(key, callback)
      if (ok) bound.set(key, callback)
      return ok
    }
    return {
      restore() { globalShortcut.register = register },
      press(key) {
        if (!globalShortcut.isRegistered(key) || !bound.has(key)) throw Error('快捷键未注册 ' + key)
        bound.get(key)()
      },
    }
  })
  const enabled = { ...base, enabled: true, keys }
  const press = (id) => bindings.evaluate((bindings, key) => bindings.press(key), keys[id])
  try {
    await command(w, 'settings', { base, edit: enabled })
    await exerciseShortcuts(a, editor, enabled, press)
    await emergencyOnly(a, editor, enabled, press)
  } finally {
    await bindings.evaluate((bindings) => bindings.restore())
    await bindings.dispose()
  }
}

async function emergencyOnly(a, editor, enabled, press) {
  const read = () => a.call('monitor', undefined, 'GET', editor)
  const save = async edit => command(editor, 'settings', { base: await command(editor, 'info'), edit })
  const dormant = { ...enabled, keys: { emergency: enabled.keys.emergency } }
  await save(dormant)
  await a.call('action', { action: 'opening' }, 'POST', editor)
  assert((await read()).live.visible)
  await press('emergency')
  await until(async () => !(await read()).live.visible, '只绑定急停时仍能停止播出')
  assert.equal(await a.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length), 1,
    '只绑定急停时应只有原来的编辑窗')
  await save(enabled)
  const main = await until(() => a.app.windows().find(p => p.url().endsWith('/studio')), '其它快捷键需要后台主台')
  await main.locator('.live-grid').waitFor()
  await save(dormant)
  await until(() => main.isClosed(), '只剩急停时释放已收起的主台')
  const released = await waitForRenderers(a, ['editor'])
  await a.call('action', { action: 'opening' }, 'POST', editor)
  assert((await read()).live.visible)
  await press('emergency')
  await until(async () => !(await read()).live.visible, '主台释放后急停仍然有效')
  await save({ ...enabled, enabled: false })
  await a.log('emergency-sleep', { released, stopped: true })
}

async function exerciseShortcuts({ w, app, action, call, raw, monitor, log }, editor, enabled, press) {
  const { revision, studio } = await call('studio')
  studio.book.events[0].profile.actions = ['mute', 'hide'].map((id) => ({
    id, label: id, steps: [id, id === 'mute' ? 'hide' : 'mute'].map((action) => ({ kind: 'local', action, delayMs: 0 })),
  }))
  await call('studio', { revision, studio }, 'PUT')
  const prompt = w.getByRole('alertdialog', { name: '执行重新编排的动作？', exact: true })
  const warning = prompt.locator('#question-body > p')
  for (const id of ['mute', 'hide']) {
    await action('opening')
    await w.reload()
    await button(w, '核对隐藏动作…').waitFor()
    const before = await monitor()
    await press(id)
    assert.equal(await warning.innerText(), id === 'mute'
      ? '“静音”已重新编排，将执行：静音 → 隐藏画面'
      : '“隐藏画面”已重新编排，将执行：隐藏画面 → 静音')
    await button(prompt, '取消').click()
    await prompt.waitFor({ state: 'hidden' })
    assert.equal((await monitor()).signal, before.signal)
    await press(id)
    if (id === 'mute') await button(prompt, '执行这些步骤').click()
    else {
      await prompt.waitFor()
      await press('emergency')
    }
    await until(async () => !(await monitor()).live.visible, '确认执行或急停后隐藏画面')
    await prompt.waitFor({ state: 'hidden' })
  }
  await action('opening')
  const mapped = await call('studio')
  mapped.studio.book.events[0].profile.actions = [
    { id: 'hide', label: '仅静音', steps: [{ kind: 'local', action: 'mute', delayMs: 0 }] },
  ]
  const saved = await call('studio', { revision: mapped.revision, studio: mapped.studio }, 'PUT')
  await w.reload()
  await button(w, '核对隐藏动作…').waitFor()
  await press('hide')
  assert.equal(await warning.innerText(), '“隐藏画面”已重新编排，将执行：静音')
  await w.waitForResponse((res) => res.request().method() === 'GET' && new URL(res.url()).pathname === '/api/monitor')
  saved.studio.book.events[0].profile.actions = []
  await call('studio', { revision: saved.revision, studio: saved.studio }, 'PUT', editor)
  const [answer] = await Promise.all([
    w.waitForResponse((res) => res.url().endsWith('/api/action')),
    button(prompt, '执行这些步骤').evaluate((el) => el.click()),
  ])
  assert.equal(answer.status(), 409)
  assert((await monitor()).live.visible)

  const disabled = { ...enabled, enabled: false }
  const read = () => call('monitor', undefined, 'GET', editor)
  const main = () => app.windows().find((page) => page.url().endsWith('/studio'))
  async function wakeWith(key) {
    const previous = await until(main, '等待主台')
    await previous.locator('.live-grid').waitFor()
    await command(editor, 'settings', { base: enabled, edit: disabled })
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows().find((win) => win.webContents.getURL().endsWith('/studio')).close()
    })
    await until(() => previous.isClosed(), '未启用快捷键时主台休眠')
    await command(editor, 'settings', { base: disabled, edit: enabled })
    await press(key)
  }
  await wakeWith('hide')
  await until(async () => !(await read()).live.visible, '唤醒后首次隐藏')
  const interrupted = ['hide', 'ending', 'emergency']
  for (const action of interrupted) {
    await call('action', { action: 'opening' }, 'POST', editor)
    await wakeWith('show')
    await call('action', { action, payload: { hidden: action === 'ending' } }, 'POST', editor)
    const stopped = await read()
    const restored = await until(main, '主台恢复')
    await restored.locator('.live-grid').waitFor()
    await restored.getByText(/快捷键未执行/).waitFor()
    const [muted] = await Promise.all([
      restored.waitForResponse((res) => res.url().endsWith('/api/action') && res.request().postDataJSON().action === 'mute'),
      press('mute'),
    ])
    assert.equal(muted.status(), 200)
    const latest = await read()
    assert.equal(latest.signal, stopped.signal)
    assert.equal(latest.live.card, action === 'ending' ? 'ending' : 'opening')
    assert(!latest.live.visible)
  }
  const next = await call('studio', undefined, 'GET', editor)
  next.studio.book.events[0].profile.actions = [
    { id: 'hide', label: '改成显示', steps: [{ kind: 'local', action: 'show', delayMs: 0 }] },
  ]
  await call('studio', { revision: next.revision, studio: next.studio }, 'PUT', editor)
  const before = await read()
  await wakeWith('hide')
  const active = await until(main, '等待改编动作的提示')
  await active.locator('.live-grid').waitFor()
  await active.getByText(/快捷键动作已重新编排，本次未执行/).waitFor()
  assert.equal((await read()).signal, before.signal)
  assert(!(await read()).live.visible)
  const delay = await call('studio', undefined, 'GET', editor)
  delay.studio.book.events[0].profile.actions = [
    { id: 'custom:wait', label: '延时', steps: [{ kind: 'local', action: 'pause', delayMs: 30000 }] },
  ]
  await call('studio', { revision: delay.revision, studio: delay.studio }, 'PUT', editor)
  await call('action', { action: 'opening' }, 'POST', editor)
  const running = raw('action', { action: 'custom:wait' }, 'POST', editor)
  await until(async () => (await read()).obs.busy === 'custom:wait', '延时动作已启动')
  const current = await read()
  await wakeWith('hide')
  const busy = await until(main, '等待忙碌提示')
  await busy.getByText(/动作执行中，快捷键未执行/).waitFor()
  assert.equal((await read()).signal, current.signal)
  assert((await read()).live.visible)
  await press('emergency')
  assert.equal((await running).status, 422)
  assert(!(await read()).live.visible)
  await command(busy, 'background')
  await sleep(1900)
  assert(!busy.isClosed(), '有快捷键时必须保留后台主台')
  await command(editor, 'settings', { base: enabled, edit: disabled })
  await until(() => busy.isClosed(), '从编辑窗停用快捷键后释放已收起的主台')
  await command(editor, 'settings', { base: disabled, edit: enabled })
  const background = await until(main, '为快捷键创建后台主台')
  await background.locator('.live-grid').waitFor()
  await command(editor, 'settings', { base: enabled, edit: disabled })
  await until(() => background.isClosed(), '停用快捷键后释放为快捷键创建的后台主台')
  await log('shortcutSleep', { keptWhileBound: true, hiddenReleased: true, backgroundReleased: true })
  await log('mappedShortcuts', { mute: true, hide: true, cancel: true, emergency: true, stale: true, wake: true, interrupted, remappedRejected: true, busyRejected: true })
}

export async function verifyOperator(startScenario) {
  const root = await fixture()
  await seed(root)
  const a = await startScenario('operator', root)
  await a.run(async () => {
    await command(a.w, 'editor')
    const editor = await until(() => a.app.windows().find((p) => p.url().includes('editor=1')), '独立窗口')
    editor.setDefaultTimeout(8000)
    await editor.getByLabel('阶段', { exact: true }).waitFor()
    await staleDisplay(a, editor)
    await localSettings(a.w, editor)
    await a.log('operator', { pin: true, custom: true, sharedKeys: true, conflict: true, bothForms: true })
    await failedPrograms(a, editor)
    await partialProgram(a, editor)
    await pendingPassword(a)
    await mappedShortcuts(a, editor)
  })
}
