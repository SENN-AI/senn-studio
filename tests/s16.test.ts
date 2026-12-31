import { printArt } from '../src/s16/art'
import { createDefaultState } from '../src/shared/state'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { program } from '../server/director/air.mjs'
import { readState } from '../server/state-format.mjs'
import { differentOutput, matchProfile, migrate, outputLabel, scene, validateScene } from '../src/director/model'
import { FrameSummary } from '../src/director/FixtureTeams'
import { GraphicRenderer, PreviewFrame } from '../src/main'
import { contentFingerprint } from '../src/shared/draft-content.mjs'
import { createReadyState } from './fixtures'

function setup() {
  const state = createReadyState()
  const studio = migrate(state)
  const profile = matchProfile(studio)
  profile.brand.s16 = true
  profile.brand.print = { mark: '/assets/mark.png' }
  return { state, studio, profile }
}

it('uses the same live team marks for the matchup and BP finale, ignoring old portrait overrides', () => {
  const { state, studio, profile } = setup()
  const draft = (action: string) => scene(studio, state.draft, action)
  const before = contentFingerprint(draft('matchup'))
  Object.assign(profile.brand.print!, { left: '/assets/left.png', right: '/assets/right.png' })
  expect(contentFingerprint(draft('matchup'))).toBe(before)
  for (const action of ['matchup', 'bp']) {
    const live = { ...state.live, ...draft(action), visible: true }
    live.bpPlayback.phase = 'matchup'
    live.match.teamA.logo = '/assets/alpha.png'
    live.match.teamB.logo = '/assets/bravo.png'
    const data = JSON.parse(JSON.stringify(program(live)))
    expect(data.brand.print).toEqual({ mark: '/assets/mark.png' })
    const html = renderToStaticMarkup(createElement(GraphicRenderer, { data, visible: true }))
    expect(html).toContain('class="matchup-scene"')
    const duel = html.slice(html.indexOf('class="matchup-body"'))
    expect(duel).toContain('/assets/alpha.png')
    expect(duel).toContain('/assets/bravo.png')
    expect(duel).not.toMatch(/left.png|right.png/)
  }
})

it('restores the live waiting snapshot independently of the current style, sponsors and timer', () => {
  const { state, studio, profile } = setup()
  profile.holding.sponsors[0].logo = '/assets/partner.png'
  Object.assign(profile.brand.print!, { wait: '/assets/wait.png' })
  profile.brand.print!.sponsors = 'none'
  const live = { ...state.live, ...scene(studio, state.draft, 'break'), visible: true }
  profile.brand = { ...profile.brand, s16: false }
  const saved = readState(JSON.stringify({ ...state, schema: 1, studio, studioRevision: 1, history: {}, live }))
  const data = { ...program(saved.live), holdingCountdown: { ...state.holdingCountdown, status: 'complete' } }
  const html = renderToStaticMarkup(createElement(GraphicRenderer, { data: JSON.parse(JSON.stringify(data)), visible: true }))
  expect(html).not.toContain('/assets/wait.png')
  expect(html).toContain('/assets/mark.png')
  expect(html).toContain('holding-video-host')
  expect(html).toContain('holding-match-panel')
  expect(html).toContain('holding-countdown-panel')
  expect(html).toContain('holding-bottom-strip')
  expect(html).toContain(profile.brand.zero)
  expect(html).not.toMatch(/partner.png|S15|left.png/)
  expect(scene(studio, state.draft, 'break').holding.announcements).toContain('感谢观看 CSPL S15')
  expect(saved.studio.book.events[0].profile.holding.sponsors[0].logo).toBe('/assets/partner.png')
})

