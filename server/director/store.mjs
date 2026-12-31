import { validateState, validateStudio } from '../state-format.mjs'
import { isDeepStrictEqual as same } from 'node:util'
import fs from 'node:fs'
import path from 'node:path'
import { activeEvent, importContext, exceedsDailyLimit, fullDayMessage, protectedDays, removesProgram } from '../../src/season/model.ts'
import { actionContext, migrate, scene, profile, initProfile } from '../../src/director/model.ts'

import { combineStudio, keyed, shareSnapshot } from '../../src/shared/reconcile.mjs'

/**
 * @typedef {import('../../src/shared/state.ts').GraphicState} GraphicState
 * @typedef {import('../../src/media/model.ts').MediaConfig} MediaConfig
 * @typedef {import('../../src/season/model.ts').SeasonMatch} SeasonMatch
 * @typedef {import('../../src/director/model.ts').Studio} Studio
 * @typedef {import('../../src/director/model.ts').Live} Live
 * @typedef {Omit<GraphicState, 'live' | 'previousLive'> & {
 *   studio?: Studio
 *   live: Live
 *   previousLive?: Live | null
 *   studioRevision?: number
 *   history?: Record<string, Array<{ at: number, match: SeasonMatch }>>
 *   schema?: number
 *   liveMedia?: MediaConfig | null
 *   previousMedia?: MediaConfig | null
 * }} ServerState
 * @typedef {ServerState & {
 *   studio: Studio
 *   studioRevision: number
 *   history: Record<string, Array<{ at: number, match: SeasonMatch }>>
 * }} ActiveState
 */

/**
 * @param {{
 *   get: () => ServerState
 *   commit: (patch: Partial<ServerState>, urgent?: boolean) => void
 *   freshLibrary?: boolean
 *   dataDir: string
 * }} context
 */
