import { createHash, randomUUID } from 'node:crypto'
import { chooseCurrent, nextMatchId } from '../../src/season/model.ts'
import { matchProfile } from '../../src/director/model.ts'
import { getHoldingRemainingSeconds } from '../../src/shared/state.ts'
import { available } from '../../src/media/model.ts'
import { programFingerprint, templateChannels } from '../director/air.mjs'

/**
 * @typedef {import('../../src/director/model.ts').Studio} Studio
 * @typedef {import('../../src/director/model.ts').Scene} Scene
 * @typedef {import('../../src/director/model.ts').Live} Live
 * @typedef {import('../../src/shared/state.ts').GraphicDraft} GraphicDraft
 * @typedef {import('../../src/media/model.ts').MediaConfig} MediaConfig
 * @typedef {import('../../src/media/model.ts').Channel} Channel
 * @typedef {import('../../src/shared/state.ts').Match} Match
 * @typedef {{ state?: string, volume?: number, muted?: boolean, id?: string }} DeskMediaChannel
 * @typedef {{
 *   muted?: boolean
 *   channels: Partial<Record<Channel, DeskMediaChannel>>
 * }} DeskMediaStatus
 * @typedef {{
 *   status: () => { media: DeskMediaStatus | null, receipt: { at: number } | null }
 *   confirmed: (mediaReady: (status: DeskMediaStatus) => boolean) => boolean
 *   channels: () => Record<Channel, import('../../src/media/model.ts').Settings>
 *   itemMuted: (kind: import('../../src/media/model.ts').AudioChannel, id: string) => boolean
 * }} DeskOutput
 * @typedef {{
 *   studio: Studio
 *   studioRevision: number
 *   draft: GraphicDraft
 *   live: Live
 *   liveMedia?: MediaConfig | null
 *   holdingCountdown: import('../../src/shared/state.ts').HoldingCountdown
 * }} DeskState
 * @typedef {{
 *   studio: Studio
 *   draft: GraphicDraft
 *   studioRevision: number
 *   live: Scene & { visible: boolean, revision: number }
 * }} CheckState
 * @typedef {{ draft: Scene, errors: string[], warnings: string[] }} CheckOutput
 * @typedef {{ a: string, b: string, time: string, date: string, bo: string }} Fixture
 * @typedef {{
 *   studio: Studio
 *   event: string | undefined
 *   match: string | undefined
 *   fixture: Fixture | undefined
 *   revision: number
 *   proofs: Record<string, string>
 *   fingerprints: Record<string, string>
 *   media: MediaConfig
 *   cues: string[]
 *   actions: string[]
 *   notes: string[]
 * }} Slot
 * @typedef {{
 *   at: number
 *   play?: 'pause' | 'victory'
 *   silent?: boolean
 *   stop?: 'pause' | 'victory'
 *   required?: Channel[]
 * }} PendingCommand
 */

/** @type {Record<string, string>} */
const names = { matchup: '本场对阵', bp: '地图 BP', break: '中场计时' }
/** @type {(value: unknown) => string} */
const digest = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
/** @type {(m: Match) => Fixture} */
const identity = (m) => ({ a: m.teamA.name, b: m.teamB.name, time: m.time, date: m.date, bo: m.bestOf })
/** @type {(live: { eventId: string, match: { id: string } }, slot: { event?: string, match?: string }) => boolean} */
const same = (live, slot) => live.eventId === slot.event && live.match.id === slot.match
/** @type {(media: DeskMediaStatus | null | undefined) => 'pause' | 'victory' | undefined} */
const cue = (media) =>
  /** @type {Array<'pause' | 'victory'>} */ (['pause', 'victory']).find((k) =>
    /** @type {Array<unknown>} */ (['playing', 'loading']).includes(media?.channels?.[k]?.state))

/**
 * @param {{
 *   get: () => DeskState
 *   check: (action: string, state: CheckState) => CheckOutput
 *   output: DeskOutput
 *   clock: (input: { action?: string, seconds?: number }) => void
 *   broadcast: { status: () => { busy: string | boolean }, cancelActive: (reason: string) => void }
 *   publish: (action: string, studio: Studio) => void
 *   hide: (emergency: boolean) => void
 *   mix: (action: string, media?: MediaConfig, volume?: number) => void
 *   failed: () => boolean
 *   exists: (url: string) => boolean
 * }} context
 */
