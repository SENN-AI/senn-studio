import { createHash, timingSafeEqual } from 'node:crypto'
import { Readable } from 'node:stream'
import { isDeepStrictEqual } from 'node:util'
import { createBroadcast } from '../broadcast/index.mjs'
import { plan } from '../broadcast/plan.mjs'
import { actionLabels } from '../broadcast/catalog.mjs'
import { activeEvent, chooseCurrent, nextMatchId } from '../../src/season/model.ts'
import { scene, isPosterPreview, matchProfile as profile, scenes, validateScene, todayScheduleErrors, outputLabel, differentOutput, immediateStop } from '../../src/director/model.ts'
import { captureSnapshot, miniSnapshot, monitorPreview } from '../../src/director/window-data.ts'
import { contentFingerprint } from '../../src/shared/draft-content.mjs'
import { available, isLocalMedia } from '../../src/media/model.ts'
import { createDefaultBpPlayback } from '../../src/shared/state.ts'
import { outputs, emptyPlayback, forTemplate, forMixer, program, programFingerprint } from './air.mjs'
import { canRestore } from '../state-format.mjs'
import { createStore } from './store.mjs'
import { installPairing } from '../remote/pairing.mjs'
export { remoteDeployment } from '../remote/automatic.mjs'
import { remoteDesk } from '../remote/desk.mjs'

/**
 * The first JSON action otherwise loads the charset tables synchronously on
 * the service thread. Initialize the installed parser before announcing ready.
 * This stream never enters the router or issues an action.
 * @param {import('express').RequestHandler} parse
 */
export async function prepareActionJson(parse) {
  const input = Object.assign(Readable.from([Buffer.from('{}')]), {
    headers: { 'content-type': 'application/json', 'content-length': '2' },
  })
  await new Promise((resolve, reject) => parse(
    /** @type {import('express').Request} */ (input),
    /** @type {import('express').Response} */ ({}),
    error => error ? reject(error) : resolve(undefined),
  ))
}

/**
 * @typedef {import('./store.mjs').ActiveState} State
 * @typedef {import('./store.mjs').ServerState} ServerState
 * @typedef {import('../../src/director/model.ts').Studio} Studio
 * @typedef {import('../../src/director/model.ts').Scene} Scene
 * @typedef {import('../../src/director/model.ts').Live} Live
 * @typedef {import('../../src/broadcast/model.ts').BroadcastConfig} BroadcastConfig
 * @typedef {import('../../src/media/model.ts').MediaConfig} MediaConfig
 * @typedef {import('../../src/shared/state.ts').GraphicDraft} GraphicDraft
 * @typedef {import('../../src/shared/state.ts').BpPlayback} BpPlayback
 * @typedef {{
 *   studio: Studio
 *   draft: GraphicDraft
 *   studioRevision: number
 *   live: Scene & { visible: boolean, revision: number }
 *   liveMedia?: MediaConfig | null
 * }} CheckState
 * @typedef {{
 *   draft: Scene
 *   media: MediaConfig
 *   errors: string[]
 *   warnings: string[]
 *   proof: string
 *   confirmation?: { title: string, action: string }
 * }} CheckResult
 * @typedef {{
 *   errors: string[]
 *   warnings: string[]
 *   proof: string
 *   confirmation: { title: string, action: string }
 * }} CheckDisplayResult
 * @typedef {CheckResult | CheckDisplayResult} RequirementCheck
 */

/**
 * During preflight the preceding step may already have changed both the picture and its media.
 * @param {CheckState} state
 * @param {Scene} draft
 * @param {boolean} hidden
 * @param {MediaConfig} [media]
 */
function publication(state, draft, hidden, media = profile(state.studio).media) {
  const { live, liveMedia } = state
  const same = live.eventId === draft.eventId &&
    programFingerprint(live, liveMedia) === programFingerprint(draft, media)
  if (same && live.visible && !hidden) return
  return { same, live: { ...draft, revision: live.revision + 1, visible: !hidden }, liveMedia: media }
}

/** @param {Live} live @returns {BpPlayback} */
function staticBp(live) {
  return {
    ...createDefaultBpPlayback(),
    runId: live.bpPlayback?.runId || 0,
    audioSuppressed: true,
    phase: live.bpPlayback?.phase === 'matchup' ? 'matchup' : 'complete',
    revealedCount: 7,
  }
}

