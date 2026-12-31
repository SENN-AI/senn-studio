import { MatchEditor } from '../src/season/match-editor.js';
import { createElement } from 'react';
import { renderToStaticMarkup, renderToString } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { createBpImportExample } from '../src/shared/bp-import.js';
import { createDefaultState, deriveBpCards, validateDraft, type BpMode } from '../src/shared/state.js';
import { contentFingerprint } from '../src/shared/draft-content.mjs';
import {
  activeEvent, chooseCurrent, createBook, nextMatchId, previewBp, previewSchedule, projectDraft, schedulePage,
  SeasonPanel, type SeasonEvent, type SeasonMatch,
} from '../src/season/index.js';
import { copyEvent, emptyMatch, ordered, programMatchId, setMatch, updateEvent } from '../src/season/model.js';
import { BpImport, ScheduleImport } from '../src/season/imports.js';
import { parseSchedule } from '../src/season/schedule-input.js';
import { pinScheduleTarget, scheduleDisplayPage, scheduleDateLabel, scheduleListPage, watchScheduleDay } from '../src/season/season-panel.js';

const day = '2026-12-12';
function setup() {
  const state = createDefaultState();
  const library = {
    teams: [
      { id: 'a', name: 'Alpha', aliases: ['甲队', 'A A'], logo: '/assets/a.png' },
      { id: 'b', name: 'Bravo', aliases: ['乙队'], logo: '/assets/b.png' },
    ],
    maps: state.library.maps.map((m, index) => ({ ...m, aliases: ['图' + index] })),
  };
  const book = createBook(state.draft, library);
  const event = activeEvent(book);
  return { state, library, book, event };
}

function game(id: string, time: string, date = day): SeasonMatch {
  return {
    ...emptyMatch(id, date, 'BO3', '半决赛'), time,
    teamA: { name: 'Alpha', libraryId: 'a', id: 'a' }, teamB: { name: 'Bravo', libraryId: 'b', id: 'b' },
  };
}

function example(mode: BpMode, reversed: boolean) {
  const { library } = setup();
  return createBpImportExample(mode, library.maps, reversed ? '乙队' : '甲队', reversed ? 'A A' : '乙队')
    .replaceAll('Province', '图0').replaceAll('Rust', '图1');
}
function withBp(match: SeasonMatch): SeasonEvent {
  const { event, library } = setup();
  const result = previewBp(example('BO3', false), setMatch(event, match), library, { targetId: match.id, allowModeChange: false });
  if (!result.next) throw new Error(result.error || result.conflict);
  return result.next;
}

describe('赛程左栏按本地日期翻页', () => {
  it('同日四场封顶，跨页不混日，延期、取消和日期待定仍可双向找回', () => {
    const matches = ordered([
      game('future', '18:00', '2026-12-13'), game('pending', '', ''),
      game('past', '11:00', '2026-12-11'),
      ...Array.from({ length: 5 }, (_, i) => game('m' + i, '1' + i + ':00')),
    ]);
    matches[1].disposition = 'deferred';
    matches[3].disposition = 'cancelled';
    const saved = structuredClone(matches);
    const first = scheduleListPage(matches, day);
    expect(first.visible.map(item => item.id)).toEqual(['m0', 'm1', 'm2', 'm3']);
    expect(first.pages).toBe(2);
    const more = scheduleListPage(matches, day, first.next);
    expect(more.visible.map(item => item.id)).toEqual(['m4']);
    expect(more.next).toBeUndefined();
    expect(first.previous).toBeUndefined();
    expect(more.previous).toEqual({date: day, page: 0});
    expect(more.nextDate).toEqual(first.nextDate);
    const future = scheduleListPage(matches, day, more.nextDate);
    expect(future.visible.map(item => item.id)).toEqual(['future']);
    expect(scheduleListPage(matches, day, future.previousDate)).toEqual(first);
    const pending = scheduleListPage(matches, day, future.nextDate);
    expect(pending.visible.map(item => item.id)).toEqual(['pending']);
    expect(pending.nextDate).toBeUndefined();
    expect(scheduleListPage(matches, day, pending.previousDate)).toEqual(future);
    const past = scheduleListPage(matches, day, first.previousDate);
    expect(past.previousDate).toBeUndefined();
    expect(scheduleListPage(matches, day, past.nextDate)).toEqual(first);
    expect(matches).toEqual(saved);
  });

  it('按当地日历标注星期，未排期独立显示', () => {
    expect(scheduleDateLabel('2026-12-30')).toBe('12月30日 周三');
    expect(scheduleDateLabel('')).toBe('日期待定');
  });

  it('今日无比赛时不挪用其他日期，删除末页后回到当日有效页', () => {
    const matches = [game('past', '', '2026-12-11'), game('other', '', '2026-12-13')];
    const gap = scheduleListPage(matches, day);
    expect(gap.visible).toEqual([]);
    expect(gap.previousDate?.date).toBe('2026-12-11');
    expect(gap.nextDate?.date).toBe('2026-12-13');
    expect(scheduleListPage(matches, day, { date: day, page: 2 })).toEqual(gap);
    expect(scheduleListPage([game('one', '')], day, { date: day, page: 1 }).page).toBe(0);
  });

  it('本地零点跨年，休眠恢复后补换日，卸载时解除计时与监听', () => {
    vi.useFakeTimers();
    vi.stubGlobal('window', new EventTarget());
    vi.stubGlobal('document', new EventTarget());
    try {
      vi.setSystemTime(new Date(2026, 11, 31, 23, 59, 59, 900));
      const changes: string[] = [];
      const stop = watchScheduleDay('2026-12-31', date => changes.push(date));
      vi.advanceTimersByTime(99);
      expect(changes).toEqual([]);
      vi.advanceTimersByTime(1);
      expect(changes).toEqual(['2027-01-01']);
      vi.setSystemTime(new Date(2028, 1, 29, 9));
      document.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new Event('focus'));
      expect(changes).toEqual(['2027-01-01', '2028-02-29']);
      vi.setSystemTime(new Date(2028, 2, 1, 1));
      window.dispatchEvent(new Event('focus'));
      expect(changes.at(-1)).toBe('2028-03-01');
      stop();
      expect(vi.getTimerCount()).toBe(0);
      vi.setSystemTime(new Date(2028, 2, 2));
      window.dispatchEvent(new Event('focus'));
      document.dispatchEvent(new Event('visibilitychange'));
      expect(changes).toHaveLength(3);
    } finally {
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });
});