it('keeps the five poster choices scoped to the corresponding output and preserves the archive', () => {
  const { state, studio, profile } = setup()
  const event = studio.book.events[0]
  event.matches = event.matches.slice(0, 2)
  event.matches[0].status = 'finished'
  event.matches[0].score = '2:1'
  event.matches[1].status = 'upcoming'
  event.matches[1].bestOf = 'BO5'
  event.schedule = undefined
  event.initialPage = undefined
  event.matches[1].date = event.matches[0].date
  event.matches[0].time = '19:30'
  event.matches[1].time = '20:30'
  const draft = (action: string) => scene(studio, state.draft, action)
  const render = (action: string) => {
    const data = JSON.parse(JSON.stringify(program({ ...state.live, ...draft(action), visible: true })))
    return renderToStaticMarkup(createElement(GraphicRenderer, { data, visible: true }))
  }
  const before = ['opening', 'break', 'ending', 'bp'].map(k => contentFingerprint(draft(k)))
  expect(render('break')).toContain('下一场')
  expect(render('break')).toContain('BO5')
  expect(render('break')).not.toContain('2:1')
  profile.brand.print!.poster = '仰望'
  expect(contentFingerprint(draft('break'))).not.toBe(before[1])
  for (const i of [0, 2, 3]) expect(contentFingerprint(draft(['opening', '', 'ending', 'bp'][i]))).toBe(before[i])
  profile.brand.print!.scores = true
  for (const [action, poster] of [['opening', '破界'], ['break', '仰望'], ['ending', '远行']]) {
    const html = render(action)
    expect(html).toContain('data-poster="' + poster + '"')
    expect(html).toContain('2:1')
    expect(html).toContain('今日赛程')
    expect(html).toContain('公告')
    expect(html.match(/class="ink-mark"/g)).toHaveLength(1)
    expect(html.includes('holding-video-host')).toBe(action === 'break')
  }
  const previous = contentFingerprint(draft('ending'))
  event.matches[0].score = 'private note'
  expect(contentFingerprint(draft('ending'))).not.toBe(previous)
  expect(render('ending')).not.toMatch(/private note|2:1|0:0/)
  profile.brand.s16 = false
  expect(render('opening')).not.toContain('data-poster')
})

it('aligns the director summary and the selected schedule page, including finished matches', () => {
  const { studio, state } = setup()
  const event = studio.book.events[0]
  const games = event.matches
  games[0].status = 'finished'
  games[1].status = 'live'
  const frame = scene(studio, state.draft, 'break')
  expect(outputLabel(frame)).toContain(games[1].teamA.name)
  expect(outputLabel(frame)).not.toContain(games[0].teamA.name)
  const preview = renderToStaticMarkup(createElement(PreviewFrame, { data: frame }))
  expect(preview).toContain('进行中')
  expect(preview).toContain('data-poster="回望"')
  expect(renderToStaticMarkup(createElement(FrameSummary, { frame, label: '中场' }))).toContain(games[1].teamA.name)
  const opening = scene(studio, state.draft, 'opening')
  for (const [value, label] of [[opening, '赛事即将开始'], [frame, '回望']] as const) {
    const html = renderToStaticMarkup(createElement(FrameSummary, { frame: value, label, stacked: true }))
    expect(html).toContain('<b>' + label + '</b>')
    expect(html).toContain(games[1].time + ' ' + games[1].teamA.name + ' vs ' + games[1].teamB.name)
    expect(html).not.toContain(value.season)
  }
  games[0].disposition = 'deferred'
  expect(differentOutput(opening, scene(studio, state.draft, 'opening'))).toBe(true)
  expect(scene(studio, state.draft, 'ending').holding.matches[0].id).toBe(games[1].id)
})

