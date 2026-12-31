import { updateList, fileLimit } from '../media/library'
import {
  updateEvent,
  setMatch,
  createBook,
  activeEvent,
  ordered,
  schedulePage,
  type SeasonBook,
  type SeasonEvent,
} from '../season/model'
import { syncDraftWithLibrary } from '../shared/library'
import { projectDraft } from '../season/projection'
import { createMediaConfig, tracks, type Channel, type MediaConfig, type Track } from '../media/model'
import { createBroadcastConfig, type BroadcastConfig } from '../broadcast/model'
import {
  createDefaultHoldingConfig,
  FIRST_MATCH_COUNTDOWN,
  holdingFocus,
  createDefaultAudioCueState,
  type GraphicState,
  type GraphicDraft,
  type LibraryState,
} from '../shared/state'
import { checkReadiness } from '../shared/draft-validation.mjs'

export type Card = 'opening' | 'ending' | 'announcement'
export type Brand = {
  custom: boolean
  s16?: boolean
  print?: {
    mark?: string
    poster?: '回望' | '仰望' | '集结'
    openingArt?: string
    breakArt?: string
    endingArt?: string
    scores?: boolean
    sponsors?: 'event' | 'none' | 'season'
  }
  accent: string
  logo: string
  background: string
  opening: string
  ending: string
  announcement: string
  zero: string
}
export type Profile = {
  brand: Brand
  media: MediaConfig
  holding: GraphicDraft['holding']
  manual: boolean
  actions: BroadcastConfig['actions']
  pins: string[]
}
export type Studio = { book: SeasonBook; library: LibraryState; obs: BroadcastConfig; catalog: Track[] }
export type Scene = GraphicDraft & { brand: Brand; card?: Card; eventId: string; temporary?: boolean }
export type Live = GraphicState['live'] & Scene
export type Snapshot = {
  revision: number
  studio: Studio
  draft: Scene
  live: Live
  previous?: number
  previousLabel?: string
  clock: GraphicState['holdingCountdown']
  epoch: number
  versions: { at: number; match: SeasonEvent['matches'][number] }[]
}
export const captions: Record<string, string> = {
  today: '今日赛程',
  matchup: '本场对阵',
  bp: '地图 BP',
  holding: '中场休息',
  opening: '赛事开场',
  ending: '赛事结束',
  announcement: '临时公告',
}
export function outputLabel(live: Scene): string {
  const title = live.brand?.s16 && !live.card && live.template === 'holding'
    ? live.brand.print?.poster ?? '回望' : captions[live.card || live.template] ?? '播出画面'
  if (live.card) {
    const focus = live.brand?.s16 && live.card === 'opening' ? holdingFocus(live.holding, true) : undefined
    const pair = focus && focus.teamA.name + ' vs ' + focus.teamB.name
    return [title, live.season, pair, focus?.timeLabel].filter(Boolean).join(' · ')
  }
  if (live.template === 'today')
    return [title, live.dateLabel, live.todayMatchCount + ' 场'].filter(Boolean).join(' · ')
  if (live.template === 'holding') {
    const first = holdingFocus(live.holding, live.brand?.s16)
    const pair = first && first.teamA.name + ' vs ' + first.teamB.name
    return [title, pair, first?.timeLabel, live.holding.stageLabel].filter(Boolean).join(' · ')
  }
  const { teamA, teamB, date, time, bestOf } = live.match
  return [title, teamA.name + ' vs ' + teamB.name, date, time, bestOf].filter(Boolean).join(' · ')
}

