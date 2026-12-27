import { expect, it } from 'vitest'
import { summarizePublish } from '../scripts/verify-publish.mjs'

const rows = Array.from({ length: 10 }, (_, i) => ['hidden', 'foreground', 'unfocused'].map(mode => ({
  round: i + 1, mode, warningsMs: 3, mountedMs: 17, frameIntervalMs: 16.7,
  feedbackMs: 40 + i, receiptMs: 10,
}))).flat()

it('三态分别按最大值判断，隐藏对照即使很快也不能通过', () => {
  const samples = structuredClone(rows)
  samples[1].feedbackMs = 2993
  samples[2].receiptMs = 201
  expect(summarizePublish(samples)).toMatchObject([
    { mode: 'hidden', count: 10, status: 'diagnostic-only' },
    { mode: 'foreground', feedbackMs: { max: 2993 }, status: 'over-target' },
    { mode: 'unfocused', receiptMs: { max: 201 }, status: 'over-target' },
  ])
  expect(summarizePublish(rows)[1]).toMatchObject({
    status: 'within-target', feedbackMs: { min: 40, p50: 44.5, p95: 49, max: 49 },
  })
})

it('三态汇总拒绝缺轮、重复轮与无效样本', () => {
  expect(() => summarizePublish(rows.slice(1))).toThrow()
  expect(() => summarizePublish([...rows.slice(0, -1), rows[2]])).toThrow()
  expect(() => summarizePublish([...rows.slice(0, -1), { ...rows.at(-1), receiptMs: NaN }])).toThrow()
})
