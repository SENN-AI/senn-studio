import { validateDraftForTemplate } from '../src/shared/draft-validation.mjs'

/**
 * @typedef {Record<string, any>} LooseRecord
 */

/** @type {(values: unknown, check: (value: any) => unknown) => boolean} */
const list = (values, check) => Array.isArray(values) && values.every(check)
/** @type {(value: unknown) => boolean} */
const text = (value) => typeof value === 'string'
/** @type {(v: unknown) => boolean} */
const optionalText = (v) => v === undefined || text(v)
/** @type {(t: any) => boolean} */
const team = (t) =>
  text(t?.name) && ['logo', 'shortName', 'displayName', 'alternate'].every((k) => optionalText(t[k]))
/** @type {(brand: any) => boolean} */
const validBrand = (brand) =>
  brand &&
  typeof brand.custom === 'boolean' &&
  (brand.s16 === undefined || (typeof brand.s16 === 'boolean' && !(brand.s16 && brand.custom))) &&
  (brand.print === undefined || (brand.print && typeof brand.print === 'object' && !Array.isArray(brand.print) &&
    optionalText(brand.print.mark) &&
    ['openingArt', 'breakArt', 'endingArt'].every(k => optionalText(brand.print[k])) &&
    [undefined, '回望', '仰望', '集结'].includes(brand.print.poster) &&
    [undefined, true, false].includes(brand.print.scores) &&
    [undefined, 'event', 'none', 'season'].includes(brand.print.sponsors))) &&
  ['accent', 'logo', 'background', 'opening', 'ending', 'announcement', 'zero'].every((k) => text(brand[k]))
/** @type {(m: any) => boolean} */
const match = (m) => text(m?.id) && team(m.teamA) && team(m.teamB)
/** @type {(s: any) => boolean} */
const sponsor = (s) => text(s?.id) && text(s.logo)
/** @type {(items: any) => boolean} */
const sponsors = (items) => list(items, sponsor) && items.length === 3
/** @type {(t: any) => boolean} */
const track = (t) => text(t?.id) && text(t.name) && text(t.url)
const channelNames = ['pause', 'victory', 'bp', 'holding', 'effect', 'video']
/** @param {any} media @returns {boolean} */
function validMedia(media) {
  return (
    list(media?.videos, track) &&
    ['music', 'silent', 'video'].includes(media.holdingSource) &&
    channelNames.every((kind) => {
      const settings = media.channels?.[kind]
      return (
        Number.isFinite(settings?.volume) &&
        typeof settings.muted === 'boolean' &&
        text(settings.mode) &&
        (kind === 'video' || list(media.playlists?.[kind], track))
      )
    })
  )
}

/** @param {any} holding @returns {boolean} */
function validHolding(holding) {
  return (
    list(
      holding?.matches,
      (m) =>
        match(m) &&
        text(m.timeLabel) && optionalText(m.bestOf) &&
        [undefined, true, false].includes(m.showScore) &&
        text(m.status) &&
        Number.isInteger(m.scoreA) &&
        Number.isInteger(m.scoreB),
    ) &&
    [1, 2, 3, 4].includes(holding.matchCount) &&
    [holding.dayTotal, holding.dayFinished].every(n => n === undefined || (Number.isSafeInteger(n) && n >= 0)) &&
    Number.isInteger(holding.countdownDurationSeconds) &&
    typeof holding.videoAudioEnabled === 'boolean' &&
    holding.matches.length === 4 &&
    list(holding.announcements, text) &&
    sponsors(holding.sponsors) &&
    list(holding.videos, track) &&
    ['headline', 'stageLabel', 'countdownLabel', 'sponsorTitle'].every((field) => text(holding[field]))
  )
}

/**
 * @param {{
 *   book?: { events?: Array<Record<string, any>>, activeId?: unknown }
 *   obs?: unknown
 *   catalog?: unknown
 *   library?: { teams?: unknown, maps?: unknown }
 * }} studio
 */
