import { useEffect, useMemo, useState, type CSSProperties, type Dispatch, type ReactNode, type SetStateAction } from 'react'
import { flushSync } from 'react-dom'
import {
  ChevronDown,
  Clapperboard,
  Columns2,
  Expand,
  ArrowRight,
  CalendarPlus,
  PencilLine,
  Ellipsis,
  EyeOff,
  Gamepad2,
  Music2,
  Music,
  Play,
  Square,
  Volume2,
  VolumeX,
  Pin,
  Trophy,
  Timer,
  Radio,
  CalendarDays,
  Map as MapIcon,
  Users,
  type LucideIcon,
} from 'lucide-react'
import {
  activeEvent, chooseCurrent, emptyMatch, nextMatchId, ordered, prepareOnlyMatch, setMatch,
  updateEvent, type SeasonMatch,
} from '../season/model'
import { fixture, identity, MatchEditor } from '../season/match-editor'
import { bpProblem } from '../season/projection'
import { useHoldingSeconds } from '../shared/use-holding-seconds'
import { getHoldingRemainingSeconds } from '../shared/state'
import { getLiveActionUiState, isDraftSynced } from '../shared/control-workflow'
import { PreviewFrame } from '../main'
import { available as availableTracks } from '../media/model'
import { Mixer, type MediaPanelProps } from '../media'
import { listActions } from '../broadcast'
import { type Control, desktop } from './control'
import { captions, profile, scene, scenes, matchProfile, outputLabel, differentOutput, immediateStop, validateScene, todayScheduleErrors, type Snapshot, type Profile } from './model'
import { OnboardingBar } from './OnboardingBar'
import { FixtureTarget, FixtureTeams, FrameSummary } from './FixtureTeams'
import { DialogLayer, StudioDialog } from './Dialogs'
import { ExportControls, LiveExportButton, RestoreOutput } from './TicketTools'
import { outputStatus } from './output-status'
import type { DeskView } from './window-session'

type Props = { s: Snapshot; c: Control }
const pinIcons: Record<string, LucideIcon> = {
  today: CalendarDays,
  matchup: Users,
  bp: MapIcon,
  game: Gamepad2,
  break: Timer,
}
function ClockValue({ s, c, dial }: Props & { dial?: boolean }) {
  const clock = c.monitor?.clock ?? s.clock
  const left = useHoldingSeconds(clock)
  const running = clock.status === 'running'
  const value =
    clock.status === 'complete'
      ? '已归零'
      : !left && clock.status === 'idle'
        ? '∞'
        : [Math.floor(left / 60), left % 60].map((n) => String(n).padStart(2, '0')).join(':')
  if (!dial) return value
  const fraction = Math.min(1, left / Math.max(1, clock.configuredSeconds))
  return (
    <span className="clock-readout" data-running={running} style={{ '--remaining': fraction + 'turn' } as CSSProperties}>
      <span>{running ? '中场剩余' : clock.status === 'paused' ? '已暂停' : '中场计时'}</span>
      <strong>
        {value.includes(':') ? (
          <>
            {value.split(':')[0]}:<span key={left}>{value.slice(-2)}</span>
          </>
        ) : (
          value
        )}
      </strong>
      <i aria-hidden="true">
        <svg viewBox="-50 -50 100 100" fill="none">
          <g transform="rotate(-90)">
            <circle r="46" stroke="var(--dial-tick)" strokeWidth="3.5" pathLength="72" strokeDasharray="0.45 0.55" />
            <circle r="39" stroke="var(--dial-track)" strokeWidth="6" />
            <circle
              r="39"
              stroke="var(--signal)"
              strokeWidth="6"
              strokeLinecap="round"
              pathLength="1"
              strokeDasharray={fraction + ' 1'}
            />
            <circle r="32" stroke="var(--rule)" strokeWidth="1" />
          </g>
        </svg>
      </i>
    </span>
  )
}