export function remoteDesk({ get, check, output, clock, broadcast, publish, hide, mix, failed, exists }) {
  /** @type {Slot | undefined} */
  let current
  /** @type {Slot | null | undefined} */
  let next
  /** @type {{ id: string, until: number } | undefined} */
  let confirmation
  /** @type {PendingCommand | undefined} */
  let pending
  /** @type {number | undefined} */
  let volume
  let stopped = false,
    generation = 0,
    last = '',
    confirmedAt = 0
  const invalidate = () => {
    generation++
    confirmation = undefined
  }
  function clear() {
    invalidate()
    current = next = volume = undefined
    last = ''
  }
  function sync() {
    if (current && current.revision !== get().studioRevision) clear()
    if (get().live.visible) stopped = false
    if (confirmation && confirmation.until <= Date.now()) confirmation = undefined
  }
  /**
   * @param {Studio} studio
   * @returns {Slot}
   */
  function inspect(studio) {
    const s = get()
    const source = { ...s, studio, live: { ...s.live, visible: false } }
    /** @type {string[]} */
    const actions = []
    /** @type {string[]} */
    const notes = []
    /** @type {Record<string, string>} */
    const proofs = {}
    /** @type {Record<string, string>} */
    const fingerprints = {}
    const media = matchProfile(studio).media
    /** @type {Fixture | undefined} */
    let fixture
    /** @type {string | undefined} */
    let match
    /** @type {string | undefined} */
    let event
    for (const [action, label] of Object.entries(names)) {
      const { draft, errors, warnings } = check(action, source)
      fingerprints[action] = programFingerprint(draft, media)
      const channels = templateChannels(draft.template, media)
      if (channels.some((kind) => available(media, kind).some((item) => !exists(item.url))))
        errors.push('配置的播放素材缺失，暂不放行')
      if (action === 'matchup') {
        fixture = identity(draft.match)
        match = draft.match.id
        event = draft.eventId
      }
      if (!errors.length) actions.push(action)
      notes.push(...(errors.length ? errors : warnings).map((w) => label + ' · ' + w))
      proofs[action] = digest([fingerprints[action], errors, warnings])
    }
    /** @type {Array<'pause' | 'victory'>} */
    const cues = /** @type {Array<'pause' | 'victory'>} */ (['pause', 'victory']).filter((k) => {
      const list = available(media, k)
      const valid = list.every((t) => exists(t.url))
      if (!valid) notes.push((k === 'pause' ? '暂停曲' : '胜局曲') + ' · 文件缺失，暂不放行')
      return list.length && valid
    })
    return {
      studio,
      event,
      match,
      fixture,
      revision: s.studioRevision,
      proofs,
      fingerprints,
      media,
      cues,
      actions,
      notes,
    }
  }
  function following() {
    const studio = current?.studio ?? get().studio
    const id = nextMatchId(studio.book)
    return id ? inspect({ ...studio, book: chooseCurrent(studio.book, id) }) : null
  }
  /**
   * @param {Slot | null | undefined} slot
   * @returns {{ fixture: Fixture | undefined, actions: string[], notes: string[], cues: string[], scope: string } | null}
   */
  function describe(slot) {
    if (!slot) return null
    const { fixture, actions, notes, cues, proofs } = slot
    return { fixture, actions, notes, cues, scope: digest([proofs, cues, generation]) }
  }
  function preview() {
    sync()
    const { studio, studioRevision } = get()
    return {
      revision: studioRevision,
      approved: !!current,
      allowed: !!next,
      current: describe(current ?? inspect(studio)),
      next: current ? describe(following()) : null,
      last,
    }
  }
  /**
   * @param {Slot | null | undefined} slot
   * @param {unknown} revision
   * @param {unknown} scope
   */
  function validate(slot, revision, scope) {
    if (
      !slot ||
      slot.revision !== revision ||
      (/** @type {{ scope: string }} */ (describe(slot))).scope !== scope ||
      !slot.actions.includes('matchup') ||
      failed()
    )
      throw Error('场次或素材已变化，请重新核对可播版本')
  }
  function status() {
    const { live, holdingCountdown: timer } = get()
    const { media, receipt } = output.status()
    const playing = cue(media)
    const conflict = live.visible && current && !same(live, current)
    const confirmed = output.confirmed((status) => {
      const pendingPlay = pending?.play
      const pendingRequired = pending?.required
      const pendingSilent = pending?.silent
      const pendingStop = pending?.stop
      if (pendingPlay && status.channels[pendingPlay]?.state !== 'playing') return false
      if (pendingRequired?.some((kind) => status.channels[kind]?.state !== 'playing')) return false
      if (pendingSilent && (status.channels.pause || status.channels.victory)) return false
      if (pendingStop && status.channels[pendingStop]) return false
      return cue(status) === playing
    })
    if (confirmed) {
      pending = undefined
      if (receipt) confirmedAt = receipt.at
    }
    const template = live.template === 'holding' ? 'break' : live.template
    const old =
      live.visible &&
      current &&
      !conflict &&
      !live.card &&
      Object.hasOwn(names, template) &&
      programFingerprint(live, get().liveMedia) !== current.fingerprints[template]
    const scene = !live.visible
      ? stopped
        ? 'emergency'
        : 'game'
      : conflict || live.card || !current
        ? 'desktop'
        : old
          ? 'old'
          : template
    const channels = playing ? output.channels() : current?.media.channels
    const pause = volume ?? channels?.pause.volume,
      victory = volume ?? channels?.victory.volume
    const locked = !current || !!conflict || failed() || !!broadcast.status().busy
    const reason = !current
      ? '版本已变，请在电脑重新授权'
      : conflict
        ? '另一场正在输出，请用电脑接管'
        : locked
          ? '请在电脑核对当前操作'
          : ''
    return {
      confirmed,
      confirmedAt,
      locked,
      reason,
      scene,
      playing,
      clock: timer,
      muted:
        !!media?.muted ||
        !!(playing && channels && media && (channels[playing].muted || output.itemMuted(playing, media.channels[playing]?.id ?? ''))),
      mediaPending: !!(pending?.play || pending?.required?.length),
      volume: playing && channels ? channels[playing].volume : pause,
      levels: !playing && pause !== victory ? [pause, victory] : undefined,
      waiting: !!pending && Date.now() - pending.at < 2000,
    }
  }
  function state() {
    sync()
    const s = status()
    if (s.locked || !s.confirmed) confirmation = undefined
    return {
      ...s,
      generation,
      fixture: current?.fixture,
      next: next?.fixture,
      confirm: confirmation?.id,
      actions: current?.actions ?? [],
      cues: current?.cues ?? [],
    }
  }
  /** @param {string} action @returns {boolean} */
  function adjust(action) {
    const c = get().holdingCountdown
    const seconds = getHoldingRemainingSeconds(c)
    if (action === 'toggle') {
      if (!seconds) return false
      clock({
        action: c.status === 'running' ? 'pause' : c.status === 'paused' ? 'resume' : 'start',
        seconds,
      })
    } else {
      const delta = action === 'plus' ? 60 : -60
      if ((delta < 0 && !seconds) || (delta > 0 && seconds >= 604800)) return false
      if (['idle', 'complete'].includes(c.status))
        clock({ action: 'prepare', seconds: Math.min(604800, Math.max(0, seconds + delta)) })
      else clock({ action: 'adjust', seconds: delta })
    }
    return true
  }
  /**
   * @param {{ action?: unknown, generation?: unknown, value?: unknown, confirm?: unknown }} command
   * @returns {boolean | { generation: number } | { review: boolean }}
   */
  function perform({ action, generation: seen, value, confirm }) {
    sync()
    if (typeof action !== 'string') return false
    if (action === 'emergency') {
      broadcast.cancelActive('手机紧急停止已取消操作')
      invalidate()
      hide(true)
      stopped = true
      last = '紧急停止'
      pending = { at: Date.now(), silent: true }
      return { generation }
    }
    const s = status()
    if (!current || seen !== generation || s.locked || !s.confirmed) return false
    if (action === 'inspect' && next) {
      confirmation = { id: randomUUID(), until: Date.now() + 30000 }
      return { review: true }
    }
    if (action === 'cancel') {
      confirmation = undefined
      return { review: true }
    }
    if (confirmation && action !== 'next') return false
    /** @type {string | undefined} */
    let label
    /** @type {'pause' | 'victory' | undefined} */
    let play
    /** @type {boolean | undefined} */
    let silent
    /** @type {'pause' | 'victory' | undefined} */
    let stop
    /** @type {Channel[] | undefined} */
    let required
    try {
      if (action === 'next' || current.actions.includes(action)) {
        const cross = action === 'next'
        if (cross && (!next || !confirmation || confirm !== confirmation.id)) return false
        if (!cross && s.scene === action) return false
        const slot = cross ? next : current
        if (!slot) return false
        const target = cross ? 'matchup' : action
        const fresh = inspect(slot.studio)
        if (fresh.proofs[target] !== slot.proofs[target] || !fresh.actions.includes(target)) return false
        publish(target, slot.studio)
        const { live } = get()
        if (live.template !== 'bp' || !live.bpPlayback?.audioSuppressed) {
          required = templateChannels(live.template, slot.media).filter(
            (kind) => available(slot.media, kind).length,
          )
        }
        if (cross) {
          current = slot
          next = volume = undefined
          mix('stop')
          silent = true
        }
        stopped = false
        label = cross ? '播出下一场' : names[action]
      } else if (action === 'game') {
        if (s.scene === 'game' && !s.playing) return false
        hide(false)
        mix('game')
        silent = true
        stopped = false
        label = '进入比赛'
      } else if (['toggle', 'minus', 'plus'].includes(action)) {
        if (s.scene !== 'break' || !adjust(action)) return false
        label = '调整中场计时'
      } else if (action === 'volume' && !stopped) {
        if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 100) return false
        volume = value
        mix('volume', current.media, volume)
        label = '提示音量 ' + volume + '%'
      } else if (!stopped && ['stop:pause', 'stop:victory'].includes(action)) {
        stop = /** @type {'pause' | 'victory'} */ (action.split(':')[1])
        if (!current.cues.includes(stop)) return false
        mix(action)
        label = stop === 'pause' ? '停止暂停曲' : '停止胜局曲'
      } else if (!stopped && current.cues.includes(/** @type {'pause' | 'victory'} */ (action))) {
        if (s.playing === action || !inspect(current.studio).cues.includes(/** @type {'pause' | 'victory'} */ (action))) return false
        play = /** @type {'pause' | 'victory'} */ (action)
        mix(play, current.media, volume)
        label = action === 'pause' ? '播放暂停曲' : '播放胜局曲'
      } else return false
    } catch {
      invalidate()
      last = '操作失败，请检查资料、素材及写入权限'
      return false
    }
    invalidate()
    last = label
    pending = { at: Date.now(), play, silent, stop, required }
    return { generation }
  }
  return {
    clear,
    preview,
    state,
    perform,
    disconnect() {
      confirmation = undefined
    },
    /** @param {unknown} revision @param {unknown} scope */
    grant(revision, scope) {
      const slot = inspect(get().studio)
      validate(slot, revision, scope)
      current = slot
      invalidate()
    },
    /** @param {boolean} allow @param {unknown} revision @param {unknown} scope */
    next(allow, revision, scope) {
      sync()
      if (!current) throw Error('版本已变化，请重新配对')
      const slot = allow ? following() : undefined
      if (allow) validate(slot, revision, scope)
      next = slot
      invalidate()
    },
    /** @param {string} action */
    desktop(action) {
      invalidate()
      if (['emergency', 'game', 'stop', 'resume'].includes(action)) pending = undefined
      if (action === 'emergency') stopped = true
      else if (get().live.visible || ['game', 'pause', 'victory', 'resume'].includes(action)) stopped = false
      if (action === 'mixer') volume = undefined
      sync()
    },
  }
}
