import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { activeEvent, exceedsDailyLimit, fullDayMessage, importContext, prepareOnlyMatch, removesProgram, type SeasonBook } from '../season/model'
import { actionContext, appendUploads, immediateStop, mixerContext, usesSyncedOutput, type Snapshot, type Studio } from './model'
import { monitorInterval } from './output-status'
import { monitorScene } from './window-data'
import type { MediaStatus, MediaCommand, Channel, Track } from '../media/model'
import type { BroadcastStatus } from '../broadcast/model'
import { prepareImageForUpload } from '../shared/image-upload'
import { combineStudio, shareSnapshot } from '../shared/reconcile.mjs'
import { createSerialTaskQueue } from '../shared/save-queue'
import { isDraftSaveNotice, resolveDraftSaveNotice, type DraftResolvePhase } from '../shared/save-feedback'
import type { Appearance, DesktopBridge, LocalSettings, Question } from '../shared/desktop'
import { useQuestion } from './Dialogs'

declare global {
  interface Window {
    director: DesktopBridge
    imageReady?: Promise<void>
  }
}
export type Machine = LocalSettings & {
  appearance: Appearance
  warning?: string
  version: string
  root: string
  nextRoot?: string
  conflicts: string[]
  passwordSet: boolean
  freeGB: number
}
export type Monitor = Pick<
  Snapshot,
  'epoch' | 'clock' | 'live' | 'previous' | 'previousLabel' | 'revision'
> & {
  outputUrl: string
  connected: number
  liveMediaMatches: boolean
  media: MediaStatus | null
  videoUrl?: string
  signal: number
  receipt: null | {
    signal: number
    revision: number
    delay: number | null
    fps: number
    at: number
    error: string
  }
  obs: BroadcastStatus
  errors: string[]
  warnings: string[]
  restoreError?: string
  storageError: string
}
function withEvent(studio: Studio, activeId: string) {
  return { ...studio, book: { ...studio.book, activeId } }
}
export const desktop = window.director
class Failure extends Error {
  constructor(
    message: string,
    readonly info: {
      warnings?: string[]
      confirmation?: { title: string; action: string }
      approved?: string[]
      liveRevision?: number
      conflict?: boolean
      missingBase?: boolean
      recheck?: boolean
      revision?: number
    },
  ) {
    super(message)
  }
}
export async function api<T>(path: string, data?: unknown, method = data ? 'POST' : 'GET', cancel?: AbortSignal): Promise<T> {
  const form = data instanceof FormData
  const timeout = path === 'action' ? undefined : AbortSignal.timeout(form ? 180000 : 15000)
  const response = await fetch('/api/' + path, {
    method,
    headers: form || !data ? {} : { 'Content-Type': 'application/json' },
    body: form ? data : JSON.stringify(data),
    signal: timeout && cancel ? AbortSignal.any([timeout, cancel]) : timeout ?? cancel,
  })
  const result = await response.json()
  if (!response.ok) throw new Failure(result.error || '操作失败', result)
  return result
}
let activeUploads = 0
// One controller per document. Only retry a sleep check that actually hit
// work in progress. The main process owns the hide/reopen marker.
let sleepAfterWork = false
function retrySleep() {
  if (!sleepAfterWork || activeUploads) return
  sleepAfterWork = false
  void desktop.command('activity-finished')
}
export async function upload(file: File) {
  activeUploads++
  try {
    const isVideo = /\.(webm|mp4)$/i.test(file.name)
    const form = new FormData()
    const payload = file.type.startsWith('image/') ? (await prepareImageForUpload(file)).file : file
    form.append(isVideo ? 'video' : 'asset', payload)
    return (await api<{ url: string }>(isVideo ? 'videos' : 'assets', form)).url
  } finally {
    activeUploads--
    retrySleep()
  }
}

export type UndoEntry = { before: Studio; after: Studio }

