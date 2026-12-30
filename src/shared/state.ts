import { validateDraftForTemplate } from './draft-validation.mjs';

export const AVAILABLE_TEMPLATES = ['holding', 'bp', 'matchup', 'today'] as const;
export type TemplateName = (typeof AVAILABLE_TEMPLATES)[number];

export function normalizeTemplateName(value: unknown): TemplateName {
  return AVAILABLE_TEMPLATES.includes(value as TemplateName) ? value as TemplateName : 'matchup';
}

export type BpMode = 'BO5' | 'BO3' | 'BO1';
export type BpSide = 'T' | 'CT';
export type BpTeamRef = 'teamA' | 'teamB';

export type BpMapSlot = {
  id: string;
  libraryId?: string;
  name: string;
  image?: string;
};

export type BpAudioTrack = {
  id: string;
  url: string;
  name: string;
};

export type BpAudio = {
  tracks: BpAudioTrack[];
};

export const MAX_BP_AUDIO_TRACKS = 100;

export function normalizeBpAudio(audio: unknown): BpAudio {
  const source = (audio && typeof audio === 'object' ? audio : {}) as { tracks?: unknown; url?: unknown; name?: unknown };
  const legacyTrack = typeof source.url === 'string' && source.url.trim()
    ? [{ url: source.url, name: source.name }]
    : [];
  const rawTracks = Array.isArray(source.tracks) ? source.tracks : legacyTrack;
  const usedIds = new Set<string>();
  const tracks = rawTracks
    .slice(0, MAX_BP_AUDIO_TRACKS)
    .map((item, index) => {
      if (!item || typeof item !== 'object') return null;
      const track = item as { id?: unknown; url?: unknown; name?: unknown };
      const url = String(track.url || '').trim();
      if (!url.startsWith('/assets/')) return null;
      let id = String(track.id || '').trim();
      if (!id || usedIds.has(id)) id = `bp-audio-${index}-${url}`;
      usedIds.add(id);
      const name = String(track.name || url.split('/').at(-1) || '未命名 BP 音频').trim() || '未命名 BP 音频';
      return { id, url, name };
    })
    .filter((track): track is BpAudioTrack => track !== null);
  return { tracks };
}

export function selectRandomBpAudioTrack(tracks: BpAudioTrack[], random: () => number = Math.random): BpAudioTrack | undefined {
  if (!tracks.length) return undefined;
  const value = random();
  const index = Number.isFinite(value) ? Math.min(tracks.length - 1, Math.max(0, Math.floor(value * tracks.length))) : 0;
  return tracks[index];
}

export type BpConfig = {
  mode: BpMode;
  maps: BpMapSlot[];
  audio: BpAudio;
  sideChoices: {
    map3: BpSide;
    map4: BpSide;
    map5: BpSide;
    map6: BpSide;
    map7: BpSide;
  };
};

export type BpCardRule = {
  map: BpMapSlot;
  kind: 'ban' | 'pick' | 'left';
  actor?: BpTeamRef;
  sideChooser?: BpTeamRef;
  side?: BpSide;
};

export type BpPlayback = {
  phase: 'hidden' | 'intro' | 'cards' | 'complete' | 'matchup';
  revealedCount: number;
  playing: boolean;
  runId: number;
  audioTrackId?: string;
  audioSuppressed?: boolean;
  animateIndex?: number;
  cardDelays: number[];
  startedAt: number;
};

export type Team = {
  id: string;
  libraryId?: string;
  name: string;
  shortName?: string;
  logo?: string;
};

export type LibraryTeam = {
  displayName?:string;
  alternate?:string;
  shortName?:string;
  id: string;
  name: string;
  logo: string;
};

export type LibraryMap = {
  id: string;
  name: string;
  image: string;
};

export type LibraryState = {
  teams: LibraryTeam[];
  maps: LibraryMap[];
};

export type Match = {
  id: string;
  time: string;
  date: string;
  bestOf: string;
  status: 'upcoming' | 'live' | 'finished';
  teamA: Team;
  teamB: Team;
};

export type HoldingMatchStatus = 'upcoming' | 'live' | 'finished';

export type HoldingMatch = {
  id: string;
  enabled: boolean;
  timeLabel: string;
  bestOf?: string;
  showScore?: boolean;
  status: HoldingMatchStatus;
  scoreA: number;
  scoreB: number;
  teamA: Team;
  teamB: Team;
};

