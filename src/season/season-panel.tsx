import { useEffect, useRef, useState } from 'react';
import type { LibraryState } from '../shared/state.js';
import { draftSaveFeedback, type DraftSaveState } from '../shared/save-feedback.js';
import {
  activeEvent, chooseCurrent, emptyMatch, keyOf, newEvent, ordered, prepareOnlyMatch, refreshTeam, schedulePage, setMatch, statuses,
  updateEvent, type SeasonBook, type SeasonEvent, type SeasonMatch,
} from './model.js';
import { bpProblem, missingFields } from './projection.js';
import { EventSettings, type SettingsAction } from './event-settings.js';
import { fixture, identity, MatchEditor } from './match-editor.js';
import { BpImport, ScheduleImport } from './imports.js';
import { MatchTabs, type TabSession } from './match-tabs.js';
import './season.css';

export type SeasonPanelProps = {
  book: SeasonBook;
  initialTabs?: TabSession;
  removedTabs?: TabSession[];
  rememberTabs?: (session: TabSession) => void;
  popOut?: () => void;
  leaveEditor?: () => Promise<boolean>;
  history?: React.ReactNode;
  library: LibraryState;
  onChange: (next: SeasonBook, reviewedImport?: boolean) => Promise<boolean>;
  notify: (msg: string) => void;
  saveState?: DraftSaveState;
};

type View = 'list' | 'schedule' | 'bp' | 'quick' | SettingsAction;
type Scope = 'today' | 'upcoming' | 'all';
type Filter = { scope: Scope; date: string; page: number; query: string };
const allDates = '*';
const emptyFilter: Filter = { scope: 'all', date: allDates, page: 0, query: '' };
const quickFilters: Array<[Scope, string]> = [['today', '今日'], ['upcoming', '待开赛'], ['all', '全部']];
function today() {
  const now = new Date();
  return new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}

function showDate(date: string, page: number): Filter {
  return date === today()
    ? { ...emptyFilter, scope: 'today', page }
    : { ...emptyFilter, date, page };
}

