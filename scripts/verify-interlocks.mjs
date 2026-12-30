import { mkdir, rmdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import assert from 'node:assert/strict'
import { setTimeout as sleep } from 'node:timers/promises'
import { io } from 'socket.io-client'
import { once } from 'node:events'
import { until } from './desktop-harness.mjs'

export async function cueDuringSave({ w, call, monitor, action, log }) {
  const button = (name) => w.getByRole('button', { name, exact: true })
  await button('编辑场次').click()
  let release
  const saveAllowed = new Promise((resolve) => { release = resolve })
  let held
  const holdSave = async (route) => {
    if (!held && route.request().method() === 'PUT') {
      held = saveAllowed.then(() => route.continue())
      return held
    }
    await route.continue()
  }
  const before = (await monitor()).live
  await w.route('**/api/studio', holdSave)
  try {
    await w.getByLabel('内部备注', { exact: true }).fill('本次暂停')
    const schedule = w.getByRole('dialog', { name: '编辑场次', exact: true })
    await schedule.getByRole('button', { name: '关闭', exact: true }).click()
    await schedule.waitFor({ state: 'hidden' })
    await w.locator('.cspl-media-strip[aria-label="暂停"]').getByRole('button', { name: '播放' }).click()
    await until(() => !!held, '暂停曲等待保存')
    const { revision, studio } = await call('studio')
    studio.book.events[0].matches[1].note = '另一场的备注'
    await call('studio', { revision, studio }, 'PUT')
  } finally {
    release()
    await held
    await w.unroute('**/api/studio', holdSave)
  }
  await until(async () => (await monitor()).media?.channels.pause?.state === 'playing', '合并无关修改后播放暂停曲')
  const saved = await call('studio')
  assert.deepEqual(saved.studio.book.events[0].matches.slice(0, 2).map((m) => m.note), ['本次暂停', '另一场的备注'])
  assert.deepEqual((await monitor()).live, before)
  await action('resume')
  await until(async () => !(await monitor()).media?.channels.pause, '结束暂停曲')
  await log('merged-cue', { savedBoth: true, playingOnOutput: true, liveUnchanged: true })
}

async function confirmSequence({ call, raw, monitor, action, log }) {
  const first = await call('studio')
  const event = first.studio.book.events[0]
  const steps = ['matchup', 'next', 'hide', 'show'].map((action) => ({ kind: 'local', action, delayMs: 0 }))
  const id = 'custom:confirm'
  event.profile.actions.push({ id, label: '换场后恢复', steps })
  let saved = await call('studio', { revision: first.revision, studio: first.studio }, 'PUT')
  for (const alreadyVisible of [false, true]) {
    const before = await monitor()
    assert.equal(before.live.visible, alreadyVisible)
    const prompt = await raw('action', { action: id })
    assert.equal(prompt.status, 409)
    assert(prompt.data.warnings.some((line) => line.includes('即将播出')))
    assert.deepEqual((await monitor()).live, before.live)
    await call('action', { action: id, payload: {
      approved: prompt.data.approved, liveRevision: prompt.data.liveRevision, revision: saved.revision, epoch: before.epoch,
    } })
    const after = await monitor()
    assert.equal(after.live.match.id, event.matches[0].id)
    assert(after.live.visible)
    assert.equal(after.live.revision, before.live.revision + (alreadyVisible ? 0 : 1))
    const prepared = await call('studio')
    assert.equal(prepared.studio.book.events[0].currentId, event.matches[1].id)
    saved = await call('studio', { revision: prepared.revision, studio: first.studio }, 'PUT')
  }
  await action('emergency')
  await log('macro-confirmation', { firstPublish: true, unchangedRevision: true, display: true })
}

// A confirmed display must use the revision produced by the preceding steps, including media-only edits.
export async function publicationSequence({ call, raw, action, monitor, log }) {
  const { studio } = await call('studio')
  const [first, second] = studio.book.events[0].matches
  const id = 'custom:publication'
  const save = async (value) =>
    call('studio', { studio: value, revision: (await call('studio')).revision }, 'PUT')
  const results = []
  const staleRejected = []
  for (const entry of [id, 'custom']) {
    const invoke = ({ epoch, revision, live }, approved) => raw('action', {
      action: entry,
      payload: { id: entry === 'custom' ? id : undefined, epoch, revision, liveRevision: live.revision, approved },
    })
    for (const [scene, edit, hidden, repeat] of [
      ['matchup'], ['bp'], ['break'], ['bp', 'pause'], ['bp', 'bp', true],
      ['bp', 'bp'], ['break', 'videoGroup'], ['break', 'video'], ['bp', 'bp', false, true],
    ]) {
      const next = structuredClone(studio)
      const { actions, media } = next.book.events[0].profile
      const steps = [...(repeat ? [scene] : []), scene, 'next', 'hide', 'show']
        .map(action => ({ kind: 'local', action, delayMs: 0 }))
      actions.push({ id, label: '切场后显示原版', steps })
      await save(next)
      await action(scene)
      if (hidden) await action('hide')
      if (edit === 'videoGroup') media.videoGroup = '第二组'
      else if (edit) media.channels[edit].volume = 37
      if (edit) await save(next)
      const before = await monitor()
      const prompt = await invoke(before)
      assert.equal(prompt.status, 409)
      assert(prompt.data.warnings.some(line => line.includes('即将播出')))
      assert.equal((await monitor()).live.revision, before.live.revision)
      const confirmed = await invoke(before, prompt.data.approved)
      const after = await monitor()
      const label = [entry, scene, edit, hidden && 'hidden', repeat && 'repeat'].filter(Boolean).join('/')
      results.push({ label, status: confirmed.status, error: confirmed.data.error })
      if (confirmed.status !== 200) continue
      assert.equal(after.live.visible, true, label)
      assert.equal(after.live.match.id, first.id, label)
      assert.equal(after.live.revision, before.live.revision + Number(!!edit && edit !== 'pause'), label)
      assert.equal((await call('studio')).studio.book.events[0].currentId, second.id, label)
      if (scene === 'bp') {
        assert.equal(after.live.bpPlayback.runId, before.live.bpPlayback.runId + Number(edit === 'bp'), label)
        assert.equal(after.live.bpPlayback.audioSuppressed, true, label)
      }
    }
    for (const interrupt of ['emergency', 'next']) {
      const next = structuredClone(studio)
      const steps = ['bp', 'next', 'hide', 'show'].map(action => ({ kind: 'local', action, delayMs: 0 }))
      next.book.events[0].profile.actions.push({ id, label: '切场后显示原版', steps })
      await save(next)
      await action('bp')
      const current = await monitor()
      const prompt = await invoke(current)
      assert.equal(prompt.status, 409)
      assert(prompt.data.approved)
      await action(interrupt)
      const before = await call('studio')
      assert.equal((await invoke(current, prompt.data.approved)).status, 409)
      const after = await call('studio')
      assert.equal(after.revision, before.revision)
      assert.equal(after.live.revision, before.live.revision)
      assert.equal(after.live.visible, before.live.visible)
      staleRejected.push({ entry, interrupt })
    }
  }
  await action('emergency')
  await save(studio)
  await log('publication-sequence', { results, staleRejected })
  assert.deepEqual(results.filter(result => result.status !== 200), [])
}

export async function interlocks(a, library, page) {
  await confirmSequence(a)
  await publicationSequence(a)
  const { action, monitor, ack, call, raw, origin, w, log } = a
  const first = await call('studio')
  const event = first.studio.book.events[0]
  const step = (action, delayMs) => ({ kind: 'local', action, delayMs })
  event.profile.actions = [
    { id: 'custom:go', label: '连播切换', steps: [step('game', 0), step('next', 1), step('matchup', 0)] },
    { id: 'custom:wait', label: '延迟播放', steps: [step('pause', 800)] },
    { id: 'custom:display', label: '显示同步版', steps: [step('show', 0)] },
    { id: 'custom:cancel', label: '中断切换', steps: [step('opening', 1200)] },
  ]
  await call('studio', { revision: first.revision, studio: first.studio }, 'PUT')
  const client = io(origin, { auth: { role: 'output' }, transports: ['websocket'], autoConnect: false })
  const connected = once(client, 'air', { signal: AbortSignal.timeout(4000) })
  client.connect()
  try {
    const [air] = await connected
    assert(!JSON.stringify(air).includes('private note'))
    assert(!JSON.stringify(air).includes('custom:go'))
    assert.equal(air.live.visible, false)
    client.emit('acknowledged', { signal: air.signal, fps: 2222 })
    await until(async () => (await monitor()).connected === 2, '双输出')
    assert.notEqual((await monitor()).receipt.fps, 2222)
  } finally {
    client.close()
  }
  await action('custom:go')
  const go = await ack('macro game next matchup')
  assert.equal(go.live.match.id, event.matches[1].id)
  assert(go.live.visible)
  await action('opening')
  await action('emergency')
  const m = await monitor()
  await action('show')
  const oldRestore = await raw('action', {
    action: 'restore',
    payload: { expected: m.previous, liveVisible: false, liveRevision: m.live.revision, epoch: m.epoch },
  })
  assert.equal(oldRestore.status, 409)
  assert.equal((await monitor()).live.template, m.live.template)
  await action('emergency')
  await action('restore', { expected: m.previous })
  assert(!(await monitor()).live.visible)
  assert((await monitor()).live.revision > m.live.revision)
  const hidden = (await monitor()).live
  for (const key of ['show', 'replay', 'matchup']) {
    const staleRequest = await raw('action', { action: key, payload: { liveRevision: m.live.revision } })
    assert.equal(staleRequest.status, 409)
    assert.deepEqual((await monitor()).live, hidden)
  }
  const current = await call('studio')
  const changed = structuredClone(current.studio)
  changed.book.events[0].currentId = event.matches[0].id
  const switched = await call('studio', { revision: current.revision, studio: changed }, 'PUT')
  for (const key of ['show', 'custom:display']) {
    const prompt = await raw('action', { action: key })
    assert.equal(prompt.status, 409)
    assert(prompt.data.warnings.some((line) => line.includes(go.live.match.teamA.name)))
    assert(!(await monitor()).live.visible)
  }
  await call('studio', { revision: switched.revision, studio: current.studio }, 'PUT')
  await action('break', { hidden: true })
  await action('show')
  await until(async () => (await monitor()).media?.inBreak, '显示已同步中场')
  const stale = await monitor()
  const pending = raw('action', { action: 'custom:wait' })
  await until(async () => (await monitor()).obs.busy === 'custom:wait', '提交带延时的动作')
  await action('emergency')
  assert.equal((await pending).status, 422)
  assert.equal(
    (await raw('mixer', { epoch: stale.epoch, revision: stale.revision, action: 'play:pause' })).status,
    409,
  )
  assert.equal((await raw('mixer', { action: 'play:pause' })).status, 409)
  const aborted = await w.evaluate(async () => {
    const abort = new AbortController()
    const task = fetch('/api/action', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'custom:cancel' }),
      signal: abort.signal,
    }).catch((error) => error.name)
    for (let i = 0; i < 30; i++) {
      if ((await (await fetch('/api/monitor')).json()).obs.busy === 'custom:cancel') break
      await new Promise((resolve) => setTimeout(resolve, 15))
    }
    abort.abort()
    return task
  })
  assert.equal(aborted, 'AbortError')
  await until(async () => !(await monitor()).obs.busy, '断开后取消动作', 1000)
  await sleep(1300)
  const stopped = await monitor()
  assert(!stopped.live.visible && stopped.media.cold && !Object.keys(stopped.media.channels).length)
  await action('pause')
  await until(async () => (await monitor()).media?.channels.pause?.state === 'playing', '播放暂停音乐')
  await action('opening')
  assert((await monitor()).media.channels.pause)
  await page.context().setOffline(true)
  try {
    await until(async () => !(await monitor()).connected, '输出掉线', 11000)
    await page.locator('#root:empty').waitFor({ state: 'attached', timeout: 9000 })
    assert.equal((await monitor()).receipt, null)
    assert.equal((await monitor()).media, null)
  } finally {
    await page.context().setOffline(false)
  }
  await until(async () => (await monitor()).media?.cold, '输出重连静音', 18000)
  await action('emergency')
  const obstacle = path.join(library, 'data/state.json.tmp')
  await call('clock', { action: 'start', seconds: 1 })
  await mkdir(obstacle)
  try {
    await until(async () => (await monitor()).storageError, '计时归零写入故障')
    const status = await monitor()
    assert(!status.live.visible && status.media.cold)
    const draft = await call('studio')
    draft.studio.book.events[0].name = '写入验证'
    assert.equal((await raw('studio', { revision: draft.revision, studio: draft.studio }, 'PUT')).status, 507)
  } finally {
    await rmdir(obstacle)
  }
  const draft = await call('studio')
  draft.studio.book.events[0].name = '恢复后保存'
  draft.studio.book.events[0].currentId = event.matches[0].id
  await call('studio', { revision: draft.revision, studio: draft.studio }, 'PUT')
  assert.equal((await monitor()).storageError, '')
  const data = JSON.parse(await readFile(path.join(library, 'data/state.json'), 'utf8'))
  assert.equal(data.studio.book.events[0].name, '恢复后保存')
  await action('matchup')
  await action('bp')
  await until(async () => (await monitor()).media?.channels.bp?.state === 'playing', 'BP 音轨启动')
  await mkdir(obstacle)
  try {
    await until(async () => (await monitor()).storageError, 'BP 定时器写入失败', 10000)
    await until(async () => {
      const info = await monitor()
      return !info.live.visible && info.media?.cold && !Object.keys(info.media.channels).length
    }, 'BP 写盘失败后清屏停音')
  } finally {
    await rmdir(obstacle)
  }
  const later = await call('studio')
  later.studio.book.events[0].name = '重新开播'
  await call('studio', { revision: later.revision, studio: later.studio }, 'PUT')
  await log('interlocks', {
    bpStorage: true,
    delayed: true,
    emergency: true,
    restore: true,
    disconnected: true,
    storage: true,
  })
}

export async function damagedSecret(root) {
  const profile = root + '.profile'
  await mkdir(profile, { recursive: true })
  await writeFile(
    path.join(profile, 'machine.json'),
    JSON.stringify({ obsKey: 'invalid', external: true, externalKey: 'unreadable' }),
  )
}