describe('赛事工作区和草稿投影', () => {
  it('导入BP 入口、标题和提交按钮同名，同时保留临时场选项与本场对阵', () => {
    const { event, library } = setup();
    const match = game('target', '17:00');
    const props = { event: setMatch(event, match), library, date: day, apply() {}, cancel() {} };
    const quick = renderToStaticMarkup(createElement(BpImport, props));
    expect(quick).toContain('<h3>导入BP</h3>');
    expect(quick).toContain('>导入BP</button>');
    expect(quick).toContain('增加场次');
    const text = example('BO3', false);
    const inline = renderToStaticMarkup(createElement(BpImport, { ...props, match, entry: { text, change() {} } }));
    expect(inline).toContain('>导入BP</button>');
    const targeted = renderToStaticMarkup(createElement(BpImport, { ...props, match }));
    expect(targeted).toContain('<h3>导入BP</h3>');
    expect(targeted).toContain('Alpha vs Bravo');
  });

  it('空白安装无虚构场次，面板可渲染，书册可往返 JSON', () => {
    const { book, library, event } = setup();
    expect(event.matches).toHaveLength(0);
    expect(event.mapIds).toHaveLength(7);
    expect(JSON.parse(JSON.stringify(book))).toEqual(book);
    expect(chooseCurrent(book, 'bad')).toBe(book);
    expect(nextMatchId(book)).toBeUndefined();
    const html = renderToStaticMarkup(createElement(SeasonPanel, {
      book, library, onChange() { throw new Error('意外写入'); }, notify() { throw new Error('意外通知'); },
    }));
    expect(html).toContain('导入赛程');
    expect(html).toContain('导入BP');
    expect(html).toContain('增加场次');
    expect(html).not.toContain('aria-label="赛程筛选"');
    expect(html).not.toContain('aria-label="搜索赛程"');
    expect(html.match(/>导入赛程<\/button>/g)).toHaveLength(1);
    expect(html.match(/>增加场次</g)).toHaveLength(1);
    expect(html).not.toContain('aria-label="编辑场次"');
    expect(html).not.toContain('aria-label="删除场次"');
    expect(html).toMatch(/>增加场次<.*>导入赛程<.*>导入BP</);
  });

  it('旧草稿去重，保留本场 BP、阶段、素材和季名，复制配置不复制比赛', () => {
    const { state: { draft }, library } = setup();
    draft.match = game('old', '19:00');
    draft.todayMatchCount = 2;
    draft.todayMatches[0] = game('one', '19:00');
    draft.todayMatches[1] = game('two', '20:00');
    const book = createBook(draft, library);
    const event = activeEvent(book);
    expect(event.matches).toHaveLength(2);
    expect(event.currentId).toBe('one');
    expect(nextMatchId(book)).toBe('two');
    expect(event.matches[1].bp).toBeUndefined();
    expect(event.teamIds).toEqual(['a', 'b']);
    expect(projectDraft(book, draft, library).season).toBe('CSPL S15');
    const source = { ...event, brand: { logo: 'local' }, media: ['track'], schedule: { date: day, page: 1 } };
    const copy = copyEvent(source, 'other', '联赛', 'S16');
    expect(copy).toMatchObject({ id: 'other', currentId: '', matches: [], brand: source.brand, media: source.media, mapIds: source.mapIds });
    expect(copy.schedule).toBeUndefined();
    expect(copy.brand).not.toBe(source.brand);
    const switched = { ...book, activeId: copy.id, events: [source, copy], extra: 3 };
    expect(chooseCurrent(switched, 'one')).toBe(switched);
    expect(projectDraft(switched, draft, library).match.teamA.name).toBe('');
    const empty = projectDraft({ activeId: '', events: [] }, draft, library);
    expect(empty.match.teamA.name).toBe('');
    expect(empty.bp.maps[0].name).toBe('');
  });

  it('未排序的多日场次按本场定位四格、翻页和换日，下一场跳过已结束，保留扩展字段', () => {
    const { state, library, book, event } = setup();
    const matches = Array.from({ length: 9 }, (_, i) => game(String(i), (10 + i) + ':00')).reverse();
    const tomorrow = game('next', '09:00', '2026-12-13');
    const value = { ...event, matches: [tomorrow, ...matches], media: { id: 'song' } };
    const start = updateEvent({ ...book, foo: 42 }, value);
    const current = chooseCurrent(start, '5');
    expect(current.foo).toBe(42);
    expect(activeEvent(current).media).toEqual(value.media);
    expect(schedulePage(activeEvent(current))).toMatchObject({ date: day, page: 1, pages: 3 });
    const draft = projectDraft(current, state.draft, library);
    expect(draft.todayMatches.map(m => m.id)).toEqual(['4', '5', '6', '7']);
    expect(draft.holding.matches.map(m => m.timeLabel)).toEqual(['14:00', '15:00', '16:00', '17:00']);
    expect(draft.weekday).toBe('星期六');
    expect(draft.match.status).toBe('upcoming');
    expect(nextMatchId(current)).toBe('6');
    expect(nextMatchId(chooseCurrent(start, '8'))).toBe('next');
    const pinned = updateEvent(current, { ...activeEvent(current), schedule: { date: day, page: 2 } });
    const tail = projectDraft(pinned, state.draft, library);
    expect(tail.match.id).toBe('5');
    expect(tail.todayMatchCount).toBe(1);
    expect(tail.todayMatches).toHaveLength(4);
    expect(tail.todayMatches[3].teamA.name).toBe('');
    expect(tail.holding.matchCount).toBe(1);
    expect(tail.holding.matches[3].enabled).toBe(false);
    expect(projectDraft(chooseCurrent(pinned, 'next'), state.draft, library).dateLabel).toBe(tomorrow.date);
    const finished = setMatch(activeEvent(current), { ...matches[2], status: 'finished' });
    expect(nextMatchId(updateEvent(current, finished))).toBe('7');
    expect(nextMatchId(chooseCurrent(start, 'next'))).toBeUndefined();
    expect(ordered([game('unknown', '', ''), tomorrow])[0].id).toBe('next');
  });

  it('反向先手回读不重排原赛程，空白 BP 占位不能变成赛事图池', () => {
    const { state, book, library } = setup();
    const event = withBp(game('g', '17:30'));
    const start = chooseCurrent(updateEvent(book, event), 'g');
    const reversed = previewBp(example('BO3', true), event, library, { targetId: 'g', allowModeChange: false });
    const projected = projectDraft(updateEvent(start, { ...reversed.next!, currentId: 'g' }), state.draft, library);
    const legacy = createBook(projected, library);
    expect(legacy.events[0].matches[0]).toMatchObject({ bpFirst: 'teamB', teamA: { name: 'Alpha' } });
    const missing = projectDraft(updateEvent(start, { ...event, currentId: 'g', matches: [game('g', '17:30')] }), projected, library);
    const restored = activeEvent(createBook(missing, library));
    expect(restored.matches[0].bp).toBeUndefined();
    expect(restored.mapIds).toEqual(event.mapIds);
  });

  it('原图池更换后阻止旧 BP 上屏，按库更新图名和队徽，保留其他场次与设置', () => {
    const { state, book, library } = setup();
    const event = withBp(game('g', '17:30'));
    const start = chooseCurrent(updateEvent(book, event), 'g');
    library.maps[0].name = '新地图名称';
    library.teams[0].logo = '/assets/new-logo';
    const base = { ...state.draft, template: 'bp' as const };
    const projected = projectDraft(start, base, library);
    expect(projected.match.teamA.logo).toBe('/assets/new-logo');
    expect(projected.bp.maps[0].name).toBe('新地图名称');
    library.maps.push({ id: 'other', name: '第八图', image: '', aliases: [] });
    const changed = { ...activeEvent(start), mapIds: ['other', ...event.mapIds.slice(1)] };
    expect(validateDraft(projectDraft(updateEvent(start, changed), base, library)).valid).toBe(false);
    expect(changed.matches[0].bp?.maps[0].id).toBe('province');
    expect(validateDraft(projectDraft(start, base, library)).valid).toBe(true);
  });

  it('只投影公开字段，内部备注、比分和相邻场 BP 不外泄，按活动模板校验', () => {
    const { state, library, book } = setup();
    const original = structuredClone(state.live);
    const first = { ...game('one', '18:00'), note: '私密备注', score: '2:1', status: 'live' as const };
    const event = setMatch(withBp(first), game('two', '19:00'));
    const start = chooseCurrent(updateEvent(book, event), 'one');
    const draft = projectDraft(start, { ...state.draft, template: 'bp' }, library);
    expect(validateDraft(draft).valid).toBe(true);
    expect(draft.match.teamA.logo).toBe('/assets/a.png');
    expect(draft.match.status).toBe('live');
    expect(draft.holding.matches[0]).toMatchObject({ scoreA: 0, scoreB: 0, status: 'upcoming' });
    expect(draft.holding.countdownDurationSeconds).toBe(state.draft.holding.countdownDurationSeconds);
    expect(JSON.stringify(draft)).not.toContain('私密备注');
    expect(JSON.stringify(draft)).not.toContain('2:1');
    expect(draft.todayMatches[0]).not.toHaveProperty('bp');
    const changed = projectDraft(chooseCurrent(start, 'two'), draft, library);
    expect(changed.bp.maps).toHaveLength(7);
    expect(changed.bp.maps.every(map => !map.name)).toBe(true);
    expect(validateDraft(changed).valid).toBe(false);
    for (const template of ['today', 'holding', 'matchup'] as const) expect(validateDraft({ ...changed, template }).valid).toBe(true);
    expect(contentFingerprint(projectDraft(start, changed, library))).toBe(contentFingerprint(draft));
    expect(state.live).toEqual(original);
  });
});

