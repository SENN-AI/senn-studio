import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import { fixture, seed, testShortcut, until } from './desktop-harness.mjs'
import { reopenMain, selectObsSettings, waitForRenderers } from './verify-windows.mjs'

const button = (page, name) => page.getByRole('button', { name, exact: true })
const key = (page, name) => page.locator('#setting-3').getByLabel(name, { exact: true })
const command = (page, name, value) =>
  page.evaluate(([name, value]) => window.director.command(name, value), [name, value])
async function staleDisplay({ w, action, raw, call, monitor }) {
  const { revision, studio } = await call('studio')
  const { profile } = studio.book.events[0]
  profile.actions.push({
    id: 'custom:display', label: '恢复上屏', steps: [{ kind: 'local', action: 'show', delayMs: 0 }],
  })
  profile.pins = ['show', 'custom:display']
  await call('studio', { revision, studio }, 'PUT')
  await w.reload()
  await w.locator('.live-grid').waitFor()
  assert.equal(await w.getByRole('group', { name: '直接切画' }).count(), 0)
  for (const id of ['show', 'custom:display']) {
    await action('opening', { hidden: true })
    const original = (await monitor()).live
    await action('ending', { hidden: true })
    const next = await monitor()
    const response = await raw('action', { action: id, payload: { liveRevision: original.revision } })
    assert.equal(response.status, 409)
    assert.deepEqual((await monitor()).live, next.live)
    assert(!next.live.visible)
    await action('emergency')
  }
}

async function localSettings(w) {
  const info = () => command(w, 'info')
  const save = (page) => button(page, '保存本机设置')
  const first = testShortcut(21)
  const second = testShortcut(22)
  const base = await info()
  const initial = { ...base, enabled: true, keys: { emergency: second, victory: first } }
  await command(w, 'settings', { base, edit: initial })
  await w.reload()
  await button(w, '设置').click()
  await button(w, '高级').click()
  const action = w.locator('#setting-3 .fields select')
  await action.selectOption('emergency')
  await until(async () => await key(w, '紧急停止').inputValue() === second, '初始快捷键')
  const login = key(w, '开机启动')
  await login.check()
  await action.selectOption('victory')
  await key(w, '胜利').fill(second)
  await action.selectOption('emergency')
  await key(w, '紧急停止').fill(first)
  await save(w).click()
  await until(async () => (await info()).startAtLogin, '同时保存启动设置与快捷键')
  const updated = await info()
  assert.deepEqual(updated.keys, { emergency: first, victory: second })
  const obsolete = { ...initial, keys: { emergency: 'Ctrl+Alt+Shift+F20' } }
  await assert.rejects(command(w, 'settings', { base: initial, edit: obsolete }), /另一窗口已更改快捷键/)
  assert.deepEqual((await info()).keys, updated.keys)
  await login.uncheck()
  await key(w, '紧急停止').fill(obsolete.keys.emergency)
  assert.equal(await key(w, '紧急停止').inputValue(), obsolete.keys.emergency)
  assert(!(await login.isChecked()))
  const delay = w.getByLabel('延时 (ms)')
  await selectObsSettings(w, '高级：动作编排（常规直播无需配置）')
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

async function failedPrograms({ action, call, monitor, raw, log }) {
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
    }, 'POST')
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
  await call('studio', { revision: saved.revision, studio: saved.studio }, 'PUT')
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

async function partialProgram({ action, raw, call, monitor, log }) {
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
  await call('action', { action: 'restore', payload: { expected: next.previous } }, 'POST')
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
  await call('studio', { revision: changed.revision, studio: changed.studio }, 'PUT')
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
    // Keep the active settings panel open while exercising the same background command.
    await command(w, 'background')
    await sleep(1900)
    assert(!w.isClosed(), reason)
    assert(await reopenMain(a, '.settings') === w)
  }
  const base = await command(w, 'info')
  await command(w, 'settings', { base, edit: { ...base, enabled: false } })
  assert.equal((await raw('action', { action: 'custom:hide' })).status, 422)
  assert.match((await monitor()).obs.obsError, /联动未开启/)
  await button(w, '设置').click()
  await selectObsSettings(w)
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
  await selectObsSettings(w)
  assert.equal(await password.inputValue(), '')
  assert(!(await command(w, 'info')).passwordSet)
  assert(!JSON.stringify(await call('studio')).includes(text))
  await password.fill(text)
  await selectObsSettings(w, '高级：动作编排（常规直播无需配置）')
  const delay = w.getByLabel('延时 (ms)')
  const login = w.getByLabel('开机启动')
  await delay.fill('120')
  await button(w, '高级').click()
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
  await selectObsSettings(w)
  assert.equal(await password.inputValue(), '')
  assert(await login.isChecked())
  assert.equal(await delay.inputValue(), '0')
  assert(!(await command(w, 'info')).passwordSet)
  assert(!JSON.stringify(await call('studio')).includes(text))
  await linked.uncheck()
  await until(async () => !(await call('studio')).studio.obs.enabled, '等待联动关闭保存')
  await button(w, '手机遥控').click()
  await button(w, '开启遥控').waitFor()
  await retainSettings('手机配对区展开时应保留原窗')
  await button(w, '资料与版本').click()
  await button(w, '收进托盘').click()
  assert(await reopenMain(a, '.settings') === w)
  await sleep(1900)
  assert(!w.isClosed(), '立即重开应取消原来的休眠计时')
  const before = await waitForRenderers(a, ['main'])
  await button(w, '收进托盘').click()
  await until(() => w.isClosed(), '设置没有未存输入时收进托盘应释放主台')
  const after = await waitForRenderers(a, [])
  const restored = await reopenMain(a, '#setting-0')
  assert(!(await restored.getByLabel('启用联动').isChecked()))
  assert(!(await command(restored, 'info')).passwordSet)
  assert(!JSON.stringify(await call('studio')).includes(text))
  await log('settingsSleep', { before, after, restored: true, remotePanelRetained: true, reopenCancelledSleep: true })
  await log('pendingPassword', { retained: true, discarded: true, persisted: false, combined: true, clearedError: true })
}

