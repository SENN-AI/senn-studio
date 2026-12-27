import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { IncomingMessage, ServerResponse } from 'node:http'
import { Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import express from 'express'
import { Server } from 'socket.io'
import { expect, it, onTestFinished } from 'vitest'
import { installDirector } from '../server/director/index.mjs'
import { migrate, scene } from '../src/director/model'
import { activeEvent, emptyMatch, type SeasonMatch } from '../src/season/model'
import { createReadyState } from './fixtures'

const date = '2026-12-28'
const [first, second, third] = createReadyState().draft.todayMatches.map(match => ({ ...match, date }))

async function trySchedule(matches: SeasonMatch[]) {
  const base = createReadyState()
  const studio = migrate(base)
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
  const director = installDirector({
    app, io: new Server(), port: 0, dataDir, get: () => state,
    commit(patch) {
      writes++
      Object.assign(state, patch)
    },
    exists: () => false, cancelBp() {}, startBp: () => false, clock() {},
  })
  onTestFinished(() => director.stop())

  // Exercise the installed Express routes without listening on a port.
  function request<T>(url: string, body?: object) {
    const req = Object.assign(new IncomingMessage(new Socket()), { url, method: body ? 'POST' : 'GET', body })
    const res = new ServerResponse(req)
    return new Promise<{ status: number; data: T }>(resolve => {
      app(req, Object.assign(res, { json: (data: T) => resolve({ status: res.statusCode, data }) }))
    })
  }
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
  expect(writes).toBe(0)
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