describe('赛程预检、差异和原子合并', () => {
  it('导入赛程只在提供同赛事草稿撤销时显示弹窗内的撤销入口', () => {
    const { event, library } = setup();
    const unexpected = () => { throw Error('渲染不能触发草稿操作'); };
    const render = (undoDraft?: () => void) => renderToStaticMarkup(createElement(ScheduleImport, {
      event, library, date: day, apply: unexpected, cancel: unexpected, undoDraft,
    }));
    expect(render()).not.toContain('撤销草稿');
    expect(render(unexpected)).toMatch(/<button[^>]*>撤销草稿<\/button>/);
  });

  it('未选默认日期时，照着导入赛程输入框的示例也能预览两场', () => {
    const { event, library } = setup();
    const html = renderToStaticMarkup(createElement(ScheduleImport, {
      event, library, date: '', apply() { throw new Error('意外合并'); }, cancel() { throw new Error('意外取消'); },
    }));
    const text = html.match(/<textarea[^>]*placeholder="([^"]+)"/)?.[1];
    expect(text).toBeTruthy();
    const plan = previewSchedule(text!, '', event, library, {}, 'example');
    expect(plan.errors).toEqual([]);
    expect(plan.next?.matches.map(match => match.time)).toEqual(['18:30', '20:00']);
  });

  it('识别中文 QQ 多日通知、全角、别名、空格队名、临时队和待定', () => {
    const { event, library } = setup();
    const text = '@全体成员\n12月12日（周六） 小组赛\n1. 19：30 甲队 VS 乙队 BO3\n20点半 临时战队 对阵 待定 BO1\n12月13日 半决赛\n19:00 A A vs Bravo BO5';
    const plan = previewSchedule(text, day, event, library, { 3: 'new', 6: 'new' }, 'new');
    expect(plan.errors).toEqual([]);
    const result = plan.next!;
    expect(result.matches).toHaveLength(3);
    expect(result.matches[0]).toMatchObject({ date: day, stage: '小组赛', time: '19:30', teamA: { libraryId: 'a' } });
    expect(result.matches[1]).toMatchObject({ time: '20:30', bestOf: 'BO1', teamB: { name: '' } });
    expect(result.matches[1].teamA.libraryId).toBeUndefined();
    expect(result.matches[2]).toMatchObject({ date: '2026-12-13', bestOf: 'BO5', stage: '半决赛' });
    expect(result.teamIds).toEqual(['a', 'b']);
    expect(result.currentId).toBe('');
    expect(library.teams).toHaveLength(2);
  });

  it.each([
    ['日期\t时间\t战队A\t战队B\t阶段\t赛制', '2026/12/12\t8:30\t甲队\t乙队\t半决赛\tBO5'],
    ['\uFEFF左队,右队,时间,日期,阶段,BO,备注', 'Alpha,Bravo,08:30,12月12日,半决赛,5,"第一行,含""引号""\n第二行"'],
    ['', '2026-12-12,08:30,甲队,乙队,BO5,半决赛'],
    ['', '{"matches":[{"date":"2026-12-12","time":"08:30","teamA":{"name":"甲队"},"teamB":"乙队","bestOf":"BO5","stage":"半决赛"}]}'],
  ])('读取表格和 JSON %s %s', (header, content) => {
    const { event, library } = setup();
    const rows = parseSchedule([header, content].filter(Boolean).join('\r\n'), day, event, library);
    expect(rows).toHaveLength(1);
    expect(rows[0].match).toMatchObject({ date: day, time: '08:30', teamB: { libraryId: 'b' }, bestOf: 'BO5', stage: '半决赛' });
    if (header.includes('备注')) expect(rows[0].match.note).toBe('第一行,含"引号"\n第二行');
  });

  const csvStart = '时间,左队,右队,备注\n18:00,甲队,乙队,新备注\n';
  const jsonFirst = { time: '18:00', teamA: '甲队', teamB: '乙队', note: '新备注' };
  it.each([
    ['CSV 引号未闭合', csvStart + '19:00,丙队,丁队,"待核', '第 3 行引号未闭合'],
    ['CSV 闭引号后有文字', csvStart + '19:00,丙队,丁队,"待核"附注', '第 3 行引号后多出内容'],
    ['CSV 同义列重复', '时间,左队,teamA,右队\n18:00,甲队,甲队,乙队', '表头有重复列'],
    ['CSV 多出一列', csvStart + '19:00,丙队,丁队,待核,附注', '第 3 行列数过多'],
    ['JSON 未闭合', '{"matches":[', 'JSON 格式错误'],
    ['JSON 场次不是数组', '{"matches":{}}', 'matches 应为数组'],
    ['JSON 第二场时间无效', JSON.stringify([jsonFirst, { time: '25:00', teamA: '丙队', teamB: '丁队' }]), '第 2 行 时间超出'],
    ['JSON 队伍对象缺名称', '{"teamA":{},"teamB":"乙队"}', '字段格式错误 teamA'],
    ['JSON 同义字段重复', JSON.stringify({ ...jsonFirst, 左队: '丙队' }), '表头重复'],
    ['JSON 阶段超长', JSON.stringify({ ...jsonFirst, stage: '赛'.repeat(25) }), '阶段不能超过 24 字'],
  ])('%s 时拒绝整批，保留已有场次和备注', (_, input, reason) => {
    const { event, library } = setup();
    const existing = setMatch(event, { ...game('one', '18:00'), note: '原备注' });
    const before = structuredClone(existing);
    const plan = previewSchedule(input, day, existing, library, {}, 'batch');
    expect(plan.errors).toEqual([expect.stringContaining(reason)]);
    expect(plan.next).toBeUndefined();
    expect(plan.untouched).toBe(1);
    expect(existing).toEqual(before);
  });

  it('JSON 阶段恰好 24 字时可以合并', () => {
    const { event, library } = setup();
    const stage = '赛'.repeat(24);
    const plan = previewSchedule(JSON.stringify({ ...jsonFirst, stage }), day, event, library, {}, 'batch');
    expect(plan.errors).toEqual([]);
    expect(plan.next?.matches[0].stage).toBe(stage);
  });

  it('延赛支持按原场合并、另建、跳过，保留独立 BP、内部字段、未匹配场和扩展', () => {
    const { library } = setup();
    const first = { ...game('one', '18:00'), note: '保留', extension: { value: 1 } };
    const extra = { ...game('two', '19:00'), teamA: { name: '外卡', id: 'c' } };
    const event = { ...setMatch(withBp(first), extra), currentId: first.id, brand: '本地' };
    const original = structuredClone(event);
    const input = '日期,时间,左队,右队,比分\n12/13,21:00,乙队,甲队,1:2';
    const plan = (value: string) => previewSchedule(input, day, event, library, value ? { 2: value } : {}, 'test');
    expect(plan('').next).toBeUndefined();
    expect(plan('').rows[0].reason).toContain('延赛');
    expect(plan('skip').next).toEqual(event);
    expect(plan('new').next?.matches).toHaveLength(3);
    const merged = plan('match:one').next!;
    expect(merged.matches[0]).toMatchObject({ ...event.matches[0], date: '2026-12-13', time: '21:00', score: '2:1', note: '保留', extension: { value: 1 } });
    expect(merged.matches[1]).toBe(extra);
    expect(merged.brand).toBe('本地');
    expect(merged.currentId).toBe('one');
    expect(event).toEqual(original);
  });

  it('重复对阵须逐项确认，禁止多行写同一场或悬空选择', () => {
    const { library, event } = setup();
    const repeated = { ...event, matches: [game('one', '18:00'), game('two', '20:00')] };
    const text = '18:00 Alpha vs Bravo\n21:00 Bravo vs Alpha';
    const plan = (choices: Record<number, string>) => previewSchedule(text, day, repeated, library, choices, 'batch');
    expect(plan({}).rows.every(r => r.action === '待确认')).toBe(true);
    expect(plan({ 1: 'match:one', 2: 'match:one' }).next).toBeUndefined();
    expect(plan({ 1: 'match:old', 2: 'new' }).next).toBeUndefined();
    expect(plan({ 1: 'match:two', 2: 'match:one' }).next?.matches[0].time).toBe('21:00');
    expect(previewSchedule(text, day, event, library, {}, 'x').next).toBeUndefined();
  });

  it('无表头队名 A、B 不误判成表头，队名内含 VS 不误拆分', () => {
    const { event, library } = setup();
    const table = previewSchedule('18:00,A,B,BO1\n21:00,C,D,BO3', day, event, library, {}, 's');
    expect(table.next?.matches.map(m => m.teamA.name)).toEqual(['A', 'C']);
    const notice = '【12月12日赛程安排】\n第一场：北京时间 18：30 MAVS vs X 三局两胜';
    expect(parseSchedule(notice, day, event, library)[0].match).toMatchObject({
      time: '18:30', teamA: { name: 'MAVS' }, teamB: { name: 'X' }, bestOf: 'BO3',
    });
  });

  it.each(['25:00 甲队 vs 乙队', '2026-02-30 13:00 A vs B', '19:00 Alpha vs 甲队', '19:00 A vs B BO7',
    '19:00 A vs B 20:00', '19:00 A vs B BO3 BO5', '无法辨认'])(
    '坏行使整个批次失败 %s', bad => {
      const { event, library } = setup();
      const plan = previewSchedule('19:00 甲队 vs 乙队\n' + bad, day, event, library, {}, 'x');
      expect(plan.errors.length).toBeGreaterThan(0);
      expect(plan.next).toBeUndefined();
      expect(event.matches).toHaveLength(0);
    });
});