export function differentOutput(live: Scene, prepared: Scene): boolean {
  if (live.eventId !== prepared.eventId) return true
  if (live.card && !live.brand?.s16) return false
  if (live.card || live.template === 'holding') {
    if (live.brand?.s16 && live.card !== 'ending' &&
      holdingFocus(live.holding, true)?.id !== holdingFocus(prepared.holding, true)?.id) return true
    const list = (value: Scene) =>
      value.holding.matches.slice(0, value.holding.matchCount).map((m) => [m.id, m.timeLabel, m.teamA.name, m.teamB.name])
    return JSON.stringify(list(live)) !== JSON.stringify(list(prepared))
  }
  const identity = (m: Scene['match']) =>
    [m.id, m.date, m.time, m.bestOf, [m.teamA.name, m.teamB.name].sort()]
  if (live.template === 'today') {
    const list = (value: Scene) => value.todayMatches.slice(0, value.todayMatchCount).map(identity)
    return JSON.stringify(list(live)) !== JSON.stringify(list(prepared))
  }
  return JSON.stringify(identity(live.match)) !== JSON.stringify(identity(prepared.match))
}

export const scenes: Record<string, GraphicDraft['template']> = {
  today: 'today',
  matchup: 'matchup',
  bp: 'bp',
  break: 'holding',
  opening: 'matchup',
  ending: 'matchup',
  announcement: 'matchup',
}
// These are local preview keys. Only the existing break action goes to the broadcast planner.
export const posters = { lookback: '回望', upward: '仰望', rally: '集结' } as const
export const holdingChoices: Record<string, string> = {
  opening: '赛事即将开始', ...posters, ending: '感谢观看',
}
export function isPosterPreview(key: unknown): key is keyof typeof posters {
  return typeof key === 'string' && Object.hasOwn(posters, key)
}
export function defaultPoster(brand: Brand) {
  return Object.keys(posters).find(key => isPosterPreview(key) && posters[key] === brand.print?.poster) ?? 'lookback'
}
export function previewScene(brand: Brand, requested: string, empty = false) {
  if (empty && (!brand.s16 || (requested !== 'break' && !Object.hasOwn(holdingChoices, requested)))) return 'opening'
  if (!brand.s16 && isPosterPreview(requested)) return 'break'
  return brand.s16 && requested === 'announcement' ? 'break' : requested
}

export function profileFor(event: SeasonEvent): Profile {
  return event.profile as Profile
}
export function profile(studio: Studio) {
  return profileFor(activeEvent(studio.book))
}
export function matchProfile(studio: Studio) {
  const event = activeEvent(studio.book)
  const base = profileFor(event)
  const current = event.matches.find((item) => item.id === event.currentId)
  if (!current?.customMedia && !current?.customSponsors) return base
  return {
    ...base,
    media: current.customMedia ?? base.media,
    holding: { ...base.holding, sponsors: current.customSponsors ?? base.holding.sponsors },
  }
}
export function immediateStop(studio: Studio | undefined, action: string) {
  if (action === 'emergency') return true
  if (!studio || !['hide', 'stop', 'mute'].includes(action)) return false
  const entry = matchProfile(studio).actions.find((item) => item.id === action)
  if (!entry) return true
  const [step] = entry.steps
  return entry.steps.length === 1 && step.kind === 'local' && step.action === action && step.delayMs === 0
}
export function usesSyncedOutput(studio: Studio, action: string) {
  const steps = matchProfile(studio).actions.find((item) => item.id === action)?.steps
  const display = (key: string) => key === 'show' || key === 'replay'
  return steps ? steps.some((step) => step.kind === 'local' && display(step.action)) : display(action)
}
function fixtureContext(studio: Studio) {
  const event = activeEvent(studio.book)
  const current = event.matches.find((item) => item.id === event.currentId)
  const fixture = current && [current.teamA, current.teamB, current.bestOf, current.date, current.time, current.disposition]
  return [event.id, event.currentId, fixture]
}
export function mixerContext(studio: Studio) {
  return [fixtureContext(studio), matchProfile(studio).media]
}
export function actionContext(studio: Studio, action: string) {
  const { actions, media } = matchProfile(studio)
  const steps = actions.find((item) => item.id === action)?.steps
  const targets = steps ? steps.map((step) => (step.kind === 'local' ? step.action : '')) : [action]
  if (!targets.every((key) => ['pause', 'victory', 'resume', 'stop', 'mute', 'unmute'].includes(key)))
    return studio
  const cues = targets.flatMap((key) =>
    key === 'pause' || key === 'victory' ? [[media.playlists[key], media.channels[key]]] : [],
  )
  return [fixtureContext(studio), steps, cues, media.fadeInMs, media.fadeOutMs]
}
export function appendUploads(atStart: Studio, latest: Studio, kind: Channel, items: Track[]) {
  const source = activeEvent(atStart.book)
  const custom = source.matches.find((m) => m.id === source.currentId)?.customMedia
  const dest = latest.book.events.find((e) => e.id === source.id)
  const match = custom && dest?.matches.find((m) => m.id === source.currentId)
  const original = dest && profileFor(dest)
  const media = custom ? match?.customMedia : original?.media
  const catalog = Array.from(new Map([...latest.catalog, ...items].map((t) => [t.url, t])).values())
  const studio = { ...latest, catalog }
  if (!dest || !media) return studio
  const all = [...tracks(media, kind), ...items]
  if (all.length > fileLimit(kind)) return studio
  const next = updateList(media, kind, all)
  const revised = match
    ? setMatch(dest, { ...match, customMedia: next })
    : { ...dest, profile: { ...original, media: next } }
  return { ...studio, book: updateEvent(latest.book, revised) }
}

