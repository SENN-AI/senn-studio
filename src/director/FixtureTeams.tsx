import type { HoldingMatch, Match, Team } from '../shared/state'
import type { Scene } from './model'

type TeamName = Pick<Team, 'name' | 'shortName'>
type Pair = { teamA: TeamName; teamB: TeamName }

/** Keep the part that distinguishes two teams visible when the shared prefix gets squeezed. */
export function FixtureTeams({ match, variant = 'title' }: { match: Pair; variant?: 'title' | 'next' | 'target' }) {
  const { teamA, teamB } = match
  const left = teamA.shortName?.trim() || teamA.name
  const right = teamB.shortName?.trim() || teamB.name
  const useShort = variant === 'next' && left !== right
  const a = [...((useShort ? left : teamA.name) || '待定')]
  const b = [...((useShort ? right : teamB.name) || '待定')]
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

export function FrameSummary({ frame, label }: { frame: Scene; label: string }) {
  const match = frame.card || frame.template === 'today' ? undefined
    : frame.template === 'holding' ? frame.holding.matches[0] : frame.match
  const detail = frame.card ? frame.season : frame.template === 'today'
    ? [frame.dateLabel, frame.todayMatchCount + ' 场'].filter(Boolean).join(' · ') : ''
  return (
    <>
      <b>{label}</b>
      {match && <FixtureTarget match={match} />}
      {detail && <span className="output-detail">{detail}</span>}
    </>
  )
}