export type HoldingSponsor = {
  id: string;
  logo: string;
};

export type HoldingVideo = {
  id: string;
  name: string;
  url: string;
  mimeType: 'video/mp4' | 'video/webm';
  sizeBytes: number;
  visible?: boolean;
  muted?: boolean;
};

export type HoldingConfig = {
  dayTotal?: number;
  dayFinished?: number;
  matchCount: 1 | 2 | 3 | 4;
  matches: HoldingMatch[];
  stageLabel: string;
  countdownLabel: string;
  countdownDurationSeconds: number;
  headline: string;
  announcements: string[];
  sponsorTitle: string;
  sponsors: HoldingSponsor[];
  videos: HoldingVideo[];
  videoAudioEnabled: boolean;
};

export const FIRST_MATCH_COUNTDOWN = '距首场开始';

export function holdingFocus(holding: HoldingConfig, print?: boolean) {
  if (!print) return holding.matches[0];
  const games = holding.matches.slice(0, holding.matchCount).filter(m => m.enabled);
  return games.find(m => m.status === 'live') ?? games.find(m => m.status !== 'finished');
}

export type HoldingCountdownStatus = 'idle' | 'running' | 'paused' | 'complete';

export type HoldingCountdown = {
  status: HoldingCountdownStatus;
  configuredSeconds: number;
  remainingSeconds: number;
  endsAt: number;
  revision: number;
};

export type AudioCueKind = 'pause' | 'victory';

export type AudioCueTrack = {
  id: string;
  name: string;
  url: string;
  mimeType: 'audio/mpeg' | 'audio/wav' | 'audio/ogg';
  sizeBytes: number;
};

export type AudioCuePlayback = {
  status: 'idle' | 'playing' | 'stopping';
  cue?: AudioCueKind;
  trackId?: string;
  requestId: number;
};

export type AudioCueState = {
  pause: AudioCueTrack[];
  victory: AudioCueTrack[];
  playback: AudioCuePlayback;
};

export type GraphicDraft = {
  template: TemplateName;
  season: string;
  dayLabel: string;
  dateLabel: string;
  weekday: string;
  liveLabel: string;
  todayMatchCount: 1 | 2 | 3 | 4;
  todayMatches: Match[];
  match: Match;
  bp: BpConfig;
  holding: HoldingConfig;
};

export type GraphicState = {
  onboarding: { skipped: boolean; completed: boolean; pictureConfirmedAt: string | null; audioConfirmedAt: string | null };
  library: LibraryState;
  draft: GraphicDraft;
  live: GraphicDraft & { revision: number; visible: boolean; bpPlayback: BpPlayback };
  previousLive?: GraphicDraft & { revision: number; visible: boolean; bpPlayback: BpPlayback };
  holdingCountdown: HoldingCountdown;
  audioCues: AudioCueState;
};

export function createBpModePatch(draft: Pick<GraphicDraft, 'bp' | 'match'>, mode: BpMode): Pick<GraphicDraft, 'bp' | 'match'> {
  return {
    bp: { ...draft.bp, mode },
    match: { ...draft.match, bestOf: mode },
  };
}

export function setTodayMatchAsCurrent(draft: GraphicDraft, index: number): GraphicDraft {
  const selected = draft.todayMatches[index];
  if (!selected) return draft;
  const mode: BpMode = selected.bestOf === 'BO1' || selected.bestOf === 'BO5' ? selected.bestOf : 'BO3';
  return {
    ...draft,
    match: {
      ...draft.match,
      time: selected.time,
      date: selected.date,
      bestOf: mode,
      status: selected.status,
      teamA: structuredClone(selected.teamA),
      teamB: structuredClone(selected.teamB),
    },
    bp: { ...draft.bp, mode },
  };
}

export function applyTodayMatchToHolding(holding: HoldingConfig, holdingIndex: number, selected?: Match): HoldingConfig {
  if (!selected || holdingIndex < 0 || holdingIndex >= holding.matches.length) return holding;
  return {
    ...holding,
    matches: holding.matches.map((item, index) => index === holdingIndex ? {
      ...item,
      status: selected.status,
      teamA: structuredClone(selected.teamA),
      teamB: structuredClone(selected.teamB),
    } : item),
  };
}

