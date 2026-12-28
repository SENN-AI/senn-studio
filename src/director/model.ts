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
  createDefaultAudioCueState,
  type GraphicState,
  type GraphicDraft,
  type LibraryState,
} from '../shared/state'
import { checkReadiness } from '../shared/draft-validation.mjs'

export type Card = 'opening' | 'ending' | 'announcement'
export type Brand = {
  custom: boolean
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
  const title = captions[live.card || live.template] ?? '播出画面'
  if (live.card) return [title, live.season].filter(Boolean).join(' · ')
  if (live.template === 'today')
    return [title, live.dateLabel, live.todayMatchCount + ' 场'].filter(Boolean).join(' · ')
  if (live.template === 'holding') {
    const first = live.holding.matches[0]
    const pair = first && first.teamA.name + ' vs ' + first.teamB.name
    return [title, pair, first?.timeLabel, live.holding.stageLabel].filter(Boolean).join(' · ')
  }
  const { teamA, teamB, date, time, bestOf } = live.match
  return [title, teamA.name + ' vs ' + teamB.name, date, time, bestOf].filter(Boolean).join(' · ')
}

export function differentOutput(live: Scene, prepared: Scene): boolean {
  if (live.eventId !== prepared.eventId) return true
  if (live.card) return false
  if (live.template === 'holding') {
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
export function addProfiles(book: SeasonBook, base: GraphicDraft): SeasonBook {
  return {
    ...book,
    events: book.events.map((e) =>
      e.profile
        ? e
        : {
            ...e,
            profile: initProfile(
              { ...base, holding: createDefaultHoldingConfig(), bp: { ...base.bp, audio: { tracks: [] } } },
              true,
            ),
          },
    ),
  }
}
export function migrate(state: GraphicState): Studio {
  const book = createBook(state.draft, state.library)
  const event = activeEvent(book)
  event.profile = initProfile(state.draft, false, state.audioCues)
  return {
    book,
    library: state.library,
    obs: createBroadcastConfig(),
    catalog: [...Object.values(profileFor(event).media.playlists).flat(), ...profileFor(event).media.videos],
  }
}
export function scene(studio: Studio, base: GraphicDraft, action: string): Scene {
  const event = activeEvent(studio.book)
  const settings = matchProfile(studio)
  const item = event.matches.find((m) => m.id === event.currentId)
  const next = projectDraft(studio.book, { ...base, holding: settings.holding }, studio.library)
  const holding = settings.manual ? structuredClone(settings.holding) : next.holding
  if (!settings.manual) {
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
  return { ...synced, template, card, brand: settings.brand, eventId: event.id, temporary: item?.temporary }
}
export function validateScene(data: Scene, exists: (s: string) => boolean) {
  if (data.card) {
    const errors = data.brand[data.card].trim() && data.season.trim() ? [] : ['请补全赛事名称与画面文案']
    return { valid: !errors.length, errors, warnings: [] as { message: string }[] }
  }
  const temp = data.temporary && !data.match.time
  const input = temp ? { ...data, match: { ...data.match, time: '00:00' } } : data
  const result = checkReadiness(input, input.template, exists)
  const errors = result.errors.map((message) => message.replaceAll('挂机图', '中场画面'))
  if (data.template === 'bp' && !data.bp.maps[0]?.name)
    return { ...result, valid: false, errors: ['请先为本场导入完整 BP，并核对赛事七图池'] }
  return { ...result, errors }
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