export function TimeControls({ s, c }: Props) {
  const [minutes, setMinutes] = useState('10')
  const clock = c.monitor?.clock ?? s.clock
  const left = getHoldingRemainingSeconds(clock)
  const running = clock.status === 'running'
  const nextId = nextMatchId(s.studio.book)
  const next = activeEvent(s.studio.book).matches.find((m) => m.id === nextId)
  const startAt = next?.date && next.time ? +new Date(next.date + 'T' + next.time) : 0
  const untilNext = startAt - Date.now()
  const { setClock } = c
  function until() {
    const seconds = Math.ceil((startAt - Date.now()) / 1000)
    if (!(seconds > 0)) return c.notify('下场时间已过，请检查赛程')
    void setClock('start', seconds)
  }
  return (
    <section className="timer-tools" aria-label="中场计时" data-keep-awake={minutes !== '10'}>
      <ClockValue s={s} c={c} dial />
      <div className="inline clock-line">
        <button
          onClick={() =>
            setClock(
              running ? 'pause' : clock.status === 'paused' ? 'resume' : 'start',
              left || clock.configuredSeconds,
            )
          }
        >
          {running ? '暂停计时' : clock.status === 'paused' ? '继续计时' : '开始计时'}
        </button>
        <button onClick={() => setClock('reset')}>重置</button>
      </div>
      <div className="inline" role="group" aria-label="调整剩余时间">
        {[-1, 1, 5].map((n) => (
          <button key={n} onClick={() => setClock('adjust', n * 60)}>
            {n > 0 ? '+' : ''}
            {n} 分
          </button>
        ))}
      </div>
      <div className="inline presets">
        <b>预设时长</b>
        {[1, 3, 5, 10, 15, 30].map((n) => (
          <button key={n} onClick={() => setClock('start', n * 60)}>
            {n} 分
          </button>
        ))}
      </div>
      <div className="inline">
        <input
          type="number"
          min={1}
          max={10080}
          aria-label="自定义分钟"
          value={minutes}
          onChange={(e) => setMinutes(e.target.value)}
        />
        <button
          disabled={!Number.isInteger(+minutes) || +minutes < 1 || +minutes > 10080}
          onClick={() => setClock('start', Number(minutes) * 60)}
        >
          按分钟开始
        </button>
      </div>
      <div className="inline">
        {untilNext > 0 && untilNext <= 604800000 && <button onClick={until}>到下场 · {next?.time}</button>}
        <button title="中场画面不显示倒计时限制（显示 ∞）" onClick={() => setClock('infinite')}>不限时</button>
      </div>
    </section>
  )
}
function Cues({ s, c }: Props) {
  const media = c.monitor?.media
  const muted = media?.muted && !media.cold
  const config = matchProfile(s.studio)
  const paused = !!media?.channels.pause
  const muteDirect = immediateStop(s.studio, 'mute')
  const muteLabel = muted ? '取消软件静音' : muteDirect ? '软件静音' : '核对静音动作'
  const muteTitle = muted
    ? '取消本软件静音（不动 OBS 混音器）'
    : muteDirect
      ? '只静音本软件，不影响游戏声和麦克风'
      : '静音动作已自定义，点后会先核对步骤'
  function isRemapped(key: 'resume' | 'pause' | 'victory') {
    const steps = config.actions.find((item) => item.id === key)?.steps
    if (!steps) return false
    return steps.length !== 1 || steps[0].kind !== 'local' || steps[0].action !== key || Boolean(steps[0].delayMs)
  }
  function cue(key: 'pause' | 'victory') {
    const program = config.actions.find((item) => item.id === key)
    const mapped = program?.steps.some((step) => step.kind !== 'local' || step.action !== key)
    const available = !!mapped || availableTracks(config.media, key).length > 0
    const name = key === 'pause' ? '暂停' : '胜局'
    const title = isRemapped(key)
      ? name + '动作已自定义（可能切场或不再播曲），点后会先核对步骤'
      : '播' + name + '曲（走 OBS 音频，背景压低到 20%）'
    return { available, text: mapped ? '执行' + name + '动作' : '播' + name + '曲', title }
  }
  const pause = cue('pause')
  const victory = cue('victory')
  const resumeTitle = isRemapped('resume')
    ? '恢复比赛已自定义（可能切场或改了停音），点后会先核对步骤'
    : '停掉提示音、中场和 BP 音乐，当前画面不变（不切 OBS 场景）'
  const missing = [!paused && !pause.available && '暂停', !victory.available && '胜局'].filter(Boolean)
  return (
    <>
      <div className="inline cue-buttons">
        <button
          disabled={!paused && !pause.available}
          className={paused ? 'selected' : ''}
          title={paused ? resumeTitle : pause.title}
          onClick={() => c.act(paused ? 'resume' : 'pause')}
        >
          {paused ? <Play /> : <Music />}
          {paused ? '恢复比赛' : pause.text}
        </button>
        <button
          disabled={!victory.available}
          title={victory.title}
          onClick={() => c.act('victory')}
        >
          <Trophy />
          {victory.text}
        </button>
        <button
          title={
            immediateStop(s.studio, 'stop')
              ? '只停暂停曲和胜局曲，不影响画面和其他音乐'
              : '停音动作已自定义，点后会先核对步骤'
          }
          onClick={() => c.act('stop')}
        >
          <Square />
          {immediateStop(s.studio, 'stop') ? '停提示音' : '核对停音动作…'}
        </button>
        <button
          aria-label={muteLabel}
          title={muteTitle}
          aria-pressed={!!muted}
          onClick={() => c.act(muted ? 'unmute' : 'mute')}
        >
          {muted ? <VolumeX /> : <Volume2 />}
          {muteLabel}
        </button>
      </div>
      {!!missing.length && (
        <small className="cue-hint">请先到「素材 → 音视频」添加或启用{missing.join('、')}曲</small>
      )}
    </>
  )
}
export function Stop({ c }: Pick<Props, 'c'>) {
  return (
    <div className="inline rescue">
      <button
        title={
          immediateStop(c.state?.studio, 'hide')
            ? '只隐藏本软件画面（暂停中场媒体，保留版本、提示音和计时）'
            : '隐藏动作已自定义，点后会先核对步骤'
        }
        onClick={() => c.act('hide')}
      >
        <EyeOff />
        {immediateStop(c.state?.studio, 'hide') ? '隐藏画面' : '核对隐藏动作…'}
      </button>
      <button
        className="panic"
        onClick={() => c.act('emergency')}
        title="立刻隐藏本软件画面、关掉本软件所有声音，并中断 BP 和动作（保计时，不动 OBS）"
        aria-label="急停：隐藏本软件画面、关掉本软件所有声音并中断 BP 和动作"
      >
        <Square />
        急停
      </button>
    </div>
  )
}
const receiptHints: Record<string, string> = {
  已确认: '输出页 5 秒内回执正常（同信号同版本）；浏览器预览也会回执，以 OBS 为准',
  待确认: '输出页已连上，但 5 秒内没收到当前画面回执',
  未连输出页: '还没连上输出页，请把「设置 → 开播连接」的地址填进 OBS 浏览器来源',
  画面异常: '输出页报画面异常，请看「设置 → 开播检查」并核对 OBS',
}

