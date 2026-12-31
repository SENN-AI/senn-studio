import { useEffect, useState, useRef } from 'react'
import { createRoot } from 'react-dom/client'
import { flushSync } from 'react-dom'
import {
  Settings2,
  Undo2,
  AlertTriangle,
  ChevronRight,
  Tv,
  Images,
  Moon,
  Sun,
  X,
  type LucideIcon,
} from 'lucide-react'
import { defaultAppearance, type Appearance } from '../shared/desktop'
import { GraphicRenderer } from '../main'
import { SeasonPanel } from '../season'
import type { TabSession } from '../season/match-tabs'
import { BpImport, ScheduleImport } from '../season/imports'
import { fixture } from '../season/match-editor'
import { activeEvent, prepareOnlyMatch, programMatchId, updateEvent, setMatch, type SeasonMatch } from '../season/model'
import type { MediaPanelProps } from '../media/model'
import { api, desktop, useDirector, upload, type Machine, type UndoEntry } from './control'
import { restoreSession, saveSession, type WindowSession } from './window-session'
import { addProfiles, matchProfile, previewScene, type Profile } from './model'
import type { captureSnapshot } from './window-data'
import { OnboardingBar } from './OnboardingBar'
import { ExportControls, LiveExportButton } from './TicketTools'
import { outputStatus } from './output-status'
import { LiveDesk, Stop, OutputLine } from './LiveDesk'
import { Settings } from './Settings'
import { Decision, DialogLayer, StudioDialog } from './Dialogs'
import { History, Library, BrandPanel, type LibraryView } from './Panels'
import './output.css'
import './studio.css'
import './appearance.css'
import './panels.css'

type Page = '直播台' | '素材' | '设置'
const pageTabs: [Exclude<Page, '设置'>, LucideIcon][] = [
  ['直播台', Tv],
  ['素材', Images],
]
// Older sleeping windows saved the previous page names; keep them resumable.
const legacyPages: Record<string, Page> = { 赛事管理: '直播台', 赛程: '直播台', 素材库: '素材', 赛事包装: '设置' }
const initialAppearance = desktop?.initialAppearance ?? defaultAppearance
const query = new URLSearchParams(location.search)
const initialPage: Page = '直播台'
const root = createRoot(document.getElementById('root')!)

if (!query.has('capture')) document.documentElement.dataset.appearance = initialAppearance

// CSS backgrounds and the shared SVG mask are absent from document.images.
async function decodeCaptureArt(customBackground?: string) {
  const masks = document.querySelector('.holding-artwork')
  const source = masks ? '/holding/cspl-holding-masks.svg' : customBackground
  if (!source) return
  const image = new Image()
  if (masks) image.crossOrigin = 'anonymous' // Match the CSS mask request so both share one load.
  image.src = source
  try {
    await image.decode()
  } catch (error) {
    if (masks || !(error instanceof DOMException && error.name === 'EncodingError')) throw error
    // Missing or corrupt user artwork has the same neutral fallback as live output.
    console.warn('自定义赛事背景无法解码，导出将保留纯色底图')
  }
}

async function capture(mode: string) {
  document.body.className = 'capture'
  const { data, bpPlayback: livePlayback, clock } =
    await api<ReturnType<typeof captureSnapshot>>('studio?capture=' + encodeURIComponent(mode))
  const bpPlayback =
    data.template === 'bp'
      ? {
          ...livePlayback,
          phase: 'complete' as const,
          animateIndex: undefined,
          revealedCount: 7,
          playing: false,
        }
      : undefined
  flushSync(() =>
    root.render(
      <GraphicRenderer data={{ ...data, bpPlayback, holdingCountdown: clock }} visible capture />,
    ),
  )
  await Promise.all([
    document.fonts.ready,
    ...Array.from(document.images, (img) => img.decode()),
    decodeCaptureArt(data.brand?.custom ? data.brand.background : undefined),
  ])
  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
}

function resolvePage(saved?: string): Page {
  if (saved === '直播台' || saved === '素材' || saved === '设置') return saved
  return (saved && legacyPages[saved]) || initialPage
}

// Only local navigation and undo belong to a sleeping window. Live state always comes from the service.
function saveWindow(page: Page, preview: string, library: LibraryView, tabs: Map<string, TabSession>, undo: UndoEntry[]) {
  if (!undo.length && !tabs.size && page === initialPage && preview === 'matchup') return
  return saveSession({ page, preview, library: page === '素材' ? library : undefined, tabs: [...tabs], undo })
}

