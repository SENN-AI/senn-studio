import { randomUUID } from 'node:crypto'
import { createDefaultState } from '../../src/shared/state.ts'
import { available, createMediaConfig } from '../../src/media/model.ts'
import { contentFingerprint, programStyle, posterContent } from '../../src/shared/draft-content.mjs'

/**
 * @typedef {import('../../src/media/model.ts').Channel} Channel
 * @typedef {import('../../src/media/model.ts').MediaConfig} MediaConfig
 * @typedef {import('../../src/media/model.ts').MediaStatus} MediaStatus
 * @typedef {import('../../src/media/model.ts').AudioChannel} AudioChannel
 * @typedef {import('../../src/media/model.ts').Settings} Settings
 * @typedef {import('../../src/shared/state.ts').GraphicDraft} GraphicDraft
 * @typedef {import('../../src/shared/state.ts').TemplateName} TemplateName
 * @typedef {import('../../src/shared/state.ts').HoldingCountdown} HoldingCountdown
 * @typedef {import('../../src/director/model.ts').Scene} Scene
 * @typedef {import('../../src/director/model.ts').Live} Live
 * @typedef {{
 *   receipt: { signal: number, delay: number | null, at: number, fps: number, revision: number, error: string } | null
 *   media: MediaStatus | null
 *   command: string | null
 *   applied: boolean
 * }} OutputClient
 */

/**
 * @param {TemplateName} template
 * @param {MediaConfig} media
 * @returns {Array<'bp' | 'video' | 'holding'>}
 */
export function templateChannels(template, media) {
  if (template === 'bp') return ['bp']
  if (template !== 'holding') return []
  return media.holdingSource === 'music' ? ['video', 'holding'] : ['video']
}

/**
 * @param {GraphicDraft} draft
 * @param {MediaConfig | null | undefined} media
 * @returns {string}
 */
export function programFingerprint(draft, media) {
  const template = draft.template
  const content = contentFingerprint(draft)
  if (!media || !['bp', 'holding'].includes(template)) return content
  const channels = templateChannels(template, media).map(kind => [media.channels[kind], available(media, kind)])
  const selection = template === 'holding' ? [media.videoGroup, media.holdingSource] : []
  return JSON.stringify([content, selection, channels, media.fadeInMs, media.fadeOutMs])
}

/**
 * @param {Live} live
 */
export function program(live) {
  const { visible, template, revision, card, brand, season, dayLabel } = live
  if (!visible) return { visible, template, revision }
  const style = programStyle(brand, template, card)
  const base = { visible, template, revision, season, brand: style }
  if (card && brand.s16) return { ...base, card, holding: posterContent(live),
    brand: { ...style, [card]: brand[card], zero: card === 'ending' ? undefined : brand.zero } }
  if (card) return { ...base, card, dayLabel, brand: { ...style, [card]: brand[card] } }
  if (template === 'today')
    return {
      ...base,
      todayMatchCount: live.todayMatchCount,
      todayMatches: live.todayMatches.slice(0, live.todayMatchCount),
    }
  if (template === 'holding')
    return {
      ...base,
      brand: { ...style, zero: brand?.zero },
      holding: { ...live.holding, matches: live.holding.matches.slice(0, live.holding.matchCount) },
    }
  if (template === 'bp')
    return {
      ...base,
      match: live.match,
      bpPlayback: live.bpPlayback,
      bp: { ...live.bp, audio: { tracks: [] } },
    }
  return { ...base, match: live.match }
}
/** @returns {MediaConfig} */
export function emptyPlayback() {
  const state = createDefaultState()
  return createMediaConfig(state.draft, state.audioCues)
}
/**
 * @param {MediaConfig} old
 * @param {MediaConfig} config
 * @param {TemplateName} template
 * @returns {MediaConfig}
 */
export function forTemplate(old, config, template) {
  /** @type {MediaConfig} */
  const next = {
    ...old,
    playlists: { ...old.playlists, bp: [], holding: [] },
    videos: [],
    channels: { ...old.channels },
    fadeInMs: config.fadeInMs,
    fadeOutMs: config.fadeOutMs,
  }
  if (template === 'holding') {
    next.playlists.holding = config.playlists.holding
    next.channels.holding = config.channels.holding
    next.channels.video = config.channels.video
    next.videoGroup = config.videoGroup
    next.holdingSource = config.holdingSource
    next.videos = config.videos
  }
  if (template === 'bp') {
    next.playlists.bp = config.playlists.bp
    next.channels.bp = config.channels.bp
  }
  return next
}
/**
 * @param {MediaConfig} old
 * @param {MediaConfig} config
 * @param {string} action
 * @param {unknown} [value]
 * @returns {MediaConfig}
 */
