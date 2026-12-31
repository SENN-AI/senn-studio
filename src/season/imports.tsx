import { RangePicker, rangeFor, TextRange, usePanelHeight, useRange } from '../shared/RangePicker.js';
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createBpImportExample } from '../shared/bp-import.js';
import type { LibraryState } from '../shared/state.js';
import { dayFull, direction, eventMaps, importContext, modes, ordered, type SeasonEvent, type SeasonMatch } from './model.js';
import { cardLabels, previewBp } from './bp.js';
import { previewSchedule, type Decisions, type ScheduleChange } from './merge.js';
import { fixture, identity } from './match-editor.js';
import { missingFields } from './projection.js';

type Props = {
  event: SeasonEvent;
  library: LibraryState;
  date: string;
  apply: (value: SeasonEvent, focus: string | undefined, message: string) => void;
  cancel: () => void;
};

function DiffRow({ row, change }: { row: ScheduleChange; change: (value: string) => void }) {
  const { line, incoming, action, before, after, choice, candidates, changes, reason } = row;
  const match = after ?? incoming;
  const temps = [match.teamA, match.teamB].filter(t => !t.libraryId && t.name).map(t => t.name);
  const missing = missingFields(match);
  return <li className="ss-stack ss-tight">
    <div className="ss-bar">
      <strong className={action === '待确认' ? 'ss-warning' : ''}>{line} · {action}</strong>
      <span>{identity(incoming)}</span>
    </div>
    {reason && <small>{reason}</small>}
    <select aria-label={'第 ' + line + ' 行处理方式'} value={choice} onChange={e => change(e.target.value)}>
      <option value="" disabled>选择原场次或新增…</option>
      {candidates.map(m => <option key={m.id} value={'match:' + m.id}>合并到 {identity(m)}{m.bp ? ' · 保留 BP' : ''} · {m.id.slice(-6)}</option>)}
      <option value="new">新增独立场次</option>
      <option value="skip">跳过此行</option>
    </select>
    {changes.length > 0 && <span><TextRange label="合并预检" text={changes.join('，')} /></span>}
    {after && before && direction(before, incoming) === 'reverse' && <small>反向对阵，保留原顺序 {fixture(before)}</small>}
    {after && before?.bp && before.bp.mode !== after.bestOf && <span className="ss-warning">保留 {before.bp.mode} BP，重录匹配赛制后再用。</span>}
    {after && temps.length > 0 && <small>临时队 · {temps.join('、')}</small>}
    {after && missing.length > 0 && <small>待补 · {missing.join('、')}</small>}
    {after && !before && (after.note || after.score) && <small>内部信息 · <TextRange label="内部信息" text={[after.score, after.note].filter(Boolean).join(' · ')} /></small>}
  </li>;
}

function focusRecheck(button: HTMLButtonElement | null) {
  const active = document.activeElement;
  if (button && (active === document.body || active?.matches(':disabled, [inert] *'))) button.focus({ preventScroll: true });
}

function useImportReview(event: SeasonEvent, library: LibraryState, active: boolean, match?: SeasonMatch) {
  const stamp = useMemo(() => importContext(event, library) + (match?.id ?? ''), [event, library, match?.id]);
  const [reviewed, confirm] = useState(stamp);
  useLayoutEffect(() => {
    if (!active) confirm(stamp);
  }, [stamp, active]);
  return { stamp, stale: active && stamp !== reviewed, refresh: () => confirm(stamp) };
}

