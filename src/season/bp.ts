import { parseBpImport, type ImportedBpTeams } from '../shared/bp-import.js';
import { deriveBpCards, type BpConfig, type LibraryMap, type LibraryState, type Team } from '../shared/state.js';
import { dayFull, fullDayMessage, byName, emptyMatch, eventMaps, keyOf, refreshTeam, sameTeam, setMatch, type SeasonEvent, type SeasonMatch } from './model.js';
import { validPool } from './projection.js';

export type BpPreview = {
  error?: string;
  candidates: SeasonMatch[];
  target?: SeasonMatch;
  bp?: BpConfig;
  reversed?: boolean;
  conflict?: string;
  next?: SeasonEvent;
  actors?: ImportedBpTeams;
};

export type BpSelection = {
  targetId: string;
  allowModeChange: boolean;
  newMatch?: { id: string; date: string };
};

function canonicalLine(raw: string, maps: LibraryMap[], library: LibraryState) {
  const line = raw.normalize('NFKC').trim().replace(/\s+/g, ' ').replace(/^(?:[-*•]\s+|\d+[.)、]\s+)/, '');
  const mapName = (s: string) => byName(s.replace(/[，。；;]+$/, ''), maps)?.name ?? s;
  const left = line.match(/^(.+?) left$/i) ?? line.match(/^left (.+?)$/i);
  if (left) return mapName(left[1]) + ' left';
  const action = line.match(/^(.+?) (ban|pick) (.+)$/i);
  if (!action) return line;
  const [, actor, verb, rest] = action;
  const team = /^team\s*\d+$/i.test(actor) ? actor : byName(actor, library.teams)?.name ?? actor;
  const parts = rest.match(/^(.+?)( side(?: .+)?)$/i);
  const tail = /^side\b/i.test(rest) ? rest : parts ? mapName(parts[1]) + parts[2] : mapName(rest);
  return [team, verb, tail].join(' ');
}

function orientations(match: SeasonMatch, actors: ImportedBpTeams) {
  const fits = (side: Team, actor: Team | undefined) => !actor || !side.name.trim() || sameTeam(side, actor);
  const direct = fits(match.teamA, actors.team1) && fits(match.teamB, actors.team2);
  const reverse = fits(match.teamB, actors.team1) && fits(match.teamA, actors.team2);
  return { direct, reverse };
}

function refresh(match: SeasonMatch, library: LibraryState) {
  return { ...match, teamA: refreshTeam(match.teamA, library), teamB: refreshTeam(match.teamB, library) };
}

export function previewBp(text: string, event: SeasonEvent, library: LibraryState, choice: BpSelection): BpPreview {
  if (!validPool(event, library)) return { error: '先在赛事设置中选齐七张不同地图', candidates: [] };
  const maps = eventMaps(event, library);
  if (new Set(maps.map(m => keyOf(m.name))).size !== 7) return { error: '七图池中有同名地图', candidates: [] };
  const lines: string[] = [];
  for (const [index, line] of text.split(/\r?\n/).entries()) {
    try {
      lines.push(canonicalLine(line, maps, library));
    } catch (error) {
      return { error: '第 ' + (index + 1) + ' 行 ' + (error instanceof Error ? error.message : '名称有歧义'), candidates: [] };
    }
  }
  const result = parseBpImport(lines.join('\n'), maps, library.teams);
  if (!result.ok) {
    return { candidates: [], error: result.errors.map(e => '第 ' + e.line + ' 行 ' + e.reason).join('，') };
  }
  const { teams: actors, config } = result;
  const matches = event.matches.map(m => refresh(m, library));
  const named = !!(actors.team1 && actors.team2);
  const candidates = matches.filter(m => {
    if (named && (!m.teamA.name || !m.teamB.name)) return false;
    const { direct, reverse } = orientations(m, actors);
    return direct || reverse;
  });
  const bp = { ...config, audio: { tracks: [] } };
  const preview = { actors, candidates, bp };
  let target = choice.targetId ? matches.find(m => m.id === choice.targetId)
    : named && candidates.length === 1 ? candidates[0] : undefined;
  if (choice.newMatch) {
    if (dayFull(event.matches, choice.newMatch.date)) return { ...preview, error: fullDayMessage };
    if (!named || matches.some(m => m.id === choice.newMatch?.id)) return { ...preview, error: '临时场需要两个真实队名和独立编号' };
    target = { ...emptyMatch(choice.newMatch.id, choice.newMatch.date, config.mode, event.defaultStage), temporary: true };
  }
  if (!target) {
    const error = choice.targetId ? '所选场次已不存在' : !named ? '含 Team1 / Team2 占位符，请指定场次'
      : candidates.length ? '有多场相同对阵，请指定场次' : '赛程中没有这组对阵，可新建临时场';
    return { ...preview, error };
  }
  const { direct, reverse } = orientations(target, actors);
  if (!direct && !reverse) return { ...preview, target, error: 'BP 操作队伍与所选对阵不符' };
  const reversed = !direct && reverse;
  const teamA = target.teamA.name.trim() ? target.teamA : (reversed ? actors.team2 : actors.team1) ?? target.teamA;
  const teamB = target.teamB.name.trim() ? target.teamB : (reversed ? actors.team1 : actors.team2) ?? target.teamB;
  if (!teamA.name || !teamB.name || sameTeam(teamA, teamB)) return { ...preview, target, error: '请先补齐不同的两支战队' };
  const conflict = target.bestOf !== config.mode ? '赛制冲突 ' + target.bestOf + ' → ' + config.mode : '';
  const after: SeasonMatch = {
    ...target, teamA, teamB, bestOf: config.mode, bpFirst: reversed ? 'teamB' : 'teamA',
    bp: { ...target.bp, ...config, audio: target.bp?.audio ?? bp.audio },
  };
  const ready = { ...preview, target: { ...target, teamA, teamB }, reversed, conflict };
  if (conflict && !choice.allowModeChange) return ready;
  return { ...ready, next: setMatch(event, after) };
}

export function cardLabels(match: SeasonMatch, bp: BpConfig, reversed: boolean) {
  const pair = reversed ? { teamA: match.teamB, teamB: match.teamA } : match;
  return deriveBpCards(bp).map(({ map, actor, kind, sideChooser, side }) => {
    const verb = kind === 'ban' ? 'Ban' : 'Pick';
    const action = actor ? pair[actor].name + ' ' + verb : '决胜图';
    const choice = sideChooser ? ' · ' + pair[sideChooser].name + ' 选 ' + side : '';
    return action + ' ' + map.name + choice;
  });
}