it('keeps custom artwork, announcements and scores out of unrelated outputs', () => {
  const { studio, state, profile } = setup()
  profile.brand.print = { openingArt: '/assets/open.png', breakArt: '/assets/break.png', endingArt: '/assets/end.png' }
  profile.holding.announcements = ['实测公告']
  const draft = (action: string) => scene(studio, state.draft, action)
  for (const [action, name] of [['opening', 'open'], ['break', 'break'], ['ending', 'end']]) {
    const frame = draft(action)
    const preview = renderToStaticMarkup(createElement(PreviewFrame, { data: frame }))
    const payload = JSON.stringify(program({ ...state.live, ...frame, visible: true }))
    expect(preview).toContain('/assets/' + name + '.png')
    expect(preview).toContain('实测公告')
    expect(payload.match(/\/assets\/(open|break|end)\.png/g)).toEqual(['/assets/' + name + '.png'])
    expect(payload).toContain('实测公告')
    expect(validateScene(frame, () => false).warnings.some(w => w.message.includes('底图'))).toBe(true)
  }
  expect(JSON.stringify(program({ ...state.live, ...draft('bp'), visible: true }))).not.toMatch(/实测公告|open.png|break.png|end.png/)
  Object.assign(profile.brand, { custom: false, s16: false, logo: '/assets/custom.png', accent: '#123456' })
  expect(draft('opening').brand.logo).toBe('')
  profile.brand.custom = true
  expect(draft('opening').brand.logo).toBe('/assets/custom.png')
  expect(draft('opening').brand.accent).toBe('#123456')
})

it('defaults only a fresh library to S16 and never stages demo content', () => {
  const state = createDefaultState()
  const legacy = migrate(state)
  const fresh = migrate(state, true)
  expect(matchProfile(legacy).brand.s16).toBeUndefined()
  expect(legacy.book.events[0].season).toBe('S15')
  expect(matchProfile(fresh).brand.s16).toBe(true)
  expect(fresh.book.events[0].season).toBe('S16')
  expect(fresh.book.events[0].matches).toEqual([])
  for (const action of ['opening', 'ending']) {
    const data = scene(fresh, state.draft, action)
    expect(validateScene(data, () => false).warnings).toEqual([])
    const preview = renderToStaticMarkup(createElement(PreviewFrame, { data }))
    expect(preview).toContain('赛程待定')
    expect(preview).not.toMatch(/NOVA|ECHO|SWISS STAGE VS|19:30|09:58|2:1|S15|待定 A|4 \/ 4/)
  }
})

it('keeps manual order and refreshes pinned teams, skipping cancelled games', () => {
  const { state, studio, profile } = setup()
  const games = studio.book.events[0].matches
  profile.manual = true
  profile.holding.matchCount = 2
  profile.holding.matches[0].id = games[2].id
  profile.holding.matches[1].id = games[0].id
  games[2].teamA.name = '更新战队'
  games[0].disposition = 'cancelled'
  const current = scene(studio, state.draft, 'break')
  expect(current.holding.matches[0].teamA.name).toBe('更新战队')
  expect(current.holding.matches[1].enabled).toBe(false)
  expect(profile.holding.matches[0].teamA.name).not.toBe('更新战队')
})

it('counts the whole broadcast day on the ending board while showing only the selected page', () => {
  const { state, studio } = setup()
  const event = studio.book.events[0]
  const date = '2026-12-30'
  const game = event.matches[0]
  event.matches = Array.from({ length: 6 }, (_, i) => ({ ...game, date, id: 'game-' + i, status: 'finished' }))
  event.matches[5].disposition = 'cancelled'
  event.schedule = { date, page: 1 }
  const data = scene(studio, state.draft, 'ending')
  const output = JSON.parse(JSON.stringify(program({ ...state.live, ...data, visible: true })))
  expect(output.holding.matches).toHaveLength(1)
  expect(renderToStaticMarkup(createElement(GraphicRenderer, { data: output, visible: true }))).toContain('5 / 5')
  expect(renderToStaticMarkup(createElement(PreviewFrame, { data }))).toContain('5 / 5')
})

