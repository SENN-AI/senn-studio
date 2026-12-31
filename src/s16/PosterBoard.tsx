import { Fragment, type CSSProperties } from 'react'
import type { RenderData } from '../main'
import { FIRST_MATCH_COUNTDOWN, holdingFocus, type HoldingMatch, type Team } from '../shared/state'
import { printArt } from './art'
import { teamLabel } from '../season/model'
import { useFit } from './PrintGraphic'
import './poster.css'

function ClubName({ label, opponent, pair }: { label: string; opponent: string; pair: string }) {
  const chars = Array.from(label)
  const other = Array.from(opponent)
  let shared = 0
  while (chars[shared] && chars[shared] === other[shared]) shared++

  // The 151px slot fits eight full-width characters per line at 17px.
  // Fit the two lines together so a shared prefix cannot displace the suffix.
  if (shared >= 8 && chars.length > 16) {
    // Reserve ten characters for the last line. Remove the same shared
    // segment from both names, even if one is a prefix of the other.
    const resume = Math.min(shared, Math.max(chars.length, other.length) - 10)
    if (resume > 10) chars.splice(9, resume - 9, '…')
    const split = Math.ceil(chars.length / 2)
    return <b className="wrap" title={label}>
      <span data-fit={pair}>{chars.slice(0, split).join('')}</span>
      <span data-fit={pair}>{chars.slice(split).join('')}</span>
    </b>
  }
  const wrap = chars.reduce((n, c) => n + (c.charCodeAt(0) > 255 ? 2 : 1), 0) > 12
  return <b key={wrap ? 'wrapped' : 'fitted'} className={wrap ? 'wrap' : undefined} data-fit={wrap ? undefined : pair}>{label}</b>
}

function Club({ team, pair, label, opponent }: { team: Team; pair: string; label: string; opponent: string }) {
  return <div className="team">
    {team.logo ? <img className="badge" src={team.logo} alt="" /> : <span className="badge shield"><span /></span>}
    <ClubName label={label} opponent={opponent} pair={pair} />
  </div>
}

function Fixture({ row, index, label }: { row: HoldingMatch; index: number; label: string }) {
  const { status, timeLabel, teamA, teamB, scoreA, scoreB } = row
  const pair = 'fixture-' + index
  const left = teamLabel(teamA, teamB)
  const right = teamLabel(teamB, teamA)
  return <article className={'match' + (label ? ' focus' : '')}>
    <div className="meta">
      <strong><small>0{index + 1}</small><em />{timeLabel}</strong>
      <span className={label ? 'live' : ''}>{label || (status === 'finished' ? '已结束' : status === 'live' ? '进行中' : '待赛')}</span>
    </div>
    <div className="pair">
      <Club team={teamA} label={left} opponent={right} pair={pair} />
      <div className="meet">
        {row.showScore && status === 'finished'
          ? <span className="result" aria-label={scoreA + ':' + scoreB} data-fit="">
            <b className={scoreA < scoreB ? 'loss' : ''}>{scoreA}</b><i>:</i><b className={scoreB < scoreA ? 'loss' : ''}>{scoreB}</b>
          </span>
          : <span className="vs">VS</span>}
      </div>
      <Club team={teamB} label={right} opponent={left} pair={pair} />
    </div>
  </article>
}

function Ribbon({ lines }: { lines: string[] }) {
  // Two equal runs make the wrap seamless. Long notices need more reading time.
  const length = lines.reduce((n, line) => n + Array.from(line).length + 4, 0)
  const repeats = Math.min(5, Math.ceil(33 / length))
  const messages = Array.from({ length: repeats }, () => lines).flat()
  const seconds = Math.max(18, length * repeats / 3)
  return <div className="ribbon">
    <div className="ann">
      <svg viewBox="0 0 32 32" aria-hidden="true">
        <path fill="currentColor" d="M3 11h7L22 5v20l-12-6H3zM6 20h5l2 7H8z" />
        <path d="M25 11q3 4 0 8M28 8q5 7 0 14" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" />
      </svg>公告
    </div>
    <div className="crawlbox">
      <div className="belt" style={{ '--period': seconds + 's' } as CSSProperties}>
        {[0, 1].map(copy => <div className="run" key={copy} aria-hidden={!!copy}>
          {messages.map((line, i) => <Fragment key={i}><span aria-hidden={i >= lines.length}>{line}</span><i className="tri" /></Fragment>)}
        </div>)}
      </div>
    </div>
  </div>
}