describe('真实 BP 解析器和联动', () => {
  it.each(['BO1', 'BO3', 'BO5'] as const)('按七图、别名和反向先手正确生成 %s', mode => {
    const { event, library, book, state } = setup();
    const match = { ...game('g', '20:00'), bestOf: mode };
    const result = previewBp(example(mode, true), setMatch(event, match), library, { targetId: '', allowModeChange: false });
    expect(result.error).toBeUndefined();
    expect(result.reversed).toBe(true);
    const draft = projectDraft(chooseCurrent(updateEvent(book, result.next!), 'g'), { ...state.draft, template: 'bp' }, library);
    expect(validateDraft(draft).valid).toBe(true);
    expect(draft.match.teamA.name).toBe('Bravo');
    expect(draft.todayMatches[0].teamA.name).toBe('Alpha');
    expect(draft.match[deriveBpCards(draft.bp)[0].actor!].libraryId).toBe('b');
    expect(draft.bp.maps[0].libraryId).toBe('province');
  });

  it('旧式省略 Left 和选边图名，指定场次，赛制冲突可明确确认并保留独立音轨', () => {
    const { library } = setup();
    const event = withBp(game('one', '19:00'));
    event.matches[0].bp!.audio.tracks.push({ id: 'a', name: 'a', url: '/assets/x' });
    const text = createBpImportExample('BO1', library.maps).replace('Prison left\n', '').replace('pick Prison side', 'pick side');
    const plan = (targetId: string, allowModeChange: boolean) => previewBp(text, event, library, { targetId, allowModeChange });
    expect(plan('', false).next).toBeUndefined();
    expect(plan('one', false).conflict).toContain('BO3 → BO1');
    expect(plan('one', false).next).toBeUndefined();
    expect(plan('one', true).next!.matches[0]).toMatchObject({ bestOf: 'BO1', bp: { mode: 'BO1', audio: event.matches[0].bp!.audio } });
    expect(event.matches[0].bestOf).toBe('BO3');
  });

  it('多场时快速匹配不猜测，错队、重复图、错误选边、不完整流程均不覆盖', () => {
    const { library } = setup();
    const event = setMatch(withBp(game('one', '19:00')), game('two', '20:00'));
    const original = structuredClone(event);
    const text = example('BO3', false);
    expect(previewBp(text, event, library, { targetId: '', allowModeChange: false }).next).toBeUndefined();
    for (const invalid of [text.replaceAll('甲队', '第三队'), text.replace('图0', '图1'), text.replace('Hanami side', 'Dune side'), text.slice(0, -3)]) {
      const result = previewBp(invalid, event, library, { targetId: 'two', allowModeChange: true });
      expect(result.error).toBeTruthy();
      expect(result.next).toBeUndefined();
    }
    expect(event).toEqual(original);
  });

  it('真实渲染既有场次与 BP，编辑不触发切换或通知', () => {
    const { book, library } = setup();
    const event = setMatch(withBp(game('g', '17:30')), game('next', '20:00'));
    const start = chooseCurrent(updateEvent(book, event), 'g');
    const html = renderToStaticMarkup(createElement(SeasonPanel, {
      book: start, library, onChange() { throw new Error('误触发更新'); }, notify() { throw new Error('误触发通知'); },
    }));
    expect(html).toMatch(/aria-label="编辑场次".*>编辑<.*aria-label="删除场次".*>增加场次<.*>导入赛程<.*>导入BP</);
    expect(html).not.toMatch(/赛程筛选|搜索赛程|type="search"|快导 BP|>\+ 临时场</);
    expect(html.match(/>增加场次</g)).toHaveLength(1);
    expect(html).toContain('aria-label="七图顺序"');
    expect(html.match(/<li data-kind=/g)).toHaveLength(7);
    expect(html.match(/role="tab"/g)).toHaveLength(2);
    expect(html).toContain('aria-label="本场 17:30 Alpha vs Bravo"');
    expect(html).toContain('aria-label="20:00 Alpha vs Bravo"');
    expect(html).toContain('aria-selected="true"');
    expect(html).toContain(' Ban</span>');
    expect(html).toContain(' Pick</span>');
    expect(html).toContain('决胜图</span>');
    expect(html).toContain('内部备注');
    expect(html).not.toContain('<details');
    expect(html).not.toContain('内部比分');
  });

  it('双重别名及图池外地图不允许自动绑定，七图集可来自更大的地图库', () => {
    const { event, library } = setup();
    const selection = { targetId: '', allowModeChange: false, newMatch: { id: 'new', date: day } };
    library.maps.push({ id: 'other', name: '新图', aliases: ['八'], image: '' });
    const text = example('BO3', false);
    expect(previewBp(text, event, library, selection).next?.matches[0].temporary).toBe(true);
    expect(previewBp(text.replace('图0', '新图'), event, library, selection).next).toBeUndefined();
    library.maps[1].aliases.push('图0');
    expect(previewBp(text, event, library, selection).error).toContain('别名');
    library.teams[1].aliases.push('甲队');
    expect(previewSchedule('19:00 甲队 vs 乙队', day, event, library, {}, 'x').errors[0]).toContain('别名');
  });

  it('归档前四场延期仅第五场预告，五场都可选且没有翻页入口', () => {
    const now = new Date();
    const today = new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
    const { book, library } = setup();
    const base = activeEvent(book);
    const matches = Array.from({ length: 5 }, (_, index) => ({
      ...game('d' + (index + 1), `1${index + 1}:00`, today),
      teamA: { id: 'ta' + index, name: 'TeamA' + (index + 1) },
      teamB: { id: 'tb' + index, name: 'TeamB' + (index + 1) },
      disposition: index < 4 ? ('deferred' as const) : undefined,
    }));
    const event: SeasonEvent = { ...base, currentId: '', schedule: undefined, matches };
    const schedule = schedulePage(event);
    expect(schedule.date).toBe(today);
    expect(schedule.page).toBe(0);
    expect(schedule.matches.map((item) => item.id)).toEqual(['d5']);

    const orderedMatches = ordered(event.matches);
    const targetPage = scheduleDisplayPage(orderedMatches, schedule);
    expect(targetPage).toBe(1);
    expect(orderedMatches.slice(targetPage! * 4, targetPage! * 4 + 4).map((item) => item.id)).toEqual(['d5']);

    // renderToString 会标出分开的文本节点，确保页码在辅助功能树里是一段完整文本。
    const html = renderToString(createElement(SeasonPanel, {
      book: updateEvent(book, event),
      library,
      onChange: async () => true,
      notify() {},
    }));
    expect(html).toContain('TeamA1');
    expect(html).toContain('TeamA5');
    expect(html).not.toMatch(/跳到预告页|下一页|备下一场/);

    const pinnedFromDeferredPage = pinScheduleTarget(event, today, 0, orderedMatches, {
      online: true,
      blocked: false,
    });
    expect(pinnedFromDeferredPage.schedule).toEqual({ date: today, page: 0 });
    expect(pinnedFromDeferredPage.message).toBe(
      '当前页场次均已延期或取消，「今日赛程」预告将显示该日第 1 页正常场次，正在自动保存',
    );
  });

  it('全取消时隐藏无效跳页且不承诺不存在的日期，有其他正常日期时指明实际回落日期', () => {
    const now = new Date();
    const today = new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
    const { book, library } = setup();
    const base = activeEvent(book);
    const allCancelled: SeasonEvent = {
      ...base,
      currentId: '',
      schedule: undefined,
      matches: [{ ...game('c1', '19:00', today), disposition: 'cancelled' }],
    };
    const emptySchedule = schedulePage(allCancelled);
    expect(emptySchedule.matches).toEqual([]);
    expect(scheduleDisplayPage(ordered(allCancelled.matches), emptySchedule)).toBeUndefined();

    const html = renderToStaticMarkup(createElement(SeasonPanel, {
      book: updateEvent(book, allCancelled),
      library,
      onChange: async () => true,
      notify() {},
    }));
    expect(html).not.toContain('跳到预告页');
    expect(html).not.toContain('设为预告页');

    const pinAllCancelled = pinScheduleTarget(allCancelled, today, 0, ordered(allCancelled.matches), {
      online: true,
      blocked: false,
    });
    expect(pinAllCancelled.message).toBe('当前赛事全部场次均已延期或取消，「今日赛程」预告暂无可播场次，正在自动保存');
    expect(pinAllCancelled.message).not.toContain('其他有正常场次的日期');

    const pinBlocked = pinScheduleTarget(allCancelled, today, 0, ordered(allCancelled.matches), {
      online: true,
      blocked: true,
      conflict: false,
    });
    expect(pinBlocked.message).not.toContain('正在自动保存');
    expect(pinBlocked.message).toContain('重试保存');

    const otherDate = new Date(Date.parse(today) + 86400000).toISOString().slice(0, 10);
    const withFallbackDate: SeasonEvent = {
      ...allCancelled,
      matches: [
        { ...game('c1', '19:00', today), disposition: 'cancelled' },
        game('ok2', '20:00', otherDate),
      ],
    };
    const pinWithFallback = pinScheduleTarget(
      withFallbackDate,
      today,
      0,
      ordered(withFallbackDate.matches).filter((item) => item.date === today),
      { online: true, blocked: false },
    );
    expect(pinWithFallback.message).toBe(
      '该日场次均已延期或取消，「今日赛程」预告仍将显示 ' + otherDate + ' 的正常场次，正在自动保存',
    );
  });

  it('六场仅第一场延期时第二页设为预告页定位第六场，并兼顾跨页与跨日预告换算', () => {
    const { book } = setup();
    const base = activeEvent(book);

    // 1. 六场仅首场延期：第 1 页 [m1(延), m2, m3, m4]，第 2 页 [m5, m6]
    const sixMatches = Array.from({ length: 6 }, (_, index) => ({
      ...game('m' + (index + 1), `1${index + 1}:00`, day),
      disposition: index === 0 ? ('deferred' as const) : undefined,
    }));
    const sixEvent: SeasonEvent = { ...base, currentId: '', schedule: undefined, matches: sixMatches };
    const sixOrdered = ordered(sixEvent.matches);

    const pinPage2 = pinScheduleTarget(sixEvent, day, 1, sixOrdered, { online: true, blocked: false });
    expect(pinPage2.schedule).toEqual({ date: day, page: 1 });
    const projectedPage2 = schedulePage({ ...sixEvent, schedule: pinPage2.schedule });
    expect(projectedPage2.matches.map((item) => item.id)).toEqual(['m6']);
    expect(scheduleDisplayPage(sixOrdered, projectedPage2)).toBe(1);
    expect(pinPage2.message).toBe('已应用为「今日赛程」预告第 2 页（共 2 页，自动跳过延期/取消场次），正在自动保存');

    const pinPage1 = pinScheduleTarget(sixEvent, day, 0, sixOrdered, { online: true, blocked: false });
    expect(pinPage1.schedule).toEqual({ date: day, page: 0 });
    expect(schedulePage({ ...sixEvent, schedule: pinPage1.schedule }).matches.map((item) => item.id)).toEqual([
      'm2', 'm3', 'm4', 'm5',
    ]);
    expect(scheduleDisplayPage(sixOrdered, schedulePage({ ...sixEvent, schedule: pinPage1.schedule }))).toBe(0);

    // 2. 可预告跨页：中间四场延期 [m1..m4, m5..m8(延), m9]，第 2 页全延期时向后定位第 3 页的 m9
    const midDeferred = Array.from({ length: 9 }, (_, index) => ({
      ...game('x' + (index + 1), `${String(10 + index).padStart(2, '0')}:00`, day),
      disposition: index >= 4 && index < 8 ? ('deferred' as const) : undefined,
    }));
    const midEvent: SeasonEvent = { ...base, currentId: '', schedule: undefined, matches: midDeferred };
    const midOrdered = ordered(midEvent.matches);
    const pinMidDeferred = pinScheduleTarget(midEvent, day, 1, midOrdered, { online: true, blocked: false });
    expect(pinMidDeferred.schedule).toEqual({ date: day, page: 1 });
    const projectedMid = schedulePage({ ...midEvent, schedule: pinMidDeferred.schedule });
    expect(projectedMid.matches.map((item) => item.id)).toEqual(['x9']);
    expect(scheduleDisplayPage(midOrdered, projectedMid)).toBe(2);

    // 3. 单页可预告跨展示页：[m1, m2, m3(延), m4(延), m5, m6]，仅 1 个正常预告页
    const splitSingle = Array.from({ length: 6 }, (_, index) => ({
      ...game('s' + (index + 1), `1${index + 1}:00`, day),
      disposition: index === 2 || index === 3 ? ('deferred' as const) : undefined,
    }));
    const splitEvent: SeasonEvent = { ...base, currentId: '', schedule: undefined, matches: splitSingle };
    const splitOrdered = ordered(splitEvent.matches);
    const pinSplitPage2 = pinScheduleTarget(splitEvent, day, 1, splitOrdered, { online: true, blocked: false });
    expect(pinSplitPage2.schedule).toEqual({ date: day, page: 0 });
    expect(schedulePage({ ...splitEvent, schedule: pinSplitPage2.schedule }).matches.map((item) => item.id)).toEqual([
      's1', 's2', 's5', 's6',
    ]);

    // 4. 跨日回落到另一天前四场延期仅第五场正常
    const nextDay = '2026-12-13';
    const crossDayEvent: SeasonEvent = {
      ...base,
      currentId: '',
      schedule: undefined,
      matches: [
        { ...game('c1', '19:00', day), disposition: 'cancelled' },
        ...Array.from({ length: 5 }, (_, index) => ({
          ...game('n' + (index + 1), `1${index + 1}:00`, nextDay),
          disposition: index < 4 ? ('deferred' as const) : undefined,
        })),
      ],
    };
    const crossOrdered = ordered(crossDayEvent.matches);
    const crossPin = pinScheduleTarget(
      crossDayEvent,
      day,
      0,
      crossOrdered.filter((item) => item.date === day),
      { online: true, blocked: false },
    );
    const crossProjected = schedulePage({ ...crossDayEvent, schedule: crossPin.schedule });
    expect(crossProjected.date).toBe(nextDay);
    expect(crossProjected.matches.map((item) => item.id)).toEqual(['n5']);
    expect(scheduleDisplayPage(crossOrdered, crossProjected)).toBe(1);
    expect(crossPin.message).toContain(nextDay);
  });
});