export function ScheduleImport({ event, library, date, apply, cancel, undoDraft }: Props & { undoDraft?: () => void }) {
  const [source, setSource] = useState('');
  const review = useImportReview(event, library, !!source.trim());
  const [fallback, setFallback] = useState(date);
  const [decisions, setDecisions] = useState<Decisions>({});
  const [seed] = useState(() => crypto.randomUUID());
  const [fileError, setFileError] = useState('');
  const [reading, setReading] = useState(false);
  // Retain the row index across resizes and bulk-paste undo, independent of the current group size.
  const [page, setPage] = useState(0);
  const textarea = useRef<HTMLTextAreaElement>(null);
  type Edit = { source: string; decisions: Decisions; page: number; start: number; end: number };
  type Replacement = { before: Edit; after: Edit; stamp: string; date: string };
  const bulk = useRef<{ undo: Replacement[]; redo: Replacement[] }>({ undo: [], redo: [] });
  const preview = useMemo(() => source.trim() ? previewSchedule(source, fallback, event, library, decisions, seed) : undefined,
    [source, fallback, event, library, decisions, seed]);
  const rows = preview?.rows ?? [];
  const height = usePanelHeight();
  const detailed = rows.some(row => row.reason || row.changes.length || row.after?.note || row.after?.score);
  const pageSize = Math.max(1, Math.floor((height - 285) / (detailed ? 226 : 152)));
  const { start, end } = rangeFor(rows.length, pageSize, page);
  const issues = useRange(preview?.errors.length ?? 0, 1, '合并预检');
  const unresolved = rows.findIndex(row => row.action === '待确认');
  const additions = preview?.rows.filter(row => row.action === '新增').length ?? 0;
  const updates = preview?.rows.filter(row => row.action === '更新').length ?? 0;
  const pending = preview?.rows.filter(row => row.action === '待确认').length ?? 0;
  const message = `新增 ${additions} 场，更新 ${updates} 场`;
  function load(value: string) {
    setPage(0);
    setSource(value);
    setDecisions({});
    setFileError('');
  }
  useLayoutEffect(() => {
    const field = textarea.current!;
    function restore(redo: boolean) {
      const sourceStack = redo ? bulk.current.redo : bulk.current.undo;
      const record = sourceStack.at(-1);
      if (!record || field.value !== (redo ? record.before : record.after).source) return false;
      sourceStack.pop();
      (redo ? bulk.current.undo : bulk.current.redo).push(record);
      const same = record.stamp === review.stamp && record.date === fallback && !review.stale;
      const value = redo ? record.after : record.before;
      field.setRangeText(value.source, 0, field.value.length, 'end');
      field.setSelectionRange(value.start, value.end);
      setSource(value.source);
      setDecisions(same ? value.decisions : {});
      setPage(value.page);
      setFileError('');
      return true;
    }
    function keydown(e: KeyboardEvent) {
      if (e.isComposing || e.altKey || !(e.ctrlKey || e.metaKey)) return;
      const key = e.key.toLowerCase();
      if ((key === 'z' || key === 'y') && restore(e.shiftKey || key === 'y')) e.preventDefault();
    }
    function replace(e: InputEvent) {
      if (!e.cancelable || e.isComposing || field.disabled) return;
      if (e.inputType === 'historyUndo' || e.inputType === 'historyRedo') {
        if (restore(e.inputType === 'historyRedo')) e.preventDefault();
        return;
      }
      if (e.inputType !== 'insertText' && e.inputType !== 'insertFromPaste') return;
      const text = e.data ?? e.dataTransfer?.getData('text/plain');
      // Chromium inserts each newline separately for large edits. Apply one selection replacement instead.
      if (!text || text.split('\n', 10).length < 10) return;
      e.preventDefault();
      const start = field.selectionStart, end = field.selectionEnd;
      const before = { source: field.value, decisions, page, start, end };
      field.setRangeText(text, start, end, 'end');
      const after = { source: field.value, decisions: {}, page: 0, start: field.selectionStart, end: field.selectionEnd };
      bulk.current = {
        undo: [...bulk.current.undo.slice(-19), { before, after, stamp: review.stamp, date: fallback }],
        redo: [],
      };
      load(after.source);
    }
    field.addEventListener('beforeinput', replace);
    field.addEventListener('keydown', keydown);
    return () => {
      field.removeEventListener('beforeinput', replace);
      field.removeEventListener('keydown', keydown);
    };
  }, [decisions, page, review.stamp, review.stale, fallback]);
  async function read(file: File) {
    setFileError('');
    setReading(true);
    try {
      const text = await file.text();
      bulk.current = { undo: [], redo: [] };
      load(text);
    } catch {
      setFileError('未能读取文件，原输入已保留。请重新选择或粘贴赛程。');
    } finally {
      setReading(false);
    }
  }
  function commit() {
    if (reading || review.stale || !preview?.next) return;
    const focus = preview.rows.find(row => row.action === '新增' || row.action === '更新')?.after;
    apply(preview.next, focus?.id, message);
  }

  return <section className="ss-surface ss-stack" data-unsaved={reading || !!source.trim()} data-entry="schedule">
    <div className="ss-bar"><h3>导入赛程</h3>
      {undoDraft && <button disabled={reading} onClick={undoDraft} title="撤销上一步草稿，保留粘贴的赛程">撤销草稿</button>}
      <button className="ss-end" onClick={cancel}>返回</button>
      <button className="ss-primary" disabled={reading || review.stale || !preview?.next || !(additions + updates)} onClick={commit}>合并 {additions + updates} 场</button>
    </div>
    {review.stale && <div className="ss-bar ss-warning" role="alert">
      赛程或资料已变，保留输入，请重新核对。
      <button ref={focusRecheck} onClick={() => { bulk.current = { undo: [], redo: [] }; setDecisions({}); setPage(0); review.refresh(); }}>重新核对</button>
    </div>}
    <div className="ss-split">
      <div className="ss-stack">
        <div className="ss-fields">
          <label>默认日期<input type="date" value={fallback} onChange={e => { setFallback(e.target.value); setDecisions({}); }} /></label>
          <label>本地 CSV / JSON<input type="file" accept=".csv,.json,.tsv,.txt" disabled={reading} onChange={e => {
            const file = e.target.files?.[0];
            e.target.value = '';
            if (file) void read(file);
          }} /></label>
        </div>
        <label>粘贴赛程（QQ 通知 / 表格 / JSON）
          <textarea ref={textarea} rows={10} disabled={reading} spellCheck={false} value={source} onChange={e => load(e.target.value)}
            placeholder={'2026年12月12日 小组赛\n18:30 星火 vs 北辰 BO3\n20:00 暮光 vs 待定 BO1'} />
        </label>
        <small>表格按日期、时间、左队、右队、赛制、阶段、备注、比分、赛况排列；带表头可换列序，未入库按临时队处理。</small>
        <details><summary>JSON 示例</summary>
          <pre>{'[{"date":"2026-12-12", "time":"18:30",\n  "teamA":"星火", "teamB":"北辰", "bestOf":"BO3"}]'}</pre>
        </details>
      </div>
      <div className="ss-stack">
        <h4>合并预检</h4>
        {fileError && <p className="ss-warning" role="alert">{fileError}</p>}
        {!preview && <small>{reading ? '读取文件中…' : '粘贴后自动预检差异，仅合并选中场次，不会清空未提到的其他比赛。'}</small>}
        {preview && <>
          <div role="status" className="merge-counts">
            <span>{message}</span>
            {pending > 0 && <span>待确认 {pending}</span>}
            {preview.untouched > 0 && <span>原有 {preview.untouched} 场保留</span>}
            {preview.fullDaySkipped > 0 && <span className="ss-warning">当天已满跳过 {preview.fullDaySkipped} 场</span>}
          </div>
          {rows.length > pageSize && <div className="ss-bar">
            <RangePicker label="导入赛程" count={rows.length} size={pageSize} anchor={page} change={setPage}
              describe={index => rows[index].action + ' · ' + fixture(rows[index].incoming)} />
            {unresolved >= 0 && <button onClick={() => setPage(unresolved)}>查看待确认</button>}
          </div>}
          {!!preview.errors.length && <div className="ss-bar ss-warning" role="alert">
            {issues.picker}{preview.errors[issues.start]}
          </div>}
          <ul className="ss-diffs" key={page}>
            {rows.slice(start, end).map(row => <DiffRow key={row.line} row={row} change={value => setDecisions({ ...decisions, [row.line]: value })} />)}
          </ul>
        </>}
      </div>
    </div>
  </section>;
}

