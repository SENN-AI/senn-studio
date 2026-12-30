import { useEffect, useRef, useState } from 'react';
import { Trash2 } from 'lucide-react';
import { FixtureTeams } from '../director/FixtureTeams.js';
import type { LibraryState } from '../shared/state.js';
import { draftSaveFeedback, type DraftSaveState } from '../shared/save-feedback.js';
import {
  activeEvent, chooseCurrent, emptyMatch, newEvent, ordered, prepareOnlyMatch, refreshTeam, schedulePage,
  setMatch, dailyLimit, dayFull, fullDayMessage, resolveTeam, sameTeam,
  updateEvent, type SeasonBook, type SeasonEvent, type SeasonMatch,
} from './model.js';
import { bpProblem } from './projection.js';
import { EventSettings, type SettingsAction } from './event-settings.js';
import { fixture, identity, MatchEditor } from './match-editor.js';
import { BpImport, ScheduleImport } from './imports.js';
import { MatchTabs, type TabSession } from './match-tabs.js';
import { StudioDialog } from '../director/Dialogs.js';
import './season.css';

export type SeasonPanelProps = {
  book: SeasonBook;
  initialTabs?: TabSession;
  removedTabs?: TabSession[];
  rememberTabs?: (session: TabSession) => void;
  management?: boolean;
  leaveEditor?: () => Promise<boolean>;
  history?: React.ReactNode;
  desk?: {
    programId?: string;
    showing?: boolean;
    preview?: () => void;
    editing: boolean;
    importing: boolean;
    edit: (open: boolean) => void;
    stop: () => void;
    import: (mode: 'schedule' | 'bp', date: string) => void;
    feedback: React.ReactNode;
  };
  library: LibraryState;
  onChange: (next: SeasonBook, operation?: 'import' | 'delete') => Promise<boolean>;
  notify: (msg: string) => void;
  saveState?: DraftSaveState;
};

type View = 'list' | 'schedule' | 'bp' | 'quick' | SettingsAction;
type Position = { date: string; page: number };

function today(now = new Date()) {
  return new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}

// Recheck on wake as a hidden desktop window can have its timers suspended.
export function watchScheduleDay(initial: string, change: (date: string) => void) {
  let day = initial;
  let timer: ReturnType<typeof setTimeout>;
  function check() {
    clearTimeout(timer);
    const now = new Date();
    const date = today(now);
    if (day !== date) {
      day = date;
      change(day);
    }
    const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
    timer = setTimeout(check, midnight.getTime() - now.getTime());
  }
  check();
  window.addEventListener('focus', check);
  document.addEventListener('visibilitychange', check);
  return () => {
    clearTimeout(timer);
    window.removeEventListener('focus', check);
    document.removeEventListener('visibilitychange', check);
  };
}

export function scheduleDateLabel(date: string) {
  if (!date) return '日期待定';
  const local = new Date(date + 'T12:00');
  return `${local.getMonth() + 1}月${local.getDate()}日 周${'日一二三四五六'[local.getDay()]}`;
}

// Browse match days independently of the four-fixture pages, including today and undated games.
export function scheduleListPage(matches: SeasonMatch[], day: string, position?: Position) {
  const days = new Map<string, SeasonMatch[]>([[day, []]]);
  for (const item of matches) {
    const group = days.get(item.date);
    if (group) group.push(item);
    else days.set(item.date, [item]);
  }
  const dates = [...days.keys()].sort((a, b) => a === b ? 0 : !a ? 1 : !b ? -1 : a.localeCompare(b));
  const date = position && days.has(position.date) ? position.date : day;
  const index = dates.indexOf(date);
  const filtered = days.get(date)!;
  const pages = Math.max(1, Math.ceil(filtered.length / 4));
  const page = position?.date === date ? Math.min(position.page, pages - 1) : 0;
  const previousDate = index > 0 ? { date: dates[index - 1], page: 0 } : undefined;
  const nextDate = index + 1 < dates.length ? { date: dates[index + 1], page: 0 } : undefined;
  const previous = page ? { date, page: page - 1 } : undefined;
  const next = page + 1 < pages ? { date, page: page + 1 } : undefined;
  return { date, filtered, page, pages, visible: filtered.slice(page * 4, page * 4 + 4), previous, next, previousDate, nextDate };
}