function reviewSchedule() {
  const { state, studio, profile } = setup()
  const event = studio.book.events[0]
  const date = '2026-12-30'
  event.matches = Array.from({ length: 5 }, (_, i) => ({
    ...event.matches[0], date, id: 'm' + i, time: (10 + i) + ':00', status: 'upcoming',
    teamA: { id: 'a', name: 'Alpha Esports', shortName: 'ABC' },
    teamB: { id: 'b', name: 'Bravo Esports', shortName: 'ABC' },
  }))
  event.currentId = 'm0'
  event.schedule = { date, page: 0 }
  const draft = (action: string) => scene(studio, state.draft, action)
  function views(action: string) {
    const frame = draft(action)
    const live = { ...state.live, ...frame, visible: true }
    const output = JSON.parse(JSON.stringify(program(live)))
    return [
      renderToStaticMarkup(createElement(PreviewFrame, { data: frame })),
      renderToStaticMarkup(createElement(GraphicRenderer, { data: output, visible: true })),
    ]
  }
  return { event, profile, draft, views }
}

it('asks before restoring a hidden S16 focus that moved without any schedule edits', () => {
  const { event, draft } = reviewSchedule()
  event.matches.length = 2
  const before = [draft('break'), draft('opening'), draft('ending')]
  event.matches[0].status = 'live'
  expect(differentOutput(before[0], draft('break'))).toBe(false)
  event.matches[0].status = 'finished'
  expect(outputLabel(before[0])).toContain('10:00')
  expect(outputLabel(draft('break'))).toContain('11:00')
  expect(differentOutput(before[0], draft('break'))).toBe(true)
  expect(differentOutput(before[1], draft('opening'))).toBe(true)
  expect(outputLabel(before[1])).toContain('10:00')
  expect(outputLabel(draft('opening'))).toContain('11:00')
  expect(differentOutput(before[2], draft('ending'))).toBe(false)
  const last = draft('break')
  event.matches[1].status = 'finished'
  expect(differentOutput(last, draft('break'))).toBe(true)
})

it.each(['matchup', 'today', 'opening', 'break', 'ending', 'bp'])('distinguishes normalized short name collisions in %s preview and program', action => {
  const { event, views } = reviewSchedule()
  event.matches.length = 1
  for (const shortName of ['ABC', '  ａｂＣ ']) {
    event.matches[0].teamB.shortName = shortName
    for (const html of views(action)) {
      expect(html).toContain('Alpha Esports')
      expect(html).toContain('Bravo Esports')
      expect(html).not.toContain('>ABC<')
    }
  }
  event.matches[0].teamB.shortName = 'DEF'
  for (const html of views(action)) {
    expect(html).toContain('ABC')
    expect(html).toContain('DEF')
  }
})

it('labels only a confirmed first fixture of the effective day as the opener', () => {
  const { event, views, draft, profile } = reviewSchedule()
  for (const view of views('opening')) expect(view).toContain('距首场开始')
  event.schedule!.page = 1
  for (const game of event.matches.slice(0, 4)) game.status = 'finished'
  const before = contentFingerprint(draft('opening'))
  for (const view of views('opening')) {
    expect(view).toContain('14:00')
    expect(view).not.toContain('首场')
  }
  for (const game of event.matches.slice(0, 4)) game.disposition = 'cancelled'
  expect(contentFingerprint(draft('opening'))).not.toBe(before)
  for (const view of views('opening')) expect(view).toContain('首场对阵')
  profile.manual = true
  profile.holding.matches[0].id = 'm4'
  for (const view of views('opening')) expect(view).not.toContain('首场')
})

it.each(['opening', 'ending', 'break'])('blocks a blank active team in %s, but allows empty event cards', action => {
  const { event, draft, views } = reviewSchedule()
  event.matches.length = 1
  event.matches[0].teamB = { id: 'pending', name: '' }
  const result = validateScene(draft(action), () => true)
  expect(result.valid).toBe(false)
  expect(result.errors.join()).toContain('右方战队名称不能为空')
  for (const view of views(action)) expect(view).toContain('待定')
  event.matches[0].disposition = 'cancelled'
  if (action !== 'break') {
    expect(validateScene(draft(action), () => true).valid).toBe(true)
    for (const view of views(action)) expect(view).not.toContain('首场')
  }
})

