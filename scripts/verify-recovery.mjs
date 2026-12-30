import assert from 'node:assert/strict'
import { fixture, seed, until } from './desktop-harness.mjs'

import { selectObsSettings } from './verify-windows.mjs'

async function interruptedBp(a, output) {
  for (const resume of ['show', 'bp']) {
    await a.action('replay')
    const playing = (await a.monitor()).live.bpPlayback
    assert(playing.playing && playing.revealedCount === 0)
    await a.action('emergency')
    const stopped = (await a.monitor()).live
    assert(!stopped.visible && !stopped.bpPlayback.playing)
    await a.action(resume)
    const { live } = await a.ack('中断后静态恢复 ' + resume)
    assert(live.visible && live.bpPlayback.audioSuppressed && !live.bpPlayback.playing)
    assert.equal(live.bpPlayback.runId, playing.runId)
    assert.equal(live.bpPlayback.revealedCount, 7)
    await until(async () => (await output.locator('.bp-card.is-revealed').count()) === 7, '中断后显示七图')
  }
}

async function changedProgram({ w, call }, save) {
  await selectObsSettings(w, '高级：动作编排（常规直播无需配置）')
  const editor = w.locator('[data-entry=action]')
  const action = editor.getByLabel('选择动作')
  await action.selectOption('custom:cue')
  const delay = editor.getByLabel('延时 (ms)')
  await delay.fill('100')
  const changed = await call('studio')
  const cue = (s) => s.studio.book.events[0].profile.actions.find((item) => item.id === 'custom:cue')
  cue(changed).steps[0].action = 'stop'
  await save(changed)
  await editor.getByText(/此动作已在别处变更/).waitFor()
  assert.equal(await delay.inputValue(), '100')
  assert(await editor.getByRole('button', { name: '应用步骤' }).isDisabled())
  await editor.getByRole('button', { name: '放弃' }).click()
  assert.equal(await editor.getByLabel('本地操作').inputValue(), 'stop')
  assert.deepEqual(cue(await call('studio')), cue(changed))
  await editor.getByRole('button', { name: '删动作' }).click()
  const renamed = await call('studio')
  cue(renamed).label = '修改后的动作'
  await save(renamed)
  await editor.getByRole('button', { name: '删除动作' }).waitFor({ state: 'detached' })
  assert.equal(await editor.getByLabel('动作名称').inputValue(), '修改后的动作')
}

async function removedEvent({ w, call, monitor }, save, click, other) {
  const current = await call('studio')
  current.studio.book.activeId = other.id
  await save(current)
  await click('设置')
  await until(async () => (await w.getByLabel('赛事与赛季').inputValue()) === other.id, '切换到待移除赛事')
  await click('高级')
  const keys = w.getByLabel('全局快捷键', { exact: true })
  const enabled = await keys.isChecked()
  await keys.click()
  const removed = await call('studio')
  removed.studio.book.events = removed.studio.book.events.filter((event) => event.id !== other.id)
  removed.studio.book.activeId = removed.studio.book.events[0].id
  await save(removed)
  await w.locator('.inline-message').filter({ hasText: '原赛事已移除' }).waitFor()
  await selectObsSettings(w)
  const linked = w.getByLabel('启用联动')
  await linked.check()
  await w.locator('.conflict').waitFor()
  const prompt = w.getByRole('alertdialog')
  await click('载入最新')
  await prompt.getByRole('button', { name: '放弃修改', exact: true }).click()
  await prompt.getByRole('button', { name: '放弃并载入' }).click()
  await w.locator('.conflict').waitFor({ state: 'detached' })
  await selectObsSettings(w)
  await until(async () => (await keys.isChecked()) === enabled && !(await linked.isChecked()), '放弃旧表单')
  await linked.check()
  await until(async () => (await call('studio')).studio.obs.enabled, '重新载入后可保存')
  await w.locator('.save-label[data-saving=false]').waitFor()
  await click('撤销')
  await until(async () => !(await call('studio')).studio.obs.enabled, '重新载入后可再次保存撤销')
  assert(!(await monitor()).live.visible)
}

