import { expect, it } from 'vitest'
import { checkMatchupFeedback } from '../scripts/verify-desktop.mjs'

const before = { signal: 7, live: { revision: 3, visible: false } }
const after = {
  signal: 8,
  live: { revision: 4, visible: true, template: 'matchup', match: { id: 'first' } },
  receipt: { signal: 8, revision: 4, delay: 18 },
}
const sample = {
  visible: true, minimized: false, focused: true, throttling: true, visibility: 'visible',
  requestedMs: 1, warningsMs: 3, mountedMs: 19, feedbackMs: 49, nextFrameMs: 66, confirmedMs: 260, dispatchedMs: 264,
}

it('失焦的可见窗口保留原始耗时和超标样本', () => {
  expect(() => checkMatchupFeedback(before, after, 'first', {
    ...sample, focused: false, feedbackMs: 1994, nextFrameMs: 2011, confirmedMs: 2100, dispatchedMs: 2103,
  })).not.toThrow()
})

it.each([
  { visible: false }, { visibility: 'hidden' }, { minimized: true }, { throttling: false }, { feedbackMs: NaN }, { feedbackMs: 17 },
  { nextFrameMs: 22 }, { nextFrameMs: NaN },
  { feedbackMs: 270 }, { dispatchedMs: 200 }, { warningsMs: 30 },
])('拒绝隐藏窗口、缺少反馈或确认次序异常 %o', (change) => {
  expect(() => checkMatchupFeedback(before, after, 'first', { ...sample, ...change })).toThrow(/上屏/)
})

it('拒绝与当前监控自洽但属于其它动作的回执', () => {
  for (const [signal, revision] of [[7, 3], [9, 4], [8, 5]]) {
    const other = {
      signal, live: { ...after.live, revision },
      receipt: { ...after.receipt, signal, revision },
    }
    expect(() => checkMatchupFeedback(before, other, 'first', sample)).toThrow(/上屏/)
  }
  expect(() => checkMatchupFeedback(before, after, 'next', sample)).toThrow(/上屏/)
  expect(() => checkMatchupFeedback(before, { ...after, receipt: { ...after.receipt, signal: 7 } }, 'first', sample))
    .toThrow(/上屏/)
})
