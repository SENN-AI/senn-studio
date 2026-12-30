import { expect, it } from 'vitest'
import { checkBpAction, checkMatchupFeedback, checkPreviewUnchanged } from '../scripts/verify-desktop.mjs'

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

it('桌面预览与确认不能触发信号、改变已播版本、时钟或静音状态', () => {
  const state = { ...after, revision: 2, epoch: 4, clock: { endsAt: 0 }, media: { muted: false, cold: false } }
  expect(() => checkPreviewUnchanged(state, structuredClone(state))).not.toThrow()
  for (const change of [
    { signal: 9 }, { revision: 3 }, { epoch: 5 }, { live: { ...state.live, revision: 5 } },
    { live: { ...state.live, visible: false } }, { clock: { endsAt: 10 } },
    { media: { ...state.media, muted: true } }, { media: { ...state.media, cold: true } },
  ]) expect(() => checkPreviewUnchanged(state, { ...state, ...change })).toThrow()
})

it.each([false, true])('对阵可见性为 %s 时，BP 起播须核对前态、同场、信号、版本、回退目标和播放轮次', visible => {
  const original = { ...after, live: { ...after.live, visible, eventId: 'cup', bpPlayback: { runId: 3 } } }
  const live = {
    ...original.live, visible: true, template: 'bp', revision: 5, bp: { maps: Array(7).fill({}) },
    bpPlayback: { phase: 'intro', playing: true, revealedCount: 0, runId: 4 },
  }
  const accepted = { signal: 9, previous: 4, live, receipt: { signal: 9, revision: 5 } }
  expect(() => checkBpAction(original, accepted, visible)).not.toThrow()
  expect(() => checkBpAction(original, accepted, !visible)).toThrow(/BP 回执/)
  for (const change of [
    { signal: 10, receipt: { signal: 10, revision: 5 } }, { previous: 3 },
    { receipt: { signal: 8, revision: 5 } }, { receipt: { signal: 9, revision: 4 } },
    { live: { ...live, revision: 6 }, receipt: { signal: 9, revision: 6 } },
    { live: { ...live, match: { id: 'next' } } }, { live: { ...live, eventId: 'other' } },
    { live: { ...live, bp: { maps: [] } } }, { live: { ...live, visible: false } },
    { live: { ...live, bpPlayback: { ...live.bpPlayback, runId: 3 } } },
    { live: { ...live, bpPlayback: { ...live.bpPlayback, phase: 'matchup' } } },
  ]) expect(() => checkBpAction(original, { ...accepted, ...change }, visible)).toThrow(/BP 回执/)
})