export function PosterBoard({ data, time, complete }: { data: RenderData; time: string; complete: boolean }) {
  const { brand, holding, card } = data
  const opening = card === 'opening'
  const ending = card === 'ending'
  const art = brand?.print ?? {}
  const poster = opening ? '破界' : ending ? '远行' : art.poster ?? '回望'
  const override = opening ? art.openingArt : ending ? art.endingArt : art.breakArt
  const src = override || printArt.poster(poster)
  const mark = art.mark || printArt.event
  const games = holding.matches.slice(0, holding.matchCount).filter(m => m.enabled)
  const finished = games.filter(m => m.status === 'finished').length
  const total = holding.dayTotal ?? games.length
  const completed = holding.dayFinished ?? finished
  const focus = ending ? undefined : holdingFocus(holding, true)
  const first = opening && focus?.status === 'upcoming' && holding.countdownLabel === FIRST_MATCH_COUNTDOWN
  const label = focus?.status === 'live' ? '进行中' : first ? '首场' : '下一场'
  const sponsors = art.sponsors === 'season' ? (printArt.sponsor ? [{ id: 'season', logo: printArt.sponsor }] : [])
    : art.sponsors === 'none' ? [] : holding.sponsors.filter(item => item.logo)
  const lines = (card === 'announcement' ? [brand!.announcement] : holding.announcements).map(line => line.trim()).filter(Boolean)
  const title = ending ? '今日赛程结束' : opening ? (first ? '首场对阵' : '赛事开场') : holding.headline || '中场休息'
  const fit = useFit(JSON.stringify([holding, brand, card, complete, time.length]))
  return <div ref={fit} className={'graphic poster-board' + (card ? ' event-card' : ' holding-screen')} data-poster={poster}>
    <div className="stage holding-hero-art" data-replaced={override ? true : undefined}>
      {src && <img className="wall" src={src} alt="" />}
      {!card && <div id="holding-video-host" />}
      {(opening || ending) && <div className={'event-copy hero ' + (opening ? 'intro' : 'outro')}>
        {opening && <p className="english"><i className="tri" />STARTING SOON</p>}
        <h1 data-fit="">{opening ? brand!.opening : brand!.ending}</h1>
        {ending && <p className="english"><i className="tri" />THANK YOU FOR WATCHING</p>}
      </div>}
    </div>
    <aside className="sidebar">
      <div className="hdr">
        {mark ? <img className="ink-mark" src={mark} alt={data.season} /> : <b>{data.season}</b>}
        <div className="stageLabel"><span data-fit="">{holding.stageLabel}</span></div>
      </div>
      <div className="bar"><b>今日赛程</b><div className="tracks">
        {games.map((game, i) => <i key={i} className={game === focus ? 'active' : game.status} />)}
      </div></div>
      <div className={'holding-match-panel holding-count-' + games.length}>
        {games.map((row, index) => <Fixture key={index} row={row} index={index} label={row === focus ? label : ''} />)}
        {!games.length && <b className="empty">赛程待定</b>}
      </div>
    </aside>
    <section className="clock holding-countdown-panel">
      <div className="cap" data-fit="">{ending ? '今日完赛' : opening ? (first ? FIRST_MATCH_COUNTDOWN : '距比赛开始') : holding.countdownLabel || '距比赛继续'}</div>
      {ending ? <strong className="num final">{total ? completed + ' / ' + total : '—'}</strong>
        : complete ? <b data-fit="" className="holding-zero">{brand?.zero}</b> : <strong className="num" data-fit="">{time}</strong>}
    </section>
    <section className="news holding-bottom-strip" aria-label="公告与赞助商">
      <div className="still">
        <div className="lead">
          <h2 data-fit="">{title}</h2>
          {(focus || holding.stageLabel) && <i className="tri" />}
          <div className="event" data-fit="">{focus
            ? <>{teamLabel(focus.teamA, focus.teamB)} <small>VS</small> {teamLabel(focus.teamB, focus.teamA)}</> : holding.stageLabel}</div>
          {focus && <div className="detail">{!first && label}<b>{focus.timeLabel}</b>{first && '开赛'}
            {focus.bestOf && <><em /><b>{focus.bestOf}</b></>}
          </div>}
        </div>
        {!!sponsors.length && <div className={'partners sponsor-count-' + sponsors.length}>
          {art.sponsors !== 'season' && holding.sponsorTitle && <span data-fit="">{holding.sponsorTitle}</span>}
          {sponsors.map(s => <img key={s.id} src={s.logo} alt="" />)}
        </div>}
      </div>
      {!!lines.length && <Ribbon lines={lines} />}
    </section>
  </div>
}
