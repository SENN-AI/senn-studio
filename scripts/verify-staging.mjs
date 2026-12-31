import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fixture, seed, until } from './desktop-harness.mjs'

export async function verifySyncedOutput(startScenario) {
  const root = await fixture()
  await seed(root)
  const file = path.join(root, 'data/state.json')
  const old = JSON.parse(await readFile(file, 'utf8'))
  old.previousLive = { ...structuredClone(old.live), revision: 4, template: 'matchup' }
  delete old.previousLive.match.bestOf
  await writeFile(file, JSON.stringify(old))
  const a = await startScenario('synced-output', root)
  const { w, action, call, raw, monitor, log } = a
  const click = (name) => w.getByRole('button', { name, exact: true }).click()
  const save = ({ revision, studio }) => call('studio', { revision, studio }, 'PUT')
  await a.run(async () => {
    assert((await monitor()).restoreError)
    assert.equal((await raw('action', { action: 'restore', payload: { expected: 4 } })).status, 422)
    const initial = await call('studio')
    const event = initial.studio.book.events[0]
    const other = { ...structuredClone(event), id: 'alternate', name: '另一赛事', matches: [], currentId: '' }
    initial.studio.book.events.push(other)
    event.profile.actions = ['show', 'replay'].map((id) => ({
      id, label: id, steps: [{ kind: 'local', action: 'ending', delayMs: 0 }],
    }))
    await save(initial)
    await action('bp', { hidden: true })
    await action('next')
    const synced = (await monitor()).live
    assert.equal(synced.visible, false)
    assert.equal(synced.template, 'bp')
    assert.equal(synced.match.id, event.matches[0].id)
    const display = (action) => raw('action', {
      action, payload: { synced: true, liveRevision: synced.revision, liveVisible: false },
    })
    for (const key of ['show', 'replay']) {
      const mapped = await raw('action', { action: key })
      assert.equal(mapped.status, 409)
      assert(mapped.data.warnings.some((line) => line.includes('结束')))
      assert.deepEqual((await monitor()).live, synced)
      const crossMatch = await display(key)
      assert.equal(crossMatch.status, 409)
      assert(crossMatch.data.warnings.some((line) => line.includes('只恢复已同步的内容')))
      assert.deepEqual((await monitor()).live, synced)
    }
    const prompt = w.getByRole('alertdialog')
    const next = await call('studio')
    assert.equal(await w.getByRole('button', { name: /显示原场|重播原场/ }).count(), 0)
    assert.equal(await w.getByRole('button', { name: '输出', exact: true }).count(), 1)
    next.studio.book.events[0].currentId = event.matches[0].id
    await save(next)
    // Native display must not run the mapped ending or need another confirmation on the original match.
    assert.equal((await display('show')).status, 200)
    await until(async () => (await monitor()).live.visible, '仅显示已同步的 BP')
    const shown = (await monitor()).live
    assert.equal(shown.revision, synced.revision)
    assert.equal(shown.template, 'bp')
    assert.deepEqual(shown.match, synced.match)
    assert.deepEqual(shown.bp, synced.bp)
    assert.equal(shown.bpPlayback.runId, synced.bpPlayback.runId + 1)
    // Taking the hidden draft again is a separate publication, even for the same match.
    await action('hide')
    assert(!(await monitor()).live.visible)
    await action('bp')
    const retaken = await monitor()
    assert(retaken.live.visible)
    assert.equal(retaken.live.template, 'bp')
    assert.equal(retaken.live.revision, synced.revision + 1)
    assert.equal(retaken.previous, synced.revision)
    await w.locator('.flight-actions').getByRole('button', { name: '急停：隐藏本软件画面、关掉本软件所有声音并中断 BP 和动作', exact: true }).click()
    await until(async () => !(await monitor()).live.visible, '恢复后底栏急停隐藏 BP')
    await click('编辑场次')
    const first = async () => (await call('studio')).studio.book.events[0].matches[0]
    await w.getByLabel('内部备注', { exact: true }).fill('刚保存的备注')
    await until(async () => (await first()).note === '刚保存的备注', '备注已保存')
    await click('关闭')
    await click('导入赛程')
    const input = w.locator('.ss-split textarea')
    const text = '2026-12-12 19:00 星火 vs 北辰 BO3'
    await input.fill(text)
    const changed = await call('studio')
    changed.studio.book.activeId = other.id
    await save(changed)
    await w.locator('.inline-message').filter({ hasText: '另一个窗口切换了赛事' }).waitFor()
    await w.getByRole('dialog', { name: '导入赛程' }).getByRole('button', { name: '撤销草稿' }).click()
    await until(async () => (await first()).note === event.matches[0].note, '仅撤销原赛事备注')
    await w.locator('.save-label[data-saving=false] .schedule-pending').waitFor()
    assert.equal(await input.inputValue(), text)
    assert.equal((await call('studio')).studio.book.activeId, other.id)
    await click('返回')
    await prompt.getByRole('button', { name: '放弃输入' }).click()
    await click('设置')
    await until(async () => (await w.getByLabel('赛事与赛季').inputValue()) === other.id, '放弃输入后载入另一赛事')
    assert(!(await monitor()).live.visible)
    await log('synced-output', {
      preserveEditor: true, nativeDisplay: true, corruptFormat: true,
      synced: synced.revision, shown: shown.revision, retaken: retaken.live.revision,
    })
  })
}

