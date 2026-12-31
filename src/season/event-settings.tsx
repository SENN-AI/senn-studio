import { usePanelHeight, useRange } from '../shared/RangePicker.js';
import { useState } from 'react';
import type { BpMode, LibraryState } from '../shared/state.js';
import { copyEvent, keyOf, modes, newEvent, type SeasonEvent } from './model.js';
import { bpProblem, validPool } from './projection.js';

export type SettingsAction = 'new' | 'copy' | 'settings';
const labels = { new: '新建赛事', copy: '复制配置', settings: '赛事设置' };
type Props = {
  action: SettingsAction;
  event: SeasonEvent;
  library: LibraryState;
  accept: (event: SeasonEvent) => void;
  cancel: () => void;
};

function toggle(ids: string[], id: string) {
  return ids.includes(id) ? ids.filter(value => value !== id) : [...ids, id];
}

export function EventSettings({ action, event, library, accept, cancel }: Props) {
  const [initial] = useState(() => {
    if (action === 'new') return newEvent(crypto.randomUUID(), '', '', library);
    if (action === 'copy') return copyEvent(event, crypto.randomUUID(), event.name, '');
    return event;
  });
  const [settings, setSettings] = useState(initial);
  const [query, setQuery] = useState('');
  const { name, season, defaultStage, defaultMode, teamIds, mapIds } = settings;
  const patch = (changes: Partial<SeasonEvent>) => setSettings({ ...settings, ...changes });
  const mapItems = library.maps.filter(map => mapIds.includes(map.id));
  const teams = library.teams.filter((item: { name: string; aliases?: string[] }) =>
    [item.name, ...item.aliases ?? []].some(s => keyOf(s).includes(keyOf(query))));
  const height = usePanelHeight();
  const pool = useRange(library.maps.length, 8, '七图池');
  const roster = useRange(teams.length, 4 * Math.max(1, Math.floor((height - (height <= 680 ? 400 : 455)) / 36)), '参赛队');
  const matches = action === 'settings' ? event.matches : initial.matches;
  const required = new Set(matches.flatMap(m => [m.teamA.libraryId, m.teamB.libraryId]));
  const stale = action === 'settings' && ['name', 'season', 'defaultStage', 'defaultMode', 'teamIds', 'mapIds']
    .some(k => JSON.stringify(initial[k]) !== JSON.stringify(event[k]));
  const invalid = stale ? '赛事配置已在另一窗口更新，请返回后重新打开再修改'
    : !name.trim() ? '请填写赛事名称'
    : !validPool(settings, library) || new Set(mapItems.map(m => keyOf(m.name))).size !== 7 ? '请选择七张名称不同的地图' : '';
  const incompatible = matches.filter(m => m.bp && bpProblem(m, settings, library)).length;
  function save() {
    if (invalid) return;
    accept({
      ...(action === 'settings' ? event : initial),
      name: name.trim(), season: season.trim(), defaultStage: defaultStage.trim(), defaultMode, teamIds, mapIds,
    });
  }

  return <section className="ss-surface ss-stack" data-entry="event" data-keep-awake="true" data-unsaved={settings !== initial && JSON.stringify(settings) !== JSON.stringify(initial)}>
    <div className="ss-bar"><h3>{labels[action]}</h3>
      {action === 'copy' && <small>将沿用当前赛事的七图池、包装与音视频配置，新赛季不带入已有场次和 BP。</small>}
      <button className="ss-end" onClick={cancel}>返回</button>
      <button className="ss-primary" disabled={!!invalid} onClick={save}>{action === 'settings' ? '应用赛事设置' : '创建并切换'}</button>
    </div>
    <div className="ss-fields">
      <label>赛事名称<input value={name} placeholder="赛事名称" onChange={e => patch({ name: e.target.value })} /></label>
      <label>赛季<input value={season} placeholder="例如 S16" onChange={e => patch({ season: e.target.value })} /></label>
      <label>默认阶段<input maxLength={24} value={defaultStage} onChange={e => patch({ defaultStage: e.target.value })} /></label>
      <label>默认赛制<select value={defaultMode} onChange={e => patch({ defaultMode: e.target.value as BpMode })}>
        {modes.map(mode => <option key={mode}>{mode}</option>)}
      </select></label>
    </div>
    <div className="ss-bar"><h4>七图池 · {mapItems.length} / 7</h4>
      {pool.picker}<small>从「素材」选择，换图先取消原图。</small></div>
    <div className="ss-options">
      {library.maps.slice(pool.start, pool.end).map(map => <label key={map.id}>
        <input type="checkbox" checked={mapIds.includes(map.id)}
          disabled={!mapIds.includes(map.id) && mapItems.length >= 7}
          onChange={() => patch({ mapIds: toggle(mapItems.map(m => m.id), map.id) })} />
        {map.name}
      </label>)}
    </div>
    {invalid && <p className="ss-warning" role="status">{invalid}</p>}
    {!!incompatible && <p className="ss-warning">{incompatible} 场原 BP 将保留，解决图池或赛制冲突后才能用于 BP 画面。</p>}
    <div className="ss-bar">
      <h4>参赛队 · {teamIds.length}</h4>
      <input className="ss-grow" aria-label="检索参赛队" type="search" value={query} placeholder="搜索名称、别名" onChange={e => { roster.change(0); setQuery(e.target.value); }} />
      {roster.picker}
      <button onClick={() => patch({ teamIds: [...new Set([...teamIds, ...teams.map(t => t.id)])] })}>全选结果</button>
      <button onClick={() => patch({ teamIds: teamIds.filter(id => required.has(id)) })}>仅留已有对阵</button>
    </div>
    <div className="ss-options">
      {teams.slice(roster.start, roster.end).map(team => <label key={team.id}>
        <input type="checkbox" checked={teamIds.includes(team.id)} disabled={required.has(team.id)}
          onChange={() => patch({ teamIds: toggle(teamIds, team.id) })} />
        {team.name}
      </label>)}
    </div>
    {!teams.length && <small>{query ? '没有匹配的队伍' : '可先用临时队排赛，正式队伍在「素材」维护。'}</small>}
  </section>;
}
