import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { createStore } from '../server/director/store.mjs'
import { activeEvent, chooseCurrent } from '../src/season/model'
import { actionContext, immediateStop, matchProfile, migrate, scene, scenes, type Snapshot } from '../src/director/model'
import { captureSnapshot, miniSnapshot, monitorPreview, monitorScene } from '../src/director/window-data'
import { createReadyState } from './fixtures'

function fixture(currentIndex = 1): Snapshot {
  const state = createReadyState()
  const studio = migrate(state)
  const event = activeEvent(studio.book)
  event.currentId = event.matches[currentIndex].id
  const draft = scene(studio, state.draft, 'matchup')
  const live = { ...state.live, ...draft, revision: 8, visible: true }
  return { studio, draft, live, revision: 4, clock: state.holdingCountdown, epoch: 7,
    versions: [{ at: 1, match: event.matches[0] }] }
}

it('迷你台只取当前赛事和对阵，保留场次独立媒体、动作配置和版本保护', () => {
  const source = fixture()
  const event = activeEvent(source.studio.book)
  const current = event.matches[1]
  current.customMedia = structuredClone(matchProfile(source.studio).media)
  current.customMedia.fadeInMs++
  event.matches[0].note = '其他场次的历史记录'
  source.studio.book.events.push({ ...event, id: 'other' })
  const mini = miniSnapshot(source)
  expect(mini.studio.book.events).toHaveLength(1)
  expect(activeEvent(mini.studio.book).matches).toEqual([current])
  expect(mini.versions).toEqual([])
  expect(JSON.stringify(mini)).not.toContain(event.matches[0].note)
  expect(matchProfile(mini.studio)).toEqual(matchProfile(source.studio))
  expect(immediateStop(mini.studio, 'emergency')).toBe(true)
  expect(actionContext(mini.studio, 'emergency')).toBe(mini.studio)
  for (const action of ['pause', 'victory', 'mute', 'stop', 'resume']) {
    expect(immediateStop(mini.studio, action)).toBe(immediateStop(source.studio, action))
    expect(actionContext(mini.studio, action)).toEqual(actionContext(source.studio, action))
  }
  const newer = miniSnapshot({ ...source, revision: source.revision + 1 })
  expect(actionContext(newer.studio, 'game')).not.toEqual(actionContext(mini.studio, 'game'))
  expect(source.studio.book.events).toHaveLength(2)
  expect(source.versions).toHaveLength(1)
  event.currentId = ''
  expect(activeEvent(miniSnapshot(source).studio.book).matches).toEqual([])
})

it('删除本场后迷你台仍按主台预览监看，只有赛程清空才切到开场', () => {
  const source = fixture(0)
  const event = activeEvent(source.studio.book)
  event.matches = event.matches.filter(match => match.id !== event.currentId)
  event.currentId = ''
  const pending = miniSnapshot(source)
  expect(event.matches).toHaveLength(3)
  expect(activeEvent(pending.studio.book).matches).toEqual([])
  const previews = Object.keys(scenes)
  expect(previews.map(key => monitorScene(source, key))).toEqual(previews)
  expect(previews.map(key => monitorScene(pending, key))).toEqual(previews)

  const [next] = event.matches
  source.studio.book = chooseCurrent(source.studio.book, next.id)
  const selected = miniSnapshot(source)
  expect(activeEvent(selected.studio.book).matches).toEqual([next])
  expect(monitorScene(selected, 'matchup')).toBe('matchup')

  const empty = activeEvent(source.studio.book)
  empty.currentId = ''
  empty.matches = []
  expect(monitorScene(source, 'matchup')).toBe('opening')
  expect(monitorScene(miniSnapshot(source), 'matchup')).toBe('opening')
  expect(monitorScene(undefined, 'matchup')).toBe('matchup')
})