it('同日限四场，跨日导入独立计数，满日不可改入或由 BP 新建，旧库可读可改', () => {
  const { event, library } = setup();
  const full = { ...event, matches: [1,2,3,4].map(i => game(String(i), (12 + i) + ':00')) };
  const other = game('other', '18:00', '2026-12-13');
  const twoDays = setMatch(full, other);
  expect(setMatch(full, game('5', '18:00'))).toBe(full);
  expect(setMatch(twoDays, { ...other, date: day })).toBe(twoDays);
  expect(previewBp(example('BO3', false), full, library, { targetId: '', newMatch: { id: 'extra', date: day }, allowModeChange: false }).next).toBeUndefined();
  const old = { ...full, matches: [...full.matches, game('old', '19:00')] };
  expect(setMatch(old, { ...old.matches[4], time: '20:00' }).matches[4].time).toBe('20:00');
  const source = '日期,时间,队伍A,队伍B\n' + Array.from({ length: 6 }, (_, i) =>
    (i === 5 ? other.date : day) + ',' + (12 + i) + ':00,X' + i + ',Y' + i).join('\n');
  const result = previewSchedule(source, day, event, library, {}, 'csv');
  expect(result.errors).toEqual([]);
  expect(result.rows.map(r => r.action)).toEqual(['新增', '新增', '新增', '新增', '跳过', '新增']);
  expect(result.next?.matches.map(m => m.teamA.name)).toEqual(['X0', 'X1', 'X2', 'X3', 'X5']);
  expect(previewSchedule(source, day, full, library, {}, 'csv').next?.matches).toEqual([...full.matches, result.next?.matches[4]]);
});

