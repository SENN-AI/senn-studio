import { holdingFocus, type HoldingMatch, type Match, type Team } from '../shared/state'
import { teamLabel } from '../season/model'
import type { Scene } from './model'

type TeamName = Pick<Team, 'name' | 'shortName'>
type Pair = { teamA: TeamName; teamB: TeamName }

/** Keep the part that distinguishes two teams visible when the shared prefix gets squeezed. */
export function FixtureTeams({ match, variant = 'title' }: { match: Pair; variant?: 'title' | 'next' | 'target' }) {
  const { teamA, teamB } = match
  const a = [...(variant === 'next' ? teamLabel(teamA, teamB) : teamA.name || '待定')]
  const b = [...(variant === 'next' ? teamLabel(teamB, teamA) : teamB.name || '待定')]
  let shared = 0
  while (a[shared] && a[shared] === b[shared]) shared++
  // A suffix such as II vs III must not collapse to an ellipsis vs a lone I.
  if (shared > 0 && a.length !== b.length && shared === Math.min(a.length, b.length)) {
    const word = a.lastIndexOf(' ', shared - 1) + 1
    shared = shared - word <= 4 ? word : shared - 1
  }
  function team(name: string[]) {
    return (
      <span className="fixture-team">
        {shared > 0 && <span>{name.slice(0, shared).join('')}</span>}
        {shared < name.length && <span>{name.slice(shared).join('')}</span>}
      </span>
    )
  }
  return <>{team(a)} <em>{variant === 'title' ? 'VS' : 'vs'}</em> {team(b)}</>
}

/** Use the actual frame's match, including its original time, even after preparing another fixture. */
export function FixtureTarget({ match }: { match: Match | HoldingMatch }) {
  const time = 'timeLabel' in match ? match.timeLabel : match.time
  return (
    <span className="fixture-target">
      {time && <time>{time}</time>}{' '}
      <span className="fixture-heading"><FixtureTeams match={match} variant="target" /></span>
    </span>
  )
}

export function FrameSummary({ frame, label, stacked = false }: { frame: Scene; label: string; stacked?: boolean }) {
  const match = stacked && frame.card === 'opening' && frame.brand?.s16 ? holdingFocus(frame.holding, true)
    : frame.card || frame.template === 'today' ? undefined
      : frame.template === 'holding' ? holdingFocus(frame.holding, frame.brand?.s16) : frame.match
  const detail = frame.card ? (stacked ? '' : frame.season) : frame.template === 'today'
    ? [frame.dateLabel, frame.todayMatchCount + ' 场'].filter(Boolean).join(' · ') : ''
  if (stacked) {
    const time = match && ('timeLabel' in match ? match.timeLabel : match.time)
    return (
      <span className="frame-summary">
        <b>{label}</b>
        {match && <span>{time || '待定'} {match.teamA.name || '待定'} vs {match.teamB.name || '待定'}</span>}
        {detail && <span>{detail}</span>}
      </span>
    )
  }
  return (
    <>
      <b>{label}</b>
      {match && <FixtureTarget match={match} />}
      {detail && <span className="output-detail">{detail}</span>}
    </>
  )
}