function locate(matches: SeasonMatch[], match: SeasonMatch): Position {
  const index = matches.filter(item => item.date === match.date).findIndex(item => item.id === match.id);
  return { date: match.date, page: Math.max(0, Math.floor(index / 4)) };
}

export function scheduleDisplayPage(
  orderedMatches: SeasonMatch[],
  schedule: ReturnType<typeof schedulePage>,
): number | undefined {
  const first = schedule.matches[0];
  if (!first) return undefined;
  const index = orderedMatches
    .filter(item => item.date === schedule.date)
    .findIndex(item => item.id === first.id);
  return index >= 0 ? Math.floor(index / 4) : undefined;
}

export function pinScheduleTarget(
  event: SeasonEvent,
  viewDate: string,
  page: number,
  filtered: SeasonMatch[],
  saveState?: DraftSaveState,
): { schedule: { date: string; page: number }; message: string } {
  const activeDay = filtered.filter(item => !item.disposition);
  const visible = filtered.slice(page * 4, page * 4 + 4);
  const visibleActive = visible.filter(item => !item.disposition);
  const targetMatch = visibleActive.length
    ? visibleActive[visibleActive.length - 1]
    : filtered.slice(page * 4).find(item => !item.disposition) ?? activeDay[activeDay.length - 1];
  const activePage = targetMatch
    ? Math.floor(activeDay.findIndex(item => item.id === targetMatch.id) / 4)
    : 0;
  const schedule = { date: viewDate, page: Math.max(0, activePage) };
  const projected = schedulePage({ ...event, schedule });
  if (!activeDay.length) {
    const summary = projected.matches.length
      ? `该日场次均已延期或取消，「今日赛程」预告仍将显示 ${projected.date || '日期待定'} 的正常场次`
      : '当前赛事全部场次均已延期或取消，「今日赛程」预告暂无可播场次';
    return { schedule, message: draftSaveFeedback(summary, saveState) };
  }
  if (!visibleActive.length) {
    const summary = `当前页场次均已延期或取消，「今日赛程」预告将显示该日第 ${projected.page + 1} 页正常场次`;
    return { schedule, message: draftSaveFeedback(summary, saveState) };
  }
  if (activeDay.length < filtered.length) {
    const summary = `已应用为「今日赛程」预告第 ${projected.page + 1} 页（共 ${projected.pages} 页，自动跳过延期/取消场次）`;
    return { schedule, message: draftSaveFeedback(summary, saveState) };
  }
  return { schedule, message: draftSaveFeedback('已将当前页设为「今日赛程」预告页', saveState) };
}

function PendingBp({ label, text, reason, reopen, discard, notify }: {
  label: string; text: string; reason: string; reopen?: () => void; discard: () => void; notify: (msg: string) => void;
}) {
  const [confirm, setConfirm] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      notify('已复制 BP 文本，尚未导入');
    } catch {
      field.current?.select();
      notify('无法访问剪贴板，请手动复制已选中的 BP 文本');
    }
  }
  return <section className="ss-surface ss-stack" data-pending-bp="true" aria-label={'未导入 BP · ' + label}>
    <div className="ss-bar"><h3>未导入 BP</h3><span>{label}</span></div>
    <small>{reason}，文本仅留在本窗。</small>
    <textarea readOnly rows={2} ref={field} value={text} aria-label="保留的 BP 文本" />
    <div className="ss-bar">
      {reopen && <button onClick={reopen}>重开场次</button>}
      <button onClick={copy}>复制</button>
      {confirm ? <>
        <span className="ss-warning" role="alert">放弃后无法找回这段输入。</span>
        <button onClick={() => setConfirm(false)}>取消</button>
        <button onClick={discard}>放弃这段 BP</button>
      </> : <button className="ss-end ss-subtle" onClick={() => setConfirm(true)}>放弃</button>}
    </div>
  </section>;
}