it('导入预检区分原有保留、当天已满和手动跳过，按合并结果核对', () => {
  const { event, library } = setup();
  const batch = Array.from({ length: 8 }, (_, i) => day + ' ' + (10 + i) + ':00 Red' + i + ' vs Blue' + i + ' BO3').join('\n');
  const empty = previewSchedule(batch, day, event, library, {}, 'add');
  expect(empty).toMatchObject({ untouched: 0, fullDaySkipped: 4 });
  const full = empty.next!;
  const other = { ...event, matches: [game('old', '18:00', '2026-12-13')] };
  const combined = previewSchedule(batch, day, other, library, { 2: 'skip' }, 'second');
  expect(combined).toMatchObject({ untouched: 1, fullDaySkipped: 3 });
  expect(combined.next?.matches.map(m => m.teamA.name)).toEqual(['Alpha', 'Red0', 'Red2', 'Red3', 'Red4']);
  const same = previewSchedule(batch, day, full, library, {}, 'again');
  expect(same).toMatchObject({ untouched: 4, fullDaySkipped: 4 });
  expect(same.next?.matches).toEqual(full.matches);
  const changed = previewSchedule('18:00,Alpha,Bravo,BO3,小组赛', '2026-12-13', other, library, {}, 'update');
  expect(changed).toMatchObject({ untouched: 0, fullDaySkipped: 0 });
  expect(changed.next?.matches[0].stage).toBe('小组赛');
});

