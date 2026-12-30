import { EventEmitter } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { IncomingMessage, ServerResponse } from 'node:http'
import { Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import express from 'express'
import { Server, type Socket as OutputSocket } from 'socket.io'
import { expect, it, onTestFinished } from 'vitest'
import { installDirector } from '../server/director/index.mjs'
import { migrate, profile, scene } from '../src/director/model'
import { activeEvent, emptyMatch, type SeasonMatch } from '../src/season/model'
import { MediaSession } from '../src/media/session'
import type { MediaCommand, MediaConfig } from '../src/media/model'
import { createReadyState } from './fixtures'

const date = '2026-12-28'
const [first, second, third] = createReadyState().draft.todayMatches.map(match => ({ ...match, date }))

async function makeDirector(matches: SeasonMatch[], s16 = false) {
  const base = createReadyState()
  const studio = migrate(base)
  if (s16) {
    profile(studio).brand.s16 = true
    profile(studio).brand.print = { poster: '集结', breakArt: '/assets/original.png' }
  }
  const event = activeEvent(studio.book)
  event.currentId = ''
  const live = { ...base.live, ...scene(studio, base.draft, 'today'), revision: 2, visible: true }
  event.matches = structuredClone(matches)
  const state = {
    ...base, studio, studioRevision: 7, history: {}, previousLive: null, live,
    draft: scene(studio, base.draft, 'matchup'),
  }
  const dataDir = await mkdtemp(join(tmpdir(), 'senn-schedule-'))
  onTestFinished(() => rm(dataDir, { recursive: true, force: true }))
  await writeFile(join(dataDir, 'state.json'), JSON.stringify(state))
  const app = express()
  let writes = 0
  const io = new class extends Server {
    player?: MediaSession
    emit(name: string, ...args: unknown[]) {
      if (this.player && name === 'air') {
        const air = args[0] as { config: MediaConfig; live: { visible: boolean; template: string } }
        this.player.configure(air.config)
        this.player.output(air.live.visible, air.live.template)
      }
      if (name === 'media:command') this.player?.dispatch(args[0] as MediaCommand)
      return super.emit(name, ...args)
    }
  }()
  const director = installDirector({
    app, io, port: 0, dataDir, get: () => state,
    commit(patch) {
      writes++
      Object.assign(state, patch)
    },
    exists: () => false, cancelBp() {}, startBp: () => false, clock() {},
  })
  onTestFinished(() => director.stop())

  // Exercise the installed Express routes without listening on a port.
  function request<T>(url: string, body?: object, method = body ? 'POST' : 'GET') {
    const req = Object.assign(new IncomingMessage(new Socket()), { url, method, body })
    const res = new ServerResponse(req)
    return new Promise<{ status: number; data: T }>(resolve => {
      app(req, Object.assign(res, { json: (data: T) => resolve({ status: res.statusCode, data }) }))
    })
  }
  return { state, request, io, writes: () => writes }
}

async function trySchedule(matches: SeasonMatch[]) {
  const { state, request, writes } = await makeDirector(matches)
  const { live } = state
  const monitor = () => request<{ signal: number; errors: string[] }>('/api/monitor?scene=today')
  const cut = (approved?: string[]) => request<{ error: string; approved?: string[] }>('/api/action', {
    action: 'today',
    payload: { revision: state.studioRevision, liveRevision: live.revision, liveVisible: true, approved },
  })
  const before = structuredClone(state)
  const { signal } = (await monitor()).data
  const { status, data } = await cut()
  const after = (await monitor()).data
  // Neither a rejection nor a pending material confirmation can replace the current program.
  expect(signal).toBeTypeOf('number')
  expect(after.signal).toBe(signal)
  expect(writes()).toBe(0)
  expect(state).toStrictEqual(before)
  if (status === 422) {
    expect(after.errors.length).toBeGreaterThan(0)
    for (const issue of after.errors) expect(data.error).toContain(issue)
  }
  return { status, data, state, cut, monitor, signal }
}

it('全部取消时拒绝今日赛程，说明无可播场次，不要求补占位行', async () => {
  const { status, data } = await trySchedule([first, second].map(match => ({ ...match, disposition: 'cancelled' })))
  expect(status).toBe(422)
  expect(data.error).not.toMatch(/第\s*1\s*场|队名|比赛时间|HH:MM/)
  expect(data.error).toMatch(/取消|可播|(?:无|没有).*场次/)
})

it('正常场次确实缺队名和时间时拒绝今日赛程，保留三项校验', async () => {
  const { status, data } = await trySchedule([emptyMatch('normal', date, 'BO3', 'TEST')])
  expect(status).toBe(422)
  expect(data.error).toMatch(/左方?战?队名/)
  expect(data.error).toMatch(/右方?战?队名/)
  expect(data.error).toContain('比赛时间')
})

it('取消、延期和正常场次混排时，确认素材后只播正常场次', async () => {
  const { status, data, state, cut, monitor, signal } = await trySchedule([
    { ...first, disposition: 'cancelled' },
    { ...second, disposition: 'deferred' },
    third,
  ])
  expect(status).toBe(409)
  expect(data.approved).toBeDefined()
  expect((await cut(data.approved)).status).toBe(200)
  expect((await monitor()).data.signal).toBeGreaterThan(signal)
  expect(state.live).toMatchObject({ visible: true, template: 'today', revision: 3, todayMatchCount: 1 })
  expect(state.live.todayMatches[0].id).toBe(third.id)
})

it('S16 中场选择只作用于此次输出，确认不能换图复用，隐藏同步与恢复保持原图', async () => {
  const { state, request, writes } = await makeDirector([first, second], true)
  const before = structuredClone(state)
  const cut = (posterPreview?: string, approved?: string[], hidden = false, action = 'break') =>
    request<{ approved?: string[] }>('/api/action', { action, payload: {
      posterPreview, approved, hidden, revision: state.studioRevision, liveRevision: state.live.revision,
    } })
  const monitor = (key: string) => request<{ signal: number; warnings: string[] }>('/api/monitor?scene=' + key)
  const initial = (await monitor('rally')).data
  expect(initial.warnings.join()).toContain('挂机底图')
  expect((await monitor('upward')).data.warnings.join()).not.toContain('挂机底图')
  const pending = await cut('upward')
  expect(pending.status).toBe(409)
  expect(pending.data.approved).toBeDefined()
  expect((await cut('lookback', pending.data.approved)).status).toBe(409)
  expect((await cut('unknown')).status).toBe(400)
  expect((await cut('rally', undefined, false, 'opening')).status).toBe(400)
  expect((await monitor('lookback')).data.signal).toBe(initial.signal)
  expect(writes()).toBe(0)
  expect(state).toStrictEqual(before)

  expect((await cut('upward', pending.data.approved)).status).toBe(200)
  expect(state.live.brand.print).toEqual({ poster: '仰望' })
  expect(state.live.visible).toBe(true)
  const hidden = await cut('lookback', undefined, true)
  expect(hidden.status).toBe(409)
  expect((await cut('lookback', hidden.data.approved, true)).status).toBe(200)
  expect(state.live.brand.print).toEqual({ poster: '回望' })
  expect(state.live.visible).toBe(false)
  expect((await request('/api/action', { action: 'show', payload: { synced: true } })).status).toBe(200)
  expect(state.live.visible).toBe(true)
  expect(state.live.brand.print).toEqual({ poster: '回望' })
  const original = await cut()
  expect(original.status).toBe(409)
  expect((await cut(undefined, original.data.approved)).status).toBe(200)
  expect(state.live.brand.print).toEqual({ poster: '集结', breakArt: '/assets/original.png' })
  expect(state.studio).toStrictEqual(before.studio)
})

it('中场监看按主输出的视频编号匹配已播素材，不取未输出的草稿或生成回执', async () => {
  const { state, request, io, writes } = await makeDirector([first, second], true)
  const media = profile(state.studio).media
  const item = { id: 'red', name: 'red.webm', url: '/assets/videos/red.webm', mimeType: 'video/webm' as const, sizeBytes: 64, visible: true, muted: true }
  media.videos = [item]
  const cut = (approved?: string[]) => request<{ approved?: string[] }>('/api/action', {
    action: 'break', payload: { revision: state.studioRevision, liveRevision: state.live.revision, approved },
  })
  const pending = await cut()
  expect(pending.status).toBe(409)
  expect((await cut(pending.data.approved)).status).toBe(200)
  const saved = writes()
  media.videos = [{ ...item, url: '/assets/videos/draft.webm' }]
  const monitor = async () => (await request<{ signal: number; videoUrl?: string }>('/api/monitor?scene=today')).data
  const { signal } = await monitor()
  // Supply only media status to the in-memory server, never an output acknowledgement.
  const output = Object.assign(new EventEmitter(), { id: 'primary' })
  for (const connect of io.sockets.listeners('connection')) connect(output as unknown as OutputSocket)
  const report = (id: string, state: string) =>
    output.emit('media:status', { inBreak: true, channels: { video: { id, state, position: 1 } } })
  report('unknown', 'playing')
  expect((await monitor()).videoUrl).toBeUndefined()
  report('red', 'playing')
  expect(await monitor()).toMatchObject({ signal, connected: 1, receipt: null, videoUrl: item.url })
  report('red', 'paused')
  expect((await monitor()).videoUrl).toBeUndefined()
  output.emit('disconnect')
  expect(await monitor()).toMatchObject({ signal, connected: 0, receipt: null, videoUrl: undefined })
  expect(writes()).toBe(saved)
})

it('直播台输出与隐藏不执行旧编排，选中的视频和确认凭据绑定，其他视频仍保留在素材库', async () => {
  const { state, request } = await makeDirector([first, second], true)
  const p = profile(state.studio)
  p.actions = ['break', 'hide'].map(id => ({ id, label: id, steps: [{ kind: 'local', action: 'today', delayMs: 0 }] }))
  p.media.videos = ['A', 'B'].map(id => ({
    id, name: id, url: '/assets/videos/' + id + '.webm', mimeType: 'video/webm', sizeBytes: 100,
  }))
  const cut = (id: string, approved?: string[]) => request<{ approved?: string[]; error?: string }>('/api/action', {
    action: 'break', payload: {
      previewOnly: true, posterPreview: 'upward', videoId: id, videoUrl: '/assets/videos/' + id + '.webm',
      approved, revision: state.studioRevision, liveRevision: state.live.revision, liveVisible: true,
    },
  })
  const before = structuredClone(state.live)
  const a = await cut('A')
  expect(a.status).toBe(409)
  expect(a.data.approved).toBeDefined()
  expect((await cut('B', a.data.approved)).status).toBe(409)
  expect((await cut('missing')).status).not.toBe(200)
  expect(state.live).toEqual(before)
  for (const id of ['B', 'A']) {
    const pending = await cut(id)
    const result = pending.status === 409 ? await cut(id, pending.data.approved) : pending
    expect(result.status, result.data.error).toBe(200)
    expect(state.live).toMatchObject({ template: 'holding', visible: true, holding: { videos: [{ id }] } })
    expect(p.media.videos).toHaveLength(2)
  }
  const revision = state.live.revision
  const hidden = await request('/api/action', { action: 'hide', payload: { previewOnly: true } })
  expect(hidden.status).toBe(200)
  expect(state.live).toMatchObject({ visible: false, revision, template: 'holding' })
})

it('服务端拒绝同日第五场且不写库，跨日可保存，历史超额只读入原记录', async () => {
  const four = [first, second, third, { ...third, id: 'four' }]
  const { state, request, writes } = await makeDirector(four, true)
  const studio = structuredClone(state.studio)
  const event = activeEvent(studio.book)
  event.matches.push({ ...third, id: 'five' })
  const save = () => request<{ error?: string }>('/api/studio', { revision: state.studioRevision, studio }, 'PUT')
  expect((await save()).data.error).toContain('每天最多4场')
  expect(writes()).toBe(0)
  expect(activeEvent(state.studio.book).matches).toHaveLength(4)
  event.matches[4].date = '2026-12-29'
  expect((await save()).status).toBe(200)
  expect(activeEvent(state.studio.book).matches).toHaveLength(5)
})

it('确认同画面输出时只为受阻视频重发信号，正常视频不重播，不写新版本', async () => {
  const { state, request, io, writes } = await makeDirector([first, second], true)
  profile(state.studio).media.videos = [{
    id: 'red', name: 'red', url: '/assets/videos/red.webm', mimeType: 'video/webm', sizeBytes: 64,
  }]
  const take = (approved?: string[]) => request<{ approved?: string[] }>('/api/action', {
    action: 'break', payload: { previewOnly: true, revision: state.studioRevision, liveRevision: state.live.revision, approved },
  })
  const monitor = async () => (await request<{ signal: number }>('/api/monitor')).data
  const firstTake = await take()
  expect(firstTake.status).toBe(409)
  expect((await take(firstTake.data.approved)).status).toBe(200)
  const before = structuredClone(state)
  const committed = writes()
  const { signal } = await monitor()
  const output = Object.assign(new EventEmitter(), { id: 'primary' })
  for (const connect of io.sockets.listeners('connection')) connect(output as unknown as OutputSocket)
  output.emit('media:status', { channels: { video: { id: 'red', state: 'paused' } }, playbackError: '播放失败' })
  const retry = await take()
  expect(retry.status).toBe(409)
  expect((await monitor()).signal).toBe(signal)
  expect((await take(retry.data.approved)).status).toBe(200)
  expect((await monitor()).signal).toBe(signal + 1)
  output.emit('media:status', { channels: { video: { id: 'red', state: 'playing' } } })
  const normal = await take()
  expect(normal.status).toBe(409)
  expect((await take(normal.data.approved)).status).toBe(200)
  expect((await monitor()).signal).toBe(signal + 1)
  expect(writes()).toBe(committed)
  expect(state).toStrictEqual(before)
  output.emit('disconnect')
})

it('旧动作只配静音时主台也拒绝过期画面，独立提示音仍按声音上下文核对', async () => {
  const { state, request } = await makeDirector([], true)
  const updated = structuredClone(state.studio)
  profile(updated).actions = [{ id: 'ending', label: '结束', steps: [{ kind: 'local', action: 'mute', delayMs: 0 }] }]
  const save = (studio: typeof updated) => request('/api/studio', { revision: state.studioRevision, studio }, 'PUT')
  expect((await save(updated)).status).toBe(200)
  const payload = { revision: state.studioRevision, liveRevision: state.live.revision, liveVisible: true, epoch: 0 }
  const next = structuredClone(state.studio)
  profile(next).brand.ending = 'NEW END'
  expect((await save(next)).status).toBe(200)
  const before = structuredClone(state.live)
  for (const revision of [payload.revision, undefined]) {
    const result = await request('/api/action', { action: 'ending', payload: { ...payload, revision, previewOnly: true } })
    expect(result.status).toBe(409)
  }
  expect(state.live).toEqual(before)
  expect((await request('/api/action', { action: 'mute', payload: { ...payload, direct: false } })).status).toBe(200)
})

it('旧库超额日不允许不可撤销的删场，其他日期仍可删场和撤销', async () => {
  const five = [first, second, third, { ...third, id: 'four' }, { ...third, id: 'five' }]
  const { state, request, writes } = await makeDirector([...five, { ...first, date: '2026-12-29', id: 'other' }])
  const original = structuredClone(state.studio)
  const save = (studio: typeof original) => request('/api/studio', { revision: state.studioRevision, studio }, 'PUT')
  const bad = structuredClone(original)
  activeEvent(bad.book).matches.splice(4, 1)
  expect((await save(bad)).status).toBe(422)
  expect(writes()).toBe(0)
  expect(state.studio).toEqual(original)
  const normal = structuredClone(original)
  activeEvent(normal.book).matches.pop()
  expect((await save(normal)).status).toBe(200)
  expect((await save(original)).status).toBe(200)
  expect(state.studio).toEqual(original)
})

it.each(['sequence', 'loop'] as const)('主台换片保留中场音乐实例、起播选择及视频列表模式 %s', async mode => {
  const { state, request, io } = await makeDirector([], true)
  const media = profile(state.studio).media
  media.videos = ['X', 'Y', 'Z'].map(id => ({
    id, name: id, url: '/assets/videos/' + id + '.webm', mimeType: 'video/webm', sizeBytes: 100,
  }))
  media.playlists.holding = ['A', 'B'].map(id => ({ id, name: id, url: '/assets/' + id + '.wav' }))
  media.holdingSource = 'music'
  media.channels.holding.mode = 'sequence'
  media.channels.video.mode = mode
  const player = io.player = new MediaSession(media)
  const active = (kind: string) => player.runs().find(run => run.kind === kind)
  const take = async (id: string) => {
    const payload = { previewOnly: true, revision: state.studioRevision, liveRevision: state.live.revision,
      videoId: id, videoUrl: '/assets/videos/' + id + '.webm' }
    const send = (approved?: string[]) => request<{ approved?: string[] }>('/api/action', { action: 'break', payload: { ...payload, approved } })
    const result = await send()
    expect((result.data.approved ? await send(result.data.approved) : result).status).toBe(200)
  }
  await take('X')
  expect(active('video')?.item.id).toBe('X')
  expect((await request('/api/mixer', { action: 'play:holding', value: 'B', epoch: 0, revision: state.studioRevision })).status).toBe(200)
  const music = active('holding')
  expect(music?.item.id).toBe('B')
  await take('Y')
  expect(active('holding')).toBe(music)
  expect(active('video')?.item.id).toBe('Y')
  player.finish(active('video')!)
  expect(active('video')?.item.id).toBe('Z')
  player.finish(active('video')!)
  expect(active('video')?.item.id).toBe(mode === 'loop' ? 'X' : undefined)
  const output = Object.assign(new EventEmitter(), { id: 'primary' })
  for (const connect of io.sockets.listeners('connection')) connect(output as unknown as OutputSocket)
  output.emit('media:status', { inBreak: true, channels: mode === 'loop' ? { video: { id: 'X', state: 'playing' } } : {} })
  const revision = state.live.revision
  await take('Y')
  expect(state.live.revision).toBe(revision)
  expect(active('video')?.item.id).toBe(mode === 'loop' ? 'X' : 'Y')
  output.emit('disconnect')
  expect(active('holding')).toBe(music)
  expect((await request('/api/action', { action: 'emergency' })).status).toBe(200)
  expect(player.runs()).toHaveLength(0)
  expect(player.status().cold).toBe(true)
})

it.each(['video', 'silent', 'music'] as const)('从 %s 切到中场音乐后换片沿用实播的 B，静音和停止不被撤销', async source => {
  const { state, request, io } = await makeDirector([first, second], true)
  activeEvent(state.studio.book).currentId = first.id
  const media = profile(state.studio).media
  media.videos = ['X', 'Y', 'Z'].map(id => ({
    id, name: id, url: '/assets/videos/' + id + '.webm', mimeType: 'video/webm', sizeBytes: 100,
  }))
  media.playlists.holding = ['A', 'B'].map(id => ({ id, name: id, url: '/assets/' + id + '.wav' }))
  media.holdingSource = source
  media.channels.holding.mode = 'sequence'
  media.channels.holding.volume = 58
  const player = io.player = new MediaSession(media)
  const music = () => player.mix(true).find(track => track.run.kind === 'holding')
  const take = async (id: string) => {
    const payload = { previewOnly: true, revision: state.studioRevision, liveRevision: state.live.revision,
      liveVisible: state.live.visible, epoch: 0, videoId: id, videoUrl: '/assets/videos/' + id + '.webm' }
    const send = (approved?: string[]) => request<{ approved?: string[] }>('/api/action', { action: 'break', payload: { ...payload, approved } })
    const result = await send()
    expect((result.data.approved ? await send(result.data.approved) : result).status).toBe(200)
    expect(player.runs().find(run => run.kind === 'video')?.item.id).toBe(id)
  }
  const mix = async (action: string, value?: string) => {
    expect((await request('/api/mixer', { action, value, epoch: 0, revision: state.studioRevision })).status).toBe(200)
  }
  const configure = async (field: string, update: (config: MediaConfig) => void) => {
    const studio = structuredClone(state.studio)
    update(profile(studio).media)
    expect((await request('/api/studio', { revision: state.studioRevision, studio }, 'PUT')).status).toBe(200)
    await mix('configure', field)
  }
  await take('X')
  if (source !== 'music') await configure('holdingSource', m => { m.holdingSource = 'music' })
  await mix('play:holding', 'B')
  const b = music()?.run
  expect(b?.item.id).toBe('B')
  await take('Y')
  expect(music()?.run).toBe(b)
  expect(music()).toMatchObject({ playing: true, gain: 0.58 })
  await configure('holding.muted', m => { m.channels.holding.muted = true })
  await take('Z')
  expect(music()?.run).toBe(b)
  expect(music()).toMatchObject({ playing: true, gain: 0 })
  await mix('stop:holding')
  await take('X')
  expect(music()).toBeUndefined()
})

it('快速删除按赛事和在播场次 ID 保护，普通场次立即释放名额并可撤销', async () => {
  const { state, request, writes } = await makeDirector([first, second, third, { ...third, id: 'four' }], true)
  const original = structuredClone(state.studio)
  const live = state.live
  live.match = structuredClone(first)
  live.template = 'matchup'
  const remove = (id: string) => {
    const next = structuredClone(original)
    const event = activeEvent(next.book)
    event.matches = event.matches.filter(item => item.id !== id)
    return next
  }
  const save = (studio: typeof original) => request<{ error?: string }>('/api/studio', { revision: state.studioRevision, studio }, 'PUT')
  const blocked = await save(remove(first.id))
  expect(blocked.status).toBe(422)
  expect(blocked.data.error).toContain('在播')
  expect(writes()).toBe(0)
  expect((await save(remove(second.id))).status).toBe(200)
  expect(activeEvent(state.studio.book).matches).toHaveLength(3)
  expect((await save(original)).status).toBe(200)
  expect(state.studio).toEqual(original)
  expect(state.live).toBe(live)
  live.visible = false
  expect((await save(remove(first.id))).status).toBe(200)
})
