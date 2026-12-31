import express from 'express';
import {readState,mediaPath} from './state-format.mjs'
import http from 'node:http';
import { lockLibrary } from './library-lock.mjs';
import { spawn } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';
import { randomUUID, createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import multer from 'multer';
import { Server as SocketServer } from 'socket.io';
import { getExportRuntimeStatus, requireExportChromium } from './export-runtime.mjs';
import { createCorruptStateBackup } from './state-backup.mjs';
import { checkReadiness } from '../src/shared/draft-validation.mjs';
import { contentFingerprint } from '../src/shared/draft-content.mjs';
import { mergeBpSideChoices, normalizeHoldingVideoSettings, normalizeUploadFilename } from './state-normalize.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const legacy = process.env.CSPL_TEST_LEGACY === '1' && !process.versions.electron;
const token = process.env.CSPL_DESKTOP_TOKEN;
if (!process.env.CSPL_INSTALL_ROOT || (!legacy && !token)) throw Error('请使用桌面程序启动导播台');
const installRoot = path.resolve(process.env.CSPL_INSTALL_ROOT);
const dist = path.join(root, legacy ? 'work/legacy-dist' : 'dist');
let director;

const packageInfo = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const port = Number(process.env.PORT || 3190);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT 必须是 1 到 65535 的整数。');
const dev = legacy && process.argv.includes('--dev');
const entry = path.join(dist, 'index.html');
const buildId = dev || !fs.existsSync(entry) ? 'development' : createHash('sha256').update(fs.readFileSync(entry)).digest('hex').slice(0, 12);
const dataDir = path.join(installRoot, 'data');
const assetsDir = path.join(dataDir, 'assets');
const videoAssetsDir = path.join(assetsDir, 'videos');
const statePath = path.join(dataDir, 'state.json');
const exportDir = path.join(installRoot, 'exports');
const maxUploadBytes = 20 * 1024 * 1024;
const maxVideoUploadBytes = 1024 * 1024 * 1024;
const maxHoldingVideos = 20;
const maxAudioCueTracks = 100;
const maxBpAudioTracks = 100;
const BP_INTRO_STAGE_MS = 5500;
const BP_FIRST_CARD_DELAY_MS = 700;
const BP_CARD_DELAY_MIN_MS = 5800;
const BP_CARD_DELAY_MAX_MS = 7000;
const BP_FINALE_HOLD_MS = 3000;
const BP_CARD_ANIMATION_CLEAR_MS = 650;
const AUDIO_CUE_STOP_GRACE_MS = 1500;
const audioCueKinds = ['pause', 'victory'];
const audioCueMimeTypes = ['audio/mpeg', 'audio/mp3', 'audio/wav', 'audio/x-wav', 'audio/ogg'];

const reopening = !legacy && Number(process.env.CSPL_SERVICE_EPOCH) > 0;
if (!reopening) fs.mkdirSync(dataDir, { recursive: true });
const resolvedDataDir = fs.realpathSync.native(dataDir);
const directory = fs.statSync(dataDir, { bigint: true });
const libraryId = [directory.dev, directory.ino, resolvedDataDir].join(':');
if (reopening && (libraryId !== process.env.CSPL_LIBRARY_ID || !fs.statSync(statePath).isFile())) {
  throw Error('资料目录已变更，无法重新连接，请检查资料盘。');
}
await lockLibrary(resolvedDataDir, installRoot);
for (const dir of [assetsDir, videoAssetsDir, exportDir]) fs.mkdirSync(dir, { recursive: true });

const FIXED_MAPS = [
  { id: 'province', name: 'Province' },
  { id: 'rust', name: 'Rust' },
  { id: 'hanami', name: 'Hanami' },
  { id: 'sandstone', name: 'Sandstone' },
  { id: 'breeze', name: 'Breeze' },
  { id: 'dune', name: 'Dune' },
  { id: 'prison', name: 'Prison' },
];

function team(id, name) {
  return { id, name, shortName: name, logo: '' };
}

function match(id, time, teamA, teamB) {
  return {
    id,
    time,
    date: '',
    bestOf: 'BO3',
    status: 'upcoming',
    teamA: team(`${id}-a`, teamA),
    teamB: team(`${id}-b`, teamB),
  };
}

function defaultBpConfig() {
  return {
    mode: 'BO3',
    maps: FIXED_MAPS.map((map) => ({
      ...map,
      libraryId: map.id,
      image: '',
    })),
    sideChoices: { map3: 'CT', map4: 'T', map5: 'CT', map6: 'T', map7: 'CT' },
    audio: { tracks: [] },
  };
}

function defaultBpPlayback() {
  return { phase: 'hidden', revealedCount: 0, playing: false, runId: 0, cardDelays: [], startedAt: 0 };
}

function defaultHoldingConfig() {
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

function defaultHoldingCountdown() {
  return { status: 'idle', configuredSeconds: 600, remainingSeconds: 600, endsAt: 0, revision: 0 };
}

function defaultAudioCueState() {
  return {
    pause: [],
    victory: [],
    playback: { status: 'idle', requestId: 0 },
  };
}

function audioCueMimeType(fileName) {
  const extension = path.extname(String(fileName || '')).toLowerCase();
  if (extension === '.mp3') return 'audio/mpeg';
  if (extension === '.wav') return 'audio/wav';
  if (extension === '.ogg') return 'audio/ogg';
  return null;
}

function isAudioCueKind(value) {
  return audioCueKinds.includes(value);
}

function normalizeAudioCueState(saved) {
  const normalizeTracks = (tracks) => (Array.isArray(tracks) ? tracks : [])
    .slice(0, maxAudioCueTracks)
    .map((track) => {
      const id = String(track?.id || '').trim();
      const url = String(track?.url || '').trim();
      const mimeType = audioCueMimeType(url);
      const sizeBytes = Math.round(Number(track?.sizeBytes));
      if (!id || !url.startsWith('/assets/') || !mimeType || !Number.isFinite(sizeBytes) || sizeBytes < 1 || sizeBytes > maxUploadBytes) return null;
      return {
        id,
        name: normalizeUploadFilename(track?.name || path.basename(url)) || '未命名音频',
        url,
        mimeType,
        sizeBytes,
      };
    })
    .filter(Boolean);
  const requestId = Math.max(0, Math.floor(Number(saved?.playback?.requestId) || 0));
  return {
    pause: normalizeTracks(saved?.pause),
    victory: normalizeTracks(saved?.victory),
    // 音频来源在服务重启后不会自动重播，避免 OBS 意外出声。
    playback: { status: 'idle', requestId },
  };
}

function normalizeBpAudio(saved) {
  const legacyTrack = typeof saved?.url === 'string' && saved.url.trim()
    ? [{ url: saved.url, name: saved.name }]
    : [];
  const rawTracks = Array.isArray(saved?.tracks) ? saved.tracks : legacyTrack;
  const usedIds = new Set();
  const tracks = rawTracks
    .slice(0, maxBpAudioTracks)
    .map((track, index) => {
      const url = String(track?.url || '').trim();
      if (!url.startsWith('/assets/') || !audioCueMimeType(url)) return null;
      let id = String(track?.id || '').trim();
      if (!id || usedIds.has(id)) id = randomUUID();
      usedIds.add(id);
      return {
        id,
        name: normalizeUploadFilename(track?.name || path.basename(url)) || `BP 音频 ${index + 1}`,
        url,
      };
    })
    .filter(Boolean);
  return { tracks };
}

function selectRandomBpAudioTrackId(audio) {
  const tracks = Array.isArray(audio?.tracks) ? audio.tracks : [];
  if (!tracks.length) return undefined;
  return tracks[Math.floor(Math.random() * tracks.length)].id;
}

function clampHoldingSeconds(seconds) {
  return Math.min(legacy?5999:604800, Math.max(1, Math.round(Number(seconds) || 1)));
}

function getHoldingRemainingSeconds(countdown, now = Date.now()) {
  if (countdown.status !== 'running') return Math.max(0, Math.round(countdown.remainingSeconds || 0));
  return Math.max(0, Math.ceil((countdown.endsAt - now) / 1000));
}

function startHoldingCountdown(countdown, configuredSeconds = countdown.configuredSeconds, now = Date.now()) {
  const seconds = clampHoldingSeconds(configuredSeconds);
  return {
    status: 'running',
    configuredSeconds: seconds,
    remainingSeconds: seconds,
    endsAt: now + seconds * 1000,
    revision: (countdown.revision || 0) + 1,
  };
}

function pauseHoldingCountdown(countdown, now = Date.now()) {
  if (countdown.status !== 'running') return countdown;
  const remainingSeconds = getHoldingRemainingSeconds(countdown, now);
  return {
    ...countdown,
    status: remainingSeconds > 0 ? 'paused' : 'complete',
    remainingSeconds,
    endsAt: 0,
    revision: (countdown.revision || 0) + 1,
  };
}

function resumeHoldingCountdown(countdown, now = Date.now()) {
  if (countdown.status !== 'paused' || countdown.remainingSeconds <= 0) return countdown;
  return {
    ...countdown,
    status: 'running',
    endsAt: now + countdown.remainingSeconds * 1000,
    revision: (countdown.revision || 0) + 1,
  };
}

function resetHoldingCountdown(countdown, configuredSeconds = countdown.configuredSeconds) {
  const seconds = clampHoldingSeconds(configuredSeconds);
  return {
    status: 'idle',
    configuredSeconds: seconds,
    remainingSeconds: seconds,
    endsAt: 0,
    revision: (countdown.revision || 0) + 1,
  };
}

function readHoldingCountdownSeconds(requested, fallback) {
  if (requested === undefined) return { value: fallback };
  const value = Number(requested);
  if (!Number.isInteger(value) || value < 1 || value > 5999) {
    return { error: '倒计时必须在 00:01–99:59 之间' };
  }
  return { value };
}

function createBpCardDelays() {
  return Array.from({ length: 6 }, () => (
    Math.round(BP_CARD_DELAY_MIN_MS + Math.random() * (BP_CARD_DELAY_MAX_MS - BP_CARD_DELAY_MIN_MS))
  ));
}

function defaultLibrary() {
  return { teams: [], maps: FIXED_MAPS.map((map) => ({ ...map, image: '' })) };
}

function normalizeLibrary(savedLibrary, savedDraft) {
  const library = defaultLibrary();
  library.teams = Array.isArray(savedLibrary?.teams)
    ? savedLibrary.teams.filter((item) => item?.id && item?.name).map((item) => ({ ...item, logo: item.logo || '' })).slice(0, 16)
    : [];
  library.maps = library.maps.map((map, index) => {
    const savedMap = savedLibrary?.maps?.find?.((item) => item.id === map.id || item.name?.toLowerCase() === map.name.toLowerCase());
    const legacyMap = savedDraft?.bp?.maps?.[index];
    return { ...map, image: savedMap?.image || legacyMap?.image || '' };
  });
  return library;
}

function normalizeBpConfig(bp, library = defaultLibrary()) {
  const fallback = defaultBpConfig();
  return {
    ...fallback,
    ...bp,
    mode: ['BO1', 'BO3', 'BO5'].includes(bp?.mode) ? bp.mode : fallback.mode,
    maps: fallback.maps.map((item, index) => {
      const saved = bp?.maps?.[index] || {};
      const libraryMap = library.maps.find((map) => map.id === saved.libraryId || map.id === saved.id || map.name.toLowerCase() === saved.name?.toLowerCase()) || library.maps[index];
      return {
        ...item,
        ...saved,
        id: libraryMap.id,
        libraryId: libraryMap.id,
        name: libraryMap.name,
        image: saved.image || libraryMap.image || '',
      };
    }),
    sideChoices: mergeBpSideChoices(bp?.sideChoices, fallback.sideChoices),
    audio: normalizeBpAudio(bp?.audio),
  };
}

function normalizeHoldingConfig(holding) {
  const fallback = defaultHoldingConfig();
  const normalizeMatch = (saved, index) => ({
    ...fallback.matches[index],
    ...(saved || {}),
    teamA: {
      ...fallback.matches[index].teamA,
      ...(saved?.teamA || {}),
      shortName: saved?.teamA?.shortName || saved?.teamA?.name || fallback.matches[index].teamA.name,
    },
    teamB: {
      ...fallback.matches[index].teamB,
      ...(saved?.teamB || {}),
      shortName: saved?.teamB?.shortName || saved?.teamB?.name || fallback.matches[index].teamB.name,
    },
  });
  const matchCount = Math.min(4, Math.max(1, Math.round(Number(holding?.matchCount) || fallback.matchCount)));
  const videoSettings = normalizeHoldingVideoSettings(holding, {
    maxVideos: maxHoldingVideos,
    maxBytes: maxVideoUploadBytes,
  });
  return {
    ...fallback,
    ...(holding || {}),
    matchCount,
    matches: fallback.matches.map((_, index) => normalizeMatch(holding?.matches?.[index], index)),
    announcements: Array.isArray(holding?.announcements)
      ? holding.announcements.slice(0, 5).map((item) => String(item || ''))
      : fallback.announcements,
    sponsors: fallback.sponsors.map((item, index) => ({ ...item, ...(holding?.sponsors?.[index] || {}) })),
    ...videoSettings,
  };
}

function normalizeHoldingCountdown(countdown) {
  const normalized = { ...defaultHoldingCountdown(), ...(countdown || {}) };
  normalized.configuredSeconds = clampHoldingSeconds(normalized.configuredSeconds);
  if (normalized.status === 'running') {
    const remainingSeconds = getHoldingRemainingSeconds(normalized);
    if (remainingSeconds <= 0) return { ...normalized, status: 'complete', remainingSeconds: 0, endsAt: 0 };
    return { ...normalized, remainingSeconds };
  }
  normalized.remainingSeconds = Math.max(0, Math.round(Number(normalized.remainingSeconds) || 0));
  normalized.endsAt = 0;
  return normalized;
}

function advanceBpPlayback(playback) {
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

function enterBpMatchupStage(playback) {
  const { animateIndex: _animateIndex, ...settled } = playback;
  return { ...settled, phase: 'matchup', revealedCount: 7, playing: false };
}

function defaultState() {
  const todayMatches = Array.from({ length: 4 }, (_, index) => match(`match-0${index + 1}`, '', '', ''));
  const draft = {
    template: 'today',
    season: 'CSPL S15',
    dayLabel: '',
    dateLabel: '',
    weekday: '',
    liveLabel: 'LIVE',
    todayMatchCount: 1,
    todayMatches,
    match: match('next-match', '', '', ''),
    bp: defaultBpConfig(),
    holding: defaultHoldingConfig(),
  };
  return {
    onboarding: { skipped: false, completed: false, pictureConfirmedAt: null, audioConfirmedAt: null },
    library: defaultLibrary(),
    draft,
    live: { ...structuredClone(draft), revision: 0, visible: false, bpPlayback: defaultBpPlayback() },
    previousLive: null,
    holdingCountdown: defaultHoldingCountdown(),
    audioCues: defaultAudioCueState(),
  };
}

let freshLibrary = false;
function loadState() {
  try {
    const text=fs.readFileSync(statePath,'utf8')
    const saved=legacy?JSON.parse(text):readState(text)
    const library = normalizeLibrary(saved.library, saved.draft);
    if (!legacy && saved.studio) {
      if (saved.schema !== 1 || !saved.studio.book?.events?.length) throw Error('资料版本不支持');
      return { ...saved, live: { ...saved.live, visible:false, bpPlayback:{...saved.live.bpPlayback, playing:false, audioSuppressed:true, animateIndex:undefined} },holdingCountdown:normalizeHoldingCountdown(saved.holdingCountdown),audioCues:normalizeAudioCueState(saved.audioCues) };
    }
    const normalizeDraft = (draft, maps) => {
      if (!draft) return draft;
      const normalizeMatch = (item) => item ? ({
        ...item,
        teamA: { ...item.teamA, shortName: item.teamA?.shortName || item.teamA?.name || '' },
        teamB: { ...item.teamB, shortName: item.teamB?.shortName || item.teamB?.name || '' },
      }) : item;
      return {
        dateLabel: '',
        weekday: '',
        ...draft,
        todayMatchCount: [1, 2, 3, 4].includes(draft.todayMatchCount) ? draft.todayMatchCount : 4,
        template: ['today', 'matchup', 'bp', 'holding'].includes(draft.template) ? draft.template : 'matchup',
        season: 'CSPL S15',
        todayMatches: (draft.todayMatches || []).map(normalizeMatch),
        match: normalizeMatch(draft.match),
        bp: normalizeBpConfig(draft.bp, maps),
        holding: normalizeHoldingConfig(draft.holding),
      };
    };
    const publishedMaps = legacy ? library : defaultLibrary();
    const normalizedLive = normalizeDraft(saved.live, publishedMaps);
    const normalizedPrevious = normalizeDraft(saved.previousLive, publishedMaps);
    return {
      ...saved,
      onboarding: saved.onboarding || { skipped: false, completed: false, pictureConfirmedAt: null, audioConfirmedAt: null },
      library,
      draft: normalizeDraft(saved.draft, library),
      live: normalizedLive ? {
        ...normalizedLive,
        visible: false,
        bpPlayback: { ...defaultBpPlayback(), ...(saved.live?.bpPlayback || {}), playing: false, audioSuppressed: true, animateIndex: undefined },
      } : normalizedLive,
      previousLive: normalizedPrevious ? {
        ...normalizedPrevious,
        bpPlayback: { ...defaultBpPlayback(), ...(saved.previousLive?.bpPlayback || {}), playing: false, audioSuppressed: true, animateIndex: undefined },
      } : normalizedPrevious,
      holdingCountdown: normalizeHoldingCountdown(saved.holdingCountdown),
      audioCues: normalizeAudioCueState(saved.audioCues),
    };
  } catch (error) {
    if (reopening || (!legacy && error.code !== 'ENOENT')) throw error;
    let backupPath = null;
    try {
      backupPath = createCorruptStateBackup(statePath);
    } catch (backupError) {
      console.error('状态文件读取失败，且故障备份创建失败；为避免覆盖原文件，服务已停止。', backupError);
      throw backupError;
    }
    const initial = defaultState();
    freshLibrary = !legacy;
    saveState(initial);
    if (backupPath) console.error(`状态文件读取失败，原文件已备份到：${backupPath}`, error);
    return initial;
  }
}

function saveState(state) {
  const temp = `${statePath}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(state), {encoding:'utf8',flush:true});
  fs.renameSync(temp, statePath);
}

function normalizeTeamName(name) {
  return String(name || '').trim().replace(/\s+/g, ' ');
}

function validateLibraryTeam(candidate, excludeId) {
  const team = { ...candidate, name: normalizeTeamName(candidate.name), logo: String(candidate.logo || '').trim() };
  if (!team.name) throw new Error('战队名称不能为空');
  if (state.library.teams.some((item) => item.id !== excludeId && item.name.toLowerCase() === team.name.toLowerCase())) {
    throw new Error('战队名称不能重复');
  }
  return team;
}

function mapDraftTeams(draft, transform) {
  const next = structuredClone(draft);
  const transformMatch = (item) => ({ ...item, teamA: transform(item.teamA), teamB: transform(item.teamB) });
  next.match = transformMatch(next.match);
  next.todayMatches = next.todayMatches.map(transformMatch);
  next.holding.matches = next.holding.matches.map(transformMatch);
  return next;
}

function syncDraftWithLibrary(draft) {
  const next = mapDraftTeams(draft, (team) => {
    const source = state.library.teams.find((item) => item.id === team.libraryId);
    return source ? { ...team, id: source.id, libraryId: source.id, name: source.name, shortName: source.name, logo: source.logo } : team;
  });
  next.bp.maps = next.bp.maps.map((map) => {
    const source = state.library.maps.find((item) => item.id === map.libraryId);
    return source ? { ...map, id: source.id, libraryId: source.id, name: source.name, image: source.image } : map;
  });
  return next;
}

let state;
let bpPlaybackTimer = null;
let bpAnimationTimer = null;
let holdingCountdownTimer = null;
let audioCueStopTimer = null;
const app = express();
const httpServer = http.createServer(app);
let stopping = false;
if(!legacy)await new Promise((resolve,reject)=>{
  httpServer.once('error',reject)
  httpServer.listen(port,'127.0.0.1',()=>{httpServer.off('error',reject);resolve()})
})
state=loadState()
const localHosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
function isLocalRequest({ headers }) {
  return localHosts.has(headers.host) && (!headers.origin || headers.origin === `http://${headers.host}`);
}
const io = new SocketServer(httpServer, {
  ...(legacy?{}:{pingInterval:2000,pingTimeout:3500}),
  allowRequest: (request, done) => done(null, isLocalRequest(request)),
});
app.use((req, res, next) => {
  if (!legacy) {
    res.set('X-Content-Type-Options','nosniff');
    res.set('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self' data:; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self' ws://127.0.0.1:"+port+"; object-src 'none'; frame-src 'none'; frame-ancestors 'none'; base-uri 'none'");
    res.set('Cache-Control','no-store');
    const output=req.method==='GET' && (req.path==='/render/live'||/^\/(ui|assets|holding)\//.test(req.path));
    if (!output && req.get('x-cspl-token')!==token && !(req.method==='POST' && req.path==='/api/trigger')) return res.status(403).end();
  }
  if (!isLocalRequest(req)) return res.status(403).json({ error: '请从本机控制台访问。' });
  next();
});
let visibilityEpoch = 0;
const outputClients = new Set();
const materialConfirmations = new Map();
const installationId = createHash('sha256').update(installRoot.toLowerCase()).digest('hex').slice(0, 20);
async function runtimeStatus() {
  return { appId: 'cspl-obs-graphics', version: packageInfo.version, buildId,
    installationId, outputClients: outputClients.size, visibilityEpoch, export: legacy ? await getExportRuntimeStatus() : {ready:true},
    outputUrl: `http://127.0.0.1:${port}/render/live`, controlUrl: `http://127.0.0.1:${port}/control` };
}
function emitRuntime() { if (!legacy) return; void runtimeStatus().then((runtime) => io.emit('state:runtime', runtime)); }
function assetExists(url) {
  if (!String(url).startsWith('/assets/')) return false;
  const file = path.resolve(assetsDir, String(url).slice('/assets/'.length));
  return file.startsWith(`${assetsDir}${path.sep}`) && fs.existsSync(file) && fs.statSync(file).isFile();
}
function readiness(template = state.draft.template) {
  const result = checkReadiness(state.draft, template, assetExists);
  const contentToken = createHash('sha256').update(contentFingerprint(state.draft, template)).digest('hex');
  return { ...result, template, contentToken };
}
const upload = multer({
  storage: multer.diskStorage({
    destination: assetsDir,
    filename: (_req, file, cb) => {
      const safe = file.originalname.replace(/[^a-zA-Z0-9._-]+/g, '-').toLowerCase();
      cb(null, legacy ? `${Date.now()}-${safe}` : randomUUID()+path.extname(safe));
    },
  }),
  limits: { fileSize: maxUploadBytes },
  fileFilter: (_req, file, cb) => cb(null, [
    'image/png', 'image/jpeg', 'image/webp',
    'audio/mpeg', 'audio/mp3', 'audio/wav', 'audio/x-wav', 'audio/ogg',
  ].includes(file.mimetype)),
});
const audioCueUpload = multer({
  storage: multer.diskStorage({
    destination: assetsDir,
    filename: (_req, file, cb) => {
      const extension = path.extname(file.originalname).toLowerCase();
      cb(null, `${Date.now()}-${randomUUID()}${extension}`);
    },
  }),
  limits: { fileSize: maxUploadBytes },
  fileFilter: (_req, file, cb) => {
    const supportedExtension = Boolean(audioCueMimeType(file.originalname));
    cb(null, supportedExtension && audioCueMimeTypes.includes(file.mimetype));
  },
});
const videoUpload = multer({
  storage: multer.diskStorage({
    destination: videoAssetsDir,
    filename: (_req, file, cb) => {
      const extension = path.extname(file.originalname).toLowerCase();
      cb(null, `${Date.now()}-${randomUUID()}${extension}`);
    },
  }),
  limits: { fileSize: maxVideoUploadBytes },
  fileFilter: (_req, file, cb) => {
    const extension = path.extname(file.originalname).toLowerCase();
    const supportedExtension = extension === '.mp4' || extension === '.webm';
    const supportedMime = ['video/mp4', 'video/webm', 'application/octet-stream'].includes(file.mimetype);
    cb(null, supportedExtension && supportedMime);
  },
});

const parseJson = express.json({limit: legacy?'1mb':'32mb'});
app.use(parseJson);
app.use((_req, res, next) => stopping ? res.status(503).json({ error: '本机服务正在退出' }) : next());
app.use('/assets', (req,res,next)=>{
  if(!legacy&&!mediaPath(decodeURI(req.path)))return res.status(404).end()
  next()
}, express.static(assetsDir));

function emitLive() {
  if (!legacy) return director?.changed();
  io.emit('state:live', state.live);
}

function emitHoldingCountdown() {
  if (!legacy) return director?.changed();
  io.emit('state:holding-countdown', state.holdingCountdown);
}

function emitAudioCues() {
  if (!legacy) return;
  io.emit('state:audio-cues', state.audioCues);
}

function cancelAudioCueStopTimer() {
  if (audioCueStopTimer) clearTimeout(audioCueStopTimer);
  audioCueStopTimer = null;
}

function scheduleAudioCueStopCompletion(requestId) {
  cancelAudioCueStopTimer();
  audioCueStopTimer = setTimeout(() => {
    const playback = state.audioCues.playback;
    if (playback.status !== 'stopping' || playback.requestId !== requestId) return;
    state = {
      ...state,
      audioCues: {
        ...state.audioCues,
        playback: { status: 'idle', requestId },
      },
    };
    saveState(state);
    emitAudioCues();
    audioCueStopTimer = null;
  }, AUDIO_CUE_STOP_GRACE_MS);
}

function cancelHoldingCountdownTimer() {
  if (holdingCountdownTimer) clearTimeout(holdingCountdownTimer);
  holdingCountdownTimer = null;
}

function savePlayback(){
  try {saveState(state);return true}
  catch(error){
    if(legacy)throw error;
    cancelBpPlayback();
    state={...state,live:{...state.live,visible:false,bpPlayback:{...state.live.bpPlayback,playing:false,audioSuppressed:true}}};
    director?.storageFailure();
    return false;
  }
}

function scheduleHoldingCountdownCompletion() {
  cancelHoldingCountdownTimer();
  if (state.holdingCountdown.status !== 'running') return;
  const expectedRevision = state.holdingCountdown.revision;
  const delay = Math.max(0, state.holdingCountdown.endsAt - Date.now()) + 25;
  holdingCountdownTimer = setTimeout(() => {
    if (state.holdingCountdown.status !== 'running' || state.holdingCountdown.revision !== expectedRevision) return;
    const remainingSeconds = getHoldingRemainingSeconds(state.holdingCountdown);
    if (remainingSeconds > 0) {
      scheduleHoldingCountdownCompletion();
      return;
    }
    state = {
      ...state,
      holdingCountdown: {
        ...state.holdingCountdown,
        status: 'complete',
        remainingSeconds: 0,
        endsAt: 0,
        revision: state.holdingCountdown.revision + 1,
      },
    };
    if(!savePlayback())return;
    emitHoldingCountdown();
    holdingCountdownTimer = null;
  }, delay);
}

function cancelBpPlayback() {
  if (bpPlaybackTimer) clearTimeout(bpPlaybackTimer);
  if (bpAnimationTimer) clearTimeout(bpAnimationTimer);
  bpPlaybackTimer = null;
  bpAnimationTimer = null;
}

function scheduleBpPlayback() {
  cancelBpPlayback();
  const cardDelays = createBpCardDelays();
  const audioTrackId = selectRandomBpAudioTrackId(state.live.bp.audio);
  state = {
    ...state,
    live: {
      ...state.live,
      bpPlayback: {
        phase: 'intro',
        revealedCount: 0,
        playing: true,
        runId: (state.live.bpPlayback?.runId || 0) + 1,
        cardDelays,
        startedAt: Date.now(),
        ...(audioTrackId ? { audioTrackId } : {}),
      },
    },
  };
  if(!savePlayback())return false;
  emitLive();

  const revealNext = () => {
    if (!state.live.visible || state.live.template !== 'bp' || !state.live.bpPlayback.playing) {
      cancelBpPlayback();
      return;
    }
    state = {
      ...state,
      live: { ...state.live, bpPlayback: advanceBpPlayback(state.live.bpPlayback) },
    };
    if(!savePlayback())return;
    emitLive();
    const animationRunId = state.live.bpPlayback.runId;
    const animationIndex = state.live.bpPlayback.animateIndex;
    bpAnimationTimer = setTimeout(() => {
      if (state.live.bpPlayback.runId === animationRunId && state.live.bpPlayback.animateIndex === animationIndex) {
        const { animateIndex: _animateIndex, ...bpPlayback } = state.live.bpPlayback;
        state = { ...state, live: { ...state.live, bpPlayback } };
        if(!savePlayback())return;
        emitLive();
      }
      bpAnimationTimer = null;
    }, 650);
    if (state.live.bpPlayback.revealedCount >= 7) {
      const finaleRunId = state.live.bpPlayback.runId;
      bpPlaybackTimer = setTimeout(() => {
        if (!state.live.visible || state.live.template !== 'bp' || state.live.bpPlayback.runId !== finaleRunId) return;
        state = {
          ...state,
          live: { ...state.live, bpPlayback: enterBpMatchupStage(state.live.bpPlayback) },
        };
        if(!savePlayback())return;
        emitLive();
        bpPlaybackTimer = null;
      }, BP_CARD_ANIMATION_CLEAR_MS + BP_FINALE_HOLD_MS);
    } else if (state.live.bpPlayback.playing) {
      const delayIndex = state.live.bpPlayback.revealedCount - 1;
      const delay = state.live.bpPlayback.cardDelays[delayIndex] ?? BP_CARD_DELAY_MIN_MS;
      bpPlaybackTimer = setTimeout(revealNext, delay);
    } else {
      bpPlaybackTimer = null;
    }
  };

  bpPlaybackTimer = setTimeout(() => {
    if (!state.live.visible || state.live.template !== 'bp' || !state.live.bpPlayback.playing) {
      cancelBpPlayback();
      return;
    }
    state = {
      ...state,
      live: {
        ...state.live,
        bpPlayback: { ...state.live.bpPlayback, phase: 'cards' },
      },
    };
    if(!savePlayback())return;
    emitLive();
    bpPlaybackTimer = setTimeout(revealNext, BP_FIRST_CARD_DELAY_MS);
  }, BP_INTRO_STAGE_MS);
  return true;
}

if (!legacy) {
  const {installDirector, prepareActionJson}=await import('../build/director.mjs');
  await prepareActionJson(parseJson);
  director=installDirector({
    freshLibrary,
    get:()=>state, app, io, port, dataDir, exists:assetExists, startBp:scheduleBpPlayback,cancelBp:cancelBpPlayback,
    commit(patch, urgent=false) {
      const next = {...state,...patch};
      if (urgent) state = next;
      saveState(next);
      state = next;
    },
    clock({action,seconds}) {
      const c=state.holdingCountdown;
      const delta=Number(seconds);
      let next;
      if (action==='adjust' && Number.isInteger(delta) && Math.abs(delta)<=604800) {
        const n=Math.max(0, Math.min(604800, getHoldingRemainingSeconds(c)+delta));
        next={...c,status:n===0?'complete':c.status==='complete'?'running':c.status,remainingSeconds:n,revision:c.revision+1};
        next.endsAt=next.status==='running'?Date.now()+n*1000:0;
      } else if (action==='prepare' && ['idle','complete'].includes(c.status) && Number.isInteger(delta) && delta>=0 && delta<=604800) {
        next={...c,status:delta?'idle':'complete',remainingSeconds:delta,endsAt:0,revision:c.revision+1};
      } else if (action==='start'&&Number.isInteger(delta)&&delta>0&&delta<=604800) next=startHoldingCountdown(c,delta);
      else if (action==='pause' && c.status==='running') next=pauseHoldingCountdown(c);
      else if (action==='resume' && c.status==='paused') next=resumeHoldingCountdown(c);
      else if (action==='reset') next=resetHoldingCountdown(c);
      else if (action==='infinite') next={...c,status:'idle',remainingSeconds:0,endsAt:0,revision:c.revision+1};
      else throw Error('倒计时状态已变化或时长无效');
      const revised={...state,holdingCountdown:next};
      saveState(revised);state=revised;
      scheduleHoldingCountdownCompletion();
      emitHoldingCountdown();
    }
  });
  app.post('/api/service/activity', (_req, res) => {
    if (director.needsBackground()) return res.status(409).json({ code: 'ACTIVE' });
    res.json({ active: false });
  });
  const permitted=new Set(['/api/assets','/api/videos','/api/service/stop']);
  app.use('/api',(req,res,next)=>permitted.has('/api'+req.path)?next():res.status(404).end());
}
app.get('/api/state', (_req, res) => res.json(state));
app.get('/api/runtime', async (_req, res) => res.json(await runtimeStatus()));
app.get('/api/readiness', (req, res) => {
  const template = req.query.template || state.draft.template;
  if (!['today', 'matchup', 'bp', 'holding'].includes(template)) return res.status(400).json({ error: '模板无效' });
  const result = readiness(template);
  const warningToken = randomUUID();
  if (materialConfirmations.size >= 64) materialConfirmations.clear();
  materialConfirmations.set(warningToken, result.contentToken);
  return res.json({ ...result, warningToken });
});
app.put('/api/onboarding', (req, res) => {
  const old = state.onboarding;
  state = { ...state, onboarding: { skipped: req.body.skipped ?? old.skipped, completed: req.body.completed ?? old.completed,
    pictureConfirmedAt: req.body.pictureConfirmed === true ? new Date().toISOString() : old.pictureConfirmedAt,
    audioConfirmedAt: req.body.audioConfirmed === true ? new Date().toISOString() : old.audioConfirmedAt } };
  saveState(state);
  res.json(state.onboarding);
});
function stopService(idleOnly) {
  // Decide on the service thread so a remote action cannot start between the idle check and shutdown.
  if (stopping) return;
  if (idleOnly && director?.needsBackground()) return 'ACTIVE';
  const next = { ...state,
    live: { ...state.live, visible: false, bpPlayback: { ...state.live.bpPlayback, playing: false, audioSuppressed: true } },
    audioCues: { ...state.audioCues, playback: { status: 'idle', requestId: state.audioCues.playback.requestId + 1 } } };
  try {
    saveState(next);
  } catch {
    return 'STORAGE';
  }
  stopping = true;
  state = next;
  cancelBpPlayback();
  cancelAudioCueStopTimer();
  cancelHoldingCountdownTimer();
  director?.stop();
  emitLive(); emitAudioCues();
  setTimeout(() => {
    void io.close(() => process.exit(0));
    httpServer.closeAllConnections();
  }, 150);
}
app.post('/api/service/stop', (req, res) => {
  const code = stopService(req.body?.idleOnly);
  if (code === 'ACTIVE') return res.status(409).json({ code });
  if (code) return res.status(507).json({ error: '退出前写入失败，请检查磁盘空间和资料目录权限' });
  res.json({ stopped: true, message: '停止命令已接收。已隐藏画面并停止声音；运行中的倒计时按原结束时间继续计算。' });
});
app.put('/api/state/draft', (req, res) => {
  if (!Array.isArray(req.body?.todayMatches) || req.body.todayMatches.length !== 4 || !req.body?.match?.teamA || !req.body?.match?.teamB) return res.status(422).json({ errors: ['草稿结构无效，必须保留四个赛程位置和本场双方。'] });
  const incomingDraft = {
    ...req.body,
    todayMatchCount: req.body.todayMatchCount ?? 4,
    template: ['today', 'matchup', 'bp', 'holding'].includes(req.body?.template) ? req.body.template : 'matchup',
    season: 'CSPL S15',
    bp: normalizeBpConfig(req.body?.bp, state.library),
    holding: normalizeHoldingConfig(req.body?.holding),
  };
  state = { ...state, draft: syncDraftWithLibrary(incomingDraft) };
  materialConfirmations.clear();
  saveState(state);
  res.json(state.draft);
});

app.get('/api/library', (_req, res) => res.json(state.library));

app.post('/api/library/teams', (req, res) => {
  try {
    if (state.library.teams.length >= 16) throw new Error('战队库最多保存 16 支战队');
    const team = validateLibraryTeam({ id: randomUUID(), name: req.body?.name, logo: req.body?.logo });
    state = {
      ...state,
      library: { ...state.library, teams: [...state.library.teams, team] },
    };
    state = { ...state, draft: syncDraftWithLibrary(state.draft) };
    saveState(state);
    return res.status(201).json(state);
  } catch (error) {
    return res.status(422).json({ error: error instanceof Error ? error.message : '新增战队失败' });
  }
});

app.put('/api/library/teams/:id', (req, res) => {
  try {
    const current = state.library.teams.find((team) => team.id === req.params.id);
    if (!current) return res.status(404).json({ error: '未找到战队' });
    const team = validateLibraryTeam({ ...current, name: req.body?.name, logo: req.body?.logo }, current.id);
    state = {
      ...state,
      library: { ...state.library, teams: state.library.teams.map((item) => item.id === current.id ? team : item) },
    };
    state = { ...state, draft: syncDraftWithLibrary(state.draft) };
    saveState(state);
    return res.json(state);
  } catch (error) {
    return res.status(422).json({ error: error instanceof Error ? error.message : '更新战队失败' });
  }
});

app.delete('/api/library/teams/:id', (req, res) => {
  const current = state.library.teams.find((team) => team.id === req.params.id);
  if (!current) return res.status(404).json({ error: '未找到战队' });
  const draft = mapDraftTeams(state.draft, (team) => {
    if (team.libraryId !== current.id) return team;
    const { libraryId: _libraryId, ...snapshot } = team;
    return snapshot;
  });
  state = {
    ...state,
    library: { ...state.library, teams: state.library.teams.filter((team) => team.id !== current.id) },
    draft,
  };
  saveState(state);
  return res.json(state);
});

app.put('/api/library/maps/:id', (req, res) => {
  const current = state.library.maps.find((map) => map.id === req.params.id);
  if (!current) return res.status(404).json({ error: '未找到地图' });
  const updated = { ...current, image: String(req.body?.image || '').trim() };
  state = {
    ...state,
    library: { ...state.library, maps: state.library.maps.map((map) => map.id === current.id ? updated : map) },
  };
  state = { ...state, draft: syncDraftWithLibrary(state.draft) };
  saveState(state);
  return res.json(state);
});

app.get('/api/assets', (_req, res) => {
  const assets = fs.readdirSync(assetsDir)
    .filter((name) => /\.(png|jpe?g|webp|mp3|wav|ogg)$/i.test(name))
    .map((name) => ({ name, url: `/assets/${encodeURIComponent(name)}` }));
  res.json(assets);
});

app.post('/api/assets', (req, res) => {
  upload.single('asset')(req, res, (error) => {
    if (error) {
      if (error instanceof multer.MulterError && error.code === 'LIMIT_FILE_SIZE') {
        return res.status(413).json({ error: '文件超过服务器 20 MB 安全限制；图片会在上传前自动压缩至 9 MB 以下，音频文件不能超过 20 MB' });
      }
      return res.status(400).json({ error: '资源上传失败，请使用 PNG、JPEG、WebP、MP3、WAV 或 OGG 格式' });
    }
    if (!req.file) return res.status(400).json({ error: '只支持 PNG、JPEG、WebP、MP3、WAV 或 OGG；图片会在上传前自动压缩至 9 MB 以下，音频文件不能超过 20 MB' });
    return res.status(201).json({ name: req.file.filename, url: `/assets/${encodeURIComponent(req.file.filename)}` });
  });
});

app.post('/api/videos', (req, res) => {
  videoUpload.single('video')(req, res, (error) => {
    if (error) {
      if (error instanceof multer.MulterError && error.code === 'LIMIT_FILE_SIZE') {
        return res.status(413).json({ error: '视频文件不能超过 1 GB' });
      }
      return res.status(400).json({ error: '视频上传失败，请使用 MP4 或 WebM 格式' });
    }
    if (!req.file) return res.status(400).json({ error: '只支持 MP4 或 WebM 视频' });
    const mimeType = path.extname(req.file.filename).toLowerCase() === '.webm' ? 'video/webm' : 'video/mp4';
    return res.status(201).json({
      id: randomUUID(),
      name: normalizeUploadFilename(req.file.originalname),
      url: `/assets/videos/${encodeURIComponent(req.file.filename)}`,
      mimeType,
      sizeBytes: req.file.size,
      visible: true,
      muted: false,
    });
  });
});

app.post('/api/audio-cues/:cue/tracks', (req, res) => {
  const cue = req.params.cue;
  if (!isAudioCueKind(cue)) return res.status(404).json({ error: '未找到该音频分类' });
  if (state.audioCues[cue].length >= maxAudioCueTracks) {
    return res.status(409).json({ error: `每个音频分类最多保存 ${maxAudioCueTracks} 首` });
  }
  return audioCueUpload.single('track')(req, res, (error) => {
    if (error) {
      if (error instanceof multer.MulterError && error.code === 'LIMIT_FILE_SIZE') {
        return res.status(413).json({ error: '单个音频不能超过 20 MB' });
      }
      return res.status(400).json({ error: '音频上传失败，请使用 MP3、WAV 或 OGG 格式' });
    }
    if (!req.file) return res.status(400).json({ error: '只支持 MP3、WAV 或 OGG 音频' });
    const mimeType = audioCueMimeType(req.file.filename);
    if (!mimeType) return res.status(400).json({ error: '只支持 MP3、WAV 或 OGG 音频' });
    const track = {
      id: randomUUID(),
      name: normalizeUploadFilename(req.file.originalname) || '未命名音频',
      url: `/assets/${encodeURIComponent(req.file.filename)}`,
      mimeType,
      sizeBytes: req.file.size,
    };
    state = {
      ...state,
      audioCues: {
        ...state.audioCues,
        [cue]: [...state.audioCues[cue], track],
      },
    };
    saveState(state);
    emitAudioCues();
    return res.status(201).json({ track, audioCues: state.audioCues });
  });
});

app.post('/api/audio-cues/:cue/play', (req, res) => {
  const cue = req.params.cue;
  if (!isAudioCueKind(cue)) return res.status(404).json({ error: '未找到该音频分类' });
  const tracks = state.audioCues[cue];
  if (!tracks.length) return res.status(409).json({ error: '请先上传至少 1 首音频' });
  const random = req.body?.random === true;
  const trackId = String(req.body?.trackId || '').trim();
  const track = random
    ? tracks[Math.floor(Math.random() * tracks.length)]
    : tracks.find((item) => item.id === trackId);
  if (!track) return res.status(trackId ? 404 : 422).json({ error: trackId ? '未找到指定音频' : '请选择要播放的音频，或使用随机播放' });
  state = {
    ...state,
    audioCues: {
      ...state.audioCues,
      playback: {
        status: 'playing',
        cue,
        trackId: track.id,
        requestId: state.audioCues.playback.requestId + 1,
      },
    },
  };
  cancelAudioCueStopTimer();
  saveState(state);
  emitAudioCues();
  return res.json({ track, audioCues: state.audioCues });
});

app.post('/api/audio-cues/stop', (_req, res) => {
  if (state.audioCues.playback.status === 'idle') return res.json({ audioCues: state.audioCues });
  state = {
    ...state,
    audioCues: {
      ...state.audioCues,
      playback: {
        ...state.audioCues.playback,
        status: 'stopping',
        requestId: state.audioCues.playback.requestId + 1,
      },
    },
  };
  saveState(state);
  emitAudioCues();
  scheduleAudioCueStopCompletion(state.audioCues.playback.requestId);
  return res.json({ audioCues: state.audioCues });
});

app.post('/api/audio-cues/complete', (req, res) => {
  const requestId = Math.floor(Number(req.body?.requestId));
  if (Number.isInteger(requestId) && requestId === state.audioCues.playback.requestId && state.audioCues.playback.status !== 'idle') {
    state = {
      ...state,
      audioCues: {
        ...state.audioCues,
        playback: { status: 'idle', requestId },
      },
    };
    cancelAudioCueStopTimer();
    saveState(state);
    emitAudioCues();
  }
  return res.json({ audioCues: state.audioCues });
});

app.delete('/api/audio-cues/:cue/tracks/:trackId', (req, res) => {
  const cue = req.params.cue;
  if (!isAudioCueKind(cue)) return res.status(404).json({ error: '未找到该音频分类' });
  const tracks = state.audioCues[cue];
  if (!tracks.some((track) => track.id === req.params.trackId)) return res.status(404).json({ error: '未找到指定音频' });
  const currentPlayback = state.audioCues.playback;
  const removesPlayingTrack = currentPlayback.status !== 'idle' && currentPlayback.cue === cue && currentPlayback.trackId === req.params.trackId;
  state = {
    ...state,
    audioCues: {
      ...state.audioCues,
      [cue]: tracks.filter((track) => track.id !== req.params.trackId),
      playback: removesPlayingTrack
        ? { ...currentPlayback, status: 'stopping', requestId: currentPlayback.requestId + 1 }
        : currentPlayback,
    },
  };
  saveState(state);
  emitAudioCues();
  if (removesPlayingTrack) scheduleAudioCueStopCompletion(state.audioCues.playback.requestId);
  return res.json({ audioCues: state.audioCues });
});

app.post('/api/publish', (_req, res) => {
  const show = _req.body?.show === true && (_req.body.visibilityEpoch === undefined || _req.body.visibilityEpoch === visibilityEpoch);
  const validation = readiness();
  if (!validation.valid) return res.status(422).json(validation);
  if (validation.warnings.length && materialConfirmations.get(_req.body.warningToken) !== validation.contentToken) return res.status(409).json({ ...validation, errors: ['当前内容缺少图片素材，请确认提醒后再上屏。'], requiresAssetConfirmation: true });
  materialConfirmations.delete(_req.body.warningToken);
  cancelBpPlayback();
  state = {
    ...state,
    holdingCountdown: {
      ...state.holdingCountdown,
      configuredSeconds: state.draft.holding.countdownDurationSeconds,
    },
    previousLive: structuredClone(state.live),
    live: {
      ...structuredClone(state.draft),
      revision: (state.live.revision || 0) + 1,
      visible: show,
      bpPlayback: { ...defaultBpPlayback(), runId: state.live.bpPlayback?.runId || 0 },
    },
  };
  if (show && state.live.template === 'bp') {
    scheduleBpPlayback();
    emitHoldingCountdown();
    return res.json(state.live);
  }
  saveState(state);
  emitLive();
  emitHoldingCountdown();
  return res.json(state.live);
});

app.post('/api/live/show', (_req, res) => {
  if (_req.body?.visibilityEpoch !== undefined && _req.body.visibilityEpoch !== visibilityEpoch) return res.json(state.live);
  if (state.live.visible) return res.json(state.live);
  state = { ...state, live: { ...state.live, visible: true } };
  saveState(state);
  emitLive();
  if (state.live.template === 'bp' && state.live.bpPlayback.phase === 'hidden') scheduleBpPlayback();
  res.json(state.live);
});

app.post('/api/live/hide', (_req, res) => {
  visibilityEpoch += 1;
  cancelBpPlayback();
  const { animateIndex: _animateIndex, ...bpPlayback } = state.live.bpPlayback;
  state = {
    ...state,
    live: {
      ...state.live,
      visible: false,
      bpPlayback: { ...bpPlayback, playing: false, audioSuppressed: true },
    },
  };
  emitLive();
  emitRuntime();
  try { saveState(state); res.json(state.live); }
  catch (error) {
    console.error('画面已隐藏，但状态写入失败。', error);
    res.json({ ...state.live, persistenceWarning: '画面已隐藏，但状态未能写入磁盘。请检查目录权限，重启前重新核对输出。' });
  }
});

app.post('/api/live/restore', (_req, res) => {
  if (!state.previousLive) return res.status(409).json({ error: '没有可恢复的上一版本' });
  if (_req.body?.expectedPreviousRevision !== undefined && _req.body.expectedPreviousRevision !== state.previousLive.revision) return res.status(409).json({ error: '上一版本已变化，请重新打开恢复确认后再操作。' });
  cancelBpPlayback();
  state = {
    ...state,
    live: {
      ...structuredClone(state.previousLive),
      visible: state.previousLive.visible && (_req.body?.visibilityEpoch === undefined || _req.body.visibilityEpoch === visibilityEpoch),
      bpPlayback: { ...defaultBpPlayback(), ...state.previousLive.bpPlayback, playing: false, audioSuppressed: true, animateIndex: undefined },
    },
    previousLive: null,
  };
  saveState(state);
  emitLive();
  res.json(state.live);
});

app.post('/api/bp/replay', (_req, res) => {
  if (_req.body?.visibilityEpoch !== undefined && _req.body.visibilityEpoch !== visibilityEpoch) return res.json(state.live);
  if (state.live.template !== 'bp') return res.status(409).json({ error: '当前直播模板不是地图 BP' });
  state = { ...state, live: { ...state.live, visible: true } };
  scheduleBpPlayback();
  res.json(state.live);
});

app.post('/api/holding/countdown/start', (_req, res) => {
  const seconds = readHoldingCountdownSeconds(_req.body?.seconds, state.holdingCountdown.configuredSeconds);
  if (seconds.error) return res.status(422).json({ error: seconds.error });
  state = {
    ...state,
    holdingCountdown: startHoldingCountdown(
      state.holdingCountdown,
      seconds.value,
    ),
  };
  saveState(state);
  emitHoldingCountdown();
  scheduleHoldingCountdownCompletion();
  res.json(state.holdingCountdown);
});

app.post('/api/holding/countdown/pause', (_req, res) => {
  if (state.holdingCountdown.status !== 'running') return res.status(409).json({ error: '倒计时当前未运行' });
  cancelHoldingCountdownTimer();
  state = { ...state, holdingCountdown: pauseHoldingCountdown(state.holdingCountdown) };
  saveState(state);
  emitHoldingCountdown();
  res.json(state.holdingCountdown);
});

app.post('/api/holding/countdown/resume', (_req, res) => {
  if (state.holdingCountdown.status !== 'paused' || state.holdingCountdown.remainingSeconds <= 0) {
    return res.status(409).json({ error: '倒计时当前无法继续' });
  }
  state = { ...state, holdingCountdown: resumeHoldingCountdown(state.holdingCountdown) };
  saveState(state);
  emitHoldingCountdown();
  scheduleHoldingCountdownCompletion();
  res.json(state.holdingCountdown);
});

app.post('/api/holding/countdown/reset', (_req, res) => {
  const seconds = readHoldingCountdownSeconds(_req.body?.seconds, state.holdingCountdown.configuredSeconds);
  if (seconds.error) return res.status(422).json({ error: seconds.error });
  cancelHoldingCountdownTimer();
  state = {
    ...state,
    holdingCountdown: resetHoldingCountdown(
      state.holdingCountdown,
      seconds.value,
    ),
  };
  saveState(state);
  emitHoldingCountdown();
  res.json(state.holdingCountdown);
});

app.post('/api/export/png', async (req, res) => {
  let browser;
  try {
    const chromium = await requireExportChromium();
    browser = await chromium.launch({ headless: true });
    const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
    const mode = req.body?.mode === 'draft' ? 'draft' : 'live';
    await page.goto(`http://127.0.0.1:${port}/render/live?capture=1&mode=${mode}`, { waitUntil: 'networkidle' });
    await page.evaluate(() => document.fonts?.ready);
    const fileName = `cspl-${mode}-${new Date().toISOString().replace(/[:.]/g, '-')}.png`;
    const filePath = path.join(exportDir, fileName);
    await page.screenshot({ path: filePath, animations: 'disabled' });
    return res.json({ fileName, filePath, viewUrl: `/api/exports/${fileName}`, downloadUrl: `/api/exports/${fileName}?download=1` });
  } catch (error) {
    return res.status(500).json({ error: error instanceof Error ? error.message : 'PNG 导出失败，请先运行 npm run export:install' });
  } finally { if (browser) await browser.close(); }
});
app.get('/api/exports/:fileName', (req, res) => {
  const name = req.params.fileName;
  if (!/^cspl-(draft|live)-[a-zA-Z0-9-]+\.png$/.test(name)) return res.status(404).json({ error: '未找到导出图片' });
  const file = path.join(exportDir, name);
  if (!fs.existsSync(file)) return res.status(404).json({ error: '导出图片已不存在，请重新导出。' });
  if (req.query.download === '1') return res.download(file, name);
  return res.sendFile(file);
});

if (legacy) io.on('connection', (socket) => {
  if (socket.handshake.auth?.role === 'output') { outputClients.add(socket.id); emitRuntime(); }
  socket.on('disconnect', () => { if (outputClients.delete(socket.id)) emitRuntime(); });
  void runtimeStatus().then((runtime) => socket.emit('state:runtime', runtime));
  socket.emit('state:live', state.live);
  socket.emit('state:holding-countdown', state.holdingCountdown);
  socket.emit('state:audio-cues', state.audioCues);
});

app.use((error, _req, res, _next) => {
  console.error(error);
  res.status(500).json({ error: '本地操作失败，请检查安装目录是否可写及服务日志。用户输入仍保留在页面。' });
});

if (!legacy) {
  app.get('/render/live',(_req,res)=>res.sendFile(path.join(dist,'output.html')));
  app.get('/studio',(_req,res)=>res.sendFile(path.join(dist,'index.html')));
  app.use(express.static(dist, {
    index: false,
    setHeaders(res, file) {
      // Only Vite's fingerprinted masks and fonts. Never persist event media or live state.
      if (path.dirname(file) === path.join(dist, 'ui') &&
          /^(?:holding-(?:storm|ink|foreground)-[\w-]+\.png|[\w-]+-[\w-]{8}\.woff2)$/.test(path.basename(file)))
        res.setHeader('Cache-Control', 'private, max-age=86400, immutable');
    },
  }));
} else if (dev) {
  const { createServer } = await import('vite');
  const vite = await createServer({ server: { middlewareMode: true }, appType: 'spa' });
  app.use(vite.middlewares);
} else {
  app.use(express.static(dist));
  app.use((req, res, next) => {
    if (req.path.startsWith('/api') || req.path.startsWith('/assets')) return next();
    return res.sendFile(path.join(dist, 'index.html'));
  });
}

scheduleHoldingCountdownCompletion();

const exportRuntime = legacy ? await getExportRuntimeStatus() : {ready:true};
if (!exportRuntime.ready) console.warn(exportRuntime.message);

if(!legacy){
  process.parentPort?.on('message', ({ data }) => {
    if (data.type === 'abort-start') process.exit(1);
    if (data.type === 'stop-service') {
      const code = stopService(data.idleOnly);
      if (code) process.parentPort.postMessage({ type: 'stop-rejected', code });
    }
  });
  process.parentPort?.postMessage({type:'ready', libraryId})
}
else httpServer.listen(port, '127.0.0.1', () => {
  console.log(`CSPL graphics server: http://127.0.0.1:${port}/control`);
  console.log(`OBS Browser Source: http://127.0.0.1:${port}/render/live`);
  if (process.platform === 'win32' && process.argv.includes('--open')) {
    const browser = spawn('explorer.exe', [`http://127.0.0.1:${port}/control`], { windowsHide: true, stdio: 'ignore' });
    browser.on('error', () => console.warn('请在浏览器中打开上方控制台地址。'));
    browser.unref();
  }
});