export function validateStudio(studio) {
  const book = studio?.book
  if (
    !Array.isArray(book?.events) ||
    !book.events.some((e) => e?.id === book.activeId) ||
    !studio.obs ||
    !list(studio.catalog, track) ||
    !list(studio.library?.teams, team) ||
    !list(studio.library?.maps, (m) => text(m?.id) && text(m.name))
  )
    throw Error('赛事资料库损坏')
  for (const event of book.events) {
    const p = event?.profile
    if (
      !validBrand(p?.brand) ||
      !validHolding(p.holding) ||
      !validMedia(p.media) ||
      !list(p.actions, (a) => text(a?.id) && Array.isArray(a.steps)) ||
      !list(p.pins, text) ||
      !list(event.mapIds, text) ||
      !list(event.teamIds, text) ||
      !list(
        event.matches,
        (m) =>
          match(m) &&
          text(m.time) &&
          optionalText(m.date) &&
          optionalText(m.stage) &&
          (m.customMedia === undefined || validMedia(m.customMedia)) &&
          (m.customSponsors === undefined || sponsors(m.customSponsors)),
      )
    )
      throw Error('赛事包装或素材设置损坏')
  }
}

/** @param {any} snapshot @returns {boolean} */
function validProgram(snapshot) {
  if (!optionalText(snapshot.season) || !optionalText(snapshot.dayLabel)) return false
  if (snapshot.card !== undefined && snapshot.card !== null)
    return (
      snapshot.template === 'matchup' &&
      ['opening', 'ending', 'announcement'].includes(snapshot.card) &&
      validBrand(snapshot.brand) &&
      !!snapshot.brand[snapshot.card].trim() &&
      text(snapshot.season) && !!snapshot.season.trim()
    )
  if (snapshot.template === 'today')
    return (
      (snapshot.todayMatchCount === undefined || [1, 2, 3, 4].includes(snapshot.todayMatchCount)) &&
      list(snapshot.todayMatches, (m) => match(m) && text(m.time)) &&
      snapshot.todayMatches.length === 4
    )
  if (snapshot.template === 'holding') return true
  if (!text(snapshot.match?.time) || !['BO1', 'BO3', 'BO5'].includes(snapshot.match.bestOf)) return false
  if (snapshot.template === 'bp')
    return (
      list(snapshot.bp?.maps, (map) => text(map?.name) && optionalText(map.image)) &&
      snapshot.bp.maps.length === 7 &&
      snapshot.bp.mode === snapshot.match.bestOf &&
      !!snapshot.bp.sideChoices && Object.values(snapshot.bp.sideChoices).every(text)
    )
  return snapshot.template === 'matchup'
}

/** @param {any} snapshot @returns {boolean} */
export function canRestore(snapshot) {
  if (!snapshot?.revision || !match(snapshot.match) || !validHolding(snapshot.holding) || !validProgram(snapshot))
    return false
  if (snapshot.card) return true
  const draft = snapshot.temporary && !snapshot.match.time
    ? { ...snapshot, match: { ...snapshot.match, time: '00:00' } }
    : snapshot
  return validateDraftForTemplate(draft).valid
}

/** @param {string} text @returns {LooseRecord} */
export function readState(text) {
  return validateState(JSON.parse(text.replace(/^\uFEFF/, '')))
}
/**
 * @param {LooseRecord} data
 * @returns {LooseRecord}
 */
export function validateState(data) {
  if (!data?.draft?.match || !data.live?.match || !Array.isArray(data.draft.todayMatches))
    throw Error('资料结构异常，请从备份恢复')
  if (!match(data.live.match) || !match(data.draft.match)) throw Error('当前对阵资料损坏，请从备份恢复')
  if (!validProgram(data.live)) throw Error('已同步画面资料损坏，请从备份恢复')
  if (data.schema !== undefined && data.schema !== 1) throw Error('资料版本不支持')
  if (!data.studio && data.schema === undefined) return data
  if (data.schema !== 1 || !Number.isSafeInteger(data.studioRevision) || !data.history)
    throw Error('资料版本或赛事结构无效')
  validateStudio(data.studio)
  for (const snapshot of [data.draft, data.live, data.previousLive]) {
    if (snapshot?.brand !== undefined && !validBrand(snapshot.brand)) throw Error('画面包装损坏')
    if (snapshot && !validHolding(snapshot.holding)) throw Error('画面中的中场配置损坏')
  }
  for (const media of [data.liveMedia, data.previousMedia]) {
    if (media && !validMedia(media)) throw Error('播出素材设置损坏')
  }
  return data
}
/** @param {string} path @returns {boolean} */
export function mediaPath(path) {
  return /^\/(videos\/)?[^/\\]+\.(png|jpe?g|webp|mp3|wav|ogg|mp4|webm)$/i.test(path)
}