it('即使版本仍然匹配，迷你台的只读数据也不能覆盖完整赛程', async () => {
  const source = fixture()
  const { studio, revision, draft, live } = source
  const state = { ...createReadyState(), studio, studioRevision: revision, draft, live,
    previousLive: null, history: {}, schema: 1 }
  const dataDir = await mkdtemp(join(tmpdir(), 'senn-mini-'))
  try {
    await writeFile(join(dataDir, 'state.json'), JSON.stringify(state))
    const store = createStore({ get: () => state, dataDir, commit: patch => Object.assign(state, patch) })
    const partial = JSON.parse(JSON.stringify(miniSnapshot(source)))
    expect(() => store.change(revision, partial.studio)).toThrowError(expect.objectContaining({ code: 'EXPIRED' }))
    expect(state.studio).toBe(studio)
    const full = structuredClone(studio)
    activeEvent(full.book).name = '新赛事名称'
    store.change(revision, full)
    expect(state.studioRevision).toBe(revision + 1)
    expect(state.studio).toEqual(full)
  } finally {
    await rm(dataDir, { recursive: true })
  }
})

it('导出只传实际画面及计时、BP 播放信息，仍按完整赛程生成各类预览', () => {
  const source = fixture()
  const result = captureSnapshot(source, 'live')
  expect(result).toEqual({ data: source.live, clock: source.clock, bpPlayback: source.live.bpPlayback })
  for (const key of Object.keys(scenes)) {
    const draft = captureSnapshot(source, 'draft-' + key)
    expect(draft).toEqual({ ...result, data: scene(source.studio, source.draft, key) })
  }
})

it('仅同一草稿和场景复用监看投影，换场景、换草稿或更新版本立即重算', () => {
  const source = fixture()
  const state = { ...source, studioRevision: source.revision }
  const preview = monitorPreview()
  const first = preview(state, 'matchup')
  expect(preview({ ...state }, 'matchup')).toBe(first)
  expect(preview({ ...state, draft: structuredClone(state.draft) }, 'matchup')).not.toBe(first)
  const today = preview(state, 'today')
  expect(today.template).toBe('today')
  const studio = structuredClone(state.studio)
  activeEvent(studio.book).name = '其他赛事'
  expect(preview({ ...state, studio, studioRevision: 5 }, 'today').season).toContain('其他赛事')
  expect(preview(state, 'matchup')).toEqual(first)
})

it('S15 公告选择在 S16 主台与迷你台统一监看中场，空赛程仍监看开场', () => {
  const source = fixture()
  const { brand } = matchProfile(source.studio)
  brand.s16 = false
  expect(monitorScene(source, 'announcement')).toBe('announcement')
  brand.s16 = true
  expect(monitorScene(source, 'announcement')).toBe('break')
  expect(monitorScene(miniSnapshot(source), 'announcement')).toBe('break')
  activeEvent(source.studio.book).matches = []
  expect(monitorScene(source, 'announcement')).toBe('opening')
})

it('S16 预览、监看和草稿导出使用同一张中场底图，不改当前输出和替换图', () => {
  const s = fixture()
  const p = matchProfile(s.studio)
  p.brand.s16 = true
  p.brand.print = { poster: '仰望', breakArt: '/assets/replacement.png', mark: '/assets/mark.png' }
  const before = structuredClone(s)
  const preview = monitorPreview()
  for (const [key, name] of [['lookback', '回望'], ['upward', '仰望'], ['rally', '集结']]) {
    const draft = scene(s.studio, s.draft, key)
    expect(draft.template).toBe('holding')
    expect(draft.brand.print?.poster).toBe(name)
    expect(draft.brand.print?.mark).toBe('/assets/mark.png')
    expect(draft.brand.print?.breakArt).toBe(key === 'upward' ? '/assets/replacement.png' : undefined)
    expect(monitorScene(s, key)).toBe(key)
    expect(preview({ ...s, studioRevision: s.revision }, key)).toEqual(draft)
    expect(captureSnapshot(s, 'draft-' + key).data).toEqual(draft)
    expect(captureSnapshot(s, 'live').data).toEqual(before.live)
  }
  expect(scene(s.studio, s.draft, 'break')).toEqual(scene(s.studio, s.draft, 'upward'))
  expect(s).toStrictEqual(before)
  p.brand.s16 = false
  expect(monitorScene(s, 'rally')).toBe('break')
  expect(scene(s.studio, s.draft, 'rally')).toEqual(scene(s.studio, s.draft, 'break'))
})