export const BP_INTRO_STAGE_MS = 5500;
export const BP_FIRST_CARD_DELAY_MS = 700;
export const BP_CARD_DELAY_MIN_MS = 5800;
export const BP_CARD_DELAY_MAX_MS = 7000;
export const BP_FINALE_HOLD_MS = 3000;

function team(id: string, name: string): Team {
  return { id, name, shortName: name };
}

function match(id: string, time: string, a: string, b: string): Match {
  return {
    id,
    time,
    date: '',
    bestOf: 'BO3',
    status: 'upcoming',
    teamA: team(`${id}-a`, a),
    teamB: team(`${id}-b`, b),
  };
}

export function createDefaultBpConfig(): BpConfig {
  const maps = [
    ['province', 'Province'], ['rust', 'Rust'], ['hanami', 'Hanami'], ['sandstone', 'Sandstone'],
    ['breeze', 'Breeze'], ['dune', 'Dune'], ['prison', 'Prison'],
  ];
  return {
    mode: 'BO3',
    maps: maps.map(([id, name]) => ({
      id,
      libraryId: id,
      name,
      image: '',
    })),
    sideChoices: { map3: 'CT', map4: 'T', map5: 'CT', map6: 'T', map7: 'CT' },
    audio: { tracks: [] },
  };
}

export function replaceOrSwapBpMap(maps: BpMapSlot[], index: number, nextMap: BpMapSlot): BpMapSlot[] {
  if (index < 0 || index >= maps.length) return maps;
  const nextMapId = nextMap.libraryId || nextMap.id;
  const swapIndex = maps.findIndex((map, mapIndex) => mapIndex !== index && (map.libraryId || map.id) === nextMapId);
  const nextMaps = [...maps];
  if (swapIndex >= 0) nextMaps[swapIndex] = maps[index];
  nextMaps[index] = nextMap;
  return nextMaps;
}

export function createDefaultBpPlayback(): BpPlayback {
  return { phase: 'hidden', revealedCount: 0, playing: false, runId: 0, cardDelays: [], startedAt: 0 };
}

export function createDefaultHoldingConfig(): HoldingConfig {
  const times = ['', '', '', ''];
  return {
    matchCount: 1,
    stageLabel: 'SWISS STAGE',
    matches: times.map((timeLabel, index) => ({
      id: `holding-match-${index + 1}`,
      enabled: true,
      timeLabel,
      status: 'upcoming',
      scoreA: 0,
      scoreB: 0,
      teamA: team(`holding-${index + 1}-a`, ''),
      teamB: team(`holding-${index + 1}-b`, ''),
    })),
    countdownLabel: '距离比赛继续',
    countdownDurationSeconds: 600,
    headline: '中场休息',
    announcements: ['比赛将在倒计时结束后继续', '感谢观看 CSPL S15'],
    sponsorTitle: 'SPONSORS BY',
    sponsors: Array.from({ length: 3 }, (_, index) => ({ id: `sponsor-${index + 1}`, logo: '' })),
    videos: [],
    videoAudioEnabled: true,
  };
}

export function isHoldingVideoVisible(video: HoldingVideo): boolean {
  return video.visible !== false;
}

export function getVisibleHoldingVideos(videos: HoldingVideo[]): HoldingVideo[] {
  return videos.filter(isHoldingVideoVisible);
}

export function toggleHoldingVideoVisibility(videos: HoldingVideo[], id: string): HoldingVideo[] {
  return videos.map((video) => {
    if (video.id !== id) return video;
    const visible = !isHoldingVideoVisible(video);
    return { ...video, visible, muted: !visible };
  });
}

export function createDefaultHoldingCountdown(): HoldingCountdown {
  return { status: 'idle', configuredSeconds: 600, remainingSeconds: 600, endsAt: 0, revision: 0 };
}

export function createDefaultAudioCueState(): AudioCueState {
  return {
    pause: [],
    victory: [],
    playback: { status: 'idle', requestId: 0 },
  };
}

export function getHoldingRemainingSeconds(countdown: HoldingCountdown, now = Date.now()): number {
  if (countdown.status !== 'running') return Math.max(0, Math.round(countdown.remainingSeconds));
  return Math.max(0, Math.ceil((countdown.endsAt - now) / 1000));
}