/** @param {Live} live @returns {string} */
function restoreLabel(live) {
  const label = outputLabel(live)
  if (live.template !== 'bp') return label
  return label + (live.bpPlayback?.phase === 'matchup' ? ' · 恢复最终对阵，不播放 BP 音乐' : ' · 静态显示七张地图，不播放 BP 音乐')
}

/** @type {Record<string, string>} */
const actionNames = { ...actionLabels, game: '进入比赛', pause: '播放暂停曲', victory: '播放胜局曲' }
/** @type {(value: string) => import('node:buffer').Buffer} */
const hash = (value) => createHash('sha256').update(value).digest()
/** @type {(a: string, b: string) => boolean} */
const equal = (a, b) => timingSafeEqual(hash(a), hash(b))

/**
 * @param {{
 *   get: () => State
 *   commit: (patch: Partial<ServerState>, urgent?: boolean) => void
 *   app: import('express').Express
 *   io: import('socket.io').Server
 *   freshLibrary?: boolean
 *   dataDir: string
 *   exists: (url: string) => boolean
 *   cancelBp: () => void
 *   startBp: () => boolean
 *   clock: (input: { action?: string, seconds?: number }) => void
 *   port: number
 * }} ctx
 */
export function installDirector(ctx) {
  const { get, commit, app, io, exists, cancelBp, startBp, clock, port } = ctx
  const store = createStore(ctx)
  let password = '',
    externalKey = '',
    epoch = Number(process.env.CSPL_SERVICE_EPOCH || 0),
    storageError = ''
  let playback = emptyPlayback()
  const output = outputs(io, get, () => playback)
  const { changed, command } = output
  const outputUrl = 'http://127.0.0.1:' + port + '/render/live'
  process.parentPort?.on('message', ({ data }) => {
    if (data.type) return
    password = data.password
    externalKey = data.key
  })
  function storageFailure() {
    epoch++
    storageError = '本机写入失败，已停止播出。请检查磁盘和目录权限，保存成功后再继续。'
    broadcast.cancelActive(storageError)
    command('emergency')
    changed()
    process.parentPort?.postMessage({ type: 'audit', event: 'storage.failure', ok: false })
  }
  function snapshot() {
    const s = get()
    return {
      revision: s.studioRevision,
      studio: s.studio,
      draft: s.draft,
      live: s.live,
      previous: s.previousLive && canRestore(s.previousLive) ? s.previousLive.revision : undefined,
      previousLabel: s.previousLive && canRestore(s.previousLive) ? restoreLabel(s.previousLive) : undefined,
      clock: s.holdingCountdown,
      epoch,
      versions: store.versions(),
    }
  }
  /** @returns {BroadcastConfig} */
  const configuration = () => ({ ...get().studio.obs, actions: profile(get().studio).actions })
  /**
   * @param {string} action
   * @param {CheckState} [s]
   * @param {boolean} [hidden]
   * @param {unknown} [posterPreview]
   * @param {Record<string, any>} [payload]
   * @returns {CheckResult}
   */
  function check(action, s = get(), hidden = false, posterPreview, payload = {}) {
    const key = action === 'break' && isPosterPreview(posterPreview) ? posterPreview : action
    const draft = scene(s.studio, s.draft, key)
    const media = profile(s.studio).media
    if (payload.videoId !== undefined) {
      const clip = media.videos.find(v => v.id === payload.videoId && v.url === payload.videoUrl)
      if (action !== 'break' || !clip || !isLocalMedia(clip.url) || !available(media, 'video').includes(clip))
        throw Error('准备内容已改变，请核对预览后重新播出')
      // The graphic records its starting frame. The player needs the entire queue.
      draft.holding = { ...draft.holding, videos: [clip] }
    }
    const { errors, warnings } = readiness(action, s, draft, hidden)
    const proof = hash(JSON.stringify([action, contentFingerprint(draft), warnings])).toString('hex')
    return { draft, media, errors, warnings, proof }
  }
  /**
   * @param {string} action
   * @param {CheckState} s
   * @param {Scene} draft
   * @param {boolean} [hidden]
   */
  function readiness(action, s, draft, hidden = false) {
    const result = validateScene(draft, exists)
    const event = activeEvent(s.studio.book)
    const errors = action === 'today' ? todayScheduleErrors(event, result) : [...result.errors]
    if (['matchup', 'bp'].includes(action) && event.matches.find((m) => m.id === event.currentId)?.disposition)
      errors.push('本场已取消或延期，请先调整赛程')
    const warnings = result.warnings.map((w) => w.message)
    if (
      s.live.visible &&
      s.live.eventId &&
      (s.live.eventId !== draft.eventId || s.live.match.id !== draft.match.id)
    )
      warnings.unshift(
        hidden
          ? '当前正在播出「' + outputLabel(s.live) + '」，继续将更新输出页为「' + outputLabel(draft) + '」并立即隐藏当前在播画面。'
          : '当前正在播出「' + outputLabel(s.live) + '」，继续将立即替换为「' + outputLabel(draft) + '」并播出。',
      )
    return { errors, warnings }
  }
  /**
   * @param {string} action
   * @param {CheckState} state
   * @returns {CheckDisplayResult | undefined}
   */
  function checkDisplay(action, state) {
    const live = state.live
    if (action === 'show' && live.visible) return
    const prepared = scene(state.studio, state.draft, live.card || (live.template === 'holding' ? 'break' : live.template))
    if (!differentOutput(live, prepared)) return
    const warnings = [
      '即将播出：' + outputLabel(live),
      '当前准备：' + outputLabel(prepared),
      '只恢复已同步的内容，不会播出当前预览。',
    ]
    const proof = hash(JSON.stringify([action, live.revision, contentFingerprint(live), warnings])).toString('hex')
    return {
      errors: [],
      warnings,
      proof,
      confirmation: action === 'show'
        ? { title: '显示另一场已同步画面？', action: '显示原场画面' }
        : { title: '重播另一场 BP？', action: '重播原场 BP' },
    }
  }
  /**
   * @param {string} action
   * @param {Record<string, any>} payload
   * @param {boolean} nativeDisplay
   * @returns {RequirementCheck[]}
   */
  function requirements(action, payload, nativeDisplay) {
    if (action === 'emergency') return []
    const config = configuration()
    const steps = nativeDisplay ? undefined : config.actions.find((a) => a.id === action)?.steps
    const targets = steps ? steps.filter((step) => step.kind === 'local').map((s) => s.action) : [action]
    /** @type {CheckState} */
    let state = get()
    /** @type {RequirementCheck[]} */
    const checks = []
    const remapped = steps && Object.hasOwn(actionLabels, action) &&
      (steps.length !== 1 || steps[0].kind !== 'local' || steps[0].action !== action || steps[0].delayMs)
    if (remapped) {
      const job = plan(action, payload, config)
      const sequence = job.steps.map((step) => {
        const label = step.kind === 'local' ? actionNames[step.action] : step.label
        return step.delayMs ? '等待 ' + step.delayMs + ' 毫秒后' + label : label
      })
      checks.push({
        errors: [],
        warnings: ['“' + actionNames[action] + '”已重新编排，将执行：' + sequence.join(' → ')],
        proof: hash(JSON.stringify([action, steps, state.studioRevision, epoch])).toString('hex'),
        confirmation: { title: '执行重新编排的动作？', action: '执行这些步骤' },
      })
    }
    for (const target of targets) {
      if (target === 'next') {
        const id = nextMatchId(state.studio.book)
        if (!id) throw Error('暂无下一场')
        state = { ...state, studio: { ...state.studio, book: chooseCurrent(state.studio.book, id) } }
      }
      if (['hide', 'game'].includes(target)) state = { ...state, live: { ...state.live, visible: false } }
      if (target === 'show' || target === 'replay') {
        const item = checkDisplay(target, state)
        if (item) checks.push(item)
        state = { ...state, live: { ...state.live, visible: true } }
      }
      if (!Object.hasOwn(scenes, target)) continue
      const item = check(target, state, !!payload.hidden, payload.posterPreview, payload)
      checks.push(item)
      const next = publication(state, item.draft, payload.hidden, item.media)
      if (next) state = { ...state, live: next.live, liveMedia: next.liveMedia }
    }
    return checks
  }
  /**
   * @param {string} action
   * @param {Record<string, any>} payload
   * @param {Studio} [approvedStudio]
   */
  function publish(action, payload, approvedStudio) {
    const current = get()
    const state = approvedStudio ? { ...current, studio: approvedStudio } : current
    const { draft, media: checkedMedia, errors, warnings, proof } = check(action, state, !!payload.hidden, payload.posterPreview, payload)
    if (errors.length) throw Error(errors.join('，'))
    if (warnings.length && !payload.approved?.includes(proof)) throw Error('内容已变化，请重新核对素材和场次')
    const next = publication(state, draft, payload.hidden, checkedMedia)
    if (!next) {
      // An identical, approved take may still need to resume an interrupted video.
      // Keep the live revision and previous snapshot intact.
      if (action === 'break' && output.hasInterruptedVideo()) {
        changed()
        command('retry:video')
      } else if (action === 'break' && payload.videoId && output.hasEndedVideo()) {
        changed()
        command('start:video', payload.videoId)
      }
      return
    }
    const old = state.live
    const { same, live: planned, liveMedia: media } = next
    // Mixer changes update playback independently of the last published snapshot.
    const continuingVideo = action === 'break' && payload.previewOnly === true && payload.videoId &&
      old.template === 'holding' && !old.card && old.eventId === planned.eventId &&
      old.match.id === planned.match.id && playback.holdingSource === media.holdingSource
    const live = {
      ...structuredClone(planned),
      bpPlayback: { ...createDefaultBpPlayback(), runId: old.bpPlayback?.runId || 0 },
    }
    if (same && action === 'bp' && old.bpPlayback?.phase !== 'hidden')
      live.bpPlayback = staticBp(old)
    cancelBp()
    commit({
      previousLive: old.revision ? old : null,
      previousMedia: old.revision ? state.liveMedia : null,
      liveMedia: media,
      live,
    })
    playback = forTemplate(playback, media, live.template)
    if (action === 'bp' && live.visible && live.bpPlayback.phase === 'hidden') {
      if (!startBp()) throw Error(storageError)
    } else changed()
    if (!live.visible) {
      command('hide')
      return
    }
    if (action === 'break') {
      command(continuingVideo ? 'break:video' : 'break', same ? old.revision : live.revision, payload.videoId)
    } else if (action === 'bp' && (!same || old.bpPlayback?.phase === 'hidden')) command('bp')
    else command('show')
  }
  /** @param {boolean} emergency */
  function hide(emergency) {
    epoch++
    cancelBp()
    const old = get().live
    const live = {
      ...old,
      visible: false,
      bpPlayback: { ...old.bpPlayback, playing: false, animateIndex: undefined, audioSuppressed: true },
    }
    command(emergency ? 'emergency' : 'hide')
    try {
      commit({ live }, true)
    } catch {
      storageFailure()
      return
    }
    changed()
  }
  /** @param {Record<string, any>} payload */
  function currentProgram(payload) {
    const s = get()
    return payload.epoch === epoch && payload.revision === s.studioRevision && payload.liveRevision === s.live.revision
  }
  /**
   * @param {string} action
   * @param {Record<string, any>} payload
   */
  async function local(action, payload) {
    const s = get()
    if (action !== 'emergency' && !currentProgram(payload))
      throw Error('比赛资料或输出已变化，已取消这次操作')
    if (Object.hasOwn(scenes, action)) {
      publish(action, payload)
      // A later show step in the same program refers to the version it just published.
      payload.liveRevision = get().live.revision
      return
    }
    if (action === 'emergency' || action === 'hide') {
      hide(action === 'emergency')
      payload.epoch = epoch
      return
    }
    if (action === 'game') {
      hide(false)
      payload.epoch = epoch
      command('game')
      return
    }
    if (action === 'next') {
      const id = nextMatchId(s.studio.book)
      if (!id) throw Error('暂无下一场')
      store.change(s.studioRevision, { ...s.studio, book: chooseCurrent(s.studio.book, id) })
      payload.revision = get().studioRevision
      return
    }
    if (action === 'show' || action === 'replay') {
      if (action === 'replay' && s.live.template !== 'bp') throw Error('当前播出版本不是 BP')
      if (!s.live.revision) throw Error('还没有已同步版本')
      if (s.live.visible && action === 'show') return
      const check = checkDisplay(action, s)
      if (check && !payload.approved?.includes(check.proof)) throw Error('播出目标已变化，请重新核对场次')
      const bp = s.live.template === 'bp'
      const restart = action === 'replay' || (bp && s.live.bpPlayback?.phase === 'hidden')
      const live = { ...s.live, visible: true }
      if (bp && !restart) live.bpPlayback = staticBp(s.live)
      commit({ live })
      playback = forTemplate(playback, s.liveMedia ?? emptyPlayback(), s.live.template)
      if (restart) {
        if (!startBp()) throw Error(storageError)
        command('restart:bp')
      } else {
        changed()
        if (s.live.template === 'holding') command('break', s.live.revision)
        else command('show')
      }
      return
    }
    if (['pause', 'victory'].includes(action)) {
      const config = profile(s.studio).media
      if (!config.playlists[/** @type {'pause' | 'victory'} */ (action)]?.length) throw Error('请先在「素材」添加对应音乐')
      playback = forMixer(playback, config, action)
      changed()
    }
    command(action)
  }
  const broadcast = createBroadcast({
    getConfig: configuration,
    getPassword: () => password,
    isCurrent: currentProgram,
    local,
    notify: () => {},
  })
  /**
   * @param {string} action
   * @param {MediaConfig | undefined} media
   * @param {number | undefined} volume
   */
  function remoteMix(action, media, volume) {
    if (action === 'stop:pause' || action === 'stop:victory') {
      command(action)
      changed()
      return
    }
    if (action !== 'volume') {
      command('stop:pause')
      command('stop:victory')
    }
    if (action === 'game') command('game')
    else if (media && action !== 'stop') {
      if (action !== 'volume') playback = forMixer(playback, media, action)
      if (volume !== undefined) {
        const channels = { ...playback.channels }
        for (const key of /** @type {Array<'pause' | 'victory'>} */ (['pause', 'victory'])) channels[key] = { ...channels[key], volume }
        playback = { ...playback, channels }
      }
    }
    changed()
    if (action === 'pause' || action === 'victory') command(action)
  }
  const desk = remoteDesk({
    get, check, output, clock, broadcast, hide, exists, failed: () => !!storageError,
    mix: remoteMix,
    /** @param {string} action @param {Studio} studio */
    publish(action, studio) {
      const { proof } = check(action, { ...get(), studio })
      publish(action, { approved: [proof] }, studio)
    },
  })
  const phones = installPairing(app, desk)
  output.onReceipt(phones.update)
  /** @param {string} action */
  function desktop(action) {
    desk.desktop(action)
    phones.update()
  }
  app.get('/api/studio', (req, res) => {
    const { capture, view } = req.query
    const current = snapshot()
    if (typeof capture === 'string') return res.json(captureSnapshot(current, capture))
    return res.json(view === 'mini' ? miniSnapshot(current) : current)
  })
  app.put('/api/studio', (req, res) => {
    try {
      store.change(req.body.revision, req.body.studio, req.body.resolveAt, req.body.importEvent)
      storageError = ''
      desktop('save')
      res.json(snapshot())
    } catch (error) {
      const failure = /** @type {NodeJS.ErrnoException & { missingBase?: boolean }} */ (error)
      const disk = !!failure.syscall
      const conflict = failure.code === 'CONFLICT'
      res
        .status(disk ? 507 : conflict || failure.code === 'EXPIRED' || failure.code === 'RECHECK' ? 409 : 422)
        .json({
          error: disk ? '资料保存失败，请检查磁盘空间和写入权限' : failure.message,
          conflict,
          missingBase: failure.missingBase === true,
          recheck: failure.code === 'RECHECK',
          revision: get().studioRevision,
        })
    }
  })
  const preview = monitorPreview()
  app.get('/api/monitor', (req, res) => {
    const s = get()
    const queryScene = /** @type {any} */ (req.query.scene)
    const key = isPosterPreview(queryScene) || Object.hasOwn(scenes, queryScene) ? queryScene : 'matchup'
    const { errors, warnings } = readiness(isPosterPreview(key) ? 'break' : key, s, preview(s, key))
    const status = output.status()
    // The mixer can change the running playlist independently of the draft and saved picture.
    const video = status.media?.channels.video
    const videoUrl = s.live.visible && s.live.template === 'holding' && video && video.state !== 'paused'
      ? available(playback, 'video').find(item => item.id === video.id)?.url : undefined
    res.json({
      outputUrl,
      ...status,
      videoUrl,
      epoch,
      clock: s.holdingCountdown,
      revision: s.studioRevision,
      live: s.live,
      liveMediaMatches: programFingerprint(s.live, s.liveMedia) === programFingerprint(s.live, profile(s.studio).media),
      previous: s.previousLive && canRestore(s.previousLive) ? s.previousLive.revision : undefined,
      previousLabel: s.previousLive && canRestore(s.previousLive) ? restoreLabel(s.previousLive) : undefined,
      obs: broadcast.status(),
      errors: [...errors, ...(storageError ? [storageError] : [])],
      warnings,
      restoreError: s.previousLive?.revision && !canRestore(s.previousLive) ? '上一版画面资料不完整，无法恢复。请重新同步画面。' : '',
      storageError,
    })
  })
  app.post('/api/mixer', (req, res) => {
    const { action, value } = req.body
    if (typeof action !== 'string' || !action || action.length > 90) return res.status(400).end()
    if (req.body.epoch !== epoch || req.body.revision !== get().studioRevision)
      return res.status(409).json({ error: '已取消过期的播放操作' })
    if (action === 'emergency') return res.status(400).json({ error: '请使用急停入口' })
    playback = forMixer(playback, profile(get().studio).media, action, value)
    changed()
    if (action !== 'configure') command(action, value)
    desktop('mixer')
    res.json({ ok: true })
  })
  app.post('/api/clock', (req, res) => {
    try {
      clock(req.body)
      desktop('clock')
      res.json(get().holdingCountdown)
    } catch (error) {
      const failure = /** @type {{ message?: string }} */ (error)
      res.status(422).json({ error: failure.message })
    }
  })
  /**
   * @param {import('express').Request} req
   * @param {import('express').Response} res
   * @param {boolean} remote
   */
  async function run(req, res, remote) {
    const started = Date.now()
    const { action } = req.body
    if (typeof action !== 'string' || (remote && /^(obs:|retry|local-only|restore)/.test(action)))
      return res.status(403).end()
    const payload = remote ? {} : { ...req.body.payload }
    if (action !== 'emergency' && payload.posterPreview !== undefined &&
        (action !== 'break' || !isPosterPreview(payload.posterPreview) || !profile(get().studio).brand.s16))
      return res.status(400).json({ error: '请选择要同步的画面' })
    if (['retry', 'local-only'].includes(action) && !Number.isSafeInteger(payload.recoveryId))
      return res.status(409).json({ error: '请从最新的动作回执重试' })
    const confirming = action !== 'emergency' && payload.approved !== undefined
    // A mapped stop can become a direct one in another window while its prompt is open.
    const previewOnly = payload.previewOnly === true && (Object.hasOwn(scenes, action) || action === 'hide')
    const direct = action === 'emergency' || (previewOnly && action === 'hide') ||
      (!confirming && payload.direct !== false && immediateStop(get().studio, action))
    if (payload.immediateOnly && !direct)
      return res.status(409).json({ code: 'REMAPPED', error: '快捷键已重新编排，请在主台核对后执行' })
    if (
      !direct &&
      ((payload.liveRevision !== undefined && payload.liveRevision !== get().live.revision) ||
        (payload.liveVisible !== undefined && payload.liveVisible !== get().live.visible) ||
        (payload.epoch !== undefined && payload.epoch !== epoch) ||
        ((previewOnly || payload.revision !== undefined) &&
          payload.revision !== get().studioRevision &&
          (previewOnly || confirming || payload.hidden || payload.synced || !store.unchangedCue(payload.revision, action))))
    )
      return res.status(409).json({ error: '已取消过期操作，请检查当前场次' })
    /** @param {boolean} ok */
    const audit = (ok) =>
      process.parentPort?.postMessage({
        type: 'audit',
        event: /^[a-z]+$/.test(action) ? action : 'action',
        ms: Date.now() - started,
        ok,
      })
    try {
      if (action === 'restore') {
        if (broadcast.status().busy) throw Error('当前有动作正在执行，请稍候完成或点「急停」中断')
        const old = get().previousLive
        if (!old || !canRestore(old) || old.revision !== payload.expected) throw Error('上一版已经变化')
        const media = get().previousMedia ?? emptyPlayback()
        const { visible, revision } = get().live
        const live = {
          ...old,
          visible,
          revision: revision + 1,
          bpPlayback: old.template === 'bp' ? staticBp(old) : createDefaultBpPlayback(),
        }
        // A hidden restore must be safe to show later, before replacing the current output.
        program({ ...live, visible: true })
        const restored = forTemplate(playback, media, old.template)
        cancelBp()
        commit({ previousLive: null, previousMedia: null, liveMedia: media, live })
        epoch++
        broadcast.cancelActive('已回退到上一版画面，原动作回执已失效')
        playback = restored
        command('stop:bp')
        command('stop:holding')
        command('stop:video')
        changed()
        if (visible && old.template === 'holding') command('break', revision + 1)
        desktop('restore')
      } else {
        // Synchronizing a preview must never execute mapped show, replay or OBS steps.
        const syncOnly = action !== 'emergency' && !!payload.hidden
        if (syncOnly && !Object.hasOwn(scenes, action)) throw Error('请选择要同步的画面')
        const nativeDisplay = previewOnly || (payload.synced === true && (action === 'show' || action === 'replay'))
        const checks = syncOnly ? [check(action, get(), true, payload.posterPreview)] : requirements(action === 'custom' ? payload.id : action, payload, nativeDisplay)
        const errors = checks.flatMap((c) => c.errors)
        if (errors.length) throw Error([...new Set(errors)].join('，'))
        const warn = checks.filter((c) => c.warnings.length)
        if (confirming || warn.length) {
          const state = get()
          const context = [action, payload.id, payload.posterPreview, payload.videoId, payload.videoUrl, syncOnly, nativeDisplay, state.studioRevision, state.live.revision, epoch]
          const approved = [...checks.map((c) => c.proof), hash(JSON.stringify(context)).toString('hex')]
          if (!confirming)
            return res.status(409).json({
              warnings: [...new Set(warn.flatMap((c) => c.warnings))],
              liveRevision: state.live.revision,
              confirmation: warn.length === 1 ? warn[0].confirmation : undefined,
              approved,
              error: '输出前请核对素材和场次',
            })
          if (!warn.length || !isDeepStrictEqual(payload.approved, approved))
            return res.status(409).json({ error: '确认内容已变化，请重新核对动作和场次' })
        }
        Object.assign(payload, { epoch, revision: get().studioRevision, liveRevision: get().live.revision })
        if (action.startsWith('obs:')) payload.outputUrl = outputUrl
        const running = broadcast.run(action, payload, res, syncOnly || nativeDisplay)
        desktop(action)
        const result = await running
        phones.update()
        audit(true)
        return res.json(result ?? { ok: true })
      }
      audit(true)
      res.json({ ok: true })
    } catch (error) {
      audit(false)
      const failure = /** @type {{ code?: string, message?: string }} */ (error)
      if (payload.immediateOnly && failure.code === 'ACTION_BUSY')
        return res.status(409).json({ code: failure.code, error: failure.message })
      res.status(422).json({ error: failure.message })
    }
  }
  app.post('/api/action', (req, res) => run(req, res, false))
  app.post('/api/trigger', (req, res) => {
    if (!externalKey || !equal(req.get('authorization') || '', 'Bearer ' + externalKey))
      return res.status(403).end()
    return run(req, res, true)
  })
  return {
    changed,
    storageFailure,
    needsBackground() {
      const state = get()
      const obs = broadcast.status()
      return !!(state.live.visible || state.live.bpPlayback.playing ||
        state.holdingCountdown.status === 'running' || obs.busy || obs.connected ||
        output.status().connected || phones.active() || externalKey)
    },
    stop: () => {
      phones.disable()
      broadcast.close()
      command('emergency')
    },
  }
}