export async function verifyStaging(startScenario) {
  const root = await fixture()
  await seed(root)
  const file = path.join(root, 'data/state.json')
  const old = JSON.parse(await readFile(file, 'utf8'))
  old.previousLive = { ...old.live, revision: 4, template: 'matchup', card: 'opening' }
  delete old.previousLive.brand
  await writeFile(file, JSON.stringify(old))
  const a = await startScenario('staging', root)
  const { w, action, call, raw, monitor, log } = a
  const click = (name) => w.getByRole('button', { name, exact: true }).click()
  await a.run(async () => {
    const initial = await call('studio')
    assert.equal(initial.previous, undefined)
    assert.equal((await raw('action', { action: 'restore', payload: { expected: 4 } })).status, 422)
    assert.deepEqual((await monitor()).live, initial.live)
    const event = initial.studio.book.events[0]
    event.profile.actions.push({
      id: 'opening', label: '开场', steps: ['opening', 'show'].map((action) => ({ kind: 'local', action, delayMs: 0 })),
    })
    for (const item of event.matches.slice(0, 2)) {
      item.customMedia = structuredClone(event.profile.media)
      item.customMedia.playlists.pause[0].id = 'music-' + item.id
    }
    await call('studio', { revision: initial.revision, studio: initial.studio }, 'PUT')
    await action('opening', { hidden: true })
    const hidden = await monitor()
    assert.equal(hidden.live.card, 'opening')
    assert(!hidden.live.visible)
    await action('opening')
    assert((await monitor()).live.visible)
    await w.locator('.panic').click()
    await until(async () => !(await monitor()).live.visible, '急停隐藏开场')
    await click('编辑场次')
    await click('清 BP')
    await click('清除 BP')
    const first = (s) => s.studio.book.events[0].matches[0]
    await until(async () => !first(await call('studio')).bp, '保存清 BP')
    const edited = await call('studio')
    first(edited).teamB = { name: 'Charlie', id: 'temporary-charlie' }
    await call('studio', { revision: edited.revision, studio: edited.studio }, 'PUT')
    await w.locator('dialog[open] .panic').click()
    await w.locator('.ss-editor h2').filter({ hasText: 'Charlie' }).waitFor()
    await click('关闭')
    await click('撤销')
    await w.getByText(/无法撤销，请重核 BP/).waitFor()
    assert(!first(await call('studio')).bp)
    await click('编辑场次')
    const allowed = Promise.withResolvers()
    let held
    const pauseSave = (route) => {
      if (held || route.request().method() !== 'PUT') return route.continue()
      held = allowed.promise.then(() => route.continue())
      return held
    }
    await w.route('**/api/studio', pauseSave)
    try {
      await w.getByLabel('内部备注', { exact: true }).fill('准备期间的本机备注')
      await click('关闭')
      await w.locator('.cspl-media-strip[aria-label="暂停"]').getByRole('button', { name: '播放', exact: true }).click()
      await until(() => !!held, '混音等待草稿保存')
      const next = await call('studio')
      const other = next.studio.book.events[0]
      other.currentId = other.matches[1].id
      await call('studio', { revision: next.revision, studio: next.studio }, 'PUT')
    } finally {
      allowed.resolve()
      await held
      await w.unroute('**/api/studio', pauseSave)
    }
    await w.locator('.inline-message').filter({ hasText: '准备内容已改变' }).waitFor()
    assert.equal(first(await call('studio')).note, '准备期间的本机备注')
    assert(!(await monitor()).live.visible)
    assert(!a.errors.length)
    await log('staging', { hiddenSync: true, noStaleMixer: true, bpGuard: true, cardGuard: true })
  })
}