function AddMatchDialog({ date, event, library, full, add, cancel, stop }: {
  date: string;
  event: SeasonEvent;
  library: LibraryState;
  full: boolean;
  add: (match: SeasonMatch) => void;
  cancel: () => void;
  stop: () => void;
}) {
  const [error, setError] = useState('');
  return <StudioDialog mode="desk" title={'增加场次 · ' + (date || '日期待定')} cancel={cancel} stop={stop}>
    <form className="day-create" data-keep-awake="true" onChange={() => setError('')} onSubmit={e => {
      e.preventDefault();
      if (full) return;
      const fields = new FormData(e.currentTarget);
      const match = emptyMatch(crypto.randomUUID(), date, event.defaultMode, event.defaultStage);
      match.time = String(fields.get('time'));
      try {
        for (const side of ['teamA', 'teamB'] as const) {
          const name = String(fields.get(side)).trim();
          if (name) match[side] = resolveTeam(name, library, match[side].id);
        }
      } catch (reason) {
        return setError((reason as Error).message);
      }
      if (sameTeam(match.teamA, match.teamB)) return setError('左右队不能相同');
      add(match);
    }}>
      <label>开赛时间<input type="time" name="time" /></label>
      <div className="day-pair">
        <label>左队<input name="teamA" list="day-teams" placeholder="待定" /></label>
        <label>右队<input name="teamB" list="day-teams" placeholder="待定" /></label>
      </div>
      <datalist id="day-teams">{library.teams.map(team => <option key={team.id} value={team.name} />)}</datalist>
      {full || error ? <small role="alert">{full ? fullDayMessage : error}</small>
        : <small>点「添加场次」后占用名额。时间、队名可留空待定。</small>}
      <footer><button type="button" onClick={cancel}>取消</button>
        <button type="submit" className="primary" disabled={full}>添加场次</button></footer>
    </form>
  </StudioDialog>;
}

