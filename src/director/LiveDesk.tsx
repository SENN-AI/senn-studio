import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { CircleAlert, Clock3, EyeOff, Radio, Square } from 'lucide-react'
import { activeEvent, nextMatchId } from '../season/model'
import { bpProblem } from '../season/projection'
import { useHoldingSeconds } from '../shared/use-holding-seconds'
import { getHoldingRemainingSeconds } from '../shared/state'
import { PreviewFrame } from '../main'
import { available, isLocalMedia } from '../media/model'
import { Mixer, type MediaPanelProps } from '../media'
import type { Control } from './control'
import { defaultPoster, holdingChoices, isPosterPreview, profile, previewScene, scene, outputLabel, validateScene, todayScheduleErrors, type Snapshot } from './model'
import { FrameSummary } from './FixtureTeams'
import { StudioDialog } from './Dialogs'
import { monitorVideo, outputStatus, videoCorrection } from './output-status'

type Props = { s: Snapshot; c: Control }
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
export function Stop({ c }: Pick<Props, 'c'>) {
  return (
    <div className="inline rescue">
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
function OutputIcon({ state }: { state: ReturnType<typeof outputStatus>['title'] }) {
  if (state === '输出异常') return <CircleAlert />
  if (state === '待确认') return <Clock3 />
  return state === '在播' ? <Radio /> : <EyeOff />
}

function outputHint({ title, receipt }: ReturnType<typeof outputStatus>) {
  if (!receipt) return '本机服务断开，仅保留最后状态'
  if (receipt === '未连输出页') return '未连输出页，请在设置中复制 OBS 源地址'
  if (title === '输出异常') return '输出页报告错误，请检查画面并核对 OBS'
  if (receipt === '待确认') return '尚未收到 5 秒内同信号、同版本的输出页回执'
  return '输出页已确认，浏览器预览也会回执，请在 OBS 核对画面与音轨'
}

export function OutputLine({ s, c }: Props) {
  const air = c.monitor?.live ?? s.live
  const status = outputStatus(c.online, air, c.monitor)
  return (
    <div className="air-info">
      <span className={status.showing ? 'lit' : ''} data-error={status.title === '输出异常'} title={outputHint(status)}>
        <OutputIcon state={status.title} />
        {status.title}
      </span>
      {status.hasProgram && <b title={outputLabel(air)}>{outputLabel(air)}</b>}
      <small>{!c.online ? '服务断开' : c.monitor?.connected ? '输出页已接入' : '未连输出页'}</small>
    </div>
  )
}

// Only mirror the primary output's reported video. A second MediaPlayer would
// independently select tracks, run audio and compete with the output for its host.
function ProgramVideo({ url, position, loading }: NonNullable<ReturnType<typeof monitorVideo>>) {
  const anchor = useRef<HTMLSpanElement>(null)
  const player = useRef<HTMLVideoElement>(null)
  const lastPosition = useRef<number | undefined>(undefined)
  const [host, attach] = useState<HTMLElement | null>(null)
  useLayoutEffect(() => {
    const screen = anchor.current?.closest('.screen')
    attach(screen?.querySelector<HTMLElement>('#holding-video-host') ?? null)
  })
  useLayoutEffect(() => {
    const video = player.current
    if (!video) return
    const align = () => {
      const { seek, action } = videoCorrection(video, position, loading, lastPosition.current)
      lastPosition.current = position
      if (action === 'pause') video.pause()
      if (seek !== undefined) video.currentTime = seek
      if (action === 'play') void video.play().catch(error => {
        // A new loading report can interrupt a pending play request.
        if (error.name !== 'AbortError') console.warn('ProgramVideo', error.name)
      })
    }
    if (video.readyState) align()
    else video.addEventListener('loadedmetadata', align, { once: true })
    return () => video.removeEventListener('loadedmetadata', align)
  }, [host, position, loading])
  return <>
    <span hidden ref={anchor} />
    {host && createPortal(
      <div className="cspl-media-stage" aria-hidden="true">
        <video ref={player} muted preload="auto" playsInline disablePictureInPicture src={url} />
      </div>, host,
    )}
  </>
}


function PreviewVideo({ url }: { url: string }) {
  const anchor = useRef<HTMLSpanElement>(null)
  const [host, attach] = useState<HTMLElement | null>(null)
  useLayoutEffect(() => {
    attach(anchor.current?.closest('.screen')?.querySelector<HTMLElement>('#holding-video-host') ?? null)
  })
  return <><span ref={anchor} hidden />{host && createPortal(
    <div className="cspl-media-stage" aria-hidden="true">
      <video muted autoPlay loop playsInline disablePictureInPicture src={url} />
    </div>, host,
  )}</>
}

export function LiveDesk({ s, c, schedule, mixer, warning, selected: requested, select }: Props & {
  schedule: ReactNode
  mixer: MediaPanelProps
  warning: ReactNode
  selected: string
  select: (value: string) => void
}) {
  const [timer, setTimer] = useState(false)
  const [pendingVideo, chooseVideo] = useState<{ scope: string; id: string; url: string }>()
  const [visible, setVisible] = useState(!document.hidden)
  useEffect(() => {
    const event = () => setVisible(!document.hidden)
    document.addEventListener('visibilitychange', event)
    return () => document.removeEventListener('visibilitychange', event)
  }, [])
  const { studio } = s
  const event = activeEvent(studio.book)
  const { brand } = profile(studio)
  const empty = !event.matches.length
  const canPreview = !empty || !!brand.s16
  const choice = previewScene(brand, requested, empty)
  const selected = isPosterPreview(choice) ? 'break' : choice
  const variant = choice === 'break' ? defaultPoster(brand) : choice
  const grouped = brand.s16 && Object.hasOwn(holdingChoices, variant)
  const posterParams = isPosterPreview(choice) ? { posterPreview: choice } : {}
  const active = event.matches.find((m) => m.id === event.currentId)
  const onair = c.monitor?.live ?? s.live
  const clock = c.monitor?.clock ?? s.clock
  const needMatch = !empty && !active && (selected === 'matchup' || selected === 'bp')
  const issue = active && bpProblem(active, event, studio.library)
  const prereq = !empty && selected === 'bp' && !!issue
  const output = outputStatus(c.online, onair, c.monitor)

  const { hasProgram } = output
  const visibleProgram = c.online && hasProgram && onair.visible
  const scope = JSON.stringify([event.id, active?.id])
  const videos = available(mixer.config, 'video').filter(v => isLocalMedia(v.url))
  const clip = videos.find(v => pendingVideo?.scope === scope && pendingVideo.id === v.id && pendingVideo.url === v.url)
  const video = monitorVideo(c.online, c.monitor)
  const chosen = selected === 'break' ? clip ?? videos[0] : undefined
  const draft = useMemo(() => scene(studio, s.draft, choice), [studio, s.draft, choice])
  const previewFrame = useMemo(() => <PreviewFrame data={{ ...draft, holdingCountdown: clock }} />, [draft, clock])
  const outputFrame = useMemo(() =>
    hasProgram && <PreviewFrame data={{ ...onair, visible: true, holdingCountdown: clock }} />,
    [hasProgram, onair, clock])
  const validation = validateScene(draft, () => true)
  const problem = needMatch ? '请先选本场' : prereq ? issue :
    active?.disposition && ['matchup', 'bp'].includes(selected) ? '本场已延期或取消，请调整安排' :
      (!empty && selected === 'today' ? todayScheduleErrors(event, validation)[0] : validation.errors[0])
  const previewLabels: Record<string, string> = {
    opening: '开场',
    today: '赛程',
    matchup: '对阵',
    bp: 'BP',
    break: '中场',
    announcement: '公告',
    ending: '结束',
  }
  const menu: Record<string, string> = brand.s16
    ? { break: '中场模板', bp: '地图BP', today: '赛程', matchup: '对阵' }
    : previewLabels

  const disabled = !canPreview || !c.online || !!c.monitor?.obs?.busy || !!problem || c.importing || !!c.conflict
  function take() {
    if (disabled) return
    c.act(selected, {
      ...posterParams, previewOnly: true, liveRevision: onair.revision, liveVisible: onair.visible,
      epoch: c.monitor?.epoch ?? s.epoch,
      ...(chosen ? { videoId: chosen.id, videoUrl: chosen.url } : {}),
    })
  }
  return <div className="live-grid flight-desk">
    <div className="flight-body">
      {schedule}
      <section className="flight-stage">
        <div className="flight-choices" role="group" aria-label="准备画面">
          {Object.entries(menu).map(([key, name]) =>
            <button key={key} aria-pressed={grouped ? key === 'break' : selected === key}
              disabled={empty && !['break', 'opening', 'ending'].includes(key)}
              aria-label={'预览' + name} onClick={() => select(grouped && key === 'break' ? choice : key)}>{name}</button>)}
        </div>
        {grouped && <div className="flight-choices poster-choices" role="group" aria-label="中场模板">
          {Object.entries(holdingChoices).map(([key, name]) =>
            <button key={key} aria-pressed={variant === key} aria-label={'预览' + name} onClick={() => select(key)}>{name}</button>)}
        </div>}
        <div className="flight-monitors">
          <div className="flight-feed">
            <div className="monitor-label"><FrameSummary frame={draft} label="预览" /></div>
            <div className="screen" data-monitor="preview">
              {needMatch || prereq ? <div className="no-bp">{problem}</div> : visible && <>
                {previewFrame}{chosen && <PreviewVideo key={chosen.url} url={chosen.url} />}
              </>}
            </div>
          </div>
          <div className="flight-feed">
            <div className="monitor-label" title={outputHint(output)}>
              {visibleProgram ? <FrameSummary frame={onair} label="实时画面" /> : <b>实时画面</b>}
              <span data-air={output.showing}>{output.title}</span>
            </div>
            <div className="screen" title="实时画面" data-monitor="program">
              {!visibleProgram ? <div className="off-monitor"><EyeOff />{!c.online ? '服务断开' : hasProgram ? '画面已隐藏' : '尚未输出'}</div>
                : visible && <>{outputFrame}{video && <ProgramVideo key={JSON.stringify([onair.revision, video.id, video.url])} {...video} />}</>}
            </div>
          </div>
        </div>
        <div className="flight-actions">
          <button className="primary" disabled={disabled} title={problem || outputLabel(draft)} onClick={take}>输出</button>
          <button disabled={!c.online || !onair.visible} onClick={() => c.act('hide', { previewOnly: true })}><EyeOff />隐藏画面</button>
          <div className="flight-status">{problem ? <small title={problem}>{problem}</small> : warning}</div>
          <button aria-haspopup="dialog" onClick={() => setTimer(true)}>计时 <ClockValue s={s} c={c} /></button>
          <Stop c={c} />
        </div>
      </section>
    </div>
    <Mixer key={scope} {...mixer} videoId={chosen?.id} previewVideo={id => {
      const item = videos.find(v => v.id === id)
      if (!item) return
      chooseVideo({ scope, id, url: item.url })
      if (selected !== 'break') select('break')
    }} />
    {timer && <StudioDialog mode="desk" title="中场计时" stop={() => c.act('emergency')} cancel={() => setTimer(false)}>
      <TimeControls s={s} c={c} />
    </StudioDialog>}
  </div>
}