type BpEntry = { text: string; change: (text: string) => void };

export function BpImport({ event, library, date, apply, cancel, match, entry }: Props & { match?: SeasonMatch; entry?: BpEntry }) {
  const [input, setInput] = useState('');
  const source = entry ? entry.text : input;
  const setSource = entry ? entry.change : setInput;
  const review = useImportReview(event, library, !!source.trim(), match);
  const [target, setTarget] = useState(match ? 'match:' + match.id : event.matches.length ? '' : 'new');
  const [override, setOverride] = useState(false);
  const [id] = useState(() => crypto.randomUUID());
  const targetId = match?.id ?? (target.startsWith('match:') ? target.slice(6) : '');
  const selected = event.matches.find(m => m.id === targetId);
  const removed = !!match && !selected;
  const result = !removed && source.trim() ? previewBp(source, event, library, {
    targetId, allowModeChange: override, newMatch: target === 'new' ? { id, date } : undefined,
  }) : undefined;
  const candidates = result?.candidates ?? [];
  const sorted = ordered(event.matches);
  const mode = modes.find(item => item === selected?.bestOf) ?? event.defaultMode;
  const example = createBpImportExample(mode, eventMaps(event, library), selected?.teamA.name || 'Team1', selected?.teamB.name || 'Team2');
  function commit() {
    if (review.stale || !result?.next || !result.target || (match && result.target.id !== match.id)) return;
    apply(result.next, result.target.id, '已写入草稿 · ' + fixture(result.target) + ' 的 ' + result.bp?.mode);
  }
  const conflict = result?.conflict && <label className="ss-check ss-warning">
    <input type="checkbox" checked={override} onChange={e => setOverride(e.target.checked)} />
    {result.conflict}，同时修改所选场次赛制
  </label>;
  const warning = removed ? <p className="ss-warning" role="alert">
    此场次已移除，无法导入。{source.trim() ? '请先复制下方文本，再返回选择其他场次。' : '请返回选择其他场次。'}
  </p> : review.stale && <div className="ss-bar ss-warning" role="alert">
    场次或资料已变更。请按最新资料重新核对 BP。
    <button ref={focusRecheck} onClick={() => { setTarget(match ? 'match:' + match.id : event.matches.length ? '' : 'new'); setOverride(false); review.refresh(); }}>重新核对</button>
  </div>;
  if (entry) return <div className="ss-stack ss-tight" data-pending-bp={!!source.trim()}>
    <div className="ss-bar">
      <h3>地图 BP</h3>
      {source && <button className="ss-end ss-primary" disabled={review.stale || !result?.next} onClick={commit}>导入BP</button>}
    </div>
    {warning}
    <textarea rows={2} spellCheck={false} value={source} aria-label="本场 BP 文本"
      placeholder="粘贴 BP 文本，自动校验队名、地图与选边"
      onChange={e => { setSource(e.target.value); setOverride(false); }} />
    {result?.error && <p className="ss-warning" role="alert">{result.error}</p>}
    {conflict}
    {result?.target && result.bp && !result.error &&
      <ol>{cardLabels(result.target, result.bp, !!result.reversed).map((label, i) => <li key={i}>{label}</li>)}</ol>}
  </div>;
  return <section className="ss-surface ss-stack" data-unsaved={!!source.trim()} data-entry="bp">
    <div className="ss-bar">
      <h3>导入BP</h3>
      <button className="ss-end" onClick={cancel}>返回</button>
      <button className="ss-primary" disabled={review.stale || !result?.next} onClick={commit}>{result?.target?.bp ? '替换本场 BP' : '导入BP'}</button>
    </div>
    {warning}
    <div className="ss-split">
      <div className="ss-stack">
        {match ? <strong>{identity(match)}</strong> : <label>写入场次
          <select value={target} onChange={e => { setTarget(e.target.value); setOverride(false); }}>
            <option value="">按队名自动匹配</option>
            {sorted.map(item => <option key={item.id} value={'match:' + item.id}>
              {candidates.some(c => c.id === item.id) ? '匹配 · ' : ''}{identity(item)} · {item.id.slice(-6)}
            </option>)}
            {!dayFull(event.matches, date) && <option value="new">增加场次 · {date || '日期待定'}</option>}
          </select>
        </label>}
        <label>BP 文本
          <textarea spellCheck={false} rows={13} value={source} placeholder={example}
            onChange={e => { setSource(e.target.value); setOverride(false); }} />
        </label>
        <small>自动识别 BO1 / BO3 / BO5；决胜图可省 left，选边写 pick side CT 或 pick side T。</small>
      </div>
      <div className="ss-stack">
        <h4>BP 预览{result?.bp && ' · ' + result.bp.mode}</h4>
        {!result && <small>粘贴后核对队名、七图顺序与选边。</small>}
        {result?.error && <p className="ss-warning" role="alert">{result.error}</p>}
        {result?.actors && <span>文本先手 · {result.actors.team1?.name || 'Team1'} / {result.actors.team2?.name || 'Team2'}</span>}
        {result?.target && <strong>{identity(result.target)}</strong>}
        {result?.reversed && <small className="ss-warning">右队先手。本场画面按 BP 顺序，赛程保持原顺序。</small>}
        {result?.target?.bp && <small>导入后将覆盖本场已有的 {result.target.bp.mode} BP（不影响当前在播画面，可撤销）。</small>}
        {conflict}
        {result?.target && result.bp && !result.error && <ol>
          {cardLabels(result.target, result.bp, !!result.reversed).map((label, index) => <li key={index}>{label}</li>)}
        </ol>}
      </div>
    </div>
  </section>;
}