export function createStore({ get, commit, dataDir, freshLibrary }) {
  let state = /** @type {ActiveState} */ (get())
  const folder = path.join(dataDir, 'daily')
  fs.mkdirSync(folder, { recursive: true })
  function backup() {
    const now = new Date()
    const file = path.join(
      folder,
      new Date(+now - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10) + '.json',
    )
    if (fs.existsSync(file)) return
    fs.copyFileSync(path.join(dataDir, 'state.json'), file + '.tmp')
    fs.renameSync(file + '.tmp', file)
    for (const old of fs
      .readdirSync(folder)
      .filter((f) => /^\d{4}-\d\d-\d\d\.json$/.test(f))
      .sort()
      .slice(0, -30)) {
      const trash = path.join(dataDir, '.trash')
      fs.mkdirSync(trash, { recursive: true })
      fs.renameSync(
        path.join(folder, old),
        path.join(trash, path.basename(file, '.json') + '_' + Date.now() + '_' + old),
      )
    }
  }
  backup()
  if (!state.studio) {
    const studio = migrate(/** @type {GraphicState} */ (state), freshLibrary)
    const { brand } = profile(studio)
    /** @param {Live} live @returns {Live} */
    const adapt = (live) => ({ ...live, brand: live.card ? live.brand : live.brand ?? brand, eventId: studio.book.activeId })
    const previous = state.previousLive?.revision ? state.previousLive : null
    const migration = {
      studio,
      live: adapt(state.live),
      previousLive: previous ? adapt(previous) : null,
      liveMedia: initProfile(state.live, false).media,
      previousMedia: previous ? initProfile(previous, false).media : null,
      studioRevision: 1,
      history: {},
      schema: 1,
      draft: scene(studio, state.draft, 'matchup'),
    }
    validateState({ ...state, ...migration })
    commit(migration)
  }
  const { studio, draft } = /** @type {ActiveState} */ (get())
  for (const event of studio.book.events) {
    scene({ ...studio, book: { ...studio.book, activeId: event.id } }, draft, 'matchup')
  }
  /** @type {Map<number, Studio>} */
  const revisions = new Map()
  function remember() {
    const current = /** @type {ActiveState} */ (get())
    revisions.set(current.studioRevision, current.studio)
    if (revisions.size > 50) revisions.delete(/** @type {number} */ (revisions.keys().next().value))
  }
  remember()
  /**
   * @param {number} revision
   * @param {Studio} next
   * @param {unknown} [resolveAt]
   * @param {unknown} [importEvent]
   */
  function change(revision, next, resolveAt, importEvent) {
    state = /** @type {ActiveState} */ (get())
    // A read-only window never owns a complete, writable event book.
    const base = 'miniRevision' in next ? undefined : revisions.get(revision)
    if (!base) throw Object.assign(Error('本地草稿版本已过期，请重试以合并最新资料'), { code: 'EXPIRED', missingBase: true })
    if (importEvent !== undefined) {
      const origin = base.book.events.find((event) => event.id === importEvent)
      const current = state.studio.book.events.find((event) => event.id === importEvent)
      if (!origin || !current || importContext(origin, base.library) !== importContext(current, state.studio.library))
        throw Object.assign(Error('赛程或资料已变更，本次没有导入。请重新核对。'), { code: 'RECHECK' })
    }
    const merged = combineStudio(base, next, state.studio, resolveAt === state.studioRevision)
    if (same(merged, state.studio)) return
    const studio = shareSnapshot(state.studio, merged)
    validateStudio(studio)
    if (
      !keyed(studio.book.events) ||
      !studio.book.events.some((e) => e.id === studio.book.activeId) ||
      !keyed(studio.library.teams) ||
      !keyed(studio.library.maps)
    )
      throw Error('赛事或素材资料结构异常，已阻止写入')
    // A take may have completed since the desk last polled the monitor.
    if (removesProgram(state.studio.book, studio.book, state.live))
      throw Error('在播场次不能删除，请先切换或隐藏画面')
    const history = { ...state.history }
    for (const event of studio.book.events) {
      if (!keyed(event.matches) || new Set(event.mapIds).size !== 7 || event.mapIds.length !== 7)
        throw Error('场次编号重复或赛事七图池不足 7 张地图，已阻止写入')
      const previous = state.studio.book.events.find((e) => e.id === event.id)
      if (previous && same(previous.matches, event.matches)) continue
      if (exceedsDailyLimit(previous?.matches ?? [], event.matches)) throw Error(fullDayMessage)
      if (!previous) continue
      const protectedDates = protectedDays(previous.matches)
      if (protectedDates.size) {
        const retained = new Set(event.matches.map(m => m.id))
        if (previous.matches.some(m => protectedDates.has(m.date) && !retained.has(m.id)))
          throw Error(fullDayMessage)
      }
      const before = new Map(previous.matches.map((m) => [m.id, m]))
      for (const item of event.matches) {
        const old = before.get(item.id)
        if (!old || same(old, item)) continue
        const id = JSON.stringify([event.id, item.id])
        history[id] = [{ at: Date.now(), match: old }, ...(history[id] ?? [])].slice(0, 30)
      }
    }
    backup()
    commit({
      studio,
      history,
      studioRevision: state.studioRevision + 1,
      draft: scene(studio, state.draft, 'matchup'),
    })
    remember()
  }
  function versions() {
    const event = activeEvent(/** @type {ActiveState} */ (get()).studio.book)
    return /** @type {ActiveState} */ (get()).history[JSON.stringify([event.id, event.currentId])] ?? []
  }
  /**
   * @param {number} revision
   * @param {string} action
   */
  function unchangedCue(revision, action) {
    const before = revisions.get(revision)
    if (!before) return false
    const previous = actionContext(before, action)
    return previous !== before && same(previous, actionContext(/** @type {ActiveState} */ (get()).studio, action))
  }
  return { change, versions, unchangedCue }
}