function OutputReceipt({ receipt }: Pick<ReturnType<typeof outputStatus>, 'receipt'>) {
  if (!receipt) return null
  const hint = receiptHints[receipt]
  return (
    <small data-error={receipt === '画面异常' || undefined} title={hint} aria-description={hint}>
      {receipt}
    </small>
  )
}

export function OutputLine({ s, c }: Props) {
  const air = c.monitor?.live ?? s.live
  return (
    <div className="air-info">
      <span key={String(air.visible) + c.online} className={air.visible && c.online ? 'lit' : ''}>
        <Radio />
        {!c.online ? '最后状态' : air.revision === 0 ? '未输出' : air.visible ? '画面显示中' : '画面已隐藏'}
      </span>
      {air.revision > 0 && <b title={outputLabel(air)}>{outputLabel(air)}</b>}
      <OutputReceipt receipt={outputStatus(c.online, air, c.monitor).receipt} />
    </div>
  )
}

export function LiveDesk({
  s,
  c,
  manage,
  mixer,
  warning,
  selected,
  select,
  patch,
  view,
  setView,
}: Props & {
  view: DeskView
  setView: Dispatch<SetStateAction<DeskView>>
  manage: (mode: 'bp' | 'schedule' | 'manage') => void
  mixer: MediaPanelProps
  warning: ReactNode
  selected: string
  select: (value: string) => void
  patch: (value: Partial<Profile>) => void
}) {
  const { tool, compare } = view
  const setTool = (tool: DeskView['tool']) => setView(previous => ({ ...previous, tool }))
  const [overlay, inspect] = useState<'改本场' | '放大预览' | '更多切画' | '混音台'>()
  const [inspectDual, setInspectDual] = useState(false)
  const [visible, setVisible] = useState(!document.hidden)
  useEffect(() => {
    const event = () => setVisible(!document.hidden)
    document.addEventListener('visibilitychange', event)
    return () => document.removeEventListener('visibilitychange', event)
  }, [])
  const { studio } = s
  const event = activeEvent(studio.book)
  const profileData = profile(studio)
  const active = event.matches.find((m) => m.id === event.currentId)
  const nextId = nextMatchId(studio.book)
  const next = event.matches.find((item) => item.id === nextId)
  const onair = c.monitor?.live ?? s.live
  const outputScene = onair.card || (onair.template === 'holding' ? 'break' : onair.template)
  const clock = c.monitor?.clock ?? s.clock
  const empty = !event.matches.length
  const needMatch = !empty && !active && (selected === 'matchup' || selected === 'bp')
  const issue = active && bpProblem(active, event, studio.library)
  const prereq = !empty && selected === 'bp' && !!issue
  const { hasProgram, showing, title: programState, receipt } = outputStatus(c.online, onair, c.monitor)
  const comparing = compare && hasProgram
  const draft = useMemo(() => scene(studio, s.draft, empty ? 'opening' : selected), [studio, s.draft, empty, selected])
  const previewFrame = useMemo(() => <PreviewFrame data={{ ...draft, holdingCountdown: clock }} />, [draft, clock])
  const outputFrame = useMemo(() =>
    hasProgram && <PreviewFrame data={{ ...onair, visible: true, holdingCountdown: clock }} />,
    [hasProgram, onair, clock])
  const outputTitle = hasProgram ? outputLabel(onair) : '暂无输出'
  const draftTitle = outputLabel(draft)
  const differs = differentOutput(onair, draft)
  function displayOutput(action: 'show' | 'replay') {
    c.act(action, { synced: true, liveRevision: onair.revision, epoch: c.monitor?.epoch ?? s.epoch })
  }
  const actions = listActions({ ...studio.obs, actions: profileData.actions })
  const pins = profileData.pins.filter((key) => key !== 'bp' || (active && !issue))
  const label = (k: string) => captions[k] ?? actions.find((a) => a.id === k)?.label ?? k
  function switchTo(id: string) {
    if (event.currentId === id) return
    const match = event.matches.find((item) => item.id === id)
    if (!match || match.disposition) return
    c.change({ ...studio, book: chooseCurrent(studio.book, id) })
    select('matchup')
    setTool('现场')
    c.notify('准备 ' + fixture(match) + ' · 在播画面不变')
  }
  function temporaryMatch() {
    const now = new Date()
    const date = new Date(+now - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10)
    const item = { ...emptyMatch(crypto.randomUUID(), date, event.defaultMode, event.defaultStage), temporary: true }
    const book = updateEvent(studio.book, setMatch(event, item))
    c.change({ ...studio, book: chooseCurrent(book, item.id) })
    select('matchup')
    inspect('改本场')
    c.notify('已加临时场，可撤销 · 在播画面不变')
  }
  function editMatch(match: SeasonMatch) {
    c.change({ ...studio, book: updateEvent(studio.book, setMatch(event, match)) })
  }
  function launch(key: string) {
    const template = Object.hasOwn(scenes, key)
    if (template) select(key)
    if ((key === 'matchup' || key === 'bp') && !active) {
      c.notify('请先选本场')
      return
    }
    if (key === 'bp' && issue) {
      manage('bp')
      return
    }
    c.act(key, template ? { liveRevision: onair.revision, liveVisible: onair.visible } : undefined)
  }
  const audio = c.monitor?.media
  const playing = audio && Object.values(audio.channels).find((v) => v?.state === 'playing')
  const mediaMatches = !['bp', 'holding'].includes(onair.template) ||
    (!c.saving && !!c.monitor?.liveMediaMatches && c.monitor.revision === s.revision)
  const sync = onair.revision > 0 && mediaMatches && isDraftSynced(draft, onair)
  const mapped = profileData.actions.some((action) => action.id === selected)
  const publish = getLiveActionUiState({
    connected: c.online,
    busy: !!c.monitor?.obs.busy,
    draftSynced: sync && !mapped,
    liveVisible: onair.visible,
  })
  const validation = validateScene(draft, () => true)
  const problem = needMatch ? '请先选本场' : prereq ? issue :
    active?.disposition && ['matchup', 'bp'].includes(selected) ? '本场已延期或取消，请调整安排' :
      (!empty && selected === 'today' ? todayScheduleErrors(event, validation)[0] : validation.errors[0])
  const events = studio.book.events
  const eventPicker = events.length > 1 && (
    <select aria-label="准备赛事" value={event.id} onChange={async (e) => {
      const book = prepareOnlyMatch({ ...studio.book, activeId: e.target.value })
      const target = activeEvent(book)
      if (onair.visible && !(await c.confirmEdit({
        title: '切换准备赛事？',
        message: '将控制台准备区切换为「' + target.name + ' ' + target.season + '」，当前在播画面和声音不变。',
        action: '切换准备赛事',
      }))) return
      c.change({ ...studio, book })
      select(target.currentId ? 'matchup' : 'today')
      setTool('现场')
      c.notify('已切准备区 · 在播画面不变')
    }}>
      {events.map((item) => <option key={item.id} value={item.id}>{item.name} {item.season} · {item.matches.length} 场</option>)}
    </select>
  )
  const fixtures = ordered(event.matches)
  const activeIndex = active ? fixtures.findIndex((m) => m.id === active.id) : -1
  const matchPicker = (
    <div className="desk-chooser" title={active ? identity(active) : '准备场次'}>
      <span aria-hidden="true">
        {active ? '第 ' + (activeIndex + 1) + '/' + fixtures.length + ' 场' : '选本场对阵'}
        <ChevronDown />
      </span>
      <select aria-label="准备场次" value={active?.id ?? ''} onChange={(e) => switchTo(e.target.value)}>
        {!active && <option value="" disabled>选本场对阵</option>}
        {fixtures.map((m) => (
          <option key={m.id} value={m.id} disabled={!!m.disposition}>
            {identity(m)}{m.disposition ? ' · 延期/取消' : m.status === 'finished' ? ' · 已结束' : ''}
          </option>
        ))}
      </select>
    </div>
  )
  const outputMatches =
    onair.visible && mediaMatches &&
    (selected === outputScene ? sync : isDraftSynced(scene(studio, s.draft, outputScene), onair))
  const previewLabels: Record<string, string> = {
    opening: '开场',
    today: '赛程',
    matchup: '对阵',
    bp: 'BP',
    break: '中场',
    announcement: '公告',
    ending: '结束',
  }
  const aired = sync && !mapped && showing
  const paired = !draft.card && (draft.template === 'matchup' || draft.template === 'bp')
  const airPaired = !onair.card && (onair.template === 'matchup' || onair.template === 'bp')
  const pending = !empty && !problem && !sync && c.online
  const status = !c.online ? '服务断开' : problem ? '未就绪'
    : sync ? onair.visible ? '已同步' : '已同步 · 隐藏' : '待输出'
  const changingSlot = pending && onair.visible && paired && outputScene === selected &&
    onair.match.time && draft.match.time && onair.match.time !== draft.match.time
  const fixtureStatus = active?.disposition ? '延期/取消' : active?.status === 'finished' ? '已结束' : ''
  const sceneName = empty ? '开场' : previewLabels[selected]
  const programName = previewLabels[outputScene]
  const sideBySide = overlay === '放大预览' && inspectDual && hasProgram
  const closePanel = () => inspect(undefined)
  const openZoom = () => {
    setInspectDual(comparing)
    inspect('放大预览')
  }
  const setComparison = (compare: boolean) => setView(previous => ({ ...previous, compare }))
  const repairMatch = !!problem && !draft.card && !prereq && !!active && ['matchup', 'bp'].includes(selected)
  const repair = () => {
    if (needMatch) document.querySelector<HTMLSelectElement>('.desk-chooser select')?.focus()
    else if (prereq) manage('bp')
    else if (repairMatch) inspect('改本场')
    else manage('manage')
  }
  const take = () => sync && !mapped ? displayOutput('show') : launch(selected)
  const takeButton = (expanded = false) => problem && !draft.card ? (
    <button className="primary" onClick={() => {
      // Release the native modal's focus boundary before moving to the match picker.
      if (expanded) flushSync(closePanel)
      repair()
    }}>
      {needMatch ? '选本场' : prereq ? '导 BP' : repairMatch ? '改本场' : '查赛程'}
    </button>
  ) : (
    <button
      className="primary"
      data-aired={aired || undefined}
      title={draftTitle}
      aria-description={draftTitle}
      disabled={publish.primaryDisabled || !!problem}
      onClick={() => { if (expanded) closePanel(); take() }}
    >
      <Play />
      {aired ? '已输出' : '输出 · ' + sceneName}
      {expanded && paired && <FixtureTarget match={draft.match} />}
    </button>
  )
  const preview = needMatch || prereq ? <div className="no-bp">{problem}</div> : visible && previewFrame
  const pgm = visible && outputFrame
  const previewTag = (
    <span className="monitor-label" data-bus="preview" title={problem || draftTitle}>
      <Clapperboard />预览 · {sceneName}
      {paired && !problem && <FixtureTarget match={draft.match} />}
    </span>
  )
  const programTag = (
    <span className="monitor-label" title={onair.visible || !c.online ? outputTitle : '当前输出版本（已隐藏）：' + outputTitle} data-bus={showing ? 'live' : undefined}>
      {onair.visible ? <Radio /> : <EyeOff />}
      {programState} · {programName}
      {airPaired && <FixtureTarget match={onair.match} />}
    </span>
  )
  function cut(key: string) {
    const live = c.online && outputMatches && outputScene === key
    const mappedAction = profileData.actions.some((action) => action.id === key)
    const handledByTake = !empty && key === selected && !problem && !publish.primaryDisabled
    const name = key === 'game' ? '进游戏' : label(key)
    const Icon = pinIcons[key] ?? Play
    return (
      <button
        key={key}
        disabled={(!active && (key === 'matchup' || key === 'bp')) || !c.online ||
          (live && !mappedAction) || handledByTake}
        aria-label={Object.hasOwn(scenes, key) ? '切画 · ' + name : name}
        data-live={live}
        data-preview-managed={(!live && handledByTake) || undefined}
        title={
          live
            ? '在播 · ' + outputTitle
            : handledByTake
              ? '当前已在预览区，请点右侧「输出 · ' + sceneName + '」'
              : key === 'game'
                ? '隐藏本软件画面，停掉提示音、中场和 BP 音乐（不切 OBS，不动游戏声和麦）'
                : '直接切画 · ' + name
        }
        aria-description={live ? '在播' : handledByTake ? '当前已在预览区，请点右侧输出' : '直接切画'}
        onClick={() => {
          if (handledByTake) return
          inspect(undefined)
          launch(key)
        }}
      >
        <Icon />
        <span className="cut-label">{name}</span>
        {live && <small className="pin-status" aria-hidden="true">在播</small>}
        {!live && handledByTake && <small className="pin-status" aria-hidden="true">已预览</small>}
      </button>
    )
  }
  const scheduleImport = (
    <button aria-label="导赛程" title="导赛程" onClick={() => { inspect(undefined); manage('schedule') }}>
      <CalendarPlus /><span>导赛程</span>
    </button>
  )
  const editBp = () => manage('bp')
  return (
    <div className="live-grid">
      <OnboardingBar s={s} c={c} onAddMatch={temporaryMatch} onImportSchedule={() => manage('schedule')} />
      <div className="ticket-body">
        <section className="ticket-sheet" aria-label="画面预览">
          <header className="ticket-head">
            <div className="ticket-engraving" key={active?.id} aria-hidden="true" />
            <div className="desk-pickers">
              {eventPicker || <span className="desk-event" title={draft.season}>{event.name} {event.season}</span>}
              {!empty && matchPicker}
              {!empty && next && (
                <button
                  className="prepare-next"
                  title={'仅切准备区，在播不变 · ' + identity(next)}
                  aria-label={(active ? '备下一场 ' : '备首场 ') + fixture(next)}
                  onKeyDown={(e) => { if (e.repeat) e.preventDefault() }}
                  onClick={(e) => { if (e.detail < 2) switchTo(next.id) }}
                >
                  {active ? '备下一场' : '备首场'}
                  <ArrowRight />
                </button>
              )}
              {active?.date && (
                <time dateTime={active.date} title={active.date}>
                  <span>{active.date.slice(0, 5)}</span>{active.date.slice(5)}
                </time>
              )}
              {active?.time && <time>{active.time}</time>}
              {active?.bestOf && <span className="ticket-format">{active.bestOf}</span>}
              {fixtureStatus && <strong>{fixtureStatus}</strong>}
              {active?.stage && <span className="ticket-stage" title={active.stage}>{active.stage}</span>}
            </div>
            <div className="match-strip">
              {active ? <FixtureHeading key={active.id} match={active} /> : <h1>{empty ? '准备开播' : '未选场'}</h1>}
              <div className="match-actions">
                {active && !repairMatch && (
                  <button aria-haspopup="dialog" onClick={() => inspect('改本场')}>
                    <PencilLine />改本场
                  </button>
                )}
                {!active && !empty && <button onClick={temporaryMatch}>+ 临时场</button>}
                {empty && <button onClick={editBp}>贴 BP</button>}
                {active && !prereq && (issue || selected === 'bp') && (
                  <button onClick={editBp}>{!active.bp ? '贴 BP' : issue ? '改 BP' : '重导 BP'}</button>
                )}
                {!empty && scheduleImport}
              </div>
            </div>
          </header>
          <div className="scene-line">
            <strong>{empty ? '开场预览' : '预览'}</strong>
            {!empty && (
              <div className="choose" role="group" aria-label="准备画面">
                {Object.keys(previewLabels).map((key) => (
                  <button
                    key={key}
                    aria-pressed={selected === key}
                    aria-label={'预览' + previewLabels[key]}
                    title={'预览' + label(key)}
                    onClick={() => select(key)}
                  >
                    {previewLabels[key]}
                  </button>
                ))}
              </div>
            )}
            <button className="zoom-preview" title="放大预览" aria-label="放大预览" onClick={openZoom}>
              <Expand /><span>放大预览</span>
            </button>
          </div>
          <div className={'screens' + (comparing ? ' compare' : '')}>
            {comparing && previewTag}
            <div className="screen">{preview}</div>
            {comparing && (
              <>
                {programTag}
                <div className="screen" title="当前输出版本">{pgm}</div>
              </>
            )}
          </div>
          <div className="ticket-info">
            {!empty && draft.card ? (
              <label>
                {label(selected)}
                <input
                  maxLength={60}
                  value={profileData.brand[draft.card]}
                  placeholder="填写画面文案"
                  onChange={(e) => patch({ brand: { ...profileData.brand, [selected]: e.target.value } })}
                />
              </label>
            ) : (
              <span className="frame-label" title={problem || draftTitle}>
                {changingSlot && <small title={outputTitle}>在播 {onair.match.time}</small>}
                {(!problem || empty) && (
                  paired && !changingSlot
                    ? <b>{'预览 · ' + label(selected)}</b>
                    : <FrameSummary frame={draft} label={changingSlot ? '待切' : label(empty ? 'opening' : selected)} />
                )}
              </span>
            )}
            <ExportControls c={c} draft={empty ? undefined : selected} disabled={needMatch || prereq} />
          </div>
          {!empty && !!pins.length && (
            <div className="pinned" role="group" aria-label="直接切画">
              <strong>直接切画</strong>
              {pins.slice(0, 5).map(cut)}
              {pins.length > 5 && (
                <button className="more-cuts" title="更多切画" aria-label="更多切画" onClick={() => inspect('更多切画')}>
                  <Ellipsis />
                </button>
              )}
            </div>
          )}
        </section>
        <aside className="op-pane ticket-stub" aria-label="现场操作">
          <div className="air-info">
            <div className="ticket-air" data-visible={showing}>
              {onair.visible ? <Radio /> : <EyeOff />}
              <h2>{programState}</h2>
              <OutputReceipt receipt={receipt} />
              {hasProgram && (
                <button
                  aria-pressed={comparing}
                  onClick={() => setComparison(!comparing)}
                  title={comparing ? '恢复单屏预览' : '在主区并排对比预览与当前在播画面（PGM）'}
                >
                  <Columns2 />{comparing ? '单屏' : '画面对比'}
                </button>
              )}
            </div>
            {!comparing && (
              <div className="ticket-pgm">
                {hasProgram && onair.visible ? (
                  <div className="screen">{pgm}</div>
                ) : <div className="off-monitor"><EyeOff />{hasProgram ? '画面已隐藏' : '尚未输出'}</div>}
              </div>
            )}
            <div className="ticket-now">
              {hasProgram && (
                <strong key={onair.revision} title={outputTitle}>
                  <FrameSummary frame={onair} label={captions[onair.card || onair.template]} />
                </strong>
              )}
              {(hasProgram || c.monitor?.previous != null) && (
                <div className="live-tools">
                  {hasProgram && <LiveExportButton c={c} />}
                  <RestoreOutput s={s} c={c} />
                </div>
              )}
            </div>
          </div>
          {warning}
          {(!empty || hasProgram) && (
            <div className="publish">
              {!empty && (
                <>
                  <div className="ticket-pending" title={problem || draftTitle} data-pending={pending} data-warning={!!problem}>
                    <strong>{status}</strong>
                    {problem ? <span>{problem}</span> : paired
                      ? <FixtureTarget match={draft.match} />
                      : <span>{draftTitle}</span>}
                  </div>
                  {takeButton()}
                </>
              )}
              <div className="output-actions">
                {!empty && !sync && !problem && (
                  <button
                    disabled={publish.secondaryDisabled}
                    title={
                      onair.visible
                        ? '把预览推到输出页，并立刻隐藏当前画面'
                        : '先同步到输出页，暂时隐藏不显示'
                    }
                    onClick={() => c.act(selected, {
                      hidden: true, liveRevision: onair.revision, liveVisible: onair.visible,
                    })}
                  >
                    {onair.visible ? '同步并隐藏' : '后台同步'}
                  </button>
                )}
                {onair.revision > 0 && !onair.visible && (empty || !sync || mapped || !!problem) && (
                  <button title={outputTitle} onClick={() => displayOutput('show')}>
                    {differs ? '显示原场画面…' : '显示' + previewLabels[outputScene]}
                  </button>
                )}
                {onair.template === 'bp' && onair.revision > 0 && (
                  <button title={outputTitle} onClick={() => displayOutput('replay')}>
                    {differs ? '重播原场 BP…' : '重播 BP'}
                  </button>
                )}
              </div>
            </div>
          )}
          <section className="ticket-deck" aria-label="现场工具">
            <div className="desk-switch" role="group" aria-label="直播台工具">
              {(['现场', '计时', '混音'] as const).map((name) => (
                <button
                  key={name}
                  aria-label={name}
                  aria-pressed={tool === name}
                  onClick={() => setTool(name)}
                >
                  {name === '现场' ? <Clapperboard /> : name === '计时' ? <Timer /> : <Music2 />}
                  {name}
                  {name === '计时' &&
                    tool !== name &&
                    (c.monitor?.clock ?? s.clock).status !== 'idle' && (
                      <strong>
                        <ClockValue s={s} c={c} />
                      </strong>
                    )}
                </button>
              ))}
              {tool === '混音' && (
                <button
                  className="expand-mixer"
                  title="展开混音台"
                  aria-label="展开混音台"
                  aria-haspopup="dialog"
                  onClick={() => inspect('混音台')}
                >
                  <Expand />
                </button>
              )}
            </div>
            <div className="desk-content" hidden={tool !== '现场'}>
              <Cues s={s} c={c} />
              {audio?.muted && !audio.cold ? <small>本软件已静音</small> : playing && <small>{playing.name}</small>}
            </div>
            <div className="desk-content" hidden={tool !== '计时'}>
              <TimeControls c={c} s={s} />
            </div>
            <div className="desk-content" hidden={tool !== '混音'}>
              {overlay !== '混音台' && <Mixer {...mixer} embedded />}
            </div>
          </section>
          <footer className="transport"><Stop c={c} /></footer>
        </aside>
      </div>
      <DialogLayer>
        {overlay && (
          <StudioDialog key={overlay} mode="desk" title={overlay} cancel={closePanel} stop={() => {
            closePanel()
            c.act('emergency')
          }}>
            {overlay === '改本场' && !active && <p>当前没有选中的场次，请回到直播台重新选场。</p>}
            {overlay === '改本场' && active && (
              <div className="desk-edit ss-panel">
                <MatchEditor
                  key={event.id + ':' + active.id}
                  event={event}
                  match={active}
                  library={studio.library}
                  save={editMatch}
                  bpEntry={<button onClick={() => { closePanel(); manage('bp') }}>贴 BP</button>}
                  openBp={() => { closePanel(); manage('bp') }}
                />
              </div>
            )}
            {overlay === '更多切画' && <div className="more-pins">{pins.slice(5).map(cut)}</div>}
            {overlay === '混音台' && <Mixer {...mixer} embedded />}
            {overlay === '放大预览' && (
              <>
                <div className="ticket-inspect" data-dual={sideBySide}>
                  <section>
                    {previewTag}
                    <div className="screen">{preview}</div>
                  </section>
                  {sideBySide && (
                    <section>
                      {programTag}
                      <div className="screen" title="当前输出版本">{pgm}</div>
                    </section>
                  )}
                </div>
                <footer className="inspect-actions">
                  {!empty && takeButton(true)}
                  {hasProgram && (
                    <button
                      aria-pressed={sideBySide}
                      onClick={() => setInspectDual((value) => !value)}
                    >
                      <Columns2 />{sideBySide ? '仅看预览' : '对比在播'}
                    </button>
                  )}
                  <button onClick={closePanel}>回到直播台</button>
                </footer>
              </>
            )}
          </StudioDialog>
        )}
      </DialogLayer>
    </div>
  )
}