function locate(matches: SeasonMatch[], match: SeasonMatch): Filter {
  const index = matches.filter(item => item.date === match.date).findIndex(item => item.id === match.id);
  return showDate(match.date, Math.max(0, Math.floor(index / 4)));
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

function dateKeywords(date: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return '';
  const [year, month, day] = date.split('-');
  const m = Number(month);
  const d = Number(day);
  return [
    date, `${year}/${month}/${day}`, `${year}年${m}月${d}日`,
    `${m}/${d}`, `${month}月${day}日`, `${m}月${d}日`, `${m}月${d}`,
  ].join(' ');
}

function searchable(m: SeasonMatch, library: LibraryState) {
  const aliases = library.teams.filter(t => t.id === m.teamA.libraryId || t.id === m.teamB.libraryId)
    .flatMap((t: { aliases?: string[]; name: string }) => t.aliases ?? []);
  return keyOf([identity(m), m.stage ?? '', dateKeywords(m.date), m.note, ...aliases].join(' '));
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

function Workspace({ book, library, onChange, notify, saveState, event, initialTabs, removedTabs = [], rememberTabs, popOut, history, leaveEditor }: SeasonPanelProps & { event: SeasonEvent }) {
  const [view, setView] = useState<View>('list');
  const [bpTarget, setBpTarget] = useState<SeasonMatch>();
  const matches = ordered(event.matches).map(m => ({
    ...m, teamA: refreshTeam(m.teamA, library), teamB: refreshTeam(m.teamB, library),
  }));
  const empty = matches.length === 0;
  const scheduleImport = useRef<HTMLButtonElement>(null);
  const current = matches.find(m => m.id === event.currentId);
  const schedule = schedulePage(event);
  const dates = [...new Set(matches.map(m => m.date))];
  const [filter, setFilter] = useState<Filter>(() => {
    if (dates.includes(today())) return { ...emptyFilter, scope: 'today' };
    return emptyFilter;
  });
  const initialFilter = useRef(filter);
  const filteredView = !!filter.query || filter.date !== initialFilter.current.date ||
    filter.scope !== initialFilter.current.scope || filter.page !== initialFilter.current.page;
  const [session, setSession] = useState<TabSession>(() => {
    if (initialTabs?.eventId === event.id) return initialTabs;
    const ids = [...new Set([...(current ? [current.id] : []), ...schedule.matches.map(m => m.id)])];
    if (!ids.length && matches.length) ids.push(matches[0].id);
    return { eventId: event.id, ids, active: ids[0] };
  });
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
  const query = keyOf(filter.query);
  const todayDate = today();
  const viewDate = filter.date !== allDates ? filter.date : filter.scope === 'today' ? todayDate : null;
  const date = viewDate ?? todayDate;
  const filtered = matches.filter(item => {
    if (query && !searchable(item, library).includes(query)) return false;
    if (viewDate !== null) return item.date === viewDate;
    if (filter.scope === 'upcoming') return item.status !== 'finished' || missingFields(item).length > 0;
    return true;
  });
  const pages = Math.max(1, Math.ceil(filtered.length / 4));
  const page = Math.min(filter.page, pages - 1);
  const visible = filtered.slice(page * 4, page * 4 + 4);
  const scheduleTargetPage = scheduleDisplayPage(matches, schedule);
  const isSchedule = scheduleTargetPage !== undefined && !query && viewDate !== null &&
    schedule.date === viewDate && page === scheduleTargetPage;
  const canPinSchedule = !isSchedule && !!visible.length && !query && viewDate !== null;
  const todayEmpty = !!matches.length && !filter.query && filter.date === allDates &&
    filter.scope === 'today' && !matches.some(item => item.date === todayDate);
  const showItemDate = viewDate === null;
  const changeFilter = (patch: Partial<Filter>) => setFilter({ ...filter, page: 0, ...patch });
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
    openTab(match.id, clearPaste);
    setFilter(locate(ordered(value.matches), match));
  }
  async function apply(value: SeasonEvent, matchId: string | undefined, message: string) {
    if (!await onChange(prepareOnlyMatch(updateEvent(book, value)), true)) return;
    focus(value, matchId, view === 'list');
    if (!tabs.length && matchId) {
      const targetDate = value.matches.find(m => m.id === matchId)?.date;
      const ids = ordered(value.matches).filter(item => item.date === targetDate).slice(0, 4).map(item => item.id);
      changeTabs([...new Set([...ids, matchId])], matchId);
    }
    close();
    notify(message);
  }
  function add(temporary: boolean) {
    const match = { ...emptyMatch(crypto.randomUUID(), date, event.defaultMode, event.defaultStage), temporary };
    const value = setMatch(event, match);
    onChange(prepareOnlyMatch(updateEvent(book, value)));
    focus(value, match.id);
    close();
  }
  function edit(item: SeasonMatch) {
    const value = setMatch(event, item);
    save(value);
    if (item.date !== selected?.date) focus(value, item.id);
  }
  function remove(id: string) {
    const remaining = matches.filter(m => m.id !== id);
    const value = { ...event, matches: event.matches.filter(m => m.id !== id), currentId: event.currentId === id ? '' : event.currentId };
    save(value);
    closeTab(id);
    if (!remaining.length) setFilter(emptyFilter);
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
  if (view === 'settings' || view === 'new' || view === 'copy') {
    return <EventSettings action={view} event={event} library={library} accept={acceptSettings} cancel={cancel} />;
  }
  if (view === 'schedule') return <ScheduleImport {...importProps} />;
  if (view === 'quick' || view === 'bp') {
    const target = view === 'bp' && bpTarget ? byId.get(bpTarget.id) ?? bpTarget : undefined;
    return <BpImport {...importProps} match={target} />;
  }

  const matchActions = (
    <div className="ss-bar ss-match-actions">
      <button
        ref={scheduleImport}
        title="粘贴或导入 CSV / JSON 赛程合并到草稿"
        className={empty || (selected && selected.id === current?.id) ? 'ss-primary' : undefined}
        onClick={() => setView('schedule')}
      >
        导赛程
      </button>
      {empty && (
        <button title="新建场次（存草稿，在播不变）" onClick={() => add(false)}>
          + 新场次
        </button>
      )}
      <button title="添加临时场（可不填时间，在播不变）" onClick={() => add(true)}>
        + 临时场
      </button>
      <button title="粘贴 BP 文本，自动匹配场次或建临时场" onClick={() => setView('quick')}>
        快导 BP
      </button>
    </div>
  );
  return <div className="ss-stack ss-workspace">
    <MatchTabs tabs={tabs} active={selected?.id} current={current?.id} select={openTab}
      close={closeTab} add={empty ? undefined : () => add(false)} popOut={popOut} />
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
    <div className="ss-columns ticket-page">
      <section className="ss-surface ss-stack ss-schedule page-index">
        <div className="ss-bar">
          <h3>赛程</h3>
          <select aria-label="赛事与赛季" value={event.id} onChange={e => onChange({ ...book, activeId: e.target.value })}>
            {book.events.map(item => <option key={item.id} value={item.id}>{item.name} {item.season}</option>)}
          </select>
        </div>
        {!empty && matchActions}
        {(!empty || filteredView) && <div className="ss-filters" data-keep-awake={filteredView}>
          <div className="ss-segments" role="group" aria-label="赛程筛选">
            {quickFilters.map(([value, label]) => <button key={value} type="button"
              aria-pressed={filter.date === allDates && filter.scope === value}
              onClick={() => changeFilter({ scope: value, date: allDates })}>{label}</button>)}
          </div>
          <input type="search" aria-label="搜索赛程" value={filter.query} placeholder="搜队名 / 阶段 / 日期"
            onChange={e => {
              const value = e.target.value;
              changeFilter(value.trim() ? { query: value, scope: 'all', date: allDates } : { query: value });
            }} />
          {filter.date !== allDates && <button type="button" className="ss-date-focus"
            title="取消指定日期筛选" onClick={() => changeFilter({ date: allDates, scope: 'all' })}>
            仅看 {filter.date || '日期待定'} · 清除
          </button>}
        </div>}
        {!empty && <div className="ss-list">
          {visible.map(item => {
            const status = item.disposition === 'deferred' ? '延期' : item.disposition === 'cancelled' ? '取消' :
              item.status !== 'upcoming' ? statuses[item.status] : item.temporary ? '临时' : '';
            return <button key={item.id} aria-pressed={selected?.id === item.id} onClick={() => openTab(item.id)}
              title={identity(item) + ' · ' + (bpProblem(item, event, library) || 'BP 已齐')}>
              <span><b>{item.time || '--:--'}</b>{showItemDate && <small>{item.date?.slice(5) || '待定'}</small>}</span>
              <strong>{fixture(item)}</strong>
              <span>{item.id === event.currentId && <b className="ss-current">本场</b>}{status && <small>{status}</small>}</span>
            </button>;
          })}
          {!visible.length && <div className="ss-empty">
            {todayEmpty
              ? <><span>今日无比赛</span><button onClick={() => setFilter({ ...emptyFilter, scope: 'all' })}>看全部</button></>
              : <><span>无匹配场次</span><button onClick={() => setFilter(emptyFilter)}>清筛选</button></>}
          </div>}
        </div>}
        {pages > 1 && <div className="ss-bar">
          <span>{page + 1} / {pages} 页</span>
          <button className="ss-end" disabled={!page} onClick={() => changeFilter({ page: page - 1 })}>上一页</button>
          <button disabled={page + 1 >= pages} onClick={() => changeFilter({ page: page + 1 })}>下一页</button>
        </div>}
        {current && !visible.some(m => m.id === current.id) &&
          <button onClick={() => focus(event, current.id)}>定位本场 · {fixture(current)}</button>}
        {!!matches.length && !isSchedule && (scheduleTargetPage !== undefined || canPinSchedule) && <div className="ss-bar ss-rule">
          {scheduleTargetPage !== undefined && <button
            title="按正常场次定位当前「今日赛程」预告所在日期与页码"
            onClick={() => setFilter(showDate(schedule.date, scheduleTargetPage))}
          >
            跳到预告页
          </button>}
          {canPinSchedule &&
            <button
              title="按该日正常场次（自动跳过延期/取消场次）设置「今日赛程」预告页"
              onClick={() => {
                const pinned = pinScheduleTarget(event, viewDate, page, filtered, saveState);
                save({ ...event, schedule: pinned.schedule });
                notify(pinned.message);
              }}
            >
              设为预告页
            </button>}
        </div>}
        <div className="ss-event ss-stack">
          <div className="ss-bar">
            <button onClick={() => setView('settings')}>赛事设置</button>
            <button onClick={() => setView('copy')}>复制配置</button>
            <button onClick={() => setView('new')}>新建赛事</button>
          </div>
        </div>
      </section>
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
        openBp={() => { setBpTarget(selected); setView('bp'); }} remove={() => remove(selected.id)}
        choose={() => { onChange(chooseCurrent(book, selected.id)); focus(event, selected.id); notify(draftSaveFeedback('已设为本场，预告与中场按正常场次跟随定位', saveState)); }} />
        : <div className="ss-empty ss-surface">
          <span>{empty ? '导赛程，或先建第一场' : '从左侧赛程点开场次'}</span>
          {empty && matchActions}
        </div>}
      {selected && selected.id === current?.id && history}
      </div>
    </div>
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