function App({ session }: { session?: WindowSession }) {
  const restored = resolvePage(session?.page)
  const [page, go] = useState<Page>(restored)
  const [editing, edit] = useState(false)
  const [checksFirst, setChecksFirst] = useState(false)
  const [importDate, setImportDate] = useState<string>()
  const [libraryView, selectLibrary] = useState<LibraryView>(session?.library ?? 'teams')
  const tabSessions = useRef(new Map<string, TabSession>(session?.tabs))
  const importSession = useRef(0)
  const [editorKey, resetEditor] = useState(0)
  const [transfers, setTransfers] = useState<Record<string, string>>({})
  const [importMode, setImport] = useState<'bp' | 'schedule'>()
  const [bpTarget, setBpTarget] = useState<SeasonMatch>()
  const [preview, setPreview] = useState(session?.preview ?? 'matchup')
  const [info, set] = useState<Machine>()
  const [infoError, setInfoError] = useState(false)
  const [selection, setSelection] = useState<Appearance>()
  const c = useDirector(() => {
    const entries = [...tabSessions.current.values()].flatMap(({ eventId, paste }) =>
      Object.entries(paste ?? {})
        .filter(([, text]) => text.trim())
        .map(([id, text]) => [eventId, id, text]),
    )
    return entries.length ? JSON.stringify(entries) : ''
  }, session?.undo ?? [], (history) => saveWindow(page, preview, libraryView, tabSessions.current, history), preview)
  const reload = (saved?: Machine) => {
    if (saved) {
      set(saved)
      setInfoError(false)
      return
    }
    void desktop
      .command('info')
      .then((v) => {
        set(v as Machine)
        setInfoError(false)
      })
      .catch(() => {
        setInfoError(true)
        c.notify('无法读取本机设置，请点击重连后重试')
      })
  }
  useEffect(() => desktop.onAppearance(setSelection), [])
  useEffect(() => desktop.onSettings(reload), [])
  useEffect(reload, [])
  const appearance: Appearance = selection ?? info?.appearance ?? initialAppearance
  useEffect(() => {
    document.documentElement.dataset.appearance = appearance
  }, [appearance])
  const s = c.state
  const reconnect = async () => {
    try {
      await desktop.command('reconnect')
      reload()
      await c.refresh()
    } catch {
      c.notify('无法连接或启动本机服务，请检查资料目录权限和端口占用后重试。')
    }
  }
  const stop = () => c.act('emergency')
  const decision = c.question && <Decision question={c.question} answer={c.answer} stop={stop} />
  if (!s || !info)
    return (
      <main className="director waiting" data-appearance={appearance}>
        <h2>SENN Studio</h2>
        <span role="status">
          {c.message ||
            (infoError
              ? '无法读取本机设置，请点击重连后重试'
              : c.loading || s
                ? '正在读取本机资料…'
                : '正在重连本机服务…')}
        </span>
        {((!c.loading && !s) || infoError) && (
          <button type="button" onClick={reconnect}>
            重连
          </button>
        )}
        <button
          type="button"
          className="panic"
          title="立刻隐藏本软件画面、关掉本软件所有声音，并中断 BP 和动作（保计时，不动 OBS）"
          aria-label="急停：隐藏本软件画面、关掉本软件所有声音并中断 BP 和动作"
          onClick={stop}
        >
          急停
        </button>
        {decision}
      </main>
    )
  const studio = s.studio
  const setAppearance = (next: Appearance) => {
    if (next === appearance) return
    void desktop
      .command('appearance', next)
      .then(() => setSelection(next))
      .catch((e) => c.notify(e instanceof Error ? e.message : String(e)))
  }
  const event = activeEvent(studio.book)
  const p = matchProfile(studio)
  const current = event.matches.find((item) => item.id === event.currentId)
  const patch = (update: Partial<Profile>) => {
    const library = update.media
      ? [...Object.values(update.media.playlists).flat(), ...update.media.videos]
      : []
    const catalog = library.length
      ? Array.from(new Map([...studio.catalog, ...library].map((t) => [t.url, t])).values())
      : studio.catalog
    const next = { ...p, ...update }
    const original = event.profile as Profile
    let revised = event
    if (current?.customMedia || current?.customSponsors) {
      revised = setMatch(event, {
        ...current,
        customMedia: current.customMedia ? next.media : undefined,
        customSponsors: current.customSponsors ? next.holding.sponsors : undefined,
      })
      if (current.customMedia) next.media = original.media
      if (current.customSponsors) next.holding = { ...next.holding, sponsors: original.holding.sponsors }
    }
    c.change({ ...studio, catalog, book: updateEvent(studio.book, { ...revised, profile: next }) })
  }
  const mixer: MediaPanelProps = {
    config: p.media,
    catalog: studio.catalog,
    status: c.monitor?.media ?? null,
    upload,
    uploads: {
      scope: JSON.stringify([event.id, current?.customMedia ? current.id : null]),
      status: transfers,
      report: (id, message) => setTransfers((before) => {
        const next = { ...before }
        if (message) next[id] = message
        else delete next[id]
        return next
      }),
    },
    append: c.append,
    notify: c.notify,
    onChange: (media, field) => {
      patch({ media })
      if (page === '直播台' && field) void c.mix({ action: 'configure', value: field })
    },
    send: (cmd) => {
      void c.mix(cmd).catch(() => {})
    },
  }
  const props = { s, c, patch }
  const ImportPanel = importMode === 'schedule' ? ScheduleImport : BpImport
  const closeImport = async () => {
    if (await c.leaveEditor()) setImport(undefined)
  }
  const focusAfterEdit = (ready = false) => {
    const active = document.activeElement
    if (document.querySelector('dialog[open]')) return
    if (ready) {
      document.querySelector<HTMLElement>('.flight-choices [aria-pressed=true]')?.focus({ preventScroll: true })
      return
    }
    if (active && active !== document.body && !active.matches(':disabled,[inert] *')) return
    const target =
      document
        .querySelector<HTMLElement>(
          '.onboarding-step[data-step="1"] .primary, .onboarding-reopen button:first-child, ' +
            '.day-actions button:enabled, .flight-choices [aria-pressed=true], .ss-tab[aria-selected=true]',
        )
      ?? document.querySelector<HTMLElement>('.onboarding-bar .primary')
    target?.focus({ preventScroll: true })
  }
  const m = c.monitor
  const connectionStatus = !c.online ? '服务断开' : m?.connected ? '输出页已接入' : '未连输出页'
  const connectionHint = !c.online
    ? '本机服务断开，请先在 OBS 隐藏来源再重连'
    : m?.connected
      ? '输出页已接入（含浏览器预览），开播前请在 OBS 核对画面与音轨'
      : '未连输出页，请点「设置」复制 OBS 源地址'
  const warning =
    m?.storageError || m?.restoreError || info.warning || m?.media?.warning || m?.receipt?.error ||
    (m?.obs?.obsError && '上次联动 · ' + m.obs.obsError)
  const goTo = async (v: Page, check = false) => {
    if (page === v || !(await c.leaveEditor())) return
    if (page === '素材') selectLibrary('teams')
    setChecksFirst(check)
    edit(false)
    go(v)
    setImport(undefined)
  }
  const saveStatus = (
    <>
      {c.message && (
        <div key={c.noticeId} className="inline-message" role="status">
          <span title={c.message}>{c.message}</span>
          <button
            type="button"
            className="notice-close"
            aria-label="关闭提示"
            title="关闭提示"
            onClick={() => c.notify('')}
          >
            <X aria-hidden="true" />
          </button>
        </div>
      )}
      <span
        className="save-label"
        role="status"
        data-saving={c.saving}
        title={
          c.error
            ? '自动保存已暂停，请处理下方提示栏'
            : c.importing
              ? c.removing ? '正在删除场次' : '正在导入草稿'
              : c.saving
                ? '草稿自动保存中（不影响在播）'
                : '草稿已保存（不影响当前播出；快捷键等本机设置在「设置」里单独保存）'
        }
      >
        {m?.obs.busy ? '执行中　' : ''}
        {c.error ? (
          '未保存'
        ) : c.importing ? (
          c.removing ? '删除中' : '导入中'
        ) : c.saving ? (
          '保存中'
        ) : (
          <>
            <span className="saved">已保存</span>
            <span className="unsaved">未保存</span>
            <span className="bp-pending">BP 未导</span>
            <span className="schedule-pending">待合并</span>
          </>
        )}
      </span>
    </>
  )
  function openImport(mode: 'bp' | 'schedule', date?: string) {
    c.clearImportError()
    importSession.current++
    setImportDate(date)
    setBpTarget(mode === 'bp' && (date === undefined || current?.date === date) ? current : undefined)
    setImport(mode)
  }
  const program = m?.live ?? s.live
  const season = (
    <SeasonPanel
      management={page === '设置'}
      desk={{
        programId: programMatchId(event.id, program),
        showing: outputStatus(c.online, program, m).showing,
        preview: () => setPreview('matchup'),
        editing, edit, stop, import: openImport, importing: c.importing,
        feedback: <>
          {c.importError && <small role="alert">{c.importError}</small>}
          {c.error && <small role="alert">{c.error}</small>}
          {c.message && <small role="status">{c.message}</small>}
        </>,
      }}
      initialTabs={tabSessions.current.get(event.id)}
      removedTabs={[...tabSessions.current.values()].filter(
        (session) => !studio.book.events.some((item) => item.id === session.eventId),
      )}
      leaveEditor={c.leaveEditor}
      rememberTabs={(session) => {
        tabSessions.current.set(session.eventId, session)
      }}
      history={<History {...props} />}
      library={studio.library}
      book={studio.book}
      notify={c.notify}
      saveState={{ online: c.online, blocked: Boolean(c.error), conflict: Boolean(c.conflict) }}
      onChange={async (book, operation) => {
        if (operation) return !!(await c.submitSchedule(book, operation))
        const target = activeEvent(book)
        if (
          (m?.live ?? s.live).visible &&
          target.id !== event.id &&
          !(await c.confirmEdit({
            title: '切换准备赛事？',
            message: '将控制台准备区切换为「' + target.name + ' ' + target.season + '」，当前在播画面和声音不变。',
            action: '切换准备赛事',
          }))
        )
          return false
        const prepared = target.id === event.id ? book : prepareOnlyMatch(book)
        c.change({ ...studio, book: addProfiles(prepared, s.draft) })
        if (target.id !== event.id) {
          setPreview(activeEvent(prepared).currentId ? 'matchup' : 'today')
        }
        return true
      }}
    />
  )
  return (
    <main className="director ticket" data-appearance={appearance}>
          <header className="top">
            <strong className="studio-brand">
              <i aria-hidden="true" /> SENN <span>Studio</span>
            </strong>
            <nav>
              {pageTabs.map(([v, Icon]) => (
                <button key={v} aria-current={v === page ? 'page' : undefined} onClick={() => goTo(v)}>
                  <Icon aria-hidden="true" />
                  {v}
                </button>
              ))}
            </nav>
            {page === '直播台' && <div className="desk-notices">{saveStatus}</div>}
            <div className="inline utilities">
              <button
                title="撤销上一步草稿（不影响在播）"
                aria-label="撤销"
                disabled={!c.undoCount || c.importing}
                onClick={async () => {
                  if (c.undoChangesEvent && !(await c.leaveEditor())) return
                  flushSync(c.reverse)
                  focusAfterEdit()
                }}
              >
                <Undo2 />
              </button>
              <button
                title={
                  appearance === 'dark'
                    ? '切换浅白界面（仅本机，不影响 OBS）'
                    : '切换暗黑界面（仅本机，不影响 OBS）'
                }
                aria-label={appearance === 'dark' ? '切换浅色' : '切换深色'}
                onClick={() => setAppearance(appearance === 'dark' ? 'light' : 'dark')}
              >
                {appearance === 'dark' ? <Sun /> : <Moon />}
              </button>
              <span id="connection-status" className="connection-status" role="status" title={connectionHint}>
                <span className={'status-dot' + (m?.connected ? ' ok' : '')} />
                {connectionStatus}
              </span>
              <button
                title={
                  !c.online
                    ? '本机服务已断开，请先在 OBS 隐藏来源再重连'
                    : m?.connected
                      ? '已有输出页接入（开播前仍请在 OBS 核对画面与音轨）'
                      : '打开开播连接设置，复制源地址到 OBS 浏览器来源'
                }
                className="connection-settings"
                aria-describedby="connection-status"
                aria-current={page === '设置' ? 'page' : undefined}
                onClick={() => goTo('设置')}
              >
                <Settings2 aria-hidden="true" />
                设置
              </button>
            </div>
          </header>
          <section className={page === '直播台' ? 'canvas' : 'canvas workspace'} key={page + editorKey} inert={c.importing && !c.removing}>
            {page === '直播台' && (
              <LiveDesk
                {...props}
                schedule={season}
                mixer={mixer}
                selected={preview}
                select={setPreview}
                warning={
                  c.online &&
                  warning && (
                    <button type="button" className="issue" title={warning} onClick={() => goTo('设置', true)}>
                      <AlertTriangle />
                      <span>{warning}</span>
                      <ChevronRight className="issue-arrow" aria-hidden="true" />
                    </button>
                  )
                }
              />
            )}
            {page === '素材' && <Library {...props} mixer={mixer} view={libraryView} select={selectLibrary} />}
            {page === '设置' && (
              <Settings
                {...props}
                checksFirst={checksFirst}
                info={info}
                reload={reload}
                appearance={appearance}
                onAppearance={setAppearance}
                eventPanel={<>
                  {season}
                  <div className="inline">
                    <ExportControls c={c} draft={previewScene(p.brand, preview, !event.matches.length)} disabled={!c.online} />
                    {(m?.live ?? s.live).revision > 0 && <LiveExportButton c={c} />}
                  </div>
                </>}
                onboarding={<OnboardingBar addressVisible s={s} c={c} onImportSchedule={() => openImport('schedule')} />}
                brandPanel={<BrandPanel key={event.id} {...props} />}
              />
            )}
          </section>
          {page !== '直播台' && (
            <footer className="transport">
              <OutputLine {...props} />
              {saveStatus}
              <Stop c={c} />
            </footer>
          )}
      {!c.online && (
        <aside className="offline" role="alert">
          <AlertTriangle />
          本机服务已断开，请先在 OBS 隐藏来源，正在自动重连…
          <button type="button" onClick={reconnect}>重连</button>
        </aside>
      )}
      <DialogLayer>
        {importMode && (
          <StudioDialog
            mode="import"
            title={importMode === 'schedule' ? '导入赛程' : '导入BP'}
            cancel={closeImport}
            stop={stop}
          >
            {!c.online && (
              <div className="ss-bar ss-warning" role="alert">
                服务断开，输入保留在本窗。
                <button type="button" onClick={reconnect}>重连</button>
              </div>
            )}
            {c.importError && <small role="alert">{c.importError}</small>}
            <div style={{ display: 'contents' }} inert={c.importing}>
              <ImportPanel
                key={importSession.current}
                undoDraft={importMode === 'schedule' && c.undoCount && !c.undoChangesEvent && !c.importing ? c.reverse : undefined}
                event={event}
                library={studio.library}
                date={
                  importDate ?? (current?.date ||
                    new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10))
                }
                match={bpTarget && (event.matches.find((item) => item.id === bpTarget.id) ?? bpTarget)}
                cancel={closeImport}
                apply={async (changed, focus, message) => {
                  const book = prepareOnlyMatch(updateEvent(studio.book, changed))
                  const saved = await c.submitSchedule(book, 'import')
                  if (!saved) return
                  const target = saved.currentId
                  const moved = saved.id !== event.id || target !== activeEvent(book).currentId ||
                    (importMode === 'bp' && target !== focus)
                  const prepared = saved.matches.find((match) => match.id === target)
                  flushSync(() => {
                    setImport(undefined)
                    if (moved) setPreview(target ? 'matchup' : 'today')
                    else if (importMode === 'bp' && target === focus) setPreview('bp')
                    else if (!event.currentId) setPreview(target ? 'matchup' : 'today')
                  })
                  focusAfterEdit(true)
                  c.notify(moved ? message + ' · 当前准备「' + saved.name + (prepared ? ' · ' + fixture(prepared) : ' · 未选场') + '」，请核对。'
                    : target ? message : message + ' · 请选本场')
                }}
              />
            </div>
          </StudioDialog>
        )}
      </DialogLayer>
      <DialogLayer>{decision}</DialogLayer>
      {c.error && c.online && (
        <aside className="conflict" role="alert" aria-busy={c.resolving}>
          <span>{c.error}</span>
          <button
            type="button"
            disabled={c.resolving}
            onClick={() => void c.resolve(true).catch((e) => c.notify(e instanceof Error ? e.message : String(e)))}
          >
            {c.resolving ? (c.conflict ? '合并中…' : '保存中…') : c.conflict ? '保留本窗修改' : '重试保存'}
          </button>
          <button
            type="button"
            disabled={c.resolving}
            onClick={async () => {
              if (await c.resolve(false).catch((e) => c.notify(e instanceof Error ? e.message : String(e)))) {
                setImport(undefined)
                resetEditor((value) => value + 1)
              }
            }}
          >
            载入最新
          </button>
        </aside>
      )}
    </main>
  )
}
if (query.has('capture')) window.imageReady = capture(query.get('capture')!)
else if (desktop?.resume) {
  void desktop.command('resume').then((value) => {
    root.render(<App session={typeof value === 'string' ? restoreSession(value) : undefined} />)
  })
} else root.render(<App />)
