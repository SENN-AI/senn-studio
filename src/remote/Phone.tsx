import { createRoot } from 'react-dom/client'
import { useEffect, useState } from 'react'
import {
  Wifi,
  WifiOff,
  Swords,
  Map,
  MonitorPlay,
  Timer,
  Music,
  Trophy,
  Square,
  OctagonPause,
  Radio,
} from 'lucide-react'
import { getHoldingRemainingSeconds } from '../shared/state'
import { titles, detail, pair, describeRemoteScreen } from './model'
import { useLink } from './link'
import './phone.css'

const scenes = { matchup: Swords, bp: Map, game: MonitorPlay, break: Timer }
const tracks = { pause: Music, victory: Trophy }
const pad = (n: number) => String(n).padStart(2, '0')
const timestamp = (n: number) => new Date(n).toTimeString().slice(0, 8)
function Dial({ ratio }: { ratio: number }) {
  return (
    <svg className="dial" viewBox="0 0 100 100" aria-hidden>
      {Array.from({ length: 60 }, (_, n) => (
        <path
          key={n}
          d={'M50 3v' + (n % 5 ? 3 : 6)}
          stroke={n % 5 ? '#95958e' : '#fff'}
          transform={'rotate(' + n * 6 + ' 50 50)'}
        />
      ))}
      <circle cx="50" cy="50" r="36" fill="#383932" />
      <circle
        cx="50"
        cy="50"
        r="18"
        stroke="#ff5a00"
        fill="none"
        strokeWidth="36"
        pathLength="100"
        strokeDasharray={ratio * 100 + ' 100'}
        transform="rotate(-90 50 50)"
      />
      <circle cx="50" cy="50" r="15" fill="#121311" />
      <path d="M50 53V8" stroke="#fff" strokeWidth="2.6" transform={'rotate(' + ratio * 360 + ' 50 50)'} />
      <circle cx="50" cy="50" r="3" fill="white" />
    </svg>
  )
}

