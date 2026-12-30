import { useState } from 'react';
import { teamSnapshot } from '../shared/library.js';
import type { LibraryState, Team } from '../shared/state.js';
import { modes, protectedDays, sameTeam, statuses, type SeasonEvent, type SeasonMatch } from './model.js';
import { bpProblem, missingFields } from './projection.js';
import { deriveBpCards } from '../shared/state.js';

export function fixture(match: SeasonMatch) {
  return (match.teamA.name || '待定') + ' vs ' + (match.teamB.name || '待定');
}

export function identity(match: SeasonMatch) {
  return [match.date || '日期待定', match.time || '--:--', fixture(match), match.bestOf, match.stage].filter(Boolean).join(' · ');
}

type TeamProps = {
  title: string;
  team: Team;
  opposite: Team;
  event: SeasonEvent;
  library: LibraryState;
  change: (team: Team) => void;
};

function TeamField({ title, team, opposite, event, library, change }: TeamProps) {
  const bound = library.teams.find(t => t.id === team.libraryId);
  const [blankTemporary, setBlankTemporary] = useState('');
  const temporary = !bound && (!!team.name || blankTemporary === team.id);
  const options = library.teams.filter(t => event.teamIds.includes(t.id));
  const others = library.teams.filter(t => !event.teamIds.includes(t.id));
  const entries = (teams: LibraryState['teams']) => teams.map(t =>
    <option key={t.id} value={'id:' + t.id} disabled={sameTeam(teamSnapshot(t), opposite)}>{t.name}</option>);
  return <div className={'ss-team' + (temporary && !bound ? ' ss-temp-team' : '')}>
    <label>{title}
      <select value={bound ? 'id:' + bound.id : temporary ? 'temp' : ''} onChange={e => {
        const selected = library.teams.find(item => 'id:' + item.id === e.target.value);
        const next = selected ? teamSnapshot(selected) : { id: 'temp-' + crypto.randomUUID(), name: '' };
        setBlankTemporary(e.target.value === 'temp' ? next.id : '');
        change(next);
      }}>
        <option value="">待定</option>
        <option value="temp">临时队…</option>
        {entries(options)}
        {!!others.length && <optgroup label="从「素材」加入参赛队">{entries(others)}</optgroup>}
      </select>
    </label>
    {temporary && !bound && <input aria-label={title + '临时名称'} value={team.name} placeholder="输入临时队名"
      onChange={e => {
        setBlankTemporary(team.id);
        change({ ...team, name: e.target.value });
      }} />}
  </div>;
}

type Props = {
  match: SeasonMatch;
  event: SeasonEvent;
  library: LibraryState;
  save: (next: SeasonMatch) => void;
  choose?: () => void;
  openBp: () => void;
  bpEntry: React.ReactNode;
  remove?: () => void;
};

