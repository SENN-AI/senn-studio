import { expect, it } from 'vitest'
import { createReadyState } from './fixtures'
import { migrate } from '../src/director/model'
import { restoreSession, saveSession, type WindowSession } from '../src/director/window-session'
import { combineStudio, shareSnapshot } from '../src/shared/reconcile.mjs'

function schedule() {
  const studio = migrate(createReadyState())
  const event = studio.book.events[0]
  for (let i = 0; i < 64; ++i)
    event.matches.push({ ...event.matches[0], id: 'extra-' + i, stage: '资格赛 ' + i })
  return studio
}

it('50 次编辑后保留整个撤销栈，睡眠只存一份重复赛程，重开后仍能合并其他窗口的修改', () => {
  const session: WindowSession = { page: '赛程', preview: 'bp', tabs: [], undo: [] }
  let current = schedule()
  const original = current.book.events[0].matches[0].stage
  for (let i = 0; i < 50; ++i) {
    const before = structuredClone(current)
    current = structuredClone(before)
    current.book.events[0].matches[0].stage = '阶段 ' + i
    session.undo.push({ before, after: current })
  }
  expect(JSON.stringify(session).length).toBeGreaterThan(2_000_000)
  const text = saveSession(session)
  if (!text) throw Error('大赛程无法休眠')
  expect(text.length).toBeLessThan(2_000_000)
  const restored = restoreSession(text)
  expect(JSON.stringify(restored)).toEqual(JSON.stringify(session))
  expect(restored.undo[0].before.library).toBe(restored.undo[49].after.library)
  current = structuredClone(current)
  current.book.events[0].matches[1].time = '21:42'
  for (const { before, after } of restored.undo.reverse()) current = combineStudio(after, before, current)
  expect(current.book.events[0].matches[0].stage).toBe(original)
  expect(current.book.events[0].matches[1].time).toBe('21:42')
})

it('超限仍保留窗口，普通会话兼容旧记录和空历史', () => {
  const session: WindowSession = { page: '素材', library: 'teams', preview: 'today', tabs: [], undo: [] }
  expect(restoreSession(JSON.stringify(session))).toEqual(session)
  expect(restoreSession(String(saveSession(session)))).toEqual(session)
  expect(saveSession({ ...session, page: '超'.repeat(2_000_001) })).toBe(false)
  const before = schedule()
  const after = structuredClone(before)
  after.book.events[0].name = '长'.repeat(2_000_001)
  expect(saveSession({ ...session, undo: [{ before, after }] })).toBe(false)
})

it('保存的草稿版本复用内容不变的分支，不改写任何旧版、顺序或新增字段', () => {
  const before = schedule()
  const next = structuredClone(before)
  next.book.events[0].matches[0].stage = '半决赛'
  const shared = shareSnapshot(before, next)
  expect(shared).toEqual(next)
  expect(shared.library).toBe(before.library)
  expect(shared.book.events[0].matches[1]).toBe(before.book.events[0].matches[1])
  expect(shared.book.events[0].matches[0]).not.toBe(before.book.events[0].matches[0])
  expect(before.book.events[0].matches[0].stage).not.toBe('半决赛')
  expect(next.library).not.toBe(before.library)
  const reordered = structuredClone(next)
  reordered.book.events[0].matches.reverse()
  expect(shareSnapshot(shared, reordered)).toEqual(reordered)
  expect(shareSnapshot(next, structuredClone(next))).toBe(next)
})