export function startHoldingCountdown(
  countdown: HoldingCountdown,
  configuredSeconds = countdown.configuredSeconds,
  now = Date.now(),
): HoldingCountdown {
  const seconds = Math.min(5999, Math.max(1, Math.round(configuredSeconds)));
  return {
    status: 'running',
    configuredSeconds: seconds,
    remainingSeconds: seconds,
    endsAt: now + seconds * 1000,
    revision: countdown.revision + 1,
  };
}

export function pauseHoldingCountdown(countdown: HoldingCountdown, now = Date.now()): HoldingCountdown {
  if (countdown.status !== 'running') return countdown;
  const remainingSeconds = getHoldingRemainingSeconds(countdown, now);
  return {
    ...countdown,
    status: remainingSeconds > 0 ? 'paused' : 'complete',
    remainingSeconds,
    endsAt: 0,
    revision: countdown.revision + 1,
  };
}

export function resumeHoldingCountdown(countdown: HoldingCountdown, now = Date.now()): HoldingCountdown {
  if (countdown.status !== 'paused' || countdown.remainingSeconds <= 0) return countdown;
  return {
    ...countdown,
    status: 'running',
    endsAt: now + countdown.remainingSeconds * 1000,
    revision: countdown.revision + 1,
  };
}

export function resetHoldingCountdown(
  countdown: HoldingCountdown,
  configuredSeconds = countdown.configuredSeconds,
): HoldingCountdown {
  const seconds = Math.min(5999, Math.max(1, Math.round(configuredSeconds)));
  return {
    status: 'idle',
    configuredSeconds: seconds,
    remainingSeconds: seconds,
    endsAt: 0,
    revision: countdown.revision + 1,
  };
}

export function createBpCardDelays(random: () => number = Math.random): number[] {
  return Array.from({ length: 6 }, () => {
    const sample = Math.min(1, Math.max(0, random()));
    return Math.round(BP_CARD_DELAY_MIN_MS + sample * (BP_CARD_DELAY_MAX_MS - BP_CARD_DELAY_MIN_MS));
  });
}

export function getBpRevealSchedule(cardDelays: number[]): number[] {
  const delays = Array.from({ length: 6 }, (_, index) => {
    const delay = Number(cardDelays[index]);
    return Number.isFinite(delay)
      ? Math.min(BP_CARD_DELAY_MAX_MS, Math.max(BP_CARD_DELAY_MIN_MS, Math.round(delay)))
      : BP_CARD_DELAY_MIN_MS;
  });
  const schedule = [BP_INTRO_STAGE_MS + BP_FIRST_CARD_DELAY_MS];
  for (const delay of delays) schedule.push(schedule[schedule.length - 1] + delay);
  return schedule;
}

export function getBpAudioResumeTime(startedAt: number, durationSeconds: number, now = Date.now()): number | null {
  if (!Number.isFinite(startedAt) || startedAt <= 0 || !Number.isFinite(durationSeconds) || durationSeconds <= 0) return null;
  const elapsedSeconds = Math.max(0, (now - startedAt) / 1000);
  return elapsedSeconds < durationSeconds ? elapsedSeconds : null;
}

export function deriveBpCards(bp: BpConfig): BpCardRule[] {
  const [map1, map2, map3, map4, map5, map6, map7] = bp.maps;
  if (bp.mode === 'BO1') {
    return [
      { map: map1, kind: 'ban', actor: 'teamA' },
      { map: map2, kind: 'ban', actor: 'teamB' },
      { map: map3, kind: 'ban', actor: 'teamA' },
      { map: map4, kind: 'ban', actor: 'teamB' },
      { map: map5, kind: 'ban', actor: 'teamA' },
      { map: map6, kind: 'ban', actor: 'teamB' },
      { map: map7, kind: 'left', sideChooser: 'teamA', side: bp.sideChoices.map7 },
    ];
  }

  if (bp.mode === 'BO5') {
    return [
      { map: map1, kind: 'ban', actor: 'teamA' },
      { map: map2, kind: 'ban', actor: 'teamB' },
      { map: map3, kind: 'pick', actor: 'teamA', sideChooser: 'teamB', side: bp.sideChoices.map3 },
      { map: map4, kind: 'pick', actor: 'teamB', sideChooser: 'teamA', side: bp.sideChoices.map4 },
      { map: map5, kind: 'pick', actor: 'teamA', sideChooser: 'teamB', side: bp.sideChoices.map5 },
      { map: map6, kind: 'pick', actor: 'teamB', sideChooser: 'teamA', side: bp.sideChoices.map6 },
      { map: map7, kind: 'pick', actor: 'teamA', sideChooser: 'teamB', side: bp.sideChoices.map7 },
    ];
  }

  return [
    { map: map1, kind: 'ban', actor: 'teamA' },
    { map: map2, kind: 'ban', actor: 'teamB' },
    { map: map3, kind: 'pick', actor: 'teamA', sideChooser: 'teamB', side: bp.sideChoices.map3 },
    { map: map4, kind: 'pick', actor: 'teamB', sideChooser: 'teamA', side: bp.sideChoices.map4 },
    { map: map5, kind: 'ban', actor: 'teamA' },
    { map: map6, kind: 'ban', actor: 'teamB' },
    { map: map7, kind: 'left', sideChooser: 'teamA', side: bp.sideChoices.map7 },
  ];
}