export async function verifyRecovery(startScenario) {
  const root = await fixture()
  await seed(root)
  const a = await startScenario('recovery', root)
  const { w, action, call, raw, monitor, log } = a
  const click = (name) => w.getByRole('button', { name, exact: true }).click()
  const save = ({ revision, studio }) => call('studio', { revision, studio }, 'PUT')
  const switchEvent = async (id) => {
    const next = await call('studio')
    next.studio.book.activeId = id
    await save(next)
    await w.locator('.inline-message').filter({ hasText: '另一个窗口切换了赛事' }).waitFor()
  }
  await a.run(async () => {
    const output = await a.openOutput()
    const initial = await call('studio')
    const event = initial.studio.book.events[0]
    const other = { ...structuredClone(event), id: 'alternate', name: '另一赛事', matches: [], currentId: '' }
    initial.studio.book.events.push(other)
    event.profile.actions = [{ id: 'game', label: '进入比赛', steps: [{ kind: 'local', action: 'victory', delayMs: 0 }] }]
    event.profile.actions.push({ id: 'custom:cue', label: '场间音乐', steps: [{ kind: 'local', action: 'victory', delayMs: 0 }] })
    await save(initial)
    await action('bp', { hidden: true })
    await action('opening')
    const previous = await monitor()
    assert.match(previous.previousLabel, /静态显示七张地图，不播放 BP 音乐/)
    await action('restore', { expected: previous.previous })
    const restored = await a.ack('恢复隐藏的 BP')
    assert(restored.live.visible && restored.live.bpPlayback.audioSuppressed && !restored.live.bpPlayback.playing)
    await until(async () => (await output.locator('.bp-card.is-revealed').count()) === 7, '恢复完整七图')
    const mapped = await raw('action', { action: 'game' })
    assert.equal(mapped.status, 409)
    assert(mapped.data.warnings.some((line) => /进入比赛.*播放胜局曲/.test(line)))
    // 动作配置和播出恢复都通过 API 直接更新，先让主窗口载入最新服务端快照再测界面确认。
    await w.reload()
    await w.locator('.live-grid').waitFor()
    assert.equal(await w.getByRole('button', { name: '进游戏' }).count(), 0)
    await click('预览对阵')
    await click('输出')
    const prompt = w.getByRole('alertdialog')
    await prompt.getByRole('button', { name: '取消' }).click()
    await prompt.waitFor({ state: 'hidden' })
    assert.deepEqual((await monitor()).live, restored.live)
    assert(!(await monitor()).media?.channels.victory)
    await interruptedBp(a, output)
    await click('设置')
    await changedProgram(a, save)
    await click('高级')
    await w.getByLabel('全局快捷键', { exact: true }).click()
    await switchEvent(other.id)
    const epoch = (await monitor()).epoch
    await w.locator('.transport .panic').click()
    await until(async () => (await monitor()).epoch > epoch, '保留编辑器时仍可急停')
    assert(!(await monitor()).live.visible)
    await selectObsSettings(w)
    const linked = w.getByLabel('启用联动')
    await linked.check()
    await until(async () => (await call('studio')).studio.obs.enabled, '已保存联动设置')
    const settled = w.locator('.save-label[data-saving=false]')
    await settled.waitFor()
    await click('撤销')
    await until(async () => !(await call('studio')).studio.obs.enabled, '已撤销服务端联动设置')
    await settled.waitFor()
    assert(!(await linked.isChecked()))
    const changed = await call('studio')
    assert.equal(changed.studio.book.activeId, other.id)
    await click('放弃')
    changed.studio.book.activeId = event.id
    await save(changed)
    await w.locator('.transport .panic').click()
    const selected = w.getByLabel('赛事与赛季')
    await until(async () => (await selected.inputValue()) === event.id, '回到原赛事')
    await click('直播台')
    await click('编辑场次')
    const note = async () => (await call('studio')).studio.book.events[0].matches[0].note
    await w.getByLabel('内部备注', { exact: true }).fill('撤销后继续合并')
    await until(async () => (await note()) === '撤销后继续合并', '已保存备注')
    await click('关闭')
    await click('导入赛程')
    const text = '2026-12-12 19:00 星火 vs 北辰 BO3'
    const field = w.locator('.ss-split textarea')
    await field.fill(text)
    await switchEvent(other.id)
    await click('撤销')
    await until(async () => (await note()) === event.matches[0].note, '仅撤销原赛事备注')
    await w.locator('.save-label[data-saving=false] .schedule-pending').waitFor()
    assert.equal(await field.inputValue(), text)
    await click('重新核对')
    await click('合并 1 场')
    await field.waitFor({ state: 'detached' })
    const merged = await call('studio')
    assert.equal(merged.studio.book.activeId, other.id)
    assert.equal(merged.studio.book.events[1].matches.length, 0)
    assert.equal(merged.studio.book.events[0].matches.length, event.matches.length + 1)
    assert.equal(merged.studio.book.events[0].matches[0].note, event.matches[0].note)
    delete merged.studio.book.events[0].matches[0].bp
    merged.studio.book.activeId = event.id
    await save(merged)
    await w.locator('.flight-actions .panic').click()
    await click('编辑场次')
    const first = w.getByRole('tab', { name: /Alpha 0 vs Bravo 0/ })
    await first.click()
    const pending = '尚未处理的 BP'
    await w.getByLabel('本场 BP 文本').fill(pending)
    const removed = await call('studio')
    removed.studio.book.events[0].matches.shift()
    removed.studio.book.events[0].currentId = ''
    await save(removed)
    await w.locator('dialog[open] .panic').click()
    await first.waitFor({ state: 'detached' })
    const retained = w.getByLabel('保留的 BP 文本')
    assert.equal(await retained.inputValue(), pending)
    assert(await retained.evaluate((field) => field.readOnly))
    await click('放弃')
    await click('取消')
    assert.equal(await retained.inputValue(), pending)
    await click('放弃')
    await click('放弃这段 BP')
    await retained.waitFor({ state: 'detached' })
    assert(!(await monitor()).live.visible)
    await click('关闭')
    await removedEvent(a, save, click, other)
    await log('interruption', { resumed: true, staleAction: true, staleDelete: true, removed: true })
    await log('recovery', { staticBp: true, remappedAudio: true, undo: true, continuedMerge: true, inlineBp: true })
  })
}