function Workspace({ book, library, onChange, notify, saveState, event, initialTabs, removedTabs = [], rememberTabs, management, history, leaveEditor, desk }: SeasonPanelProps & { event: SeasonEvent }) {
  const [adding, setAdding] = useState<string>();
  const [view, setView] = useState<View>('list');
  const [bpTarget, setBpTarget] = useState<SeasonMatch>();
  const matches = ordered(event.matches).map(m => ({
    ...m, teamA: refreshTeam(m.teamA, library), teamB: refreshTeam(m.teamB, library),
  }));
  const empty = matches.length === 0;
  const scheduleImport = useRef<HTMLButtonElement>(null);
  const current = matches.find(m => m.id === event.currentId);
  const schedule = schedulePage(event);
  const [day, setDay] = useState(today);
  const [position, setPosition] = useState<Position>();
  const [quickDate, setQuickDate] = useState(day);
  useEffect(() => management ? undefined : watchScheduleDay(day, date => {
    setDay(date);
    setPosition({ date, page: 0 });
  }), [day, management]);
  function startSession(): TabSession {
    const ids = [...new Set([...(current ? [current.id] : []), ...schedule.matches.map(m => m.id)])];
    if (!ids.length && matches.length) ids.push(matches[0].id);
    return { eventId: event.id, ids, active: ids[0] };
  }
  const [session, setSession] = useState<TabSession>(() => initialTabs?.eventId === event.id ? initialTabs : startSession());
  const byId = new Map(matches.map(item => [item.id, item]));
  const tabs = session.ids.flatMap(id => byId.get(id) ?? []);
  const selected = tabs.find(item => item.id === session.active) ?? tabs[0];
  const paste = session.paste ?? {};
  function remember(next: TabSession) {
    setSession(next);
    rememberTabs?.(next);
  }
  function changeTabs(ids: string[], active?: string) {
    remember({ ...session, ids, active });
  }
  function openTab(id: string, clearPaste = false) {
    const ids = tabs.map(item => item.id);
    remember({
      ...session, ids: ids.includes(id) ? ids : [...ids, id], active: id,
      paste: clearPaste ? { ...paste, [id]: '' } : paste,
    });
  }
  function closeTab(id: string) {
    const ids = tabs.map(item => item.id);
    const index = ids.indexOf(id);
    if (index < 0) return;
    ids.splice(index, 1);
    changeTabs(ids, selected?.id === id ? ids[index] ?? ids[index - 1] : selected?.id);
  }
  const date = position?.date ?? current?.date ?? (matches.some(item => item.date === day) ? day : matches[0]?.date ?? day);
  const filtered = matches.filter(m => m.date === date);
  const full = filtered.length >= dailyLimit;
  const dates = [...new Set([day, date, ...matches.map(m => m.date)])].sort();
  const save = (value: SeasonEvent) => onChange(updateEvent(book, value));
  const close = () => {
    setView('list');
    requestAnimationFrame(() => {
      if (document.activeElement === document.body) {
        const activeTab = document.querySelector<HTMLElement>('.ss-tabs [aria-selected=true]');
        (activeTab ?? scheduleImport.current)?.focus({ preventScroll: true });
      }
    });
  };
  const cancel = async () => {
    if (!leaveEditor || await leaveEditor()) close();
  };
  useEffect(() => {
    if (view === 'list') return;
    const escape = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.isComposing || e.defaultPrevented || document.querySelector('dialog[open]')) return;
      e.preventDefault();
      void cancel();
    };
    document.addEventListener('keydown', escape);
    return () => document.removeEventListener('keydown', escape);
  }, [view, leaveEditor]);

  function focus(value: SeasonEvent, matchId: string | undefined, clearPaste = false) {
    const match = value.matches.find(item => item.id === matchId);
    if (!match) return;
    const peers = ordered(value.matches).filter(item => item.date === match.date);
    if (desk && !desk.editing && peers.length <= dailyLimit) {
      // Keep pending BP text in the session when switching to another day's fixtures.
      remember({ ...session, active: match.id, ids: peers.map(item => item.id),
        paste: clearPaste ? { ...paste, [match.id]: '' } : paste });
    } else openTab(match.id, clearPaste);
    setPosition(locate(ordered(value.matches), match));
  }
  async function apply(value: SeasonEvent, matchId: string | undefined, message: string) {
    if (!await onChange(prepareOnlyMatch(updateEvent(book, value)), 'import')) return;
    focus(value, matchId, view === 'list');
    if (!tabs.length && matchId) {
      const targetDate = value.matches.find(m => m.id === matchId)?.date;
      const ids = ordered(value.matches).filter(item => item.date === targetDate).slice(0, 4).map(item => item.id);
      changeTabs([...new Set([...ids, matchId])], matchId);
    }
    close();
    notify(message);
  }
  async function add(match: SeasonMatch) {
    const value = setMatch(event, match);
    if (value === event || !await onChange(chooseCurrent(updateEvent(book, value), match.id))) return;
    setAdding(undefined);
    desk?.preview?.();
    focus(value, match.id);
  }
  function edit(item: SeasonMatch) {
    const value = setMatch(event, item);
    if (value === event) return notify(fullDayMessage);
    save(value);
    if (item.date !== selected?.date) focus(value, item.id);
  }
  async function remove(id: string) {
    if (id === desk?.programId) return;
    const value = { ...event, matches: event.matches.filter(m => m.id !== id), currentId: event.currentId === id ? '' : event.currentId };
    // Use the serialized write and its single undo entry. Keep the row if the service rejects a late take.
    if (!await onChange(updateEvent(book, value), 'delete')) return;
    closeTab(id);
    if (!desk?.editing) {
      setPosition({ date, page: 0 });
      requestAnimationFrame(() => document.querySelector<HTMLElement>('.day-pick, .day-actions button:enabled')?.focus());
    }
    notify('已删除该场次，当前在播画面不变（可撤销）');
  }
  async function acceptSettings(value: SeasonEvent) {
    const applied = view === 'settings' ? await save(value)
      : await onChange({ ...book, activeId: value.id, events: [...book.events, value] });
    if (!applied) return;
    close();
    notify(draftSaveFeedback(view === 'settings' ? '赛事设置已应用到草稿' : '已新建并切换准备赛事', saveState));
  }
  const importProps = { event, library, date, apply, cancel };
  function subpage(title: string, content: React.ReactNode) {
    return desk ? <StudioDialog mode="import" title={title} stop={desk.stop} cancel={cancel}>
      {desk.feedback}
      <div style={{ display: 'contents' }} inert={desk.importing}>{content}</div>
    </StudioDialog> : content;
  }
  if (view === 'settings' || view === 'new' || view === 'copy') {
    return subpage('赛事设置', <EventSettings action={view} event={event} library={library} accept={acceptSettings} cancel={cancel} />);
  }
  if (view === 'schedule') return <ScheduleImport {...importProps} />;
  if (view === 'quick' || view === 'bp') {
    const target = view === 'bp' && bpTarget ? byId.get(bpTarget.id) ?? bpTarget : undefined;
    return subpage('导入BP', <BpImport {...importProps} date={view === 'quick' ? quickDate : date} match={target} />);
  }

  const eventPicker = <select aria-label="赛事与赛季" value={event.id} onChange={e => onChange({ ...book, activeId: e.target.value })}>
    {book.events.map(item => <option key={item.id} value={item.id}>{item.name} {item.season}</option>)}
  </select>;
  if (management) return <div className="ss-bar">
    {eventPicker}
    <button onClick={() => setView('settings')}>赛事设置</button>
    <button onClick={() => setView('copy')}>复制配置</button>
    <button onClick={() => setView('new')}>新建赛事</button>
  </div>;
  async function preview(item: SeasonMatch) {
    if (!await onChange(chooseCurrent(book, item.id))) return;
    focus(event, item.id);
    desk?.preview?.();
  }
  const editCurrent = () => {
    if (current) { focus(event, current.id); desk?.edit(true); }
  };
  const rail = <section className="day-rail" inert={desk?.importing}>
    <div className="day-fields">
      <strong title={event.name + ' ' + event.season}>{event.name} {event.season}</strong>
      <input type="date" aria-label="比赛日" list="match-days" value={date} onChange={e => {
        if (e.target.value) setPosition({ date: e.target.value, page: 0 });
      }} />
      <datalist id="match-days">
        {dates.filter(Boolean).map(value => <option key={value} value={value}>{scheduleDateLabel(value)}</option>)}
      </datalist>
      <span className="day-count" role="status">{filtered.length}/{dailyLimit}{full && ' 已满'}</span>
      {dates.includes('') && <button onClick={() => setPosition({ date: '', page: 0 })}>日期待定</button>}
    </div>
    <div className="day-list">
      {!filtered.length && <small>{empty ? '导入赛程，或先建第一场' : '暂无场次'}</small>}
      {filtered.length > dailyLimit ? <div className="day-row">
        <select aria-label="场次" value={current?.date === date ? current.id : ''}
          onChange={e => { const item = byId.get(e.target.value); if (item) void preview(item); }}>
          <option value="" disabled>请先选本场</option>
          {filtered.map(item => <option key={item.id} value={item.id}>{identity(item)}</option>)}
        </select>
        <button disabled={current?.date !== date} onClick={editCurrent}>编辑场次</button>
      </div> : filtered.map(item => {
        const picked = item.id === current?.id;
        const program = item.id === desk?.programId;
        const locked = program || saveState?.online === false || saveState?.blocked;
        return <div className="day-row" key={item.id} data-picked={picked}>
          <button className="day-pick" title={identity(item)} aria-pressed={picked} onClick={() => preview(item)}>
            <span className="day-tags">
              <time>{item.time || '--:--'}</time>
              {program && (desk?.showing ? <span className="day-air">在播</span> : <span>待确认</span>)}
              {picked && <span className="day-preview">预览</span>}
              {item.disposition && <span>{item.disposition === 'cancelled' ? '取消' : '延期'}</span>}
            </span>
            <span className="fixture-heading"><FixtureTeams match={item} variant="next" /></span>
          </button>
          {picked && <div className="day-tools">
            <button aria-label="编辑场次" onClick={editCurrent}>编辑</button>
            <button aria-label="删除场次" disabled={locked} onClick={() => remove(item.id)}
              title={program ? '正在输出的场次不能删除' : locked ? '请先恢复草稿保存' : '删除场次及 BP，可撤销'}>
              <Trash2 aria-hidden="true" />删除
            </button>
          </div>}
        </div>;
      })}
    </div>
    <div className="day-actions">
      <button disabled={full} title={full ? fullDayMessage : undefined} onClick={() => setAdding(date)}>增加场次</button>
      <button ref={scheduleImport} onClick={() => desk ? desk.import('schedule', date) : setView('schedule')}>导入赛程</button>
      <button onClick={() => { if (desk) desk.import('bp', date); else { setQuickDate(date); setView('quick'); } }}>导入BP</button>
    </div>
    {current && current.date !== date && <small className="day-away">
      预览仍是 {current.date ? current.date.slice(5).replace('-', '/') : '日期待定'} {current.time || '--:--'}
    </small>}
    {adding !== undefined && <AddMatchDialog date={adding} event={event} library={library}
      full={dayFull(event.matches, adding)}
      stop={desk?.stop ?? (() => {})} cancel={() => setAdding(undefined)} add={add} />}
  </section>;
  const tabBar = <>
    <MatchTabs tabs={tabs} active={selected?.id} current={current?.id} select={openTab}
      close={closeTab} />
    {[session, ...removedTabs].flatMap(saved => Object.entries(saved.paste ?? {}).map(([id, text]) => {
      if (!text.trim()) return null;
      const sameEvent = saved.eventId === event.id;
      const match = sameEvent ? byId.get(id) : undefined;
      if (match && !match.bp && session.ids.includes(id)) return null;
      const reason = !sameEvent ? '原赛事已移除' : !match ? '原场次已移除' : match.bp ? '本场已有 BP' : '场次标签已关闭';
      return <PendingBp key={JSON.stringify([saved.eventId, id])} label={saved.labels?.[id] ?? ''} text={text}
        reason={reason} notify={notify} reopen={match && !match.bp ? () => focus(event, id) : undefined}
        discard={() => {
          const next = { ...saved, paste: { ...saved.paste, [id]: '' } };
          if (sameEvent) remember(next);
          else rememberTabs?.(next);
          notify('已放弃这段输入，草稿和播出不变');
        }} />;
    }))}
  </>;
  const editor = (
    <div key={selected?.id} id="match-editor" className="page-content" role="tabpanel" aria-labelledby={selected && 'tab-' + selected.id}>
      {selected ? <MatchEditor event={event} match={selected} library={library} save={edit}
        bpEntry={<BpImport {...importProps} match={selected} entry={{
          text: paste[selected.id] || '',
          change: text => remember({
            ...session, paste: { ...paste, [selected.id]: text },
            labels: paste[selected.id]?.trim() ? session.labels : {
              ...session.labels, [selected.id]: event.name + ' · ' + identity(selected),
            },
          }),
        }} />}
        openBp={() => { setBpTarget(selected); setView('bp'); }} remove={selected.id === desk?.programId ? undefined : () => remove(selected.id)}
        choose={() => { onChange(chooseCurrent(book, selected.id)); focus(event, selected.id); notify(draftSaveFeedback('已设为本场，预告与中场按正常场次跟随定位', saveState)); }} />
        : <div className="ss-empty ss-surface">
          <span>{empty ? '导入赛程，或先建第一场' : '从左侧赛程点开场次'}</span>
        </div>}
      {selected && selected.id === current?.id && history}
    </div>
  );
  if (desk) return <>
    {rail}
    {desk.editing && <StudioDialog mode="desk" title="编辑场次" stop={desk.stop} cancel={async () => {
      if (!leaveEditor || await leaveEditor()) desk.edit(false);
    }}>
      {/* Native modal dialogs escape the canvas inert boundary. Keep the emergency button outside. */}
      <div className="ss-stack ss-panel schedule-editor" inert={desk.importing}>
        {desk.feedback}
        {tabBar}
        {editor}
      </div>
    </StudioDialog>}
  </>;
  return <div className="ss-stack ss-workspace">
    {tabBar}
    <div className="ss-columns ticket-page">{rail}{editor}</div>
  </div>;
}

export function SeasonPanel(props: SeasonPanelProps) {
  const event = activeEvent(props.book);
  return <section className="ss-panel" aria-label="赛程">
    {event ? <Workspace key={event.id} {...props} event={event} /> :
      <button onClick={() => {
        const value = newEvent(crypto.randomUUID(), '新赛事', '', props.library);
        props.onChange({ ...props.book, activeId: value.id, events: [value] });
      }}>创建首个赛事</button>}
  </section>;
}