it('超额历史日编辑器保留资料编辑而不承诺不可撤销的删除', () => {
  const { event, library } = setup();
  const matches = Array.from({ length: 5 }, (_, i) => game(String(i), (10 + i) + ':00'));
  const editor = (count: number) => renderToStaticMarkup(createElement(MatchEditor, {
    match: matches[0], event: { ...event, matches: matches.slice(0, count) }, library,
    bpEntry: null, openBp() {}, save() {}, remove() {},
  }));
  expect(editor(4)).toContain('删场次');
  expect(editor(5)).not.toContain('删场次');
  expect(editor(5)).toContain('内部备注');
});

it('左栏把输出回执与选中的预览分开，只有当前行显示编辑和删除', () => {
  const { book, event, library } = setup();
  const first = game('first', '13:00');
  const second = game('second', '14:00');
  const live = { eventId: event.id, visible: true, revision: 1, match: first };
  const schedule = updateEvent(book, { ...event, matches: [first, second] });
  const render = (id: string, showing: boolean) => renderToStaticMarkup(createElement(SeasonPanel, {
    book: chooseCurrent(schedule, id), library, onChange: async () => true, notify() {},
    desk: { editing: false, importing: false, edit() {}, stop() {}, import() {}, feedback: null,
      programId: programMatchId(event.id, live), showing },
  }));
  const ready = render(second.id, true);
  expect(ready).toMatch(/13:00<\/time>.*>在播<.*14:00<\/time>.*>预览<.*>编辑<.*>删除</);
  expect(ready.match(/class="day-tools"/g)).toHaveLength(1);
  expect(ready).toContain('2/4');
  expect(ready).not.toMatch(/aria-label="删除场次"[^>]*disabled/);
  expect(render(first.id, true)).toMatch(/aria-label="删除场次"[^>]*disabled/);
  const waiting = render(first.id, false);
  expect(waiting).not.toContain('>在播<');
  expect(waiting).toContain('>待确认<');
  expect(waiting).toMatch(/aria-label="删除场次"[^>]*disabled/);
  expect(programMatchId('other', live)).toBeUndefined();
  expect(programMatchId(event.id, { ...live, visible: false })).toBeUndefined();
});