it.each(['opening', 'break', 'ending'])('keeps the distinguishing ends of long team names in the two fitted %s sidebar lines', action => {
  const { event, views } = reviewSchedule()
  event.matches.length = 1
  const { teamA, teamB } = event.matches[0]
  const prefix = '上海星河电子竞技俱乐部青少年训练营'
  for (const club of [prefix, prefix + '上海浦东分部电子竞技项目']) {
    teamA.name = club + '一队'
    teamB.name = club + '二队'
    for (const html of views(action)) {
      const sidebar = html.split('<aside class="sidebar">')[1].split('</aside>')[0]
      const lines = [...sidebar.matchAll(/<span data-fit="fixture-0">([^<]*)<\/span>/g)].map(m => m[1])
      expect(lines).toHaveLength(4)
      expect(lines[1]).toMatch(/一队$/)
      expect(lines[3]).toMatch(/二队$/)
      if (club === prefix) expect(lines.join('')).toBe(teamA.name + teamB.name)
      else expect(lines.every(line => [...line].length <= 10)).toBe(true)
    }
  }
  teamA.shortName = '星河一队'
  teamB.shortName = '星河二队'
  for (const html of views(action)) {
    const sidebar = html.split('<aside class="sidebar">')[1].split('</aside>')[0]
    expect(sidebar).toContain('星河一队')
    expect(sidebar).toContain('星河二队')
    expect(sidebar).not.toContain(prefix)
  }
})

it('elides the same prefix on both sides when the longer name repeats a suffix', () => {
  const { event, views } = reviewSchedule()
  event.matches.length = 1
  const { teamA, teamB } = event.matches[0]
  teamA.name = '上海星河电子竞技俱乐部青少年训练营' + '一'.repeat(10)
  teamB.name = teamA.name + '一'
  for (const html of views('ending')) {
    const labels = [...html.matchAll(/<b class="wrap"[^>]*>(.*?)<\/b>/g)].map(m => m[1].replace(/<[^>]+>/g, ''))
    expect(labels).toHaveLength(2)
    expect(labels[1]).toBe(labels[0] + '一')
  }
})

it('renders all five holding choices in both preview and program without changing the package or the live scene', () => {
  const { state, studio, profile } = setup()
  const initial = structuredClone({ state, studio })
  const fingerprints = new Set<string>()
  for (const [key, poster] of [
    ['opening', '破界'], ['lookback', '回望'], ['upward', '仰望'], ['rally', '集结'], ['ending', '远行'],
  ]) {
    const draft = scene(studio, state.draft, key)
    const live = { ...state.live, ...draft, visible: true, revision: 1 }
    const view = renderToStaticMarkup(createElement(PreviewFrame, { data: draft }))
    const aired = renderToStaticMarkup(createElement(GraphicRenderer, {
      data: JSON.parse(JSON.stringify(program(live))), visible: true,
    }))
    for (const html of [view, aired]) {
      expect(html).toContain('data-poster="' + poster + '"')
      expect(html.match(/class="ink-mark"/g)).toHaveLength(1)
    }
    fingerprints.add(contentFingerprint(draft))
  }
  expect(fingerprints.size).toBe(5)
  expect(contentFingerprint(scene(studio, state.draft, 'lookback'))).toBe(contentFingerprint(scene(studio, state.draft, 'break')))
  expect({ state, studio }).toStrictEqual(initial)
  expect(profile.brand.print!.poster).toBeUndefined()
})

it('bundles five distinct S16 plates and both marks for an empty library', () => {
  const state = createDefaultState()
  const studio = migrate(state, true)
  const walls = new Set<string>()
  for (const key of ['opening', 'lookback', 'upward', 'rally', 'ending']) {
    const draft = scene(studio, state.draft, key)
    const preview = renderToStaticMarkup(createElement(PreviewFrame, { data: draft }))
    const wall = preview.match(/class="wall" src="([^"]+)"/)?.[1]
    expect(wall).toBeTruthy()
    expect(preview).toContain('class="ink-mark" src="' + printArt.event + '"')
    expect(preview).toContain('src="' + printArt.sponsor + '"')
    walls.add(wall!)
  }
  expect(walls.size).toBe(5)
})