async function mappedShortcuts(a) {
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
    await exerciseShortcuts(a, enabled, press)
    await emergencyOnly(a, enabled, press)
  } finally {
    await bindings.evaluate((bindings) => bindings.restore())
    await bindings.dispose()
  }
}

async function emergencyOnly(a, enabled, press) {
  const dormant = { ...enabled, keys: { emergency: enabled.keys.emergency } }
  await command(a.w, 'settings', { base: enabled, edit: dormant })
  await a.action('opening')
  await command(a.w, 'background')
  const released = await waitForRenderers(a, [])
  await press('emergency')
  const main = await reopenMain(a)
  await until(async () => !(await a.monitor()).live.visible, '主台释放后急停仍然有效')
  await command(main, 'settings', { base: dormant, edit: { ...enabled, enabled: false } })
  await a.log('emergency-sleep', { released, stopped: true })
}

async function exerciseShortcuts(a, enabled, press) {
  const { w, action, call, raw, monitor, log } = a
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
    await button(w, '隐藏画面').waitFor()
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
  await button(w, '隐藏画面').waitFor()
  await press('hide')
  assert.equal(await warning.innerText(), '“隐藏画面”已重新编排，将执行：静音')
  await w.waitForResponse((res) => res.request().method() === 'GET' && new URL(res.url()).pathname === '/api/monitor')
  saved.studio.book.events[0].profile.actions = []
  await call('studio', { revision: saved.revision, studio: saved.studio }, 'PUT')
  const [answer] = await Promise.all([
    w.waitForResponse((res) => res.url().endsWith('/api/action')),
    button(prompt, '执行这些步骤').evaluate((el) => el.click()),
  ])
  assert.equal(answer.status(), 409)
  assert((await monitor()).live.visible)

  await command(w, 'background')
  await sleep(1900)
  assert(!w.isClosed(), '有快捷键时必须保留后台主台')
  await press('hide')
  await until(async () => !(await monitor()).live.visible, '后台主台响应隐藏')
  assert.equal(await reopenMain(a), w)
  const delay = await call('studio', undefined, 'GET')
  delay.studio.book.events[0].profile.actions = [
    { id: 'custom:wait', label: '延时', steps: [{ kind: 'local', action: 'pause', delayMs: 30000 }] },
  ]
  await call('studio', { revision: delay.revision, studio: delay.studio }, 'PUT')
  await call('action', { action: 'opening' }, 'POST')
  const running = raw('action', { action: 'custom:wait' }, 'POST')
  await until(async () => (await monitor()).obs.busy === 'custom:wait', '延时动作已启动')
  const current = await monitor()
  await press('emergency')
  assert.equal((await running).status, 422)
  assert(!(await monitor()).live.visible)
  assert((await monitor()).epoch > current.epoch)
  assert.equal((await command(w, 'info')).enabled, enabled.enabled)
  await log('shortcutSleep', { keptWhileBound: true, backgroundHide: true })
  await log('mappedShortcuts', { mute: true, hide: true, cancel: true, emergency: true, stale: true, interrupted: true })
}

export async function verifyOperator(startScenario) {
  const root = await fixture()
  await seed(root)
  const a = await startScenario('operator', root)
  await a.run(async () => {
    await staleDisplay(a)
    await localSettings(a.w)
    await a.log('operator', { singleWindow: true, custom: true, conflict: true, bothForms: true })
    await failedPrograms(a)
    await partialProgram(a)
    await pendingPassword(a)
    await button(a.w, '直播台').click()
    await mappedShortcuts(a)
  })
}
