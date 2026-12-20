import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { program } from '../server/director/air.mjs'
import { readState } from '../server/state-format.mjs'
import { GraphicRenderer, PreviewFrame } from '../src/main'
import { matchProfile, migrate, scene } from '../src/director/model'
import { createReadyState } from './fixtures'

function holding(custom: boolean, background = '') {
  const state = createReadyState()
  const studio = migrate(state)
  const profile = matchProfile(studio)
  profile.brand = { ...profile.brand, custom, background }
  profile.manual = true
  profile.holding.stageLabel = 'FINAL 4'
  return scene(studio, state.draft, 'break')
}

describe('holding artwork', () => {
  it.each(['show', 'PGM', 'capture'])('renders a schema 1 custom holding without a season on %s', mode => {
    const state = createReadyState()
    const studio = migrate(state)
    const live = { ...holding(true), revision: 3, visible: false, season: undefined }
    live.holding.announcements = ['感谢观看 CSPL S15']
    const saved = readState(JSON.stringify({ ...state, schema: 1, studio, studioRevision: 1, history: {}, live }))
    expect(saved.live).not.toHaveProperty('season')
    const shown = { ...saved.live, visible: true }
    const data = mode === 'show' ? JSON.parse(JSON.stringify(program(shown))) : shown
    const html = renderToStaticMarkup(mode === 'PGM'
      ? createElement(PreviewFrame, { data })
      : createElement(GraphicRenderer, { data, visible: true, capture: mode === 'capture' }))
    expect(html).toContain('custom-brand')
    expect(html).toContain('FINAL 4')
    expect(html).toContain('holding-ticker-empty')
    expect(html).not.toMatch(/CSPL|S15|\/holding\/|undefined/)
    expect(data).not.toHaveProperty('season')
  })

  it.each(['live', 'preview', 'capture'] as const)('isolates custom branding on %s, including inherited defaults', (mode) => {
    for (const background of ['', '/assets/solid.png', '/assets/missing.jpg']) {
      const data = holding(true, background)
      const original = structuredClone(data)
      const html = renderToStaticMarkup(mode === 'preview'
        ? createElement(PreviewFrame, { data })
        : createElement(GraphicRenderer, { data, visible: true, capture: mode === 'capture' }))
      expect(html).toContain('custom-brand')
      expect(html).toContain('FINAL 4')
      expect(html).toContain('比赛将在倒计时结束后继续')
      expect(html).not.toMatch(/holding-ambient-grain|holding-brand-art|\/holding\/|CSPL|S15/)
      if (background) expect(html).toContain(background)
      expect(data).toEqual(original)
    }
  })

  it('keeps the supplied emblem, season and both characters separate from live data and video', () => {
    const data = holding(false)
    for (const current of [data, { ...data, brand: undefined }]) {
      const html = renderToStaticMarkup(createElement(GraphicRenderer, { data: current, visible: true }))
      expect(html).toContain('holding-emblem')
      expect(html).toContain('holding-season')
      expect(html).toContain('holding-wordmark')
      expect(html).toContain('holding-figures')
      expect(html.indexOf('holding-season')).toBeLessThan(html.indexOf('holding-figures'))
      expect(html.indexOf('holding-figures')).toBeLessThan(html.indexOf('holding-video-host'))
      expect(html).toContain('FINAL 4')
      expect(html).toContain('明日 14:00')
      expect(html).toContain('10:00')
    }
  })

  it('keeps the event name, announcements and media supplied by the operator', () => {
    const data = holding(true, '/assets/photo.jpg')
    data.season = 'Summit Open S16'
    data.holding.announcements = ['欢迎观看决赛']
    data.holding.matches[0].teamA.logo = '/assets/team.png'
    data.brand.logo = '/assets/event.png'
    const html = renderToStaticMarkup(createElement(GraphicRenderer, { data, visible: true }))
    for (const text of ['Summit Open S16', '欢迎观看决赛', '/assets/team.png', '/assets/event.png', '/assets/photo.jpg'])
      expect(html).toContain(text)
    expect(html).not.toContain('/holding/')
    const hidden = renderToStaticMarkup(createElement(GraphicRenderer, { data, visible: false }))
    expect(hidden).not.toContain('holding-screen')
    expect(hidden).not.toContain('event-logo')
  })
})