function FixtureHeading({ match }: { match: SeasonMatch }) {
  const matchup = fixture(match)
  return (
    <h1 className="fixture-heading" title={matchup} aria-label={matchup} data-long={match.teamA.name.length + match.teamB.name.length > 18}>
      <FixtureTeams match={match} />
    </h1>
  )
}

export function Mini({ s, c }: Props) {
  const event = activeEvent(s.studio.book)
  const item = event.matches.find((m) => m.id === event.currentId)
  const [pin, setPin] = useState(true)
  const pinLabel = pin ? '已置顶' : '置顶'
  return (
    <>
      <div className="compact">
        <header className="mini-head">
          <i className="studio-mark" aria-hidden="true" />
          {item ? <FixtureHeading key={item.id} match={item} /> : <h1>SENN Studio</h1>}
          <button
            aria-pressed={pin}
            aria-label={pinLabel}
            title={pin ? '取消置顶' : '置顶'}
            onClick={async () => {
              try {
                await desktop.command('pin', !pin)
                setPin(!pin)
              } catch {
                c.notify('窗口置顶状态未切换，请重试')
              }
            }}
          >
            <Pin />
          </button>
          <button aria-label="展开主台" title="展开主台" onClick={() => desktop.command('main')}>
            <Expand />
          </button>
        </header>
        <OutputLine s={s} c={c} />
        <div className="inline mini-scenes">
          <button
            title="隐藏本软件画面，停掉提示音、中场和 BP 音乐（不切 OBS，不动游戏声和麦）"
            onClick={() => c.act('game')}
          >
            <Gamepad2 />
            进游戏
          </button>
          <button title="切中场休息画面（按中场声源播音）" onClick={() => c.act('break')}>
            <Timer />
            切中场
          </button>
        </div>
        <Cues s={s} c={c} />
      </div>
      <Stop c={c} />
    </>
  )
}
