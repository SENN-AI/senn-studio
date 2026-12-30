import type { LibraryState } from '../shared/state.js';
import { dailyLimit, exceedsDailyLimit, fullDayMessage, direction, includeTeams, keyOf, refreshTeam, statuses, type SeasonEvent, type SeasonMatch } from './model.js';
import { parseSchedule, type ScheduleInput } from './schedule-input.js';

export type Decisions = Record<number, string>;
export type ScheduleChange = {
  line: number;
  incoming: SeasonMatch;
  candidates: SeasonMatch[];
  before?: SeasonMatch;
  after?: SeasonMatch;
  action: '新增' | '更新' | '不变' | '跳过' | '待确认';
  reason: string;
  changes: string[];
  choice: string;
};
export type MergePreview = {
  rows: ScheduleChange[];
  errors: string[];
  untouched: number;
  fullDaySkipped: number;
  next?: SeasonEvent;
};

const props = { date: '日期', time: '时间', stage: '阶段', bestOf: '赛制', status: '赛况', note: '备注', score: '内部比分' };
type Property = keyof typeof props;

function diff(a: SeasonMatch, b: SeasonMatch) {
  const format = (item: SeasonMatch, key: Property) => key === 'status' ? statuses[item.status] : item[key] || '空';
  return (Object.keys(props) as Property[]).filter(key => a[key] !== b[key])
    .map(key => `${props[key]} ${format(a, key)} → ${format(b, key)}`);
}

function mergeFields(old: SeasonMatch, row: ScheduleInput) {
  const { fields, match } = row;
  const reverse = direction(old, match) === 'reverse';
  const next = { ...old };
  if (match.date) next.date = match.date;
  if (match.time) next.time = match.time;
  if (fields.bestOf) next.bestOf = match.bestOf;
  if (fields.stage) next.stage = match.stage;
  if (fields.status) next.status = match.status;
  if (fields.note) next.note = match.note;
  if (fields.score) {
    next.score = reverse ? fields.score.replace(/^(\d+)\s*([:：-])\s*(\d+)$/, '$3$2$1') : fields.score;
  }
  return next;
}

function pairKey(match: SeasonMatch) {
  const names = [keyOf(match.teamA.name), keyOf(match.teamB.name)];
  return names.every(Boolean) ? JSON.stringify(names.sort()) : '';
}

function compareRow(
  row: ScheduleInput, multiple: boolean, existing: SeasonMatch[], decision: string | undefined, seed: string,
): ScheduleChange {
  const { match: incoming, line } = row;
  const candidates = existing.filter(m => direction(m, incoming));
  const single = candidates.length === 1 ? candidates[0] : undefined;
  let reason = '';
  if (multiple || candidates.length > 1) reason = '重复对阵，请逐场指定归属';
  else if (single && ((incoming.date && single.date !== incoming.date) || (incoming.time && single.time !== incoming.time))) {
    reason = '开赛时间有变，请确认是原场延赛还是新增一场';
  } else if (single && row.fields.bestOf && single.bestOf !== incoming.bestOf) reason = '赛制有变，请确认是更新原场还是新增一场';
  const choice = decision ?? (reason ? '' : single ? 'match:' + single.id : 'new');
  const base = { incoming, line, candidates, reason, choice, changes: [] };
  if (choice === 'skip') return { ...base, action: '跳过' };
  if (choice === 'new') {
    const id = seed + '-' + line;
    const tag = (team: SeasonMatch['teamA'], suffix: string) => team.libraryId ? team : { ...team, id: id + suffix };
    return { ...base, action: '新增', after: { ...incoming, id, teamA: tag(incoming.teamA, '-a'), teamB: tag(incoming.teamB, '-b') } };
  }
  const before = candidates.find(m => 'match:' + m.id === choice);
  if (!before) return { ...base, action: '待确认', choice: '' };
  const after = mergeFields(before, row);
  const changes = diff(before, after);
  return { ...base, before, after, changes, action: changes.length ? '更新' : '不变' };
}

export function previewSchedule(
  text: string, date: string, event: SeasonEvent, library: LibraryState, decisions: Decisions, seed: string,
): MergePreview {
  let input: ScheduleInput[];
  try {
    input = parseSchedule(text, date, event, library);
  } catch (error) {
    return { rows: [], errors: [error instanceof Error ? error.message : '无法解析赛程'], untouched: event.matches.length, fullDaySkipped: 0 };
  }
  const existing = event.matches.map(m => ({ ...m, teamA: refreshTeam(m.teamA, library), teamB: refreshTeam(m.teamB, library) }));
  const lookup = new Map<string, SeasonMatch[]>();
  for (const match of existing) {
    const key = pairKey(match);
    if (!key) continue;
    const group = lookup.get(key) ?? [];
    group.push(match);
    lookup.set(key, group);
  }
  const counts = new Map<string, number>();
  for (const { match } of input) {
    const key = pairKey(match);
    if (key) counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const rows = input.map(row => {
    const key = pairKey(row.match);
    return compareRow(row, (counts.get(key) ?? 0) > 1, lookup.get(key) ?? [], decisions[row.line], seed);
  });
  const updates = new Map<string, SeasonMatch>();
  const changed = new Set<string>();
  const errors: string[] = [];
  const ids = new Set(existing.map(m => m.id));
  for (const { after, before, line, action } of rows) {
    if (!after) continue;
    if (before) {
      if (updates.has(before.id)) errors.push(`第 ${line} 行重复指定了同一场，请改选或跳过`);
      updates.set(before.id, after);
      if (action === '更新') changed.add(before.id);
    } else {
      if (ids.has(after.id)) errors.push('场次编号冲突，请重新预检');
      ids.add(after.id);
    }
  }
  const matches = event.matches.map(m => updates.get(m.id) ?? m);
  if (exceedsDailyLimit(event.matches, matches)) errors.push(fullDayMessage);
  const totals = new Map<string, number>();
  for (const item of matches) totals.set(item.date, (totals.get(item.date) ?? 0) + 1);
  const additions: SeasonMatch[] = [];
  let fullDaySkipped = 0;
  for (const row of rows) {
    if (!row.after || row.before) continue;
    const count = totals.get(row.after.date) ?? 0;
    if (count >= dailyLimit) {
      fullDaySkipped++;
      row.action = '跳过';
      row.choice = 'skip';
      row.reason = fullDayMessage;
      delete row.after;
    } else {
      additions.push(row.after);
      totals.set(row.after.date, count + 1);
    }
  }
  const preview = { rows, errors, untouched: existing.length - changed.size, fullDaySkipped };
  if (errors.length || rows.some(r => r.action === '待确认')) return preview;
  matches.push(...additions);
  return { ...preview, next: { ...event, matches, teamIds: includeTeams(event, additions) } };
}
