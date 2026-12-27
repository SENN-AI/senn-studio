import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { FixtureTarget, FixtureTeams, FrameSummary } from '../src/director/FixtureTeams'
import { migrate, scene } from '../src/director/model'
import { activeEvent, chooseCurrent } from '../src/season/model'
import { createReadyState } from './fixtures'

it('同前缀且简称相同的两队，分别保留可收缩的前缀和用于区分的尾字', () => {
  const club = '上海长风电竞俱乐部青训'
  const match = {
    teamA: { name: club + '一队', shortName: '长风' },
    teamB: { name: club + '二队', shortName: '长风' },
  }
  for (const variant of ['title', 'next', 'target'] as const) {
    const html = renderToStaticMarkup(createElement(FixtureTeams, { match, variant }))
    expect(html).toContain(`<span>${club}</span><span>一队</span>`)
    expect(html).toContain(`<span>${club}</span><span>二队</span>`)
  }
})

it('短队名是长队名的完整前缀时，保留两边的队号', () => {
  const club = 'Astra United Challengers '
  const match = { teamA: { name: club + 'II' }, teamB: { name: club + 'III' } }
  const html = renderToStaticMarkup(createElement(FixtureTeams, { match }))
  expect(html).toContain(`<span>${club}</span><span>II</span>`)
  expect(html).toContain(`<span>${club}</span><span>III</span>`)
})

it('备下一场可用简称，上屏目标按原画面显示时间和完整队名', () => {
  const state = createReadyState()
  const studio = migrate(state)
  const [first, second] = activeEvent(studio.book).matches
  first.teamA.shortName = 'A'
  first.teamB.shortName = 'B'
  const nextLabel = renderToStaticMarkup(createElement(FixtureTeams, { match: first, variant: 'next' }))
  expect(nextLabel.replace(/<[^>]*>/g, '')).toBe('A vs B')
  const live = scene({ ...studio, book: chooseCurrent(studio.book, first.id) }, state.draft, 'matchup')
  const preview = scene({ ...studio, book: chooseCurrent(studio.book, second.id) }, state.draft, 'matchup')
  const text = (match: typeof live.match) =>
    renderToStaticMarkup(createElement(FixtureTarget, { match })).replace(/<[^>]*>/g, '')
  expect(text(live.match)).toBe('13:00 Alpha 0 vs Bravo 0')
  expect(text(preview.match)).toBe('14:00 Alpha 1 vs Bravo 1')
})

it('中场摘要跟随第一条预告，赛程和开场不借用本场对阵', () => {
  const state = createReadyState()
  const studio = migrate(state)
  const holding = scene(studio, state.draft, 'break')
  holding.holding.matches[0] = { ...holding.holding.matches[1], timeLabel: '明日 14:00' }
  const summary = (frame: typeof holding, label: string) =>
    renderToStaticMarkup(createElement(FrameSummary, { frame, label })).replace(/<[^>]*>/g, '')
  expect(summary(holding, '中场')).toBe('中场明日 14:00 Alpha 1 vs Bravo 1')
  const schedule = scene(studio, state.draft, 'today')
  expect(summary(schedule, '赛程')).toBe('赛程4 场')
  const opening = scene(studio, state.draft, 'opening')
  expect(summary(opening, '开场')).toBe('开场' + opening.season)
})