export function useDirector(
  pendingBp: () => string,
  initialUndo: UndoEntry[],
  saveSession: (history: UndoEntry[]) => string | false | undefined,
  preview = 'matchup',
) {
  const previewKey = useRef(preview)
  useLayoutEffect(() => {
    if (previewKey.current === preview) return
    previewKey.current = preview
    void refresh()
  }, [preview])
  const serialize = useRef(saveSession)
  useLayoutEffect(() => { serialize.current = saveSession })
  const [state, set] = useState<Snapshot>()
  const [monitor, update] = useState<Monitor>()
  const [notice, setNotice] = useState({ message: '', id: 0 })
  function notify(message: string) {
    setNotice((previous) => ({ message, id: previous.id + 1 }))
  }
  function clearDraftSaveNotice() {
    setNotice((previous) =>
      isDraftSaveNotice(previous.message) ? { message: '', id: previous.id + 1 } : previous,
    )
  }
  const [resolvePhase, setResolvePhase] = useState<DraftResolvePhase>()
  const resolving = resolvePhase !== undefined
  const resolvingNow = useRef(false)
  const [loading, setLoading] = useState(true)
  const [error, fail] = useState('')
  const [online, connect] = useState(false)
  const [saving, mark] = useState(false)
  const [importError, setImportError] = useState('')
  const [submission, setSubmission] = useState<'import' | 'delete'>()
  const importing = submission !== undefined
  const committing = useRef(false)
  const returnToInput = useRef(false)
  useLayoutEffect(() => {
    if (importing || !returnToInput.current) return
    returnToInput.current = false
    const active = document.activeElement
    if (active !== document.body && !active?.matches(':disabled, [inert] *')) return
    document
      .querySelector<HTMLElement>('dialog[open] textarea, .ss-panel textarea[aria-label="本场 BP 文本"], .ss-split textarea')
      ?.focus({ preventScroll: true })
  })
  const [undoCount, setCount] = useState(initialUndo.length)
  const current = useRef<Snapshot | undefined>(undefined)
  const savedBase = useRef<Snapshot | undefined>(undefined)
  const activeActions = useRef(0)
  function actionFinished() {
    activeActions.current--
    if (!activeActions.current) retrySleep()
  }
  const version = useRef(0)
  const undo = useRef(initialUndo)
  const [conflict, setConflict] = useState<number>()
  const resolveAt = useRef<number | undefined>(undefined)
  const dirty = useRef(false)
  const block = useRef(false)
  const scheduled = useRef<number>(0)
  const [writes] = useState(createSerialTaskQueue)
  const actionEpoch = useRef(0)
  const displayed = useRef<number | undefined>(undefined)
  useLayoutEffect(() => {
    displayed.current = (monitor ?? state)?.live.revision
  }, [monitor, state])
  const cancel = useRef(0)
  const exiting = useRef(false)
  const requestSeq = useRef(0)
  const held = useRef<{ editor: string; remote: string; removed: boolean } | undefined>(undefined)
  const { question, ask, answer } = useQuestion()
  async function leaveEditor() {
    if (committing.current) return false
    if (document.querySelector('[data-saving-password=true]')) {
      notify('OBS 密码正在保存，请稍候再离开')
      return false
    }
    const fields = document.querySelectorAll<HTMLElement>(
      '[data-unsaved=true]:not([inert] *),.editor input[type=file]:disabled',
    )
    const field = fields[0]
    if (!field) return true
    if (fields.length > 1) {
      const names: Record<string, string> = {
        action: '动作编排', settings: '快捷键与本机设置', event: '赛事设置',
        schedule: '待合并赛程', bp: '未导 BP', password: '未存 OBS 密码',
      }
      const inputs = Array.from(fields, (el) => names[el.dataset.entry ?? ''] ?? '素材修改')
      return confirmEdit({
        title: '放弃未保存的修改？',
        message: [...new Set(inputs), '离开会丢弃以上修改（不影响当前在播画面），点「取消」可继续编辑。'],
        action: '放弃修改',
        danger: true,
      })
    }
    const kind = field.dataset.entry
    if (kind === 'password')
      return confirmEdit({
        title: '放弃未存 OBS 密码？',
        message: '离开会清空本次输入的密码，已保存的密码和在播画面不变。',
        action: '放弃输入',
        danger: true,
      })
    if (kind === 'schedule' || kind === 'bp') {
      const what = kind === 'schedule' ? '赛程未合并' : 'BP 未导入'
      return confirmEdit({
        title: what + '，放弃输入？',
        message: '放弃会清空本次输入与核对项，已保存草稿和在播画面不变。',
        action: '放弃输入',
        danger: true,
      })
    }
    if (kind === 'action')
      return confirmEdit({
        title: '放弃未应用的动作编排？',
        message: '当前步骤尚未应用到草稿，离开后保留原有配置，不影响在播画面。',
        action: '放弃修改',
        danger: true,
      })
    if (kind === 'event')
      return confirmEdit({
        title: '放弃未应用的赛事设置？',
        message: '修改尚未应用到草稿，离开后保留原设置；点「取消」可继续编辑。',
        action: '放弃修改',
        danger: true,
      })
    return confirmEdit({
      title: '放弃未保存修改？',
      message: '离开会丢失当前表单修改（不影响在播画面），点「取消」可先保存。',
      action: '放弃修改',
      danger: true,
    })
  }
  async function confirmEdit(prompt: Question) {
    if (!(await ask(prompt))) return false
    if (JSON.stringify(state?.studio) === JSON.stringify(current.current?.studio)) return true
    notify('草稿已在别处更新，本次操作已取消，请核对后重试')
    return false
  }
  function apply(next: Snapshot) {
    version.current = next.revision
    current.current = next
    set(next)
  }
  // Keep the editor on its event without changing the service's selection or its revision baseline.
  function forEditor(next: Snapshot) {
    const previous = current.current
    const editor = previous?.studio.book.activeId
    const remote = next.studio.book.activeId
    if (!previous || !editor || editor === remote || !document.querySelector('[data-unsaved=true]')) {
      held.current = undefined
      return next
    }
    const removed = !next.studio.book.events.some((event) => event.id === editor)
    if (held.current?.remote !== remote || held.current.removed !== removed)
      notify(removed
        ? '原赛事已移除。输入仍在本窗口，请先复制内容再返回。'
        : '另一个窗口切换了赛事。已保留当前输入，请先完成或放弃编辑。')
    held.current = { editor, remote, removed }
    if (removed) return previous
    return { ...next, studio: withEvent(next.studio, editor), draft: previous.draft, versions: [] }
  }
  function forService(studio: Studio) {
    const selection = held.current
    if (selection?.removed) throw Error('原赛事已移除，无法保存。请先复制输入再载入最新草稿。')
    return selection && studio.book.activeId === selection.editor ? withEvent(studio, selection.remote) : studio
  }
  async function readAfterConfirmation() {
    const before = current.current
    // Form edits, including bulk paste and undo, may never reach the saved studio model.
    const read = new AbortController()
    const changed = '已取消载入最新草稿，可以继续在本窗口编辑。'
    const cancelRead = (event: Event) => {
      if (event instanceof KeyboardEvent && (!(event.ctrlKey || event.metaKey) || !/^[zy]$/i.test(event.key))) return
      if (event.target instanceof Element && event.target.closest('.canvas, .dialog')) read.abort(Error(changed))
    }
    for (const type of ['beforeinput', 'input', 'change', 'click', 'keydown'])
      document.addEventListener(type, cancelRead, { capture: true, signal: read.signal })
    try {
      const next = await api<Snapshot>('studio', undefined, 'GET', read.signal)
      if (read.signal.aborted || current.current !== before) throw Error(changed)
      return next
    } catch (error) {
      read.signal.throwIfAborted()
      throw error
    } finally {
      read.abort()
    }
  }
  async function reload(force = false, seq = requestSeq.current) {
    const next = force ? await readAfterConfirmation() : await api<Snapshot>('studio')
    if (!force && seq !== requestSeq.current) return
    if (!force && (committing.current || dirty.current || version.current > next.revision)) return
    if (force) held.current = undefined
    actionEpoch.current = Math.max(next.epoch, actionEpoch.current)
    const firstOpen = !current.current && !force && !next.live.visible && !location.search && !desktop.resume
    savedBase.current = next
    apply(force ? next : forEditor(next))
    connect(true)
    fail('')
    block.current = false
    dirty.current = false
    mark(false)
    clearDraftSaveNotice()
    if (force) {
      undo.current = []
      setCount(0)
    }
    setConflict(undefined)
    if (firstOpen) {
      const book = prepareOnlyMatch(next.studio.book)
      if (book !== next.studio.book) change({ ...next.studio, book })
    }
  }
  const polling = useRef(false)
  async function refresh(automatic = false) {
    if (automatic && polling.current) return
    polling.current = true
    const seq = ++requestSeq.current
    try {
      const target = monitorScene(current.current, previewKey.current)
      const info = await api<Monitor>('monitor?scene=' + encodeURIComponent(target))
      if (seq !== requestSeq.current) return
      actionEpoch.current = Math.max(actionEpoch.current, info.epoch)
      // Receipt timestamps change every poll. Keep the preview inputs stable
      // unless a picture, playback phase or clock value actually changed.
      update(previous => previous ? {
        ...info,
        live: shareSnapshot(previous.live, info.live),
        clock: shareSnapshot(previous.clock, info.clock),
      } : info)
      const released = held.current && !document.querySelector('[data-unsaved=true]')
      if (!current.current || (!dirty.current && (version.current < info.revision || released))) await reload(false, seq)
      if (seq === requestSeq.current) connect(true)
    } catch {
      if (seq === requestSeq.current) connect(false)
    } finally {
      if (seq === requestSeq.current) {
        setLoading(false)
        polling.current = false
      }
    }
  }
  function mergeDraft(base: Studio, edited: Studio, latest: Snapshot, preferEdit = false) {
    try {
      return combineStudio(base, edited, latest.studio, preferEdit)
    } catch (problem) {
      if (!(problem instanceof Error && 'code' in problem && problem.code === 'CONFLICT')) throw problem
      throw new Failure(problem.message, { conflict: true, revision: latest.revision })
    }
  }
  async function writeDraft(saved: Snapshot) {
    const studio = forService(saved.studio)
    const revision = saved.revision
    const resolve = resolveAt.current
    try {
      return await api<Snapshot>('studio', { revision, studio, resolveAt: resolve }, 'PUT')
    } catch (error) {
      const base = savedBase.current
      if (!(error instanceof Failure && error.info.missingBase && base?.revision === revision)) throw error
      // A restarted service only knows the last persisted revision. Never rebase from an edited snapshot.
      const latest = await api<Snapshot>('studio')
      const merged = mergeDraft(base.studio, studio, latest, resolve === latest.revision)
      if (merged === latest.studio) return latest
      return api<Snapshot>('studio', { revision: latest.revision, studio: merged }, 'PUT')
    }
  }
  function remember(before: Studio, after: Studio) {
    undo.current = [...undo.current.slice(-49), { before, after }]
    setCount(undo.current.length)
  }
  function acceptWrite(sent: Snapshot, next: Snapshot, imported?: Studio) {
    const latest = current.current!
    const persisted = { ...next, studio: shareSnapshot(imported ?? sent.studio, next.studio) }
    const accepted = forEditor(persisted)
    if (held.current?.removed) throw Error('原赛事已移除，无法保存。请先复制输入再载入最新草稿。')
    // Advance the persisted base only after merging edits made while the request was in flight.
    const studio = latest === sent ? accepted.studio : mergeDraft(sent.studio, latest.studio, accepted)
    if (imported) remember(sent.studio, imported)
    savedBase.current = persisted
    dirty.current = studio !== accepted.studio
    mark(dirty.current)
    resolveAt.current = undefined
    setConflict(undefined)
    fail('')
    apply(dirty.current ? { ...accepted, studio } : accepted)
  }
  async function saveEdits() {
    if (block.current)
      throw Error(
        '自动保存已暂停，草稿尚未保存；请先点提示栏「重试保存」「保留本窗修改」或「载入最新」（断线时先点「重连」）。',
      )
    try {
      while (dirty.current && current.current) {
        const sent = current.current
        acceptWrite(sent, await writeDraft(sent))
      }
    } catch (e) {
      const isConflict = e instanceof Failure && Boolean(e.info.conflict)
      resolveAt.current = undefined
      setConflict(isConflict ? e.info.revision : undefined)
      block.current = true
      fail(
        isConflict
          ? '另一个窗口也改了同一处。请核对后选择要保留的内容。'
          : e instanceof TypeError
            ? '无法连接本机服务，修改已留在本窗口。'
            : (e as Error).message,
      )
      throw e
    }
  }
  function flush() {
    window.clearTimeout(scheduled.current)
    return writes.enqueue(saveEdits)
  }
  function change(studio: Studio, record = true) {
    if (!current.current) return
    if (record) remember(current.current.studio, studio)
    clearDraftSaveNotice()
    dirty.current = true
    mark(true)
    apply({ ...current.current, studio })
    window.clearTimeout(scheduled.current)
    scheduled.current = window.setTimeout(() => void flush().catch(() => {}), 350)
  }
  async function submitSchedule(book: SeasonBook, operation: 'import' | 'delete') {
    if (!state || committing.current) return false
    committing.current = true
    setSubmission(operation)
    setImportError('')
    const origin = state.studio
    const event = activeEvent(origin.book)
    try {
      // Uploads can finish even while the import form is inert. Queue their writes behind the import.
      return await writes.enqueue(async () => {
        await saveEdits()
        const sent = current.current!
        const latest = activeEvent(sent.studio.book)
        if (importContext(event, origin.library) !== importContext(latest, sent.studio.library))
          throw Error(operation === 'delete' ? '场次已变更，请核对后再删除。' : '比赛资料已变更，输入已保留。请重新核对。')
        const studio = combineStudio(origin, { ...origin, book }, sent.studio)
        const next = await api<Snapshot>(
          'studio',
          { revision: sent.revision, studio: forService(studio), importEvent: event.id },
          'PUT',
        )
        acceptWrite(sent, next, studio)
        return activeEvent(next.studio.book)
      })
    } catch (e) {
      if (document.querySelector('dialog[open]')) setImportError((e as Error).message)
      else notify((e as Error).message)
      returnToInput.current = true
      return false
    } finally {
      committing.current = false
      setSubmission(undefined)
      if (!returnToInput.current) retrySleep()
      void refresh()
    }
  }
  function append(kind: Channel, items: Track[]) {
    const latest = current.current?.studio
    if (!state || !latest) return
    const next = appendUploads(state.studio, latest, kind, items)
    change(next)
    // A completed batch can outlive its panel and even the visible window.
    void flush().catch(() => {})
    if (next.book === latest.book) notify('原播放列表已变动，上传的文件已保存在「素材」')
  }
  const reverse = () => {
    const prev = undo.current.at(-1)
    if (!prev || !current.current) return
    try {
      const reverted = combineStudio(prev.after, prev.before, current.current.studio)
      if (removesProgram(current.current.studio.book, reverted.book, monitor?.live ?? current.current.live))
        return notify('在播场次不能删除，请先切换或隐藏画面')
      for (const event of reverted.book.events) {
        const original = current.current.studio.book.events.find(e => e.id === event.id)
        if (exceedsDailyLimit(original?.matches ?? [], event.matches)) return notify(fullDayMessage)
      }
      change(reverted, false)
      notify('已撤销上一步修改，在播画面不变')
      undo.current.pop()
      setCount(undo.current.length)
    } catch (error) {
      notify(error instanceof Error && 'code' in error && error.code === 'EXPIRED'
        ? '对阵、七图池或 BP 已被修改，无法撤销，请重核 BP。'
        : '其他窗口已改同一项，已取消撤销并保留最新草稿')
    }
  }
  async function resolve(keep: boolean) {
    if (resolvingNow.current) return
    resolvingNow.current = true
    setResolvePhase(keep && !conflict ? 'writing' : 'confirm')
    try {
      return await resolveDraft(keep)
    } finally {
      resolvingNow.current = false
      setResolvePhase(undefined)
      retrySleep()
    }
  }
  async function resolveDraft(keep: boolean) {
    if (!keep) {
      if (!(await leaveEditor())) return
      if (
        !(await confirmEdit({
          title: '载入最新草稿？',
          message: '将放弃本窗口未保存的修改并载入最新草稿，当前在播画面不变。',
          action: '放弃并载入',
          danger: true,
        }))
      )
        return
      setResolvePhase('loading')
      await reload(true)
      notify('已载入最新草稿，在播不变')
      return true
    }
    if (
      conflict &&
      !(await confirmEdit({
        title: '保留本窗修改？',
        message: '仅用本窗口内容覆盖冲突字段，其余部分合并最新草稿，不影响当前在播画面。',
        action: '保留并合并',
      }))
    )
      return
    setResolvePhase('writing')
    resolveAt.current = conflict
    block.current = false
    await flush()
    notify('已保存')
  }
  async function prepare(context: (studio: Studio) => unknown) {
    if (committing.current) throw Error('正在保存赛程，请稍后再试')
    const prepared = current.current?.studio
    await flush()
    if (held.current) throw Error('另一窗口已切换赛事，请先完成或放弃当前输入。')
    const latest = current.current?.studio
    if (
      prepared !== latest &&
      (!prepared || !latest || JSON.stringify(context(prepared)) !== JSON.stringify(context(latest)))
    )
      throw Error('准备内容已改变，已取消操作。请核对当前场次后重试。')
  }
  async function run(action: string, payload: Record<string, unknown> = {}, shortcut = false): Promise<unknown> {
    if (exiting.current && action !== 'emergency') return
    activeActions.current++
    const fast = (action === 'hide' && payload.previewOnly === true) || immediateStop(current.current?.studio, action)
    if (action === 'emergency' || (action === 'hide' && fast)) {
      cancel.current++
      answer(false)
    }
    const key = cancel.current
    const epoch = actionEpoch.current
    const liveRevision = displayed.current
    try {
      // The desk takes the rendered preview, even when an old macro maps its name to a cue.
      const preview = payload.previewOnly === true && !fast
      if (preview && state?.revision !== version.current)
        throw Error('准备内容已改变，请核对预览后重新播出')
      if (!fast) await prepare((studio) => payload.hidden || preview ? studio : actionContext(studio, action))
      const studio = current.current?.studio
      const target = action === 'custom' ? String(payload.id) : action
      const display = studio && !payload.hidden && usesSyncedOutput(studio, target)
      const request = {
        action,
        payload: {
          ...payload,
          direct: fast,
          liveRevision: payload.liveRevision ?? (display ? liveRevision ?? -1 : undefined),
          epoch: payload.epoch ?? epoch,
          revision: held.current ? -1 : version.current,
        },
      }
      if (key !== cancel.current) return
      let result
      try {
        result = await api('action', request)
      } catch (e) {
        if (!(e instanceof Failure) || !e.info.warnings || key !== cancel.current) throw e
        if (shortcut && !document.hasFocus()) await desktop.command('main')
        if (key !== cancel.current) return
        const accepted = await ask({
          actionConfirmation: true,
          title:
            e.info.confirmation?.title ??
            (payload.hidden
              ? payload.liveVisible
                ? '同步并隐藏当前画面？'
                : '后台同步（保持隐藏）？'
              : '输出前确认'),
          message: e.info.warnings,
          action:
            e.info.confirmation?.action ??
            (payload.hidden ? (payload.liveVisible ? '同步并隐藏' : '继续后台同步') : '仍然输出'),
        })
        if (!accepted || key !== cancel.current) return
        if (dirty.current || request.payload.revision !== version.current) {
          notify('准备内容已改变，请核对预览后重新播出')
          return
        }
        result = await api('action', {
          action,
          payload: { ...request.payload, approved: e.info.approved, liveRevision: e.info.liveRevision },
        })
      }
      if (action === 'emergency') notify('已急停（本软件画面已隐藏、声音已停），请立刻看 OBS 确认画面和声音')
      return result
    } catch (e) {
      sleepAfterWork = false
      notify((e as Error).message)
      throw e
    } finally {
      actionFinished()
      void refresh()
    }
  }
  async function setClock(action: string, seconds?: number) {
    if (exiting.current) return
    activeActions.current++
    try {
      await api('clock', { action, seconds })
      await refresh()
    } catch (error) {
      sleepAfterWork = false
      notify(error instanceof Error ? error.message : String(error))
    } finally {
      actionFinished()
    }
  }
  async function mix({ action, value }: Pick<MediaCommand, 'action' | 'value'>) {
    if (action === 'emergency' || action === 'mute') {
      await run(action)
      return
    }
    if (exiting.current) return
    activeActions.current++
    const key = cancel.current
    const epoch = actionEpoch.current
    try {
      await prepare(mixerContext)
      if (key !== cancel.current) return
      await api('mixer', { action, value, revision: version.current, epoch })
      await refresh()
    } catch (e) {
      sleepAfterWork = false
      notify((e as Error).message)
    } finally {
      actionFinished()
    }
  }
  async function copyOutput() {
    if (!monitor?.outputUrl) {
      notify('等待本机服务就绪后获取源地址')
      return false
    }
    try {
      await desktop.command('copy-output', monitor.outputUrl)
      notify('已复制 OBS 来源地址')
      return true
    } catch {
      notify('剪贴板不可用，请到「设置 → 开播连接」手动复制')
      return false
    }
  }
  function act(action: string, params?: Record<string, unknown>) {
    void run(action, params).catch(() => {})
  }
  const loaded = !!state
  useLayoutEffect(() => {
    if (loaded) void desktop.command('controls-loaded')
  }, [loaded])
  const pollMs = monitorInterval(online ? monitor?.live : undefined, monitor?.videoUrl)
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (!document.hidden || !current.current) void refresh(true)
    }, pollMs)
    return () => window.clearInterval(timer)
  }, [pollMs])
  useEffect(() => {
    void refresh()
    const onVisible = () => {
      if (!document.hidden) void refresh()
    }
    document.addEventListener('visibilitychange', onVisible)
    let reviewedBp: string | undefined
    const unsubscribe = desktop.onRequest(async (key) => {
      if (typeof key !== 'string') return ask(key)
      if (key === 'dismiss') {
        cancel.current++
        return answer(false)
      }
      if (key === 'shortcut-unavailable') {
        notify('主台未就绪，快捷键未执行，请核对画面和场次后重试。')
        return
      }
      if (key === 'shortcut-remapped') {
        notify('该快捷键动作已重新编排，本次未执行。请等主台就绪后核对步骤再试。')
        return
      }
      if (key === 'shortcut-busy') {
        notify('动作执行中，快捷键未执行。请稍后重试，或按急停。')
        return
      }
      if (key === 'shortcut-uncertain') {
        notify('无法确认快捷键执行结果，请先核对画面、声音和动作设置。')
        return
      }
      if (key === 'prepare-exit') {
        reviewedBp = pendingBp()
        return !!reviewedBp
      }
      if (key === 'resume-editing') {
        exiting.current = false
        document.body.inert = false
        return
      }
      const closing = key === 'flush' || key === 'flush-exit' || key === 'flush-idle'
      if (closing && committing.current) return false
      if (closing && activeUploads) throw Error('请等待素材上传完成')
      if (key === 'sleep') {
        const keepOpen = () => {
          sleepAfterWork = !!(activeUploads || activeActions.current || resolvingNow.current || committing.current)
          return !current.current || sleepAfterWork || pendingBp() ||
            document.querySelector('[data-unsaved=true]:not([inert] *),[data-saving-password=true],[data-keep-awake=true]') ||
            document.querySelector(
              '.shade[open],.conflict,.editor,.ss-split,.ss-panel textarea:not(details textarea, .ss-bp textarea:placeholder-shown),input[type=file]:focus',
            )
        }
        if (keepOpen()) return false
        await flush()
        if (keepOpen() || dirty.current || block.current) return false
        return serialize.current(undo.current)
      }
      if (!closing) {
        if (!current.current) return false
        // Acknowledge delivery immediately. A pending decision must not trigger the IPC timeout and steal focus.
        void run(key, {}, true).catch(() => desktop.command('main'))
        return
      }
      const editing = () => (key === 'flush-idle' && activeActions.current > 0) ||
        resolvingNow.current || committing.current || activeUploads ||
        document.querySelector('[data-unsaved=true]:not([inert] *),[data-saving-password=true],.editor input[type=file]:disabled')
      if (editing()) return false
      exiting.current = true
      cancel.current++
      await flush()
      if (!exiting.current || dirty.current || block.current || editing()) return false
      const pending = pendingBp()
      if (pending && (key !== 'flush-exit' || pending !== reviewedBp)) return false
      document.body.inert = true
      return true
    })
    return () => {
      document.removeEventListener('visibilitychange', onVisible)
      unsubscribe()
    }
  }, [])
  const message = resolveDraftSaveNotice(notice.message, {
    online,
    blocked: Boolean(error),
    conflict: Boolean(conflict),
    saving,
    resolving: resolvePhase,
  })
  useEffect(() => {
    if (message) {
      const id = setTimeout(() => notify(''), 5200)
      return () => clearTimeout(id)
    }
  }, [notice, message])
  return {
    state,
    monitor,
    mix,
    setClock,
    conflict,
    message,
    noticeId: notice.id,
    resolving,
    copyOutput,
    loading,
    notify,
    online,
    error,
    resolve,
    change,
    refresh,
    act,
    run,
    saving,
    append,
    flush,
    reverse,
    undoCount,
    undoChangesEvent: undo.current.at(-1)?.before.book.activeId !== state?.studio.book.activeId,
    importing,
    removing: submission === 'delete',
    submitSchedule,
    importError,
    clearImportError: () => setImportError(''),
    question,
    ask,
    confirmEdit,
    leaveEditor,
    answer,
  }
}
export type Control = ReturnType<typeof useDirector>