export function initProfile(
  draft: GraphicDraft,
  custom: boolean,
  cues = createDefaultAudioCueState(),
): Profile {
  const holding = structuredClone(draft.holding)
  if (custom) holding.announcements = ['比赛将在倒计时结束后继续']
  return {
    holding,
    manual: false,
    media: createMediaConfig(draft, cues),
    actions: [],
    pins: ['today', 'matchup', 'bp', 'game', 'break'],
    brand: {
      custom,
      accent: '#ff5a00',
      logo: '',
      background: '',
      opening: '赛事即将开始',
      ending: '感谢观看',
      announcement: '',
      zero: '比赛即将开始',
    },
  }
}
function newProfile(base: GraphicDraft) {
  const settings = initProfile({ ...base, holding: createDefaultHoldingConfig(), bp: { ...base.bp, audio: { tracks: [] } } }, false)
  settings.brand.s16 = true
  settings.brand.print = { sponsors: 'season' }
  settings.holding.announcements = []
  settings.holding.countdownLabel = '距比赛继续'
  return settings
}

export function addProfiles(book: SeasonBook, base: GraphicDraft): SeasonBook {
  return {
    ...book,
    events: book.events.map((e) =>
      e.profile
        ? e
        : {
            ...e,
            profile: newProfile(base),
          },
    ),
  }
}
export function migrate(state: GraphicState, freshLibrary = false): Studio {
  const book = createBook(state.draft, state.library)
  const event = activeEvent(book)
  if (freshLibrary) event.season = 'S16'
  event.profile = freshLibrary ? newProfile(state.draft) : initProfile(state.draft, false, state.audioCues)
  return {
    book,
    library: state.library,
    obs: createBroadcastConfig(),
    catalog: [...Object.values(profileFor(event).media.playlists).flat(), ...profileFor(event).media.videos],
  }
}
export function scene(studio: Studio, base: GraphicDraft, requested: string): Scene {
  const action = isPosterPreview(requested) ? 'break' : requested
  const event = activeEvent(studio.book)
  const settings = matchProfile(studio)
  const item = event.matches.find((m) => m.id === event.currentId)
  const next = projectDraft(studio.book, { ...base, holding: settings.holding }, studio.library)
  const holding = settings.manual ? structuredClone(settings.holding) : next.holding
  if (settings.brand.s16) {
    // Follow the chosen page, including finished games. A manually pinned list
    // keeps its order but refreshes results and teams from the same event.
    const { date, matches: page } = schedulePage(event)
    if (!settings.manual && action === 'ending') {
      const day = event.matches.filter(m => !m.disposition && m.date === date)
      holding.dayTotal = day.length
      holding.dayFinished = day.filter(m => m.status === 'finished').length
    }
    holding.matches = holding.matches.map((row, i) => {
      const game = settings.manual ? event.matches.find(m => m.id === row.id && !m.disposition) : page[i]
      if (!game) return { ...row, enabled: false, status: 'upcoming', timeLabel: '待定',
        teamA: { id: 'empty-a', name: '待定 A' }, teamB: { id: 'empty-b', name: '待定 B' } }
      const { id, teamA, teamB, time, bestOf, status } = game
      const score = settings.brand.print?.scores && status === 'finished' && typeof game.score === 'string'
        ? /^(\d{1,2})\s*[:：-]\s*(\d{1,2})$/.exec(game.score.trim()) : null
      return { id, teamA, teamB, enabled: true, timeLabel: time || '待定', status, bestOf,
        scoreA: Number(score?.[1] ?? 0), scoreB: Number(score?.[2] ?? 0), showScore: !!score }
    })
    if (action === 'opening') {
      // A pinned page or a manual lineup need not start at the beginning of the day.
      const day = ordered(event.matches.filter(m => !m.disposition && m.date === date))
      const focus = holdingFocus(holding, true)
      const first = !settings.manual && !!date && !!focus && day[0]?.id === focus.id &&
        day.every(m => m.status === 'upcoming' && !!m.time)
      holding.countdownLabel = first ? FIRST_MATCH_COUNTDOWN : '距比赛开始'
    }
  } else if (!settings.manual) {
    const matches = ordered(event.matches)
    const index = matches.findIndex((m) => m.id === event.currentId)
    const future = matches
      .slice(Math.max(0, index))
      .filter((m) => m.status !== 'finished' && !m.disposition)
      .slice(0, 4)
    if (future.length) {
      holding.matchCount = future.length as 1 | 2 | 3 | 4
      future.forEach((m, i) => {
        const { id, teamA, teamB } = m
        const label = (m.date && m.date !== item?.date ? m.date.slice(5) + ' ' : '') + (m.time || '待定')
        holding.matches[i] = {
          id,
          teamA,
          teamB,
          enabled: true,
          scoreA: 0,
          scoreB: 0,
          status: 'upcoming',
          timeLabel: label,
        }
      })
    }
    holding.matches = holding.matches.map((m, i) => ({
      ...m,
      timeLabel: m.timeLabel || '待定',
      teamA: { ...m.teamA, name: m.teamA.name || '待定 A' + (i + 1) },
      teamB: { ...m.teamB, name: m.teamB.name || '待定 B' + (i + 1) },
    }))
  }
  holding.videos = settings.media.videos
  holding.videoAudioEnabled = settings.media.holdingSource === 'video'
  const card = ['opening', 'ending', 'announcement'].includes(action) ? (action as Card) : undefined
  const template = scenes[action] ?? 'matchup'
  if (template !== 'bp' && item?.bpFirst === 'teamB' && next.bp.maps[0]?.name)
    [next.match.teamA, next.match.teamB] = [next.match.teamB, next.match.teamA]
  const synced = syncDraftWithLibrary({ ...next, holding }, studio.library)
  if (settings.brand.s16) {
    // Translate inherited defaults only in the output snapshot, never in the event library.
    if (synced.season === 'CSPL S15') synced.season = 'CSPL S16'
    synced.holding.announcements = synced.holding.announcements.map((line) =>
      line === '感谢观看 CSPL S15' ? '感谢观看 CSPL S16' : line,
    )
    const sponsors = settings.brand.print?.sponsors
    if (sponsors === 'none' || sponsors === 'season') {
      synced.holding.sponsors = synced.holding.sponsors.map(({ id }) => ({ id, logo: '' }))
      synced.holding.sponsorTitle = ''
    }
  }
  // Archive selection never erases the operator's custom logo, colour or background.
  let brand = settings.brand.s16 === false && !settings.brand.custom
    ? { ...settings.brand, logo: '', background: '', accent: '#ff5a00' } : settings.brand
  // A replacement belongs to the configured poster. Previewing another one must neither
  // cover that poster with the replacement nor overwrite any saved event settings.
  if (brand.s16 && isPosterPreview(requested) && requested !== defaultPoster(brand)) {
    const print = { ...brand.print, poster: posters[requested] }
    delete print.breakArt
    brand = { ...brand, print }
  }
  if (brand.s16 === false && !brand.custom && synced.season === 'CSPL S16') synced.season = 'CSPL S15'
  return { ...synced, template, card, brand, eventId: event.id, temporary: item?.temporary }
}
export function validateScene(data: Scene, exists: (s: string) => boolean) {
  const warnings: { message: string }[] = []
  const cardErrors: string[] = []
  if (data.brand?.s16) {
    const art = data.brand.print
    const poster = data.card || data.template === 'holding'
    const wall = data.card === 'opening' ? art?.openingArt : data.card === 'ending' ? art?.endingArt : art?.breakArt
    if (art?.mark && !exists(art.mark)) warnings.push({ message: '赛事标志引用文件缺失' })
    if (poster && wall && !exists(wall)) warnings.push({ message: '挂机底图引用文件缺失' })
    if (poster && data.holding.sponsors.some(s => s.logo && !exists(s.logo)))
      warnings.push({ message: '赞助商标志引用文件缺失' })
    if (data.card) {
      // Event cards share the visible rows with the break, not the video or timer controls.
      const rows = checkReadiness(data, 'holding', exists)
      const visible = (issue: { path: string }) => {
        const row = /^holding\.matches\.(\d+)\./.exec(issue.path)
        return row && data.holding.matches[Number(row[1])]?.enabled
      }
      const title = captions[data.card]
      for (const issue of rows.issues.filter(visible)) cardErrors.push(issue.message.replace('中场', title))
      for (const issue of rows.warnings.filter(visible)) warnings.push({ message: issue.message.replace('中场', title) })
    }
  }
  if (data.card) {
    if (!data.brand[data.card].trim() || !data.season.trim()) cardErrors.unshift('请补全赛事名称与画面文案')
    return { valid: !cardErrors.length, errors: cardErrors, warnings }
  }
  const temp = data.temporary && !data.match.time
  const input = temp ? { ...data, match: { ...data.match, time: '00:00' } } : data
  const result = checkReadiness(input, input.template, exists)
  const errors = result.errors.map((message) => message.replaceAll('挂机图', '中场画面'))
  if (data.template === 'bp' && !data.bp.maps[0]?.name)
    return { ...result, valid: false, errors: ['请先为本场导入完整 BP，并核对赛事七图池'] }
  return { ...result, errors, warnings: [...result.warnings, ...warnings] }
}

export const ALL_CANCELLED_TODAY_ERROR = '当前赛事全部场次已取消，没有可播赛程，请到「赛程」核实安排'

export function todayScheduleErrors(
  event: SeasonEvent,
  result: ReturnType<typeof validateScene>,
): string[] {
  if (
    !event.matches.length ||
    schedulePage(event).matches.length ||
    !event.matches.every((match) => match.disposition === 'cancelled')
  )
    return result.errors
  const nonPlaceholder =
    'issues' in result
      ? [
          ...new Set(
            result.issues
              .filter((issue) => !issue.path.startsWith('todayMatches.'))
              .map((issue) => issue.message.replaceAll('挂机图', '中场画面')),
          ),
        ]
      : []
  return [...nonPlaceholder, ALL_CANCELLED_TODAY_ERROR]
}