function Phone() {
  const { online, state: s, ended, code, notice, busy, unknown, send } = useLink()
  const [slider, setSlider] = useState<number>()
  useEffect(() => setSlider(undefined), [online, s?.generation, s?.playing, s?.locked])
  const Connected = online ? Wifi : WifiOff
  const header = (
    <header>
      <b>
        <i /> SENN <small>REMOTE</small>
      </b>
      <span>
        <Connected size={16} />
        {ended ? '未授权' : online ? '已连电脑' : '未连电脑'}
      </span>
    </header>
  )
  if (!s || ended || code)
    return (
      <>
        {header}
        <section className="sheet pairing">
          <h1>{ended || (code ? '手机已扫码' : '等待连接')}</h1>
          {code && (
            <>
              <p>核对手机与电脑数字</p>
              <strong>
                {code.slice(0, 3)} {code.slice(3)}
              </strong>
            </>
          )}
          <p>
            {ended
              ? '在电脑「手机遥控」刷新二维码重扫。'
              : code && online
                ? '一致后在电脑点「允许控本场」。'
                : notice}
          </p>
          {code && (
            <button disabled={!online} onClick={() => send('cancelPair')}>
              取消配对
            </button>
          )}
        </section>
      </>
    )
  const { scene, fixture: f, clock, playing, confirmed, locked } = s
  const ready = online && confirmed && !busy && !locked && !unknown
  const lost = !online || unknown
  const checking = s.confirm && s.next && f && ready
  const stopped = scene === 'emergency'
  const timer = scene === 'break'
  const seconds = getHoldingRemainingSeconds(clock, s.now)
  const infinite = !seconds && clock.status === 'idle'
  const fmt = infinite ? '∞' : pad(Math.floor(seconds / 60)) + ':' + pad(seconds % 60)
  const running = clock.status === 'running'
  const phase = infinite
    ? '不限时'
    : !seconds
      ? '已结束'
      : running
        ? '计时中'
        : clock.status === 'paused'
          ? '已暂停'
          : '待开始'
  const screen = describeRemoteScreen({
    online,
    unknown,
    confirmed,
    scene,
    busy,
    fixture: f,
    timeLabel: s.confirmedAt ? timestamp(s.confirmedAt) : undefined,
  })
  const Symbol =
    screen.icon === 'emergency'
      ? OctagonPause
      : screen.icon === 'other'
        ? Radio
        : scenes[screen.icon]
  const volume = slider ?? s.volume
  const panic = busy === 'emergency'
  const message = !online
    ? '手机断线 · 改用电脑，重连不补发'
    : busy
      ? notice
      : unknown
        ? s.mediaPending
          ? '结果未知 · 媒体播放未确认，请核对 OBS'
          : '结果未知 · 请到 OBS 核实'
        : s.reason || (!confirmed ? '等待输出确认' : checking ? '待确认 · 当前画面继续' : notice)
  return (
    <>
      {header}
      {checking && s.next && f ? (
        <section className="sheet">
          <h1>核对下一场</h1>
          <div>
            <small>当前场次 · {detail(f)}</small>
            {pair(f)}
          </div>
          <div>
            <small>电脑已授权 · {detail(s.next)}</small>
            {pair(s.next)}
          </div>
          <p>立刻切到下场对阵并停提示音，计时和电脑编辑区不变。</p>
          <button className="accept" onClick={() => send('next')}>
            播下场对阵
          </button>
          <button onClick={() => send('cancel')}>留在本场</button>
        </section>
      ) : (
        <>
          <section className="fixture">
            <div>
              <h1>
                {f ? (
                  <>
                    {f.a} <em>VS</em> {f.b}
                  </>
                ) : (
                  '本场授权已失效'
                )}
              </h1>
              {f && <small>{detail(f)}</small>}
            </div>
            {s.next && !locked && !lost && (
              <button disabled={!ready} onClick={() => send('inspect')}>
                下一场 ›
              </button>
            )}
          </section>
          <section className="deck">
            <section className="screen">
              <div>
                输出回执 <span>{screen.badge}</span>
              </div>
              <article key={screen.key}>
                {screen.status === 'failed' ? (
                  <div>
                    <b>{screen.caption}</b>
                    <p>{screen.sub}</p>
                  </div>
                ) : screen.timer ? (
                  <>
                    <div>
                      <strong>{fmt}</strong>
                      <p>中场计时{!infinite && ' · ' + phase}</p>
                    </div>
                    <Dial ratio={Math.min(1, seconds / Math.max(1, clock.configuredSeconds))} />
                  </>
                ) : (
                  <>
                    <div>
                      <b>{screen.caption}</b>
                      {screen.sub && <p>{screen.sub}</p>}
                    </div>
                    <Symbol size={42} />
                  </>
                )}
              </article>
            </section>
            <div className="keys">
              {(Object.keys(scenes) as (keyof typeof scenes)[]).map((k) => {
                const Icon = scenes[k]
                const allowed = k === 'game' || s.actions.includes(k)
                return (
                  <button
                    key={k}
                    aria-pressed={!lost && scene === k}
                    disabled={!ready || !allowed || (scene === k && !(k === 'game' && playing))}
                    title={
                      k === 'game'
                        ? '隐藏本软件画面，停掉提示音、中场和 BP 音乐（不切 OBS）'
                        : !allowed
                          ? '本场未授权此画面'
                          : undefined
                    }
                    onClick={() => send(k)}
                  >
                    <Icon />
                    <span>
                      {titles[k]}
                      {k === 'game' ? <small>隐藏画面 · 停音乐</small> : !allowed && <small>未授权</small>}
                    </span>
                  </button>
                )
              })}
            </div>
            <div className="timer">
              {lost ? (
                '恢复后只同步当前状态'
              ) : timer ? (
                <>
                  <button disabled={!ready || !seconds} onClick={() => send('minus')}>
                    − 1 分
                  </button>
                  <button disabled={!ready || !seconds} onClick={() => send('toggle')}>
                    {infinite
                      ? '不限时'
                      : !seconds
                        ? '计时结束'
                        : running
                          ? '暂停计时'
                          : clock.status === 'paused'
                            ? '继续计时'
                            : '开始计时'}
                  </button>
                  <button disabled={!ready || seconds >= 604800} onClick={() => send('plus')}>
                    + 1 分
                  </button>
                </>
              ) : (
                <>
                  <span>
                    中场计时　<b>{fmt}</b>
                  </span>
                  {running ? '后台计时中' : phase}
                </>
              )}
            </div>
            <div className="audio">
              <label title="仅调暂停/胜局曲音量，不写入草稿">
                提示音量
                <input
                  aria-label="提示音量"
                  type="range"
                  min={0}
                  max={100}
                  disabled={!ready || stopped}
                  value={lost ? 0 : (volume ?? 0)}
                  onInput={(e) => setSlider(+e.currentTarget.value)}
                  onPointerCancel={() => setSlider(undefined)}
                  onPointerUp={(e) => {
                    setSlider(undefined)
                    send('volume', +e.currentTarget.value)
                  }}
                  onKeyUp={(e) => {
                    if (slider !== undefined) {
                      setSlider(undefined)
                      send('volume', +e.currentTarget.value)
                    }
                  }}
                />
                <output>
                  {lost || volume === undefined
                    ? '—'
                    : slider === undefined && s.levels
                      ? '暂停 ' + s.levels[0] + '% / 胜局 ' + s.levels[1] + '%'
                      : volume + '%'}
                </output>
              </label>
              <div className="keys cues">
                {(Object.keys(tracks) as (keyof typeof tracks)[]).map((k) => {
                  const active = !lost && playing === k
                  const Icon = active ? Square : tracks[k]
                  return (
                    <button
                      key={k}
                      aria-pressed={active}
                      disabled={!ready || stopped || !s.cues.includes(k)}
                      onClick={() => send(active ? 'stop:' + k : k)}
                    >
                      <Icon />
                      {active ? '停' : '播'}
                      {titles[k]}
                      {active && s.muted ? ' · 静音' : ''}
                    </button>
                  )
                })}
              </div>
            </div>
          </section>
        </>
      )}
      <footer>
        <p role="status" data-alert={!!(lost || locked || (!busy && notice.startsWith('操作已取消')))}>
          {message}
        </p>
        <button
          disabled={!online || panic}
          title="立刻隐藏本软件画面、关掉本软件所有声音，并中断 BP 和动作（保计时，不动 OBS）"
          onClick={() => send('emergency')}
        >
          <OctagonPause size={22} />
          {panic ? '急停中' : stopped && confirmed && online && !unknown ? '已急停' : '急停'}
          <small>{online ? '隐藏画面 · 全部停音' : '请用电脑'}</small>
        </button>
      </footer>
    </>
  )
}
createRoot(document.getElementById('root')!).render(<Phone />)