export function beginBpPlayback(playback: BpPlayback, cardDelays = createBpCardDelays(), startedAt = Date.now()): BpPlayback {
  return {
    phase: 'intro',
    revealedCount: 0,
    playing: true,
    runId: playback.runId + 1,
    cardDelays: [...cardDelays.slice(0, 6)],
    startedAt,
  };
}

export function enterBpCardsStage(playback: BpPlayback): BpPlayback {
  return playback.playing ? { ...playback, phase: 'cards' } : playback;
}

export function advanceBpPlayback(playback: BpPlayback): BpPlayback {
  if (!playback.playing || playback.revealedCount >= 7) return playback;
  const revealedCount = playback.revealedCount + 1;
  return {
    ...playback,
    phase: revealedCount >= 7 ? 'complete' : 'cards',
    revealedCount,
    playing: true,
    animateIndex: revealedCount - 1,
  };
}

export function enterBpMatchupStage(playback: BpPlayback): BpPlayback {
  if (playback.revealedCount < 7) return playback;
  const { animateIndex: _animateIndex, ...settled } = playback;
  return { ...settled, phase: 'matchup', playing: false };
}

export function stopBpPlayback(playback: BpPlayback): BpPlayback {
  const { animateIndex: _animateIndex, ...stopped } = playback;
  return { ...stopped, playing: false };
}

export function createDefaultState(): GraphicState {
  const todayMatches = Array.from({ length: 4 }, (_, index) => match(`match-0${index + 1}`, '', '', ''));

  const draft: GraphicDraft = {
    template: 'today',
    season: 'CSPL S15',
    dayLabel: '',
    dateLabel: '',
    weekday: '',
    liveLabel: 'LIVE',
    todayMatchCount: 1,
    todayMatches,
    match: match('next-match', '', '', ''),
    bp: createDefaultBpConfig(),
    holding: createDefaultHoldingConfig(),
  };

  return {
    onboarding: { skipped: false, completed: false, pictureConfirmedAt: null, audioConfirmedAt: null },
    library: {
      teams: [],
      maps: draft.bp.maps.map((map) => ({ id: map.id, name: map.name, image: map.image ?? '' })),
    },
    draft,
    live: structuredClone({ ...draft, revision: 0, visible: false, bpPlayback: createDefaultBpPlayback() }),
    holdingCountdown: createDefaultHoldingCountdown(),
    audioCues: createDefaultAudioCueState(),
  };
}

export function validateDraft(draft: GraphicDraft): { valid: boolean; errors: string[] } {
  return validateDraftForTemplate(draft, draft.template);
}

export function publishDraft(state: GraphicState): GraphicState {
  const validation = validateDraft(state.draft);
  if (!validation.valid) throw new Error(validation.errors.join('；'));

  return {
    ...state,
    holdingCountdown: {
      ...state.holdingCountdown,
      configuredSeconds: state.draft.holding.countdownDurationSeconds,
    },
    previousLive: structuredClone(state.live),
    live: structuredClone({
      ...state.draft,
      revision: state.live.revision + 1,
      visible: state.draft.template === 'bp' ? false : true,
      bpPlayback: { ...createDefaultBpPlayback(), runId: state.live.bpPlayback.runId },
    }),
  };
}

export function restorePreviousLive(state: GraphicState): GraphicState {
  if (!state.previousLive) return state;
  return {
    ...state,
    live: structuredClone(state.previousLive),
    previousLive: undefined,
  };
}