export function forMixer(old, config, action, value) {
  if (action === 'configure') {
    if (value === 'holdingSource') return { ...old, holdingSource: config.holdingSource }
    const match = typeof value === 'string' && /^([a-z]+)\.(volume|muted)$/.exec(value)
    if (!match || !Object.hasOwn(config.channels, match[1])) return old
    const [, kind, field] = match
    const channel = /** @type {Channel} */ (kind)
    const setting = /** @type {'volume' | 'muted'} */ (field)
    const settings = { ...old.channels[channel], [setting]: config.channels[channel][setting] }
    return { ...old, channels: { ...old.channels, [channel]: settings } }
  }
  const [op, target] = action.split(':')
  const kind = /** @type {string} */ (target || value || action)
  if (
    !['play', 'restart', 'next', 'previous', 'select'].includes(op) &&
    !Object.hasOwn(config.playlists, action)
  )
    return old
  const channels = { ...old.channels, [/** @type {Channel} */ (kind)]: config.channels[/** @type {Channel} */ (kind)] }
  if (kind === 'video') return { ...old, channels, videos: config.videos, videoGroup: config.videoGroup }
  if (!Object.hasOwn(config.playlists, kind)) return old
  return {
    ...old,
    channels,
    holdingSource: kind === 'holding' ? config.holdingSource : old.holdingSource,
    playlists: { ...old.playlists, [kind]: config.playlists[/** @type {AudioChannel} */ (kind)] },
  }
}

/**
 * @param {import('socket.io').Server} io
 * @param {() => { live: Live, holdingCountdown: HoldingCountdown }} get
 * @param {() => MediaConfig} config
 */
export function outputs(io, get, config) {
  /** @type {Map<string, OutputClient>} */
  const clients = new Map()
  let signal = 0,
    commandAt = 0
  /** @type {() => void} */
  let notify = () => {}
  const air = () => ({ live: program(get().live), clock: get().holdingCountdown, config: config(), signal })
  io.use((socket, next) =>
    next(socket.handshake.auth?.role === 'output' ? undefined : Error('仅接受本机输出页')),
  )
  io.on('connection', (socket) => {
    /** @type {OutputClient} */
    const client = { receipt: null, media: null, command: null, applied: false }
    clients.set(socket.id, client)
    socket.on('disconnect', () => { clients.delete(socket.id); notify() })
    socket.emit('air', air())
    socket.on('acknowledged', (info) => {
      if (info?.signal !== signal || !Number.isFinite(info.fps)) return
      const previous = client.receipt
      const delay = previous?.signal === signal ? previous.delay : commandAt ? Date.now() - commandAt : null
      client.receipt = {
        signal,
        delay,
        at: Date.now(),
        fps: info.fps,
        revision: get().live.revision,
        error: String(info.error || '').slice(0, 180),
      }
      client.applied = info.command === client.command
      notify()
    })
    socket.on('media:status', (status) => {
      if (!status?.channels || typeof status.channels !== 'object' || Object.keys(status.channels).length > 6) return
      const before = client.media
      client.media = status
      if (client.applied && (/** @type {Array<'pause' | 'victory'>} */ (['pause','victory'])).some(k=>before?.channels[k]?.state!==status.channels[k]?.state)) notify()
    })
  })
  return {
    /** @param {() => void} callback */
    onReceipt(callback) { notify = callback },
    hasInterruptedVideo() {
      return [...clients.values()].some(({ media }) =>
        media?.playbackError && media.channels.video?.state === 'paused')
    },
    hasEndedVideo() {
      return [...clients.values()].some(({ media }) => media?.inBreak && !media.channels.video)
    },
    channels() { return config().channels },
    /** @param {AudioChannel} kind @param {string} id @returns {boolean} */
    itemMuted(kind, id) {
      return !!config().playlists[kind]?.find(item => item.id === id)?.muted
    },
    /** @param {(status: MediaStatus) => boolean} mediaReady */
    confirmed(mediaReady) {
      const now = Date.now()
      return clients.size > 0 && [...clients.values()].every(c =>
        c.applied && c.receipt?.signal === signal && !c.receipt.error && now - c.receipt.at < 2000 &&
        c.media && mediaReady(c.media))
    },
    changed() {
      signal++
      commandAt = Date.now()
      io.emit('air', air())
    },
    /** @param {string} action @param {unknown} [value] @param {string} [videoId] */
    command(action, value, videoId) {
      const id = randomUUID()
      for (const client of clients.values()) {
        client.applied = false
        client.command = id
      }
      io.emit('media:command', { id, action, value, videoId })
    },
    status() {
      const primary = clients.values().next().value
      return {
        signal,
        connected: clients.size,
        receipt: primary?.receipt ?? null,
        media: primary?.media ?? null,
      }
    },
  }
}