export function MatchEditor({ match, event, library, save, choose, openBp, bpEntry, remove }: Props) {
  const [request, setRequest] = useState<{ action: 'remove' | 'clear'; snapshot: string }>();
  const canRemove = remove && !protectedDays(event.matches).has(match.date);
  const confirm = request?.action === 'remove' && !canRemove ? undefined : request?.action;
  if (request && (!confirm || request.snapshot !== JSON.stringify(match))) setRequest(undefined);
  function setConfirm(action?: 'remove' | 'clear') {
    setRequest(action && { action, snapshot: JSON.stringify(match) });
  }
  const patch = (changes: Partial<SeasonMatch>) => save({ ...match, ...changes });
  const current = match.id === event.currentId;
  const missing = missingFields(match).filter(field => !match.temporary || field !== '时间');
  const problem = bpProblem(match, event, library);
  const locked = !!match.bp;
  const teamProps = { event, library };
  function clearBp() {
    const { bp: _bp, bpFirst: _first, ...rest } = match;
    save(rest);
    setConfirm(undefined);
  }
  const pair = match.bpFirst === 'teamB' ? { teamA: match.teamB, teamB: match.teamA } : match;
  const title = fixture(match);
  // Allow roughly two narrow Latin characters per full-width glyph.
  const longTitle = title.replace(/[^\x20-\x7e]/gu, 'xx').length > 24;
  return <section className="ss-surface ss-stack ss-editor" aria-label="编辑场次">
    {choose && <div className="ss-bar ss-title page-title" data-long={longTitle}>
      <h2 aria-label={title}>
        <span>{match.teamA.name || '待定'}</span> <em>vs</em> <span>{match.teamB.name || '待定'}</span>
      </h2>
      {current && <span className="ss-current">本场</span>}
      {!current && (
        <button
          className="ss-end ss-primary"
          title="仅切准备区本场，在播不变"
          onClick={choose}
        >
          设为本场
        </button>
      )}
    </div>}
    <div className="ss-fields ss-basics">
      <label>日期<input type="date" value={match.date} onChange={e => patch({ date: e.target.value })} /></label>
      <label>时间<input type="time" value={match.time} onChange={e => patch({ time: e.target.value })} /></label>
      <label>阶段<input maxLength={24} value={match.stage ?? ''} placeholder="如 半决赛" onChange={e => patch({ stage: e.target.value })} /></label>
      <label>赛制<select value={match.bestOf} onChange={e => patch({ bestOf: e.target.value })}>
        {modes.map(mode => <option key={mode}>{mode}</option>)}
      </select></label>
    </div>
    {!locked && <div className="ss-fields">
      <TeamField {...teamProps} title="左队" team={match.teamA} opposite={match.teamB} change={teamA => patch({ teamA })} />
      <TeamField {...teamProps} title="右队" team={match.teamB} opposite={match.teamA} change={teamB => patch({ teamB })} />
    </div>}
    {missing.length > 0 && <small className="ss-warning">待补 · {missing.join('、')}</small>}
    <div className="ss-stack ss-rule ss-bp">
      {match.bp ? <>
      <div className="ss-bar">
        <h3>地图 BP</h3>
        <span className={problem ? 'ss-warning' : ''}>{problem || pair.teamA.name + ' 先手'}</span>
        <button className="ss-end" onClick={openBp}>重导 BP</button>
        <button className="ss-subtle" title="清除已导入的 BP 后才可更换左右队伍" onClick={() => setConfirm('clear')}>清 BP</button>
      </div>
      <ol className="ss-maps" aria-label="七图顺序">
        {deriveBpCards(match.bp).map(({ map, actor, kind, sideChooser, side }, i) =>
          <li key={i} data-kind={kind}>
            <span>{actor ? pair[actor].name + (kind === 'ban' ? ' Ban' : ' Pick') : '决胜图'}</span>
            <strong>{map.name}</strong>
            {sideChooser && <span>{pair[sideChooser].name} · {side}</span>}
          </li>)}
      </ol>
      </> : bpEntry}
    </div>
    <div className={'ss-fields ss-rule ss-status' + (match.score != null ? ' has-score' : '')}>
      <label>安排<select value={match.disposition ?? ''} onChange={e => patch({ disposition: e.target.value as SeasonMatch['disposition'] || undefined })}>
        <option value="">正常</option><option value="deferred">延期</option><option value="cancelled">取消</option>
      </select></label>
      <label>赛况<select value={match.status} onChange={e => patch({ status: e.target.value as SeasonMatch['status'] })}>
        {Object.entries(statuses).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select></label>
      {match.score != null && <label>内部比分<input value={match.score} onChange={e => patch({ score: e.target.value })} /></label>}
      <label>内部备注<input value={match.note ?? ''} placeholder="选填" onChange={e => patch({ note: e.target.value })} /></label>
    </div>
    {confirm ? <div className="ss-bar" role="alert" data-keep-awake="true">
      <span>{confirm === 'remove' ? '将删除本场赛程和 BP，当前在播画面不变（可撤销）。' : '将清除本场已导入的 BP，当前在播画面不变（可撤销）。'}</span>
      <button onClick={() => setConfirm(undefined)}>取消</button>
      <button onClick={confirm === 'remove' ? remove : clearBp}>{confirm === 'remove' ? '删除场次' : '清除 BP'}</button>
    </div> : <div className="ss-bar">
      <label className="ss-check"><input type="checkbox" checked={!!match.temporary} onChange={e => patch({ temporary: e.target.checked })} />临时场</label>
      {canRemove && (
        <button
          className="ss-end ss-subtle"
          title="删除本场赛程与 BP（在播不变，可撤销）"
          onClick={() => setConfirm('remove')}
        >
          删场次
        </button>
      )}
    </div>}
  </section>;
}
