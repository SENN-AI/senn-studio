// 0.3 旧版浏览器控制页，仅用于隔离兼容测试（npm run test:legacy），非桌面端主入口。
import { createContext, useContext, useId, type CSSProperties } from 'react';
import type { Brand, Card } from './director/model';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { ChangeEvent, KeyboardEvent } from 'react';
import { createRoot } from 'react-dom/client';
import { useRemoteState } from './use-remote-state.js';
import { activeTodayMatches, savedDraftFingerprint } from './shared/draft-content.mjs';
import { Ban } from 'lucide-react';
import { applyImportedBpToDraft, createBpImportExample, parseBpImport, type ImportedBpConfig, type ImportedBpTeamIds, type ImportedBpTeams } from './shared/bp-import.js';
import { getLiveActionUiState, getTemplateContentSummary, isDraftSynced } from './shared/control-workflow.js';
import { readPayload } from './shared/http.js';
import { formatMegabytes, prepareImageForUpload, shouldCompressImage } from './shared/image-upload.js';
import { ensureStateLibrary, teamSnapshot } from './shared/library.js';
import { buildControlPreviewData } from './shared/preview.js';
import { createLatestTaskQueue } from './shared/save-queue.js';
import { HelpPanel, PreparationPanel, ProductDialog, type ProductView } from './product-panels.js';
import {
  BP_FINALE_HOLD_MS,
  BP_INTRO_STAGE_MS,
  MAX_BP_AUDIO_TRACKS,
  applyTodayMatchToHolding,
  beginBpPlayback,
  createBpModePatch,
  createDefaultBpPlayback,
  deriveBpCards,
  enterBpCardsStage,
  enterBpMatchupStage,
  getBpAudioResumeTime,
  getBpRevealSchedule,
  getVisibleHoldingVideos,
  isHoldingVideoVisible,
  replaceOrSwapBpMap,
  selectRandomBpAudioTrack,
  setTodayMatchAsCurrent,
  toggleHoldingVideoVisibility,
} from './shared/state.js';
import type {
  AudioCueKind,
  AudioCueState,
  AudioCueTrack,
  BpAudioTrack,
  BpConfig,
  BpMapSlot,
  BpPlayback,
  GraphicDraft,
  GraphicState,
  HoldingConfig,
  HoldingCountdown,
  HoldingMatch,
  HoldingVideo,
  LibraryMap,
  LibraryState,
  LibraryTeam,
  Match,
  Team,
  TemplateName,
} from './shared/state.js';
import '@fontsource/barlow-condensed/latin-400.css';
import '@fontsource/barlow-condensed/latin-500.css';
import '@fontsource/barlow-condensed/latin-600.css';
import '@fontsource/barlow-condensed/latin-700.css';
import '@fontsource/barlow-condensed/latin-800.css';
import '@fontsource-variable/noto-sans-sc/wght.css';
import { useHoldingSeconds } from './shared/use-holding-seconds';
import './styles.css';
import { teamLabel } from './season/model';
import { Mark, PrintVeto, useFit } from './s16/PrintGraphic';
import { PosterBoard } from './s16/PosterBoard';
import './today-layout.css';
import './motion.css';

const API = '';
const BP_CARD_ANIMATION_CLEAR_MS = 650;
const templateLabels: Record<TemplateName, string> = {
  today: '赛程预告',
  matchup: '本场对阵',
  bp: '地图 BP',
  holding: '中场挂机',
};
const workflowTemplates: TemplateName[] = ['today', 'matchup', 'bp', 'holding'];
const templateDescriptions: Record<TemplateName, string> = { today: '当天 1–4 场比赛', matchup: '双方、时间与赛制', bp: '禁选地图与阵营', holding: '中场视频与计时' };

const seasonContext=createContext('CSPL S15');
export type RenderData = GraphicDraft & {
 brand?:Brand; card?:Card;
  revision?: number;
  visible?: boolean;
  bpPlayback?: BpPlayback;
  holdingCountdown?: HoldingCountdown;
};
type UploadPhase = 'compressing' | 'uploading';
type UploadResult = { url: string; compressed: boolean; originalBytes: number; finalBytes: number };
type UploadAsset = (file: File, onPhase?: (phase: UploadPhase) => void) => Promise<UploadResult>;
type UploadVideo = (file: File) => Promise<HoldingVideo>;
type UploadAudioCueTrack = (cue: AudioCueKind, file: File) => Promise<AudioCueTrack>;
type SaveStatus = 'saving' | 'saved' | 'error';
type NoticeKind = 'success' | 'error';
type Notice = { text: string; kind: NoticeKind };
type ShowMessage = (message: string, kind?: NoticeKind) => void;
type RegisterUnsaved = (id: string, actions?: { save: () => Promise<void>; discard: () => void }) => void;
const MAX_HOLDING_VIDEOS = 20;
const MAX_HOLDING_VIDEO_BYTES = 1024 * 1024 * 1024;
const HOLDING_VIDEO_FADE_MS = 180;
const MAX_AUDIO_CUE_TRACKS = 100;
const MAX_AUDIO_CUE_BYTES = 20 * 1024 * 1024;
const AUDIO_CUE_FADE_IN_MS = 650;
const AUDIO_CUE_FADE_OUT_MS = 900;
const AUDIO_CUE_API_RESTART_MESSAGE = '音频控制台接口尚未加载。请停止服务并在源码目录运行 npm run build，重新启动后刷新页面。';

function App() {
  return window.location.pathname.startsWith('/render') ? <RenderApp /> : <ControlApp />;
}

function normalizeAudioCueApiError(error: unknown) {
  return error instanceof Error && /\b404\b/.test(error.message)
    ? new Error(AUDIO_CUE_API_RESTART_MESSAGE)
    : error;
}

function RenderApp() {
  const { state, loadError, retry } = useRemoteState();
  if (!state) return <div className="loading-screen">{loadError || '加载 CSPL 图形…'}{loadError && <button onClick={retry}>重试读取</button>}</div>;
  const query = new URLSearchParams(window.location.search);
  const source = query.get('mode') === 'draft' ? state.draft : state.live;
  const capture = query.get('capture') === '1';
  const draftCountdown: HoldingCountdown = {
    status: 'idle',
    configuredSeconds: state.draft.holding.countdownDurationSeconds,
    remainingSeconds: state.draft.holding.countdownDurationSeconds,
    endsAt: 0,
    revision: 0,
  };
  const baseData: RenderData = {
    ...source,
    holdingCountdown: query.get('mode') === 'draft' ? draftCountdown : state.holdingCountdown,
  };
  const data: RenderData = capture && source.template === 'bp'
    ? { ...baseData, bpPlayback: { phase: 'complete', revealedCount: 7, playing: false, runId: (source as RenderData).bpPlayback?.runId ?? 0, cardDelays: [], startedAt: 0 } }
    : baseData;
  const preview = query.get('mode') === 'draft';
  return <><GraphicRenderer data={data} visible={capture || preview || data.visible !== false} capture={capture} preview={preview} />{!capture && !preview && <AudioCuePlayer audioCues={state.audioCues} />}</>;
}

export function ControlApp() {
  const { state, setState, connected, serviceConnected, audioCueApiAvailable, runtime, loadError, retry, conflict, resolveConflict, dirty, markDraftDirty, acknowledgeDraft } = useRemoteState();
  const [activeView, setActiveView] = useState<ProductView>('prepare');
  const [prepareStep, setPrepareStep] = useState<number | undefined>();
  const viewInitialized = useRef(false);
  const [dialog, setDialog] = useState<'warnings' | 'restore' | 'stop' | 'unsaved' | null>(null);
  const [issueTarget, setIssueTarget] = useState<{ path: string; section: string } | null>(null);
  const [readiness, setReadiness] = useState<{ issues: Array<{ path: string; message: string; section: string }>; warnings: Array<{ path: string; message: string; section: string }>; contentToken: string; warningToken: string } | null>(null);
  const pendingPublish = useRef<{ show: boolean; epoch: number; sequence: number } | null>(null);
  const [exportBusy, setExportBusy] = useState(false);
  const [exportResult, setExportResult] = useState<{ viewUrl: string; downloadUrl: string } | null>(null);
  const unsavedTeams = useRef(new Map<string, { save: () => Promise<void>; discard: () => void }>());
  const nextView = useRef<ProductView>('templates');
  const [notice, setNotice] = useState<Notice | null>(null);
  const [saveStatus, setSaveStatus] = useState<SaveStatus>('saved');
  const [previewMode, setPreviewMode] = useState<'draft' | 'live'>('draft');
  const [expandedOutput, setExpandedOutput] = useState(false);
  const [liveActionBusy, setLiveActionBusy] = useState(false);
  const [bpPreview, setBpPreview] = useState<BpPlayback>({ phase: 'complete', revealedCount: 7, playing: false, runId: 0, cardDelays: [], startedAt: 0 });
  const saveRequestRef = useRef(0);
  const liveActionInFlightRef = useRef(false);
  const saveQueueRef = useRef<ReturnType<typeof createLatestTaskQueue<GraphicDraft>> | null>(null);
  if (!saveQueueRef.current) saveQueueRef.current = createLatestTaskQueue<GraphicDraft>();
  const visibilityEpochRef = useRef(0);
  const hideSequenceRef = useRef(0);
  if (runtime) visibilityEpochRef.current = runtime.visibilityEpoch;
  const draft = state?.draft;
  const countdownRemainingSeconds = useHoldingSeconds(state?.holdingCountdown);
  useEffect(() => {
    if (!issueTarget || activeView !== 'templates') return;
    let frame = requestAnimationFrame(() => {
      document.getElementById(`${issueTarget.section}-tab`)?.click();
      frame = requestAnimationFrame(() => {
        const holdingSlot = issueTarget.path.match(/^holding\.matches\.(\d+)\./)?.[1];
        if (holdingSlot) document.getElementById(`holding-match-${holdingSlot}-tab`)?.click();
        frame = requestAnimationFrame(() => {
          const target = document.querySelector<HTMLElement>(`[data-field="${issueTarget.path}"]`) || document.getElementById(`${issueTarget.section}-panel`)?.querySelector<HTMLElement>('input, select, textarea');
          target?.focus(); target?.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
          setIssueTarget(null);
        });
      });
    });
    return () => cancelAnimationFrame(frame);
  }, [issueTarget, activeView, draft?.template]);
  useEffect(() => {
    const beforeUnload = (event: BeforeUnloadEvent) => { if (unsavedTeams.current.size || dirty.current) { event.preventDefault(); event.returnValue = ''; } };
    window.addEventListener('beforeunload', beforeUnload);
    return () => window.removeEventListener('beforeunload', beforeUnload);
  }, []);
  useEffect(() => {
    if (!state || viewInitialized.current) return;
    viewInitialized.current = true;
    const stored = location.hash.slice(1) as ProductView;
    const initialView = ['prepare', 'templates', 'library', 'help'].includes(stored) ? stored : state.library.teams.length || state.draft.todayMatches.some((m) => m.teamA.name || m.teamB.name) || state.onboarding.skipped || state.onboarding.completed ? 'templates' : 'prepare';
    setActiveView(initialView);
    history.replaceState(null, '', `#${initialView}`);
  }, [state]);
  const navigate = (view: ProductView) => {
    if (view !== activeView && unsavedTeams.current.size) { nextView.current = view; setDialog('unsaved'); return; }
    setActiveView(view); history.replaceState(null, '', `#${view}`); window.scrollTo(0, 0);
  };

  const showMessage = useCallback((text: string, kind: NoticeKind = 'success') => {
    setNotice({ text, kind });
  }, []);

  useEffect(() => {
    if (!notice || notice.kind === 'error') return;
    const timer = window.setTimeout(() => setNotice((current) => current === notice ? null : current), 3500);
    return () => window.clearTimeout(timer);
  }, [notice]);

  const queueDraftSave = useCallback((snapshot: GraphicDraft) => {
    const requestId = ++saveRequestRef.current;
    setSaveStatus('saving');
    const task = saveQueueRef.current!.enqueue(async () => {
      const normalized = await readPayload(await fetch(`${API}/api/state/draft`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(snapshot),
      }), '草稿保存失败') as GraphicDraft;
      if (saveRequestRef.current === requestId) {
        acknowledgeDraft(snapshot);
        setState((old) => old && savedDraftFingerprint(old.draft) === savedDraftFingerprint(snapshot) ? { ...old, draft: normalized } : old);
        setSaveStatus('saved');
      }
      return normalized;
    });
    return task.catch((error) => {
      if (saveRequestRef.current === requestId) {
        setSaveStatus('error');
        showMessage(error instanceof Error ? error.message : '草稿保存失败，请检查本地服务', 'error');
      }
      throw error;
    });
  }, [showMessage, setState]);

  useEffect(() => {
    if (!draft || !connected || !dirty.current || conflict) return;
    const timer = window.setTimeout(() => { void queueDraftSave(draft).catch(() => undefined); }, 180);
    return () => window.clearTimeout(timer);
  }, [draft, connected, conflict, queueDraftSave]);

  useEffect(() => {
    if (!bpPreview.playing) return;
    const runId = bpPreview.runId;
    const timers: number[] = [];
    const revealSchedule = getBpRevealSchedule(bpPreview.cardDelays);
    timers.push(window.setTimeout(() => {
      setBpPreview((current) => current.runId !== runId ? current : enterBpCardsStage(current));
    }, BP_INTRO_STAGE_MS));
    revealSchedule.forEach((revealAt, index) => {
      timers.push(window.setTimeout(() => {
        setBpPreview((current) => current.runId !== runId ? current : {
          ...current,
          phase: index === 6 ? 'complete' : 'cards',
          revealedCount: index + 1,
          playing: true,
          animateIndex: index,
        });
      }, revealAt));
      timers.push(window.setTimeout(() => {
        setBpPreview((current) => {
          if (current.runId !== runId || current.animateIndex !== index) return current;
          const { animateIndex: _animateIndex, ...settled } = current;
          return settled;
        });
      }, revealAt + BP_CARD_ANIMATION_CLEAR_MS));
    });
    const finaleAt = revealSchedule.at(-1)! + BP_CARD_ANIMATION_CLEAR_MS + BP_FINALE_HOLD_MS;
    timers.push(window.setTimeout(() => {
      setBpPreview((current) => current.runId !== runId ? current : enterBpMatchupStage(current));
    }, finaleAt));
    return () => timers.forEach((timer) => window.clearTimeout(timer));
  }, [bpPreview.runId]);

  useEffect(() => {
    if (!connected) {
      pendingPublish.current = null;
      hideSequenceRef.current += 1;
      setDialog(null);
    }
  }, [connected]);

  const hideOutput = async () => {
    if (!serviceConnected) { showMessage('服务未连接，无法发送隐藏命令。当前显示的是最后已知状态。', 'error'); return; }
    hideSequenceRef.current += 1;
    pendingPublish.current = null;
    setDialog(null);
    try {
      const live = await readPayload(await fetch('/api/live/hide', { method: 'POST' }));
      setState((old) => old ? { ...old, live } : old);
      showMessage(live.persistenceWarning || '隐藏命令已发送。草稿保持原样。', live.persistenceWarning ? 'error' : 'success');
      if (!state) retry();
    } catch (error) { showMessage(error instanceof Error ? error.message : '隐藏命令发送失败', 'error'); }
  };
  if (!state || !draft) return <div className="loading-screen"><h1>CSPL 控制台</h1><p role="alert">{notice?.text || (loadError ? '未能读取本地资料，请确认 CSPL 服务已启动，然后重试。持续失败时，请查看启动终端的错误信息，确认资料目录可读写。' : '正在读取本地资料…')}</p>{loadError && <><small>具体原因：{loadError}</small><button onClick={retry}>重试读取</button></>}<button disabled={!serviceConnected} onClick={() => { void hideOutput(); }}>隐藏画面</button></div>;

  const updateDraft = (patch: Partial<GraphicDraft>) => { if (!connected) return; markDraftDirty(); setReadiness(null); setNotice((old) => old?.text.startsWith('当前模板有必填项') ? null : old); setSaveStatus('saving'); setState((current) => current ? {
    ...current,
    draft: { ...current.draft, ...patch, season: 'CSPL S15' },
  } : current); };
  const updateMatch = (patch: Partial<Match>) => updateDraft({ match: { ...draft.match, ...patch }, ...(patch.bestOf && ['BO1', 'BO3', 'BO5'].includes(patch.bestOf) ? { bp: { ...draft.bp, mode: patch.bestOf as BpConfig['mode'] } } : {}) });
  const updateTeam = (side: 'teamA' | 'teamB', team: Team) => updateMatch({ [side]: team });
  const updateBp = (patch: Partial<BpConfig>) => updateDraft({ bp: { ...draft.bp, ...patch } });
  const updateBpMode = (mode: BpConfig['mode']) => updateDraft(createBpModePatch(draft, mode));
  const updateBpMap = (index: number, map: BpMapSlot) => updateBp({ maps: replaceOrSwapBpMap(draft.bp.maps, index, map) });
  const applyBpImport = (config: ImportedBpConfig, teamIds: ImportedBpTeamIds, teams: ImportedBpTeams) => { markDraftDirty(); setState((current) => {
    if (!current) return current;
    return {
      ...current,
      draft: applyImportedBpToDraft(current.draft, current.library, config, teamIds, teams),
    };
  }); };
  const updateTodayMatch = (index: number, patch: Partial<Match>) => updateDraft({ todayMatches: draft.todayMatches.map((item, itemIndex) => itemIndex === index ? { ...item, ...patch } : item) });
  const updateTodayTeam = (index: number, side: 'teamA' | 'teamB', team: Team) => updateTodayMatch(index, { [side]: team });
  const selectTodayMatchAsCurrent = (index: number) => {
    markDraftDirty();
    setState((current) => current ? { ...current, draft: { ...setTodayMatchAsCurrent(current.draft, index), template: 'matchup' } } : current);
    navigate('templates');
    showMessage(`已将今日第 ${index + 1} 场设为本场。请核对 BP 地图和选边，原配置已保留。`);
  };
  const updateHolding = (patch: Partial<HoldingConfig>) => updateDraft({ holding: { ...draft.holding, ...patch } });
  const updateHoldingMatch = (index: number, patch: Partial<HoldingMatch>) => updateHolding({
    matches: draft.holding.matches.map((item, itemIndex) => itemIndex === index ? { ...item, ...patch } : item),
  });
  const updateHoldingTeam = (index: number, side: 'teamA' | 'teamB', team: Team) => updateHoldingMatch(index, { [side]: team });
  const importTodayMatchToHolding = (holdingIndex: number, todayIndex: number) => {
    markDraftDirty();
    setState((current) => current ? {
      ...current,
      draft: {
        ...current.draft,
        holding: applyTodayMatchToHolding(current.draft.holding, holdingIndex, current.draft.todayMatches[todayIndex]),
      },
    } : current);
    showMessage(`已将今日第 ${todayIndex + 1} 场带入挂机第 ${holdingIndex + 1} 场，原时间与比分已保留`);
  };

  const uploadAsset: UploadAsset = async (file, onPhase) => {
    const isImage = file.type.startsWith('image/');
    if (isImage && shouldCompressImage(file)) onPhase?.('compressing');
    const prepared = isImage
      ? await prepareImageForUpload(file)
      : { file, compressed: false, originalBytes: file.size, finalBytes: file.size };
    onPhase?.('uploading');
    const form = new FormData();
    form.append('asset', prepared.file);
    const payload = await readPayload(await fetch(`${API}/api/assets`, { method: 'POST', body: form }), '资源上传失败');
    return {
      url: payload.url,
      compressed: prepared.compressed,
      originalBytes: prepared.originalBytes,
      finalBytes: prepared.finalBytes,
    };
  };

  const uploadVideo: UploadVideo = async (file) => {
    const form = new FormData();
    form.append('video', file);
    return readPayload(await fetch(`${API}/api/videos`, { method: 'POST', body: form }), '视频上传失败') as Promise<HoldingVideo>;
  };

  const uploadAudioCueTrack: UploadAudioCueTrack = async (cue, file) => {
    const form = new FormData();
    form.append('track', file);
    try {
      const payload = await readPayload(await fetch(`${API}/api/audio-cues/${cue}/tracks`, { method: 'POST', body: form }), '音频上传失败') as { track: AudioCueTrack; audioCues: AudioCueState };
      setState((current) => current ? { ...current, audioCues: payload.audioCues } : current);
      return payload.track;
    } catch (error) {
      throw normalizeAudioCueApiError(error);
    }
  };

  const postAction = async (path: string, body?: unknown) => readPayload(await fetch(`${API}${path}`, {
    method: 'POST',
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  }));

  const runAudioCueAction = async (method: 'POST' | 'DELETE', path: string, body?: unknown) => {
    try {
      const payload = await readPayload(await fetch(`${API}${path}`, {
        method,
        headers: body ? { 'Content-Type': 'application/json' } : undefined,
        body: body ? JSON.stringify(body) : undefined,
      }), '音频操作失败') as { audioCues: AudioCueState };
      if (!payload.audioCues) throw new Error('音频操作未返回最新状态');
      setState((current) => current ? { ...current, audioCues: payload.audioCues } : current);
      return payload.audioCues;
    } catch (error) {
      throw normalizeAudioCueApiError(error);
    }
  };

  const runLiveAction = async (path: string, success: string) => {
    if (!connected || liveActionInFlightRef.current) return;
    liveActionInFlightRef.current = true;
    setLiveActionBusy(true);
    try {
      const payload = await postAction(path, { visibilityEpoch: visibilityEpochRef.current, ...(path === '/api/live/restore' ? { expectedPreviousRevision: state.previousLive?.revision } : {}) });
      setState((current) => current ? {
        ...current,
        live: payload,
        previousLive: path === '/api/live/restore' ? undefined : current.previousLive,
      } : current);
      showMessage(success);
    } catch (error) {
      showMessage(error instanceof Error ? error.message : '操作失败', 'error');
    } finally {
      liveActionInFlightRef.current = false;
      setLiveActionBusy(false);
    }
  };

  const sendPublishedDraft = async (show: boolean, epoch: number, warningToken?: string, sequence = hideSequenceRef.current) => {
    if (sequence !== hideSequenceRef.current) return;
    const saved = await readPayload(await fetch('/api/state')) as GraphicState;
    const alreadySynced = isDraftSynced(saved.draft, saved.live);
    const payload = alreadySynced
      ? await postAction(show ? '/api/live/show' : '/api/live/hide', { visibilityEpoch: epoch })
      : await postAction('/api/publish', { show, visibilityEpoch: epoch, warningToken });
    setState((current) => current ? { ...current, live: payload, previousLive: alreadySynced ? current.previousLive : structuredClone(saved.live) } : current);
    showMessage(payload.visible ? '显示命令已发送，请检查 OBS 画面。' : '播出版本已更新，画面保持隐藏。');
  };
  const publishDraftToObs = async (show: boolean) => {
    if (!connected || liveActionInFlightRef.current) return;
    liveActionInFlightRef.current = true;
    setLiveActionBusy(true);
    const epoch = visibilityEpochRef.current;
    const sequence = hideSequenceRef.current;
    try {
      await queueDraftSave(draft);
      await saveQueueRef.current!.idle();
      if (sequence !== hideSequenceRef.current) return;
      const checked = await readPayload(await fetch(`/api/readiness?template=${draft.template}`));
      setReadiness(checked);
      if (!checked.valid) { showMessage('当前模板有必填项需要修正，请点击下方问题定位。', 'error'); return; }
      if (checked.warnings.length) { pendingPublish.current = { show, epoch, sequence }; setDialog('warnings'); return; }
      await sendPublishedDraft(show, epoch, undefined, sequence);
    } catch (error) {
      showMessage(error instanceof Error ? error.message : show ? '同步并显示失败' : '仅同步失败', 'error');
    } finally {
      liveActionInFlightRef.current = false;
      setLiveActionBusy(false);
    }
  };

  const runCountdownAction = async (action: 'start' | 'pause' | 'resume' | 'reset', success: string, seconds?: number) => {
    try {
      const holdingCountdown = await postAction(`/api/holding/countdown/${action}`, seconds === undefined ? undefined : { seconds });
      setState((current) => current ? { ...current, holdingCountdown } : current);
      showMessage(success);
    } catch (error) {
      showMessage(error instanceof Error ? error.message : '倒计时操作失败', 'error');
    }
  };

  const mutateLibrary = async (method: string, path: string, body?: unknown) => {
    if (!connected) throw new Error('服务未连接，请恢复连接后重试。');
    if (dirty.current) await queueDraftSave(draft);
    await saveQueueRef.current!.idle();
    const payload = await readPayload(await fetch(`${API}${path}`, {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    }));
    dirty.current = false;
    setReadiness(null);
    setState(ensureStateLibrary(payload));
    return payload as GraphicState;
  };

  const exportPng = async () => {
    if (exportBusy) return;
    setExportBusy(true); setExportResult(null);
    try {
      if (previewMode === 'draft') { await queueDraftSave(draft); await saveQueueRef.current!.idle(); }
      const payload = await postAction('/api/export/png', { mode: previewMode });
      setExportResult(payload);
      showMessage('PNG 已导出，可查看或下载图片。');
    } catch (error) {
      showMessage(error instanceof Error ? error.message : '导出失败', 'error');
    } finally { setExportBusy(false); }
  };

  const saveGuide = async (patch: object) => {
    try {
      const onboarding = await readPayload(await fetch('/api/onboarding', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(patch) }));
      setState((old) => old ? { ...old, onboarding } : old);
    } catch (error) { showMessage(error instanceof Error ? error.message : '引导记录保存失败', 'error'); }
  };
  const jumpToIssue = (issue: { path: string; section: string }) => {
    setDialog(null);
    navigate('templates');
    const template = issue.path.startsWith('today') ? 'today' : issue.path.startsWith('holding') ? 'holding' : issue.path.startsWith('bp') || draft.template === 'bp' ? 'bp' : 'matchup';
    updateDraft({ template });
    setIssueTarget(issue);
  };

  const draftSynced = isDraftSynced(draft, state.live);
  const saveStatusLabel = saveStatus === 'saving' ? '保存中…' : saveStatus === 'error' ? '保存失败' : '已保存';
  const syncStatusLabel = draftSynced ? '当前模板已同步' : '当前模板有待上屏修改';
  const liveActionUi = getLiveActionUiState({ connected, busy: liveActionBusy, draftSynced, liveVisible: state.live.visible });
  const editingOnAir = state.live.visible && draftSynced;
  const countdownStatusLabel = { idle: '未开始', running: '运行中', paused: '已暂停', complete: '已归零' }[state.holdingCountdown.status];

  const todayEditor = <TodayEditor draft={draft} library={state.library} updateCount={(todayMatchCount) => updateDraft({ todayMatchCount })} updateMatch={updateTodayMatch} updateTeam={updateTodayTeam} setCurrentMatch={selectTodayMatchAsCurrent} />;
  return <div className="console-shell product-console">
    <header className="console-header">
      <div className="console-brand"><span className="brand-slashes" aria-hidden="true">///</span><h1>CSPL <span>导播台</span></h1></div>
      <nav className="console-view-tabs" aria-label="主要工作区">{([['prepare', '开播准备'], ['templates', '直播台'], ['library', '资料库'], ['help', '设置与帮助']] as const).map(([view, label]) => <button key={view} aria-current={activeView === view ? 'page' : undefined} className={activeView === view ? 'active' : ''} onClick={() => navigate(view)}>{label}</button>)}</nav>
      <div className="console-statuses"><span className={`status-chip ${connected ? 'is-ok' : serviceConnected ? 'is-saving' : 'is-error'}`}>{connected ? '服务已连接' : serviceConnected ? '资料待确认' : '服务未连接'}</span><button className="global-hide" onClick={() => { void hideOutput(); }}>隐藏画面</button></div>
    </header>
    {!connected && !conflict && <div className="connection-banner" role="alert"><strong>{serviceConnected ? "编辑与上屏已暂停；隐藏画面仍可用。" : "服务未连接，无法发送控制命令。"}最后读取的状态可能已过期。</strong><p>{loadError || '正在重新连接并读取完整状态…'}</p><button onClick={retry}>重试连接</button></div>}
    {notice && <div className={`product-notice toast ${notice.kind === 'error' ? 'is-error' : ''}`} role={notice.kind === 'error' ? 'alert' : 'status'}>{notice.text}</div>}
    <fieldset className="workspace-fieldset" disabled={!connected || liveActionBusy}>
    {activeView === 'prepare' && <PreparationPanel prepareMatch={() => selectTodayMatchAsCurrent(0)} state={state} initialStep={prepareStep} connected={connected} outputUrl={runtime?.outputUrl || `${location.origin}/render/live`} navigate={navigate} saveGuide={saveGuide} addTeam={async (name) => { await mutateLibrary('POST', '/api/library/teams', { name, logo: '' }); }}>{todayEditor}</PreparationPanel>}
    {activeView === 'library' && <LibraryPanel library={state.library} uploadAsset={uploadAsset} mutateLibrary={mutateLibrary} setMessage={showMessage} registerUnsaved={(id, actions) => { if (actions) unsavedTeams.current.set(id, actions); else unsavedTeams.current.delete(id); }} />}
    {activeView === 'help' && <HelpPanel runtime={runtime} state={state} connected={connected} serviceConnected={serviceConnected} reopenGuide={() => { setPrepareStep(undefined); void saveGuide({ skipped: false }); navigate('prepare'); }} stopService={() => setDialog('stop')} />}
    {activeView === 'templates' && <>
      <div className="current-match-strip"><div><span className="page-kicker">当前比赛</span><strong>{draft.match.teamA.name || '待选择左方'} <em>vs</em> {draft.match.teamB.name || '待选择右方'}</strong></div><span className="match-meta">{draft.match.time || '待填时间'}<i />{draft.match.bestOf}</span><button className="quiet-button" onClick={() => { setPrepareStep(2); updateDraft({ template: 'today' }); navigate('prepare'); }}>选择下一场 →</button></div>
      <div className="template-picker" aria-label="选择上屏内容"><span className="picker-label">准备上屏</span><div className="template-tabs">{workflowTemplates.map((key, index) => <button key={key} aria-pressed={draft.template === key} className={draft.template === key ? 'active' : ''} onClick={() => updateDraft({ template: key })}><span className="template-number">0{index + 1}</span><span><strong>{templateLabels[key]}</strong><small>{templateDescriptions[key]}</small></span></button>)}</div></div>
      <main className="console-grid">
        <section className="editor-panel">
          <div className="panel-title"><div><h2>{templateLabels[draft.template]}</h2><p>编辑内容自动保存，确认后再上屏。</p></div><span className={`editor-state-badge ${editingOnAir ? 'is-live' : ''}`}>{editingOnAir ? '与播出一致' : '编辑草稿'}</span></div>
          {draft.template === 'today' && todayEditor}
          {draft.template === 'matchup' && <MatchEditor match={draft.match} library={state.library} updateMatch={updateMatch} updateTeam={updateTeam} />}
          {draft.template === 'bp' && <BpEditor updateMatch={updateMatch} bp={draft.bp} match={draft.match} library={state.library} updateBp={updateBp} updateBpMode={updateBpMode} updateBpMap={updateBpMap} updateTeam={updateTeam} applyBpImport={applyBpImport} uploadAsset={uploadAsset} previewAnimation={() => {
            const track = selectRandomBpAudioTrack(draft.bp.audio.tracks);
            setBpPreview((current) => { const playback = beginBpPlayback(current); return track ? { ...playback, audioTrackId: track.id } : playback; });
          }} setMessage={showMessage} />}
          {draft.template === 'holding' && <HoldingEditor holding={draft.holding} countdown={state.holdingCountdown} todayMatches={activeTodayMatches(draft)} connected={connected} library={state.library} updateHolding={updateHolding} updateMatch={updateHoldingMatch} updateTeam={updateHoldingTeam} uploadAsset={uploadAsset} uploadVideo={uploadVideo} runCountdownAction={runCountdownAction} importTodayMatch={importTodayMatchToHolding} />}
          {readiness && readiness.issues.length > 0 && <div className="readiness-list" role="alert"><h3>请先修正当前模板</h3>{readiness.issues.map((issue) => <button key={issue.path} onClick={() => jumpToIssue(issue)}>{issue.message} →</button>)}</div>}
          <details className="more-menu"><summary>版本恢复与 PNG 导出</summary><div className="more-actions"><button disabled={!state.previousLive} onClick={async () => { try { const latest = await readPayload(await fetch('/api/state')) as GraphicState; setState((old) => old ? { ...old, previousLive: latest.previousLive } : old); if (latest.previousLive) setDialog('restore'); else showMessage('没有可恢复的上一版本', 'error'); } catch (e) { showMessage(String(e), 'error'); } }}>恢复上一播出版本…</button><label>导出内容<select value={previewMode} onChange={(e) => setPreviewMode(e.target.value as 'draft' | 'live')}><option value="draft">编辑预览</option><option value="live">当前输出版本</option></select></label><button disabled={exportBusy} onClick={() => { void exportPng(); }}>{exportBusy ? '正在导出 PNG…' : '导出 PNG'}</button>{state.live.template === 'bp' && <button onClick={() => runLiveAction('/api/bp/replay', '重播 BP 命令已发送。')}>重播当前 BP</button>}{exportResult && <div className="export-links"><a href={exportResult.viewUrl} target="_blank" rel="noreferrer">查看图片</a><a href={exportResult.downloadUrl}>下载图片</a></div>}</div></details>
        </section>
        <section className="preview-panel" aria-label="画面预览">
          <div className="preview-toolbar"><strong>编辑预览</strong><span>静音 · 1920 × 1080</span></div><PreviewFrame data={buildControlPreviewData(state, draft, 'draft', bpPreview)} />
          <p className="preview-note">{editingOnAir ? '当前内容已显示。继续编辑不会直接改变播出版本。' : `预览确认后，点击底部“${liveActionUi.primaryLabel}”。`}</p>
          <div className={`output-monitor ${expandedOutput ? 'expanded' : ''}`}><div className="output-monitor-copy"><span className="page-kicker">当前输出版本 · 静音</span><strong>{state.live.visible ? '正在显示' : '画面已隐藏'}<span> · {templateLabels[state.live.template]}</span></strong><small>REV {state.live.revision} · 输出页 {runtime?.outputClients ?? 0} 个接入</small><button className="quiet-button" aria-expanded={expandedOutput} aria-controls="output-preview" onClick={() => setExpandedOutput((value) => !value)}>{expandedOutput ? '收起输出预览 ↑' : '放大输出预览 ↗'}</button></div><div className="output-thumbnail" id="output-preview"><PreviewFrame data={buildControlPreviewData(state, draft, 'live', bpPreview)} />{!state.live.visible && <span className="hidden-preview-label">画面已隐藏</span>}</div></div>
          <p className="preview-note verification-note">接入状态仅表示连接。正式播出前，请在 OBS 检查画面与声音。</p>
        </section>
      </main>
      <section className="quick-controls" aria-label="直播快捷控制"><div><div className="quick-control-title"><h3>独立倒计时</h3><strong className="countdown-value">{formatCountdown(countdownRemainingSeconds)}</strong><span>{countdownStatusLabel || '未开始'}</span></div><div className="inline-fields"><button onClick={() => runCountdownAction(state.holdingCountdown.status === 'running' ? 'pause' : state.holdingCountdown.status === 'paused' ? 'resume' : 'start', '倒计时命令已发送。', state.holdingCountdown.status === 'idle' || state.holdingCountdown.status === 'complete' ? draft.holding.countdownDurationSeconds : undefined)}>{state.holdingCountdown.status === 'running' ? '暂停倒计时' : state.holdingCountdown.status === 'paused' ? '继续倒计时' : '开始倒计时'}</button><button onClick={() => runCountdownAction('reset', '倒计时已重置。', draft.holding.countdownDurationSeconds)}>重置倒计时</button><button className="quiet-button" onClick={() => updateDraft({ template: 'holding' })}>配置计时 →</button></div><p>独立运行；切换或隐藏画面不会重置。</p></div><div><div className="quick-control-title"><h3>提示音</h3><span>通过 OBS 输出</span></div><div className="inline-fields"><button disabled={!state.audioCues.pause.length} onClick={async () => { try { await runAudioCueAction('POST', '/api/audio-cues/pause/play', { random: true }); showMessage('暂停音频播放命令已发送。'); } catch (e) { showMessage(String(e), 'error'); } }}>播放暂停音频</button><button disabled={!state.audioCues.victory.length} onClick={async () => { try { await runAudioCueAction('POST', '/api/audio-cues/victory/play', { random: true }); showMessage('胜利音频播放命令已发送。'); } catch (e) { showMessage(String(e), 'error'); } }}>播放胜利音频</button><button className="quiet-button" onClick={async () => { try { await runAudioCueAction('POST', '/api/audio-cues/stop'); showMessage('停止音频命令已发送。'); } catch (e) { showMessage(String(e), 'error'); } }}>停止提示音</button></div></div></section>
      <details className="audio-management"><summary>上传与管理暂停／胜利音频</summary><AudioConsolePanel audioCues={state.audioCues} connected={connected} audioCueApiAvailable={audioCueApiAvailable} uploadTrack={uploadAudioCueTrack} runAction={runAudioCueAction} setMessage={showMessage} /></details>
    </>}
    </fieldset>
    <aside className="live-action-bar" aria-label="直播操作"><div className="live-action-summary" role="status"><div className="output-status-line"><span className={`output-dot ${state.live.visible ? 'visible' : ''}`} aria-hidden="true" /><strong>{connected ? '' : '最后已知：'}{state.live.visible ? '输出显示中' : '输出已隐藏'}</strong><span>{templateLabels[state.live.template]} · REV {state.live.revision}</span><span className="output-client-count">输出页 {runtime?.outputClients ?? 0} 个接入</span></div><div className="draft-status-line"><span>草稿{saveStatusLabel}</span>{saveStatus === 'error' && <button disabled={!connected} onClick={() => { void queueDraftSave(draft).catch(() => undefined); }}>重试保存</button>}{activeView === 'templates' && <><i>·</i><span className={draftSynced ? 'is-synced' : 'is-pending'}>{syncStatusLabel}</span></>}</div></div><div className="live-action-buttons">{activeView === 'templates' && <><button className="primary" disabled={liveActionUi.primaryDisabled} onClick={() => { void publishDraftToObs(true); }}>{liveActionUi.primaryLabel}</button><button className="quiet-button" disabled={liveActionUi.secondaryDisabled} onClick={() => { void publishDraftToObs(false); }}>{liveActionUi.secondaryLabel}</button></>}<button className="hide-action" onClick={() => { void hideOutput(); }}>隐藏画面</button></div></aside>
    {conflict && <ProductDialog dismissible={false} onHide={() => { void hideOutput(); }} hidden={!state.live.visible} title="重连后发现两份不同草稿" onClose={() => undefined}><p>重试会用本地输入覆盖服务端草稿。载入会放弃本地未保存的输入。两种操作均不改变播出。</p><div className="dialog-actions"><button onClick={() => { resolveConflict(true); setSaveStatus('saving'); }}>重试本地内容</button><button onClick={() => { resolveConflict(false); setSaveStatus('saved'); }}>载入服务端内容</button></div></ProductDialog>}
    {dialog === 'warnings' && readiness && <ProductDialog onHide={() => { void hideOutput(); }} hidden={!state.live.visible} title="当前画面缺少图片素材" onClose={() => { pendingPublish.current = null; setDialog(null); }}><p>以下位置会缺少图片。确认仅对这份内容的本次操作有效。</p><div className="readiness-list">{readiness.warnings.map((issue) => <button key={issue.path} onClick={() => { pendingPublish.current = null; jumpToIssue(issue); }}>{issue.message} →</button>)}</div><div className="dialog-actions"><button onClick={() => { pendingPublish.current = null; setDialog(null); navigate('library'); }}>去补素材</button><button className="primary" onClick={async () => { const action = pendingPublish.current; pendingPublish.current = null; setDialog(null); if (!action) return; setLiveActionBusy(true); try { await sendPublishedDraft(action.show, action.epoch, readiness.warningToken, action.sequence); } catch (error) { showMessage(String(error), 'error'); } finally { setLiveActionBusy(false); } }}>{pendingPublish.current?.show ? '仍然上屏' : '仍然同步并保持隐藏'}</button><button onClick={() => { pendingPublish.current = null; setDialog(null); }}>取消</button></div></ProductDialog>}
    {dialog === 'restore' && state.previousLive && <ProductDialog onHide={() => { void hideOutput(); }} hidden={!state.live.visible} title="恢复上一播出版本" onClose={() => setDialog(null)}><p>将恢复 {templateLabels[state.previousLive.template]} · REV {state.previousLive.revision}。恢复后画面{state.previousLive.visible ? '显示' : '隐藏'}。</p><p>{getTemplateContentSummary(state.previousLive, state.previousLive.template)}。倒计时保留当前运行状态，BP 不自动重播。</p><div className="dialog-actions"><button className="primary" onClick={() => { setDialog(null); void runLiveAction('/api/live/restore', '上一播出版本已恢复，请检查 OBS。'); }}>确认恢复</button><button onClick={() => setDialog(null)}>取消</button></div></ProductDialog>}
    {dialog === 'stop' && <ProductDialog onHide={() => { void hideOutput(); }} hidden={!state.live.visible} title="停止本地 CSPL 服务" onClose={() => setDialog(null)}><p>将先保存最新草稿、隐藏画面并停止声音，再结束本地服务。运行中的倒计时按原结束时间计算，重启不会重置。</p><div className="dialog-actions"><button className="danger" disabled={liveActionBusy} onClick={async () => { setLiveActionBusy(true); try { await queueDraftSave(draft); await saveQueueRef.current!.idle(); await postAction('/api/service/stop'); setDialog(null); showMessage('停止命令已接收。重新使用时运行 npm start 或双击启动脚本。'); } catch (e) { showMessage(String(e), 'error'); } finally { setLiveActionBusy(false); } }}>确认下屏并停止服务</button><button onClick={() => setDialog(null)}>取消</button></div></ProductDialog>}
    {dialog === 'unsaved' && <ProductDialog onHide={() => { void hideOutput(); }} hidden={!state.live.visible} title="战队卡有尚未保存的修改" onClose={() => setDialog(null)}><p>离开资料库前，选择保存或放弃这些修改。</p>{notice?.kind === "error" && <p role="alert">{notice.text}</p>}<div className="dialog-actions"><button onClick={async () => { try { for (const entry of [...unsavedTeams.current.values()]) await entry.save(); unsavedTeams.current.clear(); setDialog(null); navigate(nextView.current); } catch (e) { showMessage(String(e), 'error'); } }}>保存并离开</button><button onClick={() => { for (const entry of unsavedTeams.current.values()) entry.discard(); unsavedTeams.current.clear(); setDialog(null); navigate(nextView.current); }}>放弃并离开</button><button onClick={() => setDialog(null)}>取消</button></div></ProductDialog>}
  </div>;
}

function TeamSelect({ label, team, otherTeam, library, onChange, fieldPath }: { label: string; team: Team; otherTeam: Team; library: LibraryState; onChange: (team: Team) => void; fieldPath?: string }) {
  return <label className="team-select-label">{label}<select data-field={fieldPath} value={team.libraryId || ''} onChange={(event) => {
    const selected = library.teams.find((item) => item.id === event.target.value);
    if (selected) onChange(teamSnapshot(selected));
  }}>
    {!team.libraryId && <option value="">{team.name ? `未入库 · ${team.name}` : '请选择战队'}</option>}
    {library.teams.map((item) => <option key={item.id} value={item.id} disabled={item.id === otherTeam.libraryId}>{item.name}</option>)}
  </select>{team.logo && <img className="select-team-logo" src={team.logo} alt="" />}</label>;
}

type EditorSectionTab = { id: string; label: string };

function EditorSectionTabs({ label, items, activeId, onChange, compact = false }: { label: string; items: EditorSectionTab[]; activeId: string; onChange: (id: string) => void; compact?: boolean }) {
  const handleKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    let nextIndex: number | undefined;
    if (event.key === 'ArrowRight') nextIndex = (index + 1) % items.length;
    if (event.key === 'ArrowLeft') nextIndex = (index - 1 + items.length) % items.length;
    if (event.key === 'Home') nextIndex = 0;
    if (event.key === 'End') nextIndex = items.length - 1;
    if (nextIndex === undefined) return;
    event.preventDefault();
    const next = items[nextIndex];
    onChange(next.id);
    document.getElementById(`${next.id}-tab`)?.focus();
  };
  return <div className={`editor-section-tabs ${compact ? 'compact' : ''}`} role="tablist" aria-label={label} aria-orientation="horizontal">
    {items.map((item, index) => <button
      key={item.id}
      id={`${item.id}-tab`}
      type="button"
      role="tab"
      aria-selected={activeId === item.id}
      aria-controls={`${item.id}-panel`}
      tabIndex={activeId === item.id ? 0 : -1}
      className={activeId === item.id ? 'active' : ''}
      onClick={() => onChange(item.id)}
      onKeyDown={(event) => handleKeyDown(event, index)}
    >{item.label}</button>)}
  </div>;
}

function TodayEditor({ draft, library, updateCount, updateMatch, updateTeam, setCurrentMatch }: { draft: GraphicDraft; library: LibraryState; updateCount: (count: GraphicDraft["todayMatchCount"]) => void; updateMatch: (index: number, patch: Partial<Match>) => void; updateTeam: (index: number, side: 'teamA' | 'teamB', team: Team) => void; setCurrentMatch: (index: number) => void }) {
  const [activeMatchIndex, setActiveMatchIndex] = useState(0);
  const safeIndex = Math.min(activeMatchIndex, Math.max(0, activeTodayMatches(draft).length - 1));
  const item = draft.todayMatches[safeIndex];
  if (!item) return null;
  const activeId = `today-match-${safeIndex}`;
  return <div className="today-editor"><label>显示场数<select data-field="todayMatchCount" value={draft.todayMatchCount} onChange={(e) => updateCount(Number(e.target.value) as GraphicDraft["todayMatchCount"])}>{[1, 2, 3, 4].map((count) => <option key={count} value={count}>{count} 场</option>)}</select></label><p className="editor-help">减少场数会保留隐藏场次的内容，再次增加可恢复。</p>
    <EditorSectionTabs
      label="赛程预告场次"
      items={activeTodayMatches(draft).map((_, index) => ({ id: `today-match-${index}`, label: `第 ${index + 1} 场` }))}
      activeId={activeId}
      onChange={(id) => setActiveMatchIndex(Number(id.replace('today-match-', '')))}
    />
    <section className="editor-subpanel" id={`${activeId}-panel`} role="tabpanel" aria-labelledby={`${activeId}-tab`} tabIndex={0}>
      <div className="section-caption">第 {safeIndex + 1} 场比赛</div>
      <div className="field-grid">
        <label>比赛时间<input data-field={`todayMatches.${safeIndex}.time`} placeholder="例如：20:00" value={item.time} onChange={(event) => updateMatch(safeIndex, { time: event.target.value })} /></label>
        <label>赛制<select value={item.bestOf} onChange={(event) => updateMatch(safeIndex, { bestOf: event.target.value })}><option>BO1</option><option>BO3</option><option>BO5</option></select></label>
        <label>状态<select value={item.status} onChange={(event) => updateMatch(safeIndex, { status: event.target.value as Match['status'] })}><option value="upcoming">未开始</option><option value="live">进行中</option><option value="finished">已结束</option></select></label>
      </div>
      <div className="field-grid"><TeamSelect fieldPath={`todayMatches.${safeIndex}.teamA`} label="左侧战队" team={item.teamA} otherTeam={item.teamB} library={library} onChange={(team) => updateTeam(safeIndex, 'teamA', team)} /><TeamSelect fieldPath={`todayMatches.${safeIndex}.teamB`} label="右侧战队" team={item.teamB} otherTeam={item.teamA} library={library} onChange={(team) => updateTeam(safeIndex, 'teamB', team)} /></div>
      <div className="draft-copy-action"><div><strong>设为本场</strong><small>复制双方战队、时间、状态和赛制，同时同步 BP 模式；只更新草稿。</small></div><button className="primary" onClick={() => setCurrentMatch(safeIndex)}>将第 {safeIndex + 1} 场设为本场</button></div>
    </section>
  </div>;
}

function MatchEditor({ match, library, updateMatch, updateTeam }: { match: Match; library: LibraryState; updateMatch: (patch: Partial<Match>) => void; updateTeam: (side: 'teamA' | 'teamB', team: Team) => void }) {
  const [activeSection, setActiveSection] = useState<'matchup-info' | 'matchup-teams'>('matchup-info');
  return <div className="single-editor">
    <EditorSectionTabs label="本场对阵编辑分区" items={[{ id: 'matchup-info', label: '比赛信息' }, { id: 'matchup-teams', label: '对阵战队' }]} activeId={activeSection} onChange={(id) => setActiveSection(id as typeof activeSection)} />
    {activeSection === 'matchup-info' && <section className="editor-subpanel" id="matchup-info-panel" role="tabpanel" aria-labelledby="matchup-info-tab" tabIndex={0}>
      <div className="section-caption">本场比赛数据</div><div className="field-grid">
        <label>比赛时间<input data-field="match.time" placeholder="例如：20:00" value={match.time} onChange={(event) => updateMatch({ time: event.target.value })} /></label>
        <label>赛制<select value={match.bestOf} onChange={(event) => updateMatch({ bestOf: event.target.value })}><option>BO1</option><option>BO3</option><option>BO5</option></select></label>
        <label>状态<select value={match.status} onChange={(event) => updateMatch({ status: event.target.value as Match['status'] })}><option value="upcoming">未开始</option><option value="live">进行中</option><option value="finished">已结束</option></select></label>
      </div>
    </section>}
    {activeSection === 'matchup-teams' && <section className="editor-subpanel" id="matchup-teams-panel" role="tabpanel" aria-labelledby="matchup-teams-tab" tabIndex={0}>
      <div className="section-caption">对阵战队</div><div className="field-grid"><TeamSelect fieldPath="match.teamA" label="左侧战队" team={match.teamA} otherTeam={match.teamB} library={library} onChange={(team) => updateTeam('teamA', team)} /><TeamSelect fieldPath="match.teamB" label="右侧战队" team={match.teamB} otherTeam={match.teamA} library={library} onChange={(team) => updateTeam('teamB', team)} /></div>
    </section>}
  </div>;
}

function BpEditor({ updateMatch, bp, match, library, updateBp, updateBpMode, updateBpMap, updateTeam, applyBpImport, uploadAsset, previewAnimation, setMessage }: { updateMatch: (patch: Partial<Match>) => void; bp: BpConfig; match: Match; library: LibraryState; updateBp: (patch: Partial<BpConfig>) => void; updateBpMode: (mode: BpConfig['mode']) => void; updateBpMap: (index: number, map: BpMapSlot) => void; updateTeam: (side: 'teamA' | 'teamB', team: Team) => void; applyBpImport: (config: ImportedBpConfig, teamIds: ImportedBpTeamIds, teams: ImportedBpTeams) => void; uploadAsset: UploadAsset; previewAnimation: () => void; setMessage: ShowMessage }) {
  const [importText, setImportText] = useState('');
  const [activeSection, setActiveSection] = useState<'bp-setup' | 'bp-audio' | 'bp-import' | 'bp-maps' | 'bp-sides'>('bp-setup');
  const updateSide = (key: keyof BpConfig['sideChoices'], value: 'T' | 'CT') => updateBp({ sideChoices: { ...bp.sideChoices, [key]: value } });
  const sideEditors: Array<{ key: keyof BpConfig['sideChoices']; label: string }> = bp.mode === 'BO5'
    ? [
        { key: 'map3', label: 'Map3／Team2' },
        { key: 'map4', label: 'Map4／Team1' },
        { key: 'map5', label: 'Map5／Team2' },
        { key: 'map6', label: 'Map6／Team1' },
        { key: 'map7', label: 'Map7／Team2' },
      ]
    : bp.mode === 'BO3'
      ? [
          { key: 'map3', label: 'Map3／Team2' },
          { key: 'map4', label: 'Map4／Team1' },
          { key: 'map7', label: 'Map7／Team1' },
        ]
      : [{ key: 'map7', label: 'Map7／Team1' }];
  const importBp = () => {
    const result = parseBpImport(importText, library.maps, library.teams);
    if (!result.ok) {
      setMessage(result.errors.map((error) => `第 ${error.line} 行：${error.reason}`).join('；'), 'error');
      return;
    }
    applyBpImport(result.config, result.teamIds, result.teams);
    const team1 = result.teams.team1;
    const team2 = result.teams.team2;
    const matchup = team1 && team2 ? `，已自动填写 ${team1.name} 对阵 ${team2.name}` : '';
    const libraryNote = [team1, team2].some((team) => team && !team.libraryId) ? '（未入库战队暂不含 Logo）' : '';
    setMessage(`已导入 ${result.config.mode}${matchup}，地图和阵营已更新${libraryNote}。可预览后上屏。`);
    setActiveSection('bp-maps');
  };
  const visibleBpEditorTabs = [{ id: 'bp-setup', label: '规则与战队' }, { id: 'bp-maps', label: '地图顺序' }, { id: 'bp-sides', label: '阵营选择' }, { id: 'bp-audio', label: '流程音频' }, { id: 'bp-import', label: '文本导入' }];
  return <div className="bp-editor">
    <EditorSectionTabs label="地图 BP 编辑分区" items={visibleBpEditorTabs} activeId={activeSection} onChange={(id) => setActiveSection(id as typeof activeSection)} />
    {activeSection === 'bp-setup' && <section className="editor-subpanel" id="bp-setup-panel" role="tabpanel" aria-labelledby="bp-setup-tab" tabIndex={0}>
      <div className="section-caption">地图 BP 模式</div><label>本场比赛时间<input data-field="match.time" value={match.time} placeholder="例如：20:00" onChange={(e) => updateMatch({ time: e.target.value })} /></label>
      <div className="bp-mode-tabs"><button className={bp.mode === 'BO5' ? 'active' : ''} onClick={() => updateBpMode('BO5')}>BO5</button><button className={bp.mode === 'BO3' ? 'active' : ''} onClick={() => updateBpMode('BO3')}>BO3</button><button className={bp.mode === 'BO1' ? 'active' : ''} onClick={() => updateBpMode('BO1')}>BO1</button><button onClick={previewAnimation}>预览播放</button></div>
      <div className="field-grid"><TeamSelect fieldPath="match.teamA" label={`左方 · ${match.teamA.name || "待选择"}`} team={match.teamA} otherTeam={match.teamB} library={library} onChange={(team) => updateTeam('teamA', team)} /><TeamSelect fieldPath="match.teamB" label={`右方 · ${match.teamB.name || "待选择"}`} team={match.teamB} otherTeam={match.teamA} library={library} onChange={(team) => updateTeam('teamB', team)} /></div>
    </section>}
    {activeSection === 'bp-audio' && <section className="editor-subpanel" id="bp-audio-panel" role="tabpanel" aria-labelledby="bp-audio-tab" tabIndex={0}><div className="section-caption">BP 流程音频</div><BpAudioPlaylist audio={bp.audio} uploadAsset={uploadAsset} onChange={(audio) => updateBp({ audio })} /></section>}
    {activeSection === 'bp-import' && <section className="editor-subpanel" id="bp-import-panel" role="tabpanel" aria-labelledby="bp-import-tab" tabIndex={0}><div className="section-caption">导入 {bp.mode} 配置</div><p className="editor-help">使用下方完整示例，替换队名、地图和阵营。未入库队名将保留为临时快照，可到资料库补充 Logo。</p><button onClick={() => setImportText(createBpImportExample(bp.mode, library.maps, match.teamA.name || "Team1", match.teamB.name || "Team2"))}>填入 {bp.mode} 完整示例</button><textarea aria-label="BP 导入文本" className="bp-import" value={importText} onChange={(event) => setImportText(event.target.value)} placeholder={'行数不限，按 Ban／Pick／Left／Side 自动识别\n1Max ban Prison\nXvN ban Hanami\n…'} /><button className="import-button" onClick={importBp}>导入队伍、地图与阵营</button></section>}
    {activeSection === 'bp-maps' && <section className="editor-subpanel" id="bp-maps-panel" role="tabpanel" aria-labelledby="bp-maps-tab" tabIndex={0}>
      <div className="section-caption">7 张地图顺序</div>
      <div className="bp-map-editor-list">{bp.maps.map((map, index) => <div className="bp-map-editor" key={`${index}-${map.id}`}>
        <span>{String(index + 1).padStart(2, '0')}</span>
        <label>{`${map.name} · ${deriveBpCards(bp)[index].actor ? match[deriveBpCards(bp)[index].actor!].name || "待选择战队" : "剩余地图"} ${deriveBpCards(bp)[index].kind === "ban" ? "禁用" : deriveBpCards(bp)[index].kind === "pick" ? "选择" : "保留"}`}<select data-field={`bp.maps.${index}`} value={map.libraryId || ''} onChange={(event) => {
          const selected = library.maps.find((item) => item.id === event.target.value);
          if (!selected) return;
          const swapIndex = bp.maps.findIndex((item, itemIndex) => itemIndex !== index && (item.libraryId || item.id) === selected.id);
          updateBpMap(index, { id: selected.id, libraryId: selected.id, name: selected.name, image: selected.image });
          if (swapIndex >= 0) setMessage(`${selected.name} 已与第 ${swapIndex + 1} 张地图互换位置`);
        }}>{library.maps.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
        {map.image ? <img src={map.image} alt="" /> : <span className="map-missing">未上传背景</span>}
      </div>)}</div>
    </section>}
    {activeSection === 'bp-sides' && <section className="editor-subpanel" id="bp-sides-panel" role="tabpanel" aria-labelledby="bp-sides-tab" tabIndex={0}><div className="section-caption">阵营选择</div><div className="bp-side-grid">{sideEditors.map((item) => <label key={item.key}>{`${bp.maps[Number(item.key.slice(3)) - 1]?.name} · ${item.label.includes("Team2") ? match.teamB.name || "右方" : match.teamA.name || "左方"} 选边`}<select data-field={`bp.sideChoices.${item.key}`} value={bp.sideChoices[item.key]} onChange={(event) => updateSide(item.key, event.target.value as 'T' | 'CT')}><option>T</option><option>CT</option></select></label>)}</div></section>}
  </div>;
}

function formatCountdown(seconds: number) {
  const safe = Math.max(0, Math.round(seconds));
  return `${String(Math.floor(safe / 60)).padStart(2, '0')}:${String(safe % 60).padStart(2, '0')}`;
}

function formatVideoSize(bytes: number) {
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function isSupportedHoldingVideo(file: File) {
  const extension = file.name.split('.').pop()?.toLowerCase();
  return (extension === 'mp4' || extension === 'webm')
    && ['video/mp4', 'video/webm', 'application/octet-stream', ''].includes(file.type);
}

function isSupportedAudioCue(file: File) {
  const extension = file.name.split('.').pop()?.toLowerCase();
  return (extension === 'mp3' || extension === 'wav' || extension === 'ogg')
    && ['audio/mpeg', 'audio/mp3', 'audio/wav', 'audio/x-wav', 'audio/ogg', ''].includes(file.type);
}

function HoldingEditor({
  holding,
  countdown,
  todayMatches,
  connected,
  library,
  updateHolding,
  updateMatch,
  updateTeam,
  uploadAsset,
  uploadVideo,
  runCountdownAction,
  importTodayMatch,
}: {
  holding: HoldingConfig;
  countdown: HoldingCountdown;
  todayMatches: Match[];
  connected: boolean;
  library: LibraryState;
  updateHolding: (patch: Partial<HoldingConfig>) => void;
  updateMatch: (index: number, patch: Partial<HoldingMatch>) => void;
  updateTeam: (index: number, side: 'teamA' | 'teamB', team: Team) => void;
  uploadAsset: UploadAsset;
  uploadVideo: UploadVideo;
  runCountdownAction: (action: 'start' | 'pause' | 'resume' | 'reset', success: string, seconds?: number) => Promise<void>;
  importTodayMatch: (holdingIndex: number, todayIndex: number) => void;
}) {
  const [activeSection, setActiveSection] = useState<'holding-matches' | 'holding-countdown' | 'holding-announcements' | 'holding-sponsors' | 'holding-videos'>('holding-matches');
  const [selectedMatchIndex, setSelectedMatchIndex] = useState(0);
  const [todayImportIndex, setTodayImportIndex] = useState(0);
  const [videoStatus, setVideoStatus] = useState('');
  const visibleMatches = holding.matches.slice(0, holding.matchCount);
  const safeMatchIndex = Math.min(selectedMatchIndex, Math.max(0, visibleMatches.length - 1));
  const selectedMatch = visibleMatches[safeMatchIndex];
  const selectedMatchId = `holding-match-${safeMatchIndex}`;
  const remainingSeconds = useHoldingSeconds(countdown);
  const durationMinutes = Math.floor(holding.countdownDurationSeconds / 60);
  const durationSeconds = holding.countdownDurationSeconds % 60;
  useEffect(() => {
    setTodayImportIndex(Math.min(safeMatchIndex, Math.max(0, todayMatches.length - 1)));
  }, [safeMatchIndex, todayMatches.length]);
  const setDuration = (minutes: number, seconds: number) => updateHolding({
    countdownDurationSeconds: Math.min(5999, Math.max(1, Math.round(minutes) * 60 + Math.round(seconds))),
  });
  const countdownStatus = { idle: '未开始', running: '运行中', paused: '已暂停', complete: '已归零' }[countdown.status];
  const countdownPrimary = countdown.status === 'running'
    ? { label: '暂停倒计时', action: 'pause' as const, success: '倒计时已暂停', seconds: undefined }
    : countdown.status === 'paused'
      ? { label: '继续倒计时', action: 'resume' as const, success: '倒计时已继续', seconds: undefined }
      : { label: '开始倒计时', action: 'start' as const, success: '倒计时已开始', seconds: holding.countdownDurationSeconds };
  const reorderAnnouncement = (index: number, offset: -1 | 1) => {
    const target = index + offset;
    if (target < 0 || target >= holding.announcements.length) return;
    const announcements = [...holding.announcements];
    [announcements[index], announcements[target]] = [announcements[target], announcements[index]];
    updateHolding({ announcements });
  };
  const reorderVideo = (index: number, offset: -1 | 1) => {
    const target = index + offset;
    if (target < 0 || target >= holding.videos.length) return;
    const videos = [...holding.videos];
    [videos[index], videos[target]] = [videos[target], videos[index]];
    updateHolding({ videos });
  };
  const toggleVideoVisibility = (video: HoldingVideo) => {
    const wasVisible = isHoldingVideoVisible(video);
    updateHolding({ videos: toggleHoldingVideoVisibility(holding.videos, video.id) });
    setVideoStatus(wasVisible ? `已隐藏并静音：${video.name}` : `已显示并恢复声音：${video.name}`);
  };
  const muteAllVideos = () => {
    if (!holding.videos.length || !holding.videoAudioEnabled) return;
    updateHolding({ videoAudioEnabled: false });
    setVideoStatus('已一键静音所有视频；重新打开“OBS 播放视频原声”即可恢复。');
  };
  const uploadVideos = async (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files || []);
    event.target.value = '';
    if (!files.length) return;
    const remainingSlots = MAX_HOLDING_VIDEOS - holding.videos.length;
    if (files.length > remainingSlots) {
      setVideoStatus(`当前只剩 ${remainingSlots} 个位置，请减少选择数量`);
      return;
    }
    const unsupported = files.find((file) => !isSupportedHoldingVideo(file));
    if (unsupported) {
      setVideoStatus(`${unsupported.name} 格式不支持，请使用 MP4 或 WebM`);
      return;
    }
    const oversized = files.find((file) => file.size < 1 || file.size > MAX_HOLDING_VIDEO_BYTES);
    if (oversized) {
      setVideoStatus(`${oversized.name} 超过 1 GB 或为空文件`);
      return;
    }
    const uploaded: HoldingVideo[] = [];
    try {
      for (let index = 0; index < files.length; index += 1) {
        setVideoStatus(`正在上传 ${index + 1}／${files.length}：${files[index].name}`);
        uploaded.push(await uploadVideo(files[index]));
      }
      updateHolding({ videos: [...holding.videos, ...uploaded] });
      setVideoStatus(`已加入 ${uploaded.length} 个视频，记得点击“同步并显示”`);
    } catch (error) {
      if (uploaded.length) updateHolding({ videos: [...holding.videos, ...uploaded] });
      setVideoStatus(error instanceof Error ? `${error.message}${uploaded.length ? `；已保留前 ${uploaded.length} 个成功文件` : ''}` : '视频上传失败');
    }
  };
  const holdingEditorTabs = [{ id: 'holding-videos', label: '视频轮播' }, { id: 'holding-matches', label: '比赛列表' }, { id: 'holding-countdown', label: '倒计时' }, { id: 'holding-announcements', label: '公告' }, { id: 'holding-sponsors', label: '赞助商' }];
  return <div className="holding-editor">
    <label>赛事阶段文案<input value={holding.stageLabel} maxLength={24} onChange={(event) => updateHolding({ stageLabel: event.target.value })} /></label>
    <EditorSectionTabs label="中场挂机编辑分区" items={holdingEditorTabs} activeId={activeSection} onChange={(id) => setActiveSection(id as typeof activeSection)} />

    {activeSection === 'holding-matches' && <section className="editor-subpanel" id="holding-matches-panel" role="tabpanel" aria-labelledby="holding-matches-tab" tabIndex={0}>
      <div className="section-caption">挂机比赛列表</div>
      <label className="holding-count-select">显示场次<select value={holding.matchCount} onChange={(event) => updateHolding({ matchCount: Number(event.target.value) as HoldingConfig['matchCount'] })}><option value="1">1 场</option><option value="2">2 场</option><option value="3">3 场</option><option value="4">4 场</option></select></label>
      <EditorSectionTabs compact label="挂机比赛场次" items={visibleMatches.map((_, index) => ({ id: `holding-match-${index}`, label: `第 ${index + 1} 场` }))} activeId={selectedMatchId} onChange={(id) => setSelectedMatchIndex(Number(id.replace('holding-match-', '')))} />
      {selectedMatch && <div className="holding-match-editor" id={`${selectedMatchId}-panel`} role="tabpanel" aria-labelledby={`${selectedMatchId}-tab`} tabIndex={0}>
        <div className="holding-match-editor-head"><span>第 {safeMatchIndex + 1} 场</span><input data-field={`holding.matches.${safeMatchIndex}.timeLabel`} value={selectedMatch.timeLabel} onChange={(event) => updateMatch(safeMatchIndex, { timeLabel: event.target.value })} aria-label={`第 ${safeMatchIndex + 1} 场时间`} /></div>
        <div className="holding-match-import"><label>复用赛程预告<select value={todayImportIndex} onChange={(event) => setTodayImportIndex(Number(event.target.value))}>{todayMatches.map((item, index) => <option key={item.id} value={index}>第 {index + 1} 场 · {item.teamA.shortName || item.teamA.name} VS {item.teamB.shortName || item.teamB.name}</option>)}</select></label><button onClick={() => importTodayMatch(safeMatchIndex, todayImportIndex)}>带入赛程预告第 {todayImportIndex + 1} 场</button></div>
        <div className="field-grid compact"><TeamSelect fieldPath={`holding.matches.${safeMatchIndex}.teamA`} label="左侧战队" team={selectedMatch.teamA} otherTeam={selectedMatch.teamB} library={library} onChange={(team) => updateTeam(safeMatchIndex, 'teamA', team)} /><TeamSelect fieldPath={`holding.matches.${safeMatchIndex}.teamB`} label="右侧战队" team={selectedMatch.teamB} otherTeam={selectedMatch.teamA} library={library} onChange={(team) => updateTeam(safeMatchIndex, 'teamB', team)} /></div>
        <div className="holding-score-row"><label>状态<select value={selectedMatch.status} onChange={(event) => updateMatch(safeMatchIndex, { status: event.target.value as HoldingMatch['status'] })}><option value="upcoming">未开始</option><option value="live">进行中</option><option value="finished">已结束</option></select></label><label>左分<input type="number" min="0" max="99" data-field={`holding.matches.${safeMatchIndex}.scoreA`} value={selectedMatch.scoreA} onChange={(event) => updateMatch(safeMatchIndex, { scoreA: Math.min(99, Math.max(0, Number(event.target.value))) })} /></label><label>右分<input type="number" min="0" max="99" data-field={`holding.matches.${safeMatchIndex}.scoreB`} value={selectedMatch.scoreB} onChange={(event) => updateMatch(safeMatchIndex, { scoreB: Math.min(99, Math.max(0, Number(event.target.value))) })} /></label></div>
      </div>}
    </section>}

    {activeSection === 'holding-countdown' && <section className="editor-subpanel" id="holding-countdown-panel" role="tabpanel" aria-labelledby="holding-countdown-tab" tabIndex={0}>
      <div className="section-caption">独立倒计时</div>
      <label>倒计时标题<input value={holding.countdownLabel} onChange={(event) => updateHolding({ countdownLabel: event.target.value })} /></label>
      <div className="holding-countdown-editor"><div><span>{countdownStatus}</span><strong>{formatCountdown(remainingSeconds)}</strong></div><label>分钟<input type="number" min="0" max="99" data-field="holding.countdownDurationSeconds" value={durationMinutes} onChange={(event) => setDuration(Number(event.target.value), durationSeconds)} /></label><label>秒<input type="number" min="0" max="59" value={durationSeconds} onChange={(event) => setDuration(durationMinutes, Number(event.target.value))} /></label></div>
      <div className="countdown-output-warning"><strong>立即影响输出页</strong><span>开始、暂停、继续和重置无需先同步模板。</span></div>
      <div className="action-row holding-countdown-actions"><button className="primary" disabled={!connected} onClick={() => runCountdownAction(countdownPrimary.action, countdownPrimary.success, countdownPrimary.seconds)}>{countdownPrimary.label}</button><button disabled={!connected} onClick={() => runCountdownAction('reset', `倒计时已重置为 ${formatCountdown(holding.countdownDurationSeconds)}`, holding.countdownDurationSeconds)}>重置为 {formatCountdown(holding.countdownDurationSeconds)}</button></div>
      <small className="holding-help">切换模板或隐藏 OBS 画面不会停止倒计时。倒计时标题等版式内容仍需同步后才会更新。</small>
    </section>}

    {activeSection === 'holding-announcements' && <section className="editor-subpanel" id="holding-announcements-panel" role="tabpanel" aria-labelledby="holding-announcements-tab" tabIndex={0}>
      <div className="section-caption">底部公告</div>
      <label>主标题<input value={holding.headline} maxLength={40} onChange={(event) => updateHolding({ headline: event.target.value })} /></label>
      <div className="announcement-editor-list">{holding.announcements.map((announcement, index) => <div key={index}><span>{index + 1}</span><input value={announcement} maxLength={120} onChange={(event) => updateHolding({ announcements: holding.announcements.map((item, itemIndex) => itemIndex === index ? event.target.value : item) })} /><button aria-label="上移公告" disabled={index === 0} onClick={() => reorderAnnouncement(index, -1)}>上移</button><button aria-label="下移公告" disabled={index === holding.announcements.length - 1} onClick={() => reorderAnnouncement(index, 1)}>下移</button><button className="danger" onClick={() => updateHolding({ announcements: holding.announcements.filter((_, itemIndex) => itemIndex !== index) })}>删除公告</button></div>)}</div>
      {holding.announcements.length < 5 && <button className="wide-button" onClick={() => updateHolding({ announcements: [...holding.announcements, ''] })}>添加一条公告</button>}
    </section>}

    {activeSection === 'holding-sponsors' && <section className="editor-subpanel" id="holding-sponsors-panel" role="tabpanel" aria-labelledby="holding-sponsors-tab" tabIndex={0}>
      <div className="section-caption">赞助商</div>
      <label>区域标题<input value={holding.sponsorTitle} maxLength={40} onChange={(event) => updateHolding({ sponsorTitle: event.target.value })} /></label>
      <div className="holding-sponsor-editor">{holding.sponsors.map((sponsor, index) => <div key={sponsor.id}><span>0{index + 1}</span><LogoUpload logo={sponsor.logo} uploadAsset={uploadAsset} buttonLabel={sponsor.logo ? '更换赞助商 Logo' : '上传赞助商 Logo'} onUploaded={(logo) => updateHolding({ sponsors: holding.sponsors.map((item, itemIndex) => itemIndex === index ? { ...item, logo } : item) })} />{sponsor.logo && <button className="danger" onClick={() => updateHolding({ sponsors: holding.sponsors.map((item, itemIndex) => itemIndex === index ? { ...item, logo: '' } : item) })}>移除赞助商 Logo</button>}</div>)}</div>
    </section>}

    {activeSection === 'holding-videos' && <section className="editor-subpanel" id="holding-videos-panel" role="tabpanel" aria-labelledby="holding-videos-tab" tabIndex={0}>
      <div className="section-caption">右侧视频轮播</div>
      <div className="holding-video-toolbar">
        <label className="file-button">选择本地视频<input type="file" multiple aria-label="选择本地轮播视频" accept="video/mp4,video/webm,.mp4,.webm" onChange={uploadVideos} /></label>
        <span>{holding.videos.length}／{MAX_HOLDING_VIDEOS}</span>
      </div>
      <div className="holding-video-audio-controls">
        <label className="holding-video-audio-toggle"><input type="checkbox" checked={holding.videoAudioEnabled} onChange={(event) => updateHolding({ videoAudioEnabled: event.target.checked })} /><span>OBS 播放视频原声</span></label>
        <button className="holding-video-mute-all" disabled={!holding.videos.length || !holding.videoAudioEnabled} onClick={muteAllVideos}>一键静音所有视频</button>
      </div>
      <small className="holding-help">隐藏单条视频会同时静音；再次显示会恢复该条声音。声音总开关关闭时，所有视频保持静音。控制台预览固定静音。支持 MP4／WebM，单个视频不超过 1 GB。</small>
      <div className="holding-video-editor-list">
        {holding.videos.map((video, index) => {
          const videoVisible = isHoldingVideoVisible(video);
          const visibilityAction = videoVisible ? '隐藏并静音' : '显示并恢复声音';
          return <article className="holding-video-editor" key={video.id}>
            <span>{String(index + 1).padStart(2, '0')}</span>
            <div><strong title={video.name}>{video.name}</strong><small>{video.mimeType === 'video/webm' ? 'WebM' : 'MP4'} · {formatVideoSize(video.sizeBytes)} · {videoVisible ? '显示中' : '已隐藏'}</small></div>
            <div><button className={`holding-video-visibility ${videoVisible ? '' : 'is-hidden'}`} aria-label={`${visibilityAction} ${video.name}`} aria-pressed={videoVisible} onClick={() => toggleVideoVisibility(video)}>{visibilityAction}</button><button aria-label={`上移 ${video.name}`} disabled={index === 0} onClick={() => reorderVideo(index, -1)}>上移</button><button aria-label={`下移 ${video.name}`} disabled={index === holding.videos.length - 1} onClick={() => reorderVideo(index, 1)}>下移</button><button className="danger" onClick={() => updateHolding({ videos: holding.videos.filter((item) => item.id !== video.id) })}>移出</button></div>
          </article>;
        })}
        {!holding.videos.length && <div className="holding-video-empty">尚未添加视频，将继续显示现有挂机背景。</div>}
      </div>
      {videoStatus && <div className="holding-video-status" role="status" aria-live="polite">{videoStatus}</div>}
    </section>}
  </div>;
}

function AudioConsolePanel({
  audioCues,
  connected,
  audioCueApiAvailable,
  uploadTrack,
  runAction,
  setMessage,
}: {
  audioCues: AudioCueState;
  connected: boolean;
  audioCueApiAvailable: boolean | null;
  uploadTrack: UploadAudioCueTrack;
  runAction: (method: 'POST' | 'DELETE', path: string, body?: unknown) => Promise<AudioCueState>;
  setMessage: ShowMessage;
}) {
  const [activity, setActivity] = useState('');
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const playback = audioCues.playback;
  const playingTrack = playback.cue && playback.trackId
    ? audioCues[playback.cue].find((track) => track.id === playback.trackId)
    : undefined;
  const cueLabels: Record<AudioCueKind, string> = { pause: '暂停', victory: '胜利' };
  const audioCueServiceReady = connected && audioCueApiAvailable === true;
  const unavailableMessage = audioCueApiAvailable === false
    ? AUDIO_CUE_API_RESTART_MESSAGE
    : '正在核对本地音频服务接口，请稍候再操作。';
  const playbackText = playback.status === 'idle'
    ? '当前没有播放音频'
    : playback.status === 'stopping'
      ? `正在淡出${playback.cue ? `：${cueLabels[playback.cue]}${playingTrack ? ` · ${playingTrack.name}` : ''}` : ''}`
      : `正在播放：${playback.cue ? cueLabels[playback.cue] : ''}${playingTrack ? ` · ${playingTrack.name}` : ''}`;

  const uploadTracks = async (cue: AudioCueKind, event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files || []);
    event.target.value = '';
    if (!files.length || busyAction) return;
    if (!audioCueServiceReady) {
      setActivity(unavailableMessage);
      return;
    }
    const slots = MAX_AUDIO_CUE_TRACKS - audioCues[cue].length;
    if (files.length > slots) {
      setActivity(`${cueLabels[cue]}音频还剩 ${slots} 个位置，请减少选择数量`);
      return;
    }
    const unsupported = files.find((file) => !isSupportedAudioCue(file));
    if (unsupported) {
      setActivity(`${unsupported.name} 格式不支持，请使用 MP3、WAV 或 OGG`);
      return;
    }
    const oversized = files.find((file) => file.size < 1 || file.size > MAX_AUDIO_CUE_BYTES);
    if (oversized) {
      setActivity(`${oversized.name} 超过 20 MB 或为空文件`);
      return;
    }
    setBusyAction(`upload-${cue}`);
    let uploaded = 0;
    try {
      for (let index = 0; index < files.length; index += 1) {
        setActivity(`正在上传 ${cueLabels[cue]}音频 ${index + 1}／${files.length}：${files[index].name}`);
        await uploadTrack(cue, files[index]);
        uploaded += 1;
      }
      const message = `已加入 ${uploaded} 首${cueLabels[cue]}音频；播放时会从 OBS 输出页淡入`;
      setActivity(message);
      setMessage(message);
    } catch (error) {
      const message = error instanceof Error ? error.message : '音频上传失败';
      setActivity(`${message}${uploaded ? `；已保留前 ${uploaded} 首成功音频` : ''}`);
      setMessage(message, 'error');
    } finally {
      setBusyAction(null);
    }
  };

  const performAction = async (key: string, success: string, action: () => Promise<AudioCueState>) => {
    if (!audioCueServiceReady || busyAction) {
      if (!audioCueServiceReady) setActivity(unavailableMessage);
      return;
    }
    setBusyAction(key);
    try {
      await action();
      setActivity(success);
      setMessage(success);
    } catch (error) {
      const message = error instanceof Error ? error.message : '音频操作失败';
      setActivity(message);
      setMessage(message, 'error');
    } finally {
      setBusyAction(null);
    }
  };

  const playTrack = (cue: AudioCueKind, trackId: string) => performAction(`play-${trackId}`, `${cueLabels[cue]}音频播放命令已发送，请检查 OBS 声音。`, () => runAction('POST', `/api/audio-cues/${cue}/play`, { trackId }));
  const playRandom = (cue: AudioCueKind) => performAction(`random-${cue}`, `随机${cueLabels[cue]}音频播放命令已发送，请检查 OBS 声音。`, () => runAction('POST', `/api/audio-cues/${cue}/play`, { random: true }));
  const stopPlayback = () => performAction('stop', '已要求 OBS 将当前音频淡出停止', () => runAction('POST', '/api/audio-cues/stop'));
  const removeTrack = (cue: AudioCueKind, track: AudioCueTrack) => performAction(`remove-${track.id}`, `已从${cueLabels[cue]}播放列表移出：${track.name}`, () => runAction('DELETE', `/api/audio-cues/${cue}/tracks/${track.id}`));

  return <section className="audio-console-panel" aria-label="提示音管理">
    <section className="audio-console-heading">
      <div><span className="eyebrow">OBS CUE AUDIO</span><h2>音频控制台</h2><p>暂停与胜利音频独立管理；只由 OBS Browser Source 输出，控制台预览不会播放。</p>{audioCueApiAvailable !== true && <p className={`audio-cue-api-warning ${audioCueApiAvailable === null ? 'is-checking' : ''}`} role={audioCueApiAvailable === false ? 'alert' : 'status'}>{unavailableMessage}</p>}</div>
      <div className={`audio-cue-now ${playback.status === 'playing' ? 'is-playing' : playback.status === 'stopping' ? 'is-stopping' : ''}`}><span>输出状态</span><strong>{playbackText}</strong><button className="audio-cue-stop" disabled={!audioCueServiceReady || busyAction !== null || playback.status === 'idle'} onClick={stopPlayback}>停止并淡出</button></div>
    </section>
    <AudioCuePlaylistPanel cue="pause" title="暂停音频" tracks={audioCues.pause} enabled={audioCueServiceReady} busy={busyAction !== null} playback={playback} onUpload={uploadTracks} onPlay={playTrack} onRandom={playRandom} onRemove={removeTrack} />
    <AudioCuePlaylistPanel cue="victory" title="胜利音频" tracks={audioCues.victory} enabled={audioCueServiceReady} busy={busyAction !== null} playback={playback} onUpload={uploadTracks} onPlay={playTrack} onRandom={playRandom} onRemove={removeTrack} />
    {activity && <div className="audio-console-status" role="status" aria-live="polite">{activity}</div>}
  </section>;
}

function AudioCuePlaylistPanel({
  cue,
  title,
  tracks,
  enabled,
  busy,
  playback,
  onUpload,
  onPlay,
  onRandom,
  onRemove,
}: {
  cue: AudioCueKind;
  title: string;
  tracks: AudioCueTrack[];
  enabled: boolean;
  busy: boolean;
  playback: AudioCueState['playback'];
  onUpload: (cue: AudioCueKind, event: ChangeEvent<HTMLInputElement>) => void;
  onPlay: (cue: AudioCueKind, trackId: string) => void;
  onRandom: (cue: AudioCueKind) => void;
  onRemove: (cue: AudioCueKind, track: AudioCueTrack) => void;
}) {
  const isActiveCue = playback.cue === cue && playback.status !== 'idle';
  return <section className={`audio-cue-section ${isActiveCue ? 'is-active' : ''}`}>
    <div className="audio-cue-section-heading"><div><span className="eyebrow">{cue === 'pause' ? 'PAUSE' : 'VICTORY'}</span><h3>{title}</h3></div><b>{tracks.length}／{MAX_AUDIO_CUE_TRACKS}</b></div>
    <div className="audio-cue-toolbar"><label className={`file-button ${!enabled || busy ? 'is-disabled' : ''}`}>上传音频<input type="file" multiple disabled={!enabled || busy} aria-label={`上传${title}`} accept="audio/mpeg,audio/wav,audio/ogg,.mp3,.wav,.ogg" onChange={(event) => onUpload(cue, event)} /></label><button disabled={!enabled || busy || !tracks.length} onClick={() => onRandom(cue)}>随机播放</button></div>
    <small className="audio-cue-help">支持 MP3／WAV／OGG，单首不超过 20 MB；开始约 0.7 秒淡入，结束约 0.9 秒淡出。</small>
    <div className="audio-cue-list">
      {tracks.map((track, index) => {
        const isPlaying = playback.cue === cue && playback.trackId === track.id && playback.status !== 'idle';
        return <article className={`audio-cue-track ${isPlaying ? 'is-playing' : ''}`} key={track.id}>
          <span>{String(index + 1).padStart(2, '0')}</span><div><strong title={track.name}>{track.name}</strong><small>{track.mimeType === 'audio/wav' ? 'WAV' : track.mimeType === 'audio/ogg' ? 'OGG' : 'MP3'} · {formatVideoSize(track.sizeBytes)}{isPlaying ? playback.status === 'stopping' ? ' · 正在淡出' : ' · 播放中' : ''}</small></div><div><button className={isPlaying ? 'audio-cue-track-playing' : ''} disabled={!enabled || busy} onClick={() => onPlay(cue, track.id)}>{isPlaying && playback.status === 'playing' ? '正在播放' : '播放此首'}</button><button className="danger" disabled={!enabled || busy} onClick={() => onRemove(cue, track)}>移出</button></div>
        </article>;
      })}
      {!tracks.length && <div className="audio-cue-empty">尚未添加{title}。上传后可指定播放或随机播放。</div>}
    </div>
  </section>;
}

function LibraryPanel({ library, uploadAsset, mutateLibrary, setMessage, registerUnsaved }: { library: LibraryState; uploadAsset: UploadAsset; mutateLibrary: (method: string, path: string, body?: unknown) => Promise<GraphicState>; setMessage: ShowMessage; registerUnsaved: RegisterUnsaved }) {
  const [section, setSection] = useState('library-teams');
  const [newName, setNewName] = useState('');
  const [newLogo, setNewLogo] = useState('');
  const [adding, setAdding] = useState(false);
  const addTeam = async () => {
    setAdding(true);
    try {
      await mutateLibrary('POST', '/api/library/teams', { name: newName, logo: newLogo });
      setNewName(''); setNewLogo(''); setMessage('战队已加入资料库');
    } catch (error) { setMessage(error instanceof Error ? error.message : '新增失败', 'error'); throw error; }
    finally { setAdding(false); }
  };
  useEffect(() => {
    registerUnsaved('new-team', newName || newLogo ? { save: addTeam, discard: () => { setNewName(''); setNewLogo(''); } } : undefined);
    return () => registerUnsaved('new-team');
  }, [newName, newLogo, registerUnsaved]);
  return <main className="library-panel product-page">
    <div className="page-heading"><div><span className="page-kicker">资料库</span><h2>为比赛备好资料</h2><p>资料修改只更新草稿。已经上屏的版本保持原样。</p></div><span className="library-capacity">{library.teams.length} / 16 支战队 · {library.maps.filter((map) => map.image).length} / 7 张地图</span></div>
    <EditorSectionTabs label="资料分类" items={[{ id: 'library-teams', label: `战队 · ${library.teams.length}` }, { id: 'library-maps', label: '地图 · 7' }]} activeId={section} onChange={setSection} />
    <section className="library-section" id="library-teams-panel" role="tabpanel" aria-labelledby="library-teams-tab" hidden={section !== 'library-teams'}>
      <div className="library-heading"><div><h3>战队</h3><p>点击战队展开编辑，修改后需要保存。</p></div></div>
      <details className="library-add-disclosure" open={library.teams.length === 0 ? true : undefined}><summary>＋ 添加战队</summary><div className="library-add"><label>战队名称<input disabled={adding} value={newName} onChange={(event) => setNewName(event.target.value)} placeholder="输入战队名称" /></label><LogoUpload logo={newLogo} uploadAsset={uploadAsset} onUploaded={setNewLogo} /><button disabled={adding || !newName.trim()} className="primary" onClick={() => { void addTeam().catch(() => undefined); }}>{adding ? '正在添加…' : '添加到战队库'}</button></div></details>
      <div className="team-library-grid">{library.teams.map((team) => <TeamLibraryCard key={team.id} team={team} uploadAsset={uploadAsset} mutateLibrary={mutateLibrary} setMessage={setMessage} registerUnsaved={registerUnsaved} />)}{library.teams.length === 0 && <p className="empty-library">还没有战队。填写名称即可添加，Logo 可以稍后补充。</p>}</div>
    </section>
    <section className="library-section" id="library-maps-panel" role="tabpanel" aria-labelledby="library-maps-tab" hidden={section !== 'library-maps'}><div className="library-heading"><div><h3>固定地图库</h3><p>上传后立即入库，草稿会使用新图片。</p></div><span>7 张</span></div>
      <div className="map-library-grid">{library.maps.map((map) => <MapLibraryCard key={map.id} map={map} uploadAsset={uploadAsset} mutateLibrary={mutateLibrary} setMessage={setMessage} />)}</div>
    </section>
  </main>;
}

function TeamLibraryCard({ team, uploadAsset, mutateLibrary, setMessage, registerUnsaved }: { team: LibraryTeam; uploadAsset: UploadAsset; mutateLibrary: (method: string, path: string, body?: unknown) => Promise<GraphicState>; setMessage: ShowMessage; registerUnsaved: RegisterUnsaved }) {
  const [name, setName] = useState(team.name);
  const [logo, setLogo] = useState(team.logo);
  const [saving, setSaving] = useState(false);
  useEffect(() => { setName(team.name); setLogo(team.logo); }, [team.name, team.logo]);
  const save = async () => {
    setSaving(true);
    try { await mutateLibrary('PUT', `/api/library/teams/${team.id}`, { name, logo }); setMessage(`${name} 已更新，草稿引用已同步`); }
    catch (error) { setMessage(error instanceof Error ? error.message : '更新失败', 'error'); throw error; }
    finally { setSaving(false); }
  };
  const changed = name !== team.name || logo !== team.logo;
  useEffect(() => {
    registerUnsaved(team.id, changed ? { save, discard: () => { setName(team.name); setLogo(team.logo); } } : undefined);
    return () => registerUnsaved(team.id);
  }, [name, logo, team.name, team.logo, registerUnsaved]);
  const [removing, setRemoving] = useState(false);
  const remove = async () => {
    setRemoving(false);
    try { await mutateLibrary('DELETE', `/api/library/teams/${team.id}`); setMessage(`${team.name} 已移除`); }
    catch (error) { setMessage(error instanceof Error ? error.message : '移除失败', 'error'); }
  };
  return <>
    {removing && <ProductDialog title="移出战队库？" onClose={() => setRemoving(false)}>
      <p>将移出「{team.name}」。草稿会保留当前快照。</p>
      <div className="dialog-actions">
        <button onClick={() => setRemoving(false)}>取消</button>
        <button className="danger" onClick={remove}>确认移出</button>
      </div>
    </ProductDialog>}
    <details className={`team-library-card ${changed ? 'has-changes' : ''}`}><summary><span className="team-library-avatar">{logo ? <img src={logo} alt="" /> : '—'}</span><span className="team-library-identity"><strong>{name || team.name}</strong><small role="status">{saving ? '保存中…' : changed ? '有未保存修改' : logo ? '已保存' : '名称已保存 · 可补 Logo'}</small></span><span className="team-edit-hint">编辑 <span aria-hidden="true">⌄</span></span></summary><div className="team-library-form"><LogoUpload logo={logo} uploadAsset={uploadAsset} onUploaded={setLogo} buttonLabel="更换 Logo 图片" /><label>战队名称<input aria-label={`${team.name} 战队名称`} value={name} onChange={(event) => setName(event.target.value)} /></label><div className="team-card-actions"><button className={changed ? 'primary' : ''} disabled={!changed || saving} onClick={() => { void save().catch(() => undefined); }}>保存战队修改</button><button className="quiet-button danger" onClick={() => setRemoving(true)}>移出战队库</button></div></div></details>
  </>;
}

function MapLibraryCard({ map, uploadAsset, mutateLibrary, setMessage }: { map: LibraryMap; uploadAsset: UploadAsset; mutateLibrary: (method: string, path: string, body?: unknown) => Promise<GraphicState>; setMessage: ShowMessage }) {
  return <article className="map-library-card"><div>{map.image ? <img src={map.image} alt="" /> : <span>MAP</span>}</div><h3>{map.name}</h3><LogoUpload logo={map.image} uploadAsset={uploadAsset} buttonLabel={map.image ? '更换地图背景' : '上传地图背景'} placeholder="MAP" onUploaded={async (image) => {
    try { await mutateLibrary('PUT', `/api/library/maps/${map.id}`, { image }); setMessage(`${map.name} 背景已更新`); }
    catch (error) { setMessage(error instanceof Error ? error.message : '更新失败', 'error'); }
  }} /></article>;
}

function LogoUpload({ logo, uploadAsset, onUploaded, buttonLabel = '选择 Logo 图片', placeholder = 'LOGO' }: { logo?: string; uploadAsset: UploadAsset; onUploaded: (url: string) => void | Promise<void>; buttonLabel?: string; placeholder?: string }) {
  const [status, setStatus] = useState('');
  const handleChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    setStatus('准备图片…');
    try { const result = await uploadAsset(file, (phase) => setStatus(phase === 'compressing' ? '正在压缩…' : '上传中…')); await onUploaded(result.url); setStatus(result.compressed ? `已压缩 ${formatMegabytes(result.originalBytes)} → ${formatMegabytes(result.finalBytes)}` : '已上传'); }
    catch (error) { setStatus(error instanceof Error ? error.message : '上传失败'); }
  };
  return <div className="logo-upload"><span className="logo-preview">{logo ? <img src={logo} alt="" /> : placeholder}</span><label className="file-button">{buttonLabel}<input type="file" aria-label={buttonLabel} accept="image/png,image/jpeg,image/webp" onChange={handleChange} /></label>{status && <small role="status" aria-live="polite">{status}</small>}</div>;
}

function BpAudioPlaylist({ audio, uploadAsset, onChange }: { audio: BpConfig['audio']; uploadAsset: UploadAsset; onChange: (audio: BpConfig['audio']) => void }) {
  const [status, setStatus] = useState('');
  const handleChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files || []);
    event.target.value = '';
    if (!files.length) return;
    const remaining = MAX_BP_AUDIO_TRACKS - audio.tracks.length;
    if (files.length > remaining) {
      setStatus(`BP 音频库还剩 ${remaining} 个位置，请减少选择数量`);
      return;
    }
    const unsupported = files.find((file) => !isSupportedAudioCue(file));
    if (unsupported) {
      setStatus(`${unsupported.name} 格式不支持，请使用 MP3、WAV 或 OGG`);
      return;
    }
    const oversized = files.find((file) => file.size < 1 || file.size > MAX_AUDIO_CUE_BYTES);
    if (oversized) {
      setStatus(`${oversized.name} 超过 20 MB 或为空文件`);
      return;
    }
    let tracks = [...audio.tracks];
    let uploaded = 0;
    try {
      for (let index = 0; index < files.length; index += 1) {
        const file = files[index];
        setStatus(`正在上传 BP 音频 ${index + 1}／${files.length}：${file.name}`);
        const result = await uploadAsset(file, () => setStatus(`正在上传 BP 音频 ${index + 1}／${files.length}：${file.name}`));
        const id = globalThis.crypto?.randomUUID?.() ?? `bp-audio-${Date.now()}-${index}-${Math.random().toString(36).slice(2)}`;
        tracks = [...tracks, { id, url: result.url, name: file.name }];
        onChange({ tracks });
        uploaded += 1;
      }
      setStatus(`已加入 ${uploaded} 首 BP 音频；每次预览或上屏会随机选择 1 首`);
    } catch (error) {
      const message = error instanceof Error ? error.message : '上传失败';
      setStatus(`${message}${uploaded ? `；已保留前 ${uploaded} 首` : ''}`);
    }
  };
  const remove = (track: BpAudioTrack) => {
    onChange({ tracks: audio.tracks.filter((item) => item.id !== track.id) });
    setStatus(`已移出：${track.name}`);
  };
  return <div className="bp-audio-playlist"><div className="bp-audio-toolbar"><div><span>随机音频库</span><strong>每次预览播放或同步显示时随机选择 1 首</strong></div><b>{audio.tracks.length}／{MAX_BP_AUDIO_TRACKS}</b><label className="file-button">上传音频<input type="file" multiple aria-label="上传 BP 流程音频" accept="audio/mpeg,audio/wav,audio/ogg,.mp3,.wav,.ogg" onChange={handleChange} /></label></div><small className="bp-audio-help">支持 MP3／WAV／OGG，单首不超过 20 MB；音频播放 1 次，不循环。</small><div className="bp-audio-list">{audio.tracks.map((track, index) => <article className="bp-audio-track" key={track.id}><span>{String(index + 1).padStart(2, '0')}</span><strong title={track.name}>{track.name}</strong><button className="danger" aria-label={`移出 ${track.name}`} onClick={() => remove(track)}>移出</button></article>)}{!audio.tracks.length && <div className="bp-audio-empty">尚未添加 BP 音频。可一次选择多首，系统每次自动随机播放 1 首。</div>}</div>{status && <small className="bp-audio-status" role="status" aria-live="polite">{status}</small>}</div>;
}

export function GraphicRenderer({ data, visible, capture = false, preview = false }: { data: RenderData; visible: boolean; capture?: boolean; preview?: boolean }) {
  const brand=data.brand;
  const graphic = !visible
    ? <div className="off-air" />
    : brand?.s16 && (data.card || data.template === 'holding') ? <HoldingGraphic data={data} enableVideo={false} videoMuted />
    : data.card && brand ? <div className="graphic event-card"><div className="bp-backdrop" /><div className="event-copy">{brand.logo&&<img src={brand.logo}/>}<small>///　{data.season}</small><h1>{brand[data.card]}</h1><b>{data.dayLabel}</b></div></div>
    : data.template === 'matchup'
      ? <MatchupGraphic data={data} />
      : data.template === 'bp'
        ? <BpGraphic data={data} />
        : data.template === 'holding'
          ? <HoldingGraphic data={data} enableVideo={!capture} videoMuted={preview || !data.holding.videoAudioEnabled} />
          : <TodayGraphic data={data} />;
  if (brand?.s16) return <seasonContext.Provider value={data.season ?? ''}><div className="air-stage ink-screen">{graphic}</div></seasonContext.Provider>;
  if(brand)return <seasonContext.Provider value={data.season ?? ''}><div className={brand.custom?'air-stage custom-brand':'air-stage'} style={{'--orange':brand.accent,'--event-art':brand.background?'url('+JSON.stringify(brand.background)+')':'none'} as CSSProperties}>{graphic}{visible&&brand.logo&&!data.card&&<img className="event-logo" src={brand.logo} alt=""/>}</div></seasonContext.Provider>
  return <>{import.meta.env.MODE === 'legacy' && data.template === 'bp' && !capture && !preview && <BpAudioPlayer bp={data.bp} playback={data.bpPlayback ?? createDefaultBpPlayback()} active={visible} />}{graphic}</>;
}

export function PreviewFrame({ data }: { data: RenderData }) {
  const frameRef = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(1);
  useEffect(() => {
    const frame = frameRef.current;
    if (!frame || (frame.closest('.director') && CSS.supports('transform', 'scale(calc(100cqw / 1920px))'))) return;
    const update = () => setScale(Math.min(1, frame.clientWidth / 1920));
    update();
    const observer = new ResizeObserver(update);
    observer.observe(frame);
    return () => observer.disconnect();
  }, []);
  return <div className="preview-frame" ref={frameRef}><div className="preview-canvas" style={{ transform: `scale(${scale})` }}><GraphicRenderer data={data} visible={data.visible !== false} preview /></div></div>;
}

function Shield({ logo, className = '' }: { logo?: string; className?: string }) { return logo ? <img className={`team-logo ${className}`} src={logo} alt="" /> : <span className={`shield ${className}`}><span /></span>; }
function TeamName({ name, fit }: { name: string; fit?: boolean }) { const lengthClass = name.length > 18 ? 'is-long' : name.length > 12 ? 'is-medium' : ''; return <strong data-fit={fit ? 'teams' : undefined} className={`team-name ${lengthClass}`}>{name}</strong>; }
function todayTeamNameClass(name: string) { return name.length > 14 ? 'is-long' : name.length > 8 ? 'is-medium' : ''; }
function TeamPair({ item, large = false, print }: { item: Match; large?: boolean; print?: boolean }) {
  const team = (side: Team, opponent: Team) => <div className={`team-block ${large ? 'large' : ''}`}>
    <Shield logo={side.logo} />
    <TeamName name={print ? teamLabel(side, opponent) : side.name} fit={print} />
  </div>;
  return <>{team(item.teamA, item.teamB)}<div className="versus">VS</div>{team(item.teamB, item.teamA)}</>;
}

function BpAudioPlayer({ bp, playback, active }: { bp: BpConfig; playback: BpPlayback; active: boolean }) {
  const audioRef = useRef<HTMLAudioElement>(null);
  const track = playback.audioTrackId
    ? bp.audio.tracks.find((item) => item.id === playback.audioTrackId)
    : bp.audio.tracks[0];
  const shouldPlay = active && !playback.audioSuppressed && playback.phase !== 'hidden' && playback.startedAt > 0 && Boolean(track?.url);

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
    let cancelled = false;
    let animationFrame = 0;

    if (!shouldPlay) {
      const initialVolume = audio.volume;
      const fadeStartedAt = performance.now();
      const fade = (now: number) => {
        if (cancelled) return;
        const progress = Math.min(1, Math.max(0, (now - fadeStartedAt) / 500));
        audio.volume = Math.min(1, Math.max(0, initialVolume * (1 - progress)));
        if (progress < 1) animationFrame = requestAnimationFrame(fade);
        else { audio.pause(); audio.currentTime = 0; audio.volume = 1; }
      };
      animationFrame = requestAnimationFrame(fade);
      return () => { cancelled = true; cancelAnimationFrame(animationFrame); };
    }

    const start = () => {
      if (cancelled || !Number.isFinite(audio.duration)) return;
      const resumeTime = getBpAudioResumeTime(playback.startedAt, audio.duration);
      audio.volume = 1;
      if (resumeTime === null) { audio.pause(); return; }
      audio.currentTime = resumeTime;
      void audio.play().catch(() => undefined);
    };
    if (audio.readyState >= HTMLMediaElement.HAVE_METADATA) start();
    else audio.addEventListener('loadedmetadata', start, { once: true });
    return () => {
      cancelled = true;
      audio.removeEventListener('loadedmetadata', start);
      cancelAnimationFrame(animationFrame);
    };
  }, [playback.audioTrackId, playback.runId, playback.startedAt, shouldPlay, track?.url]);

  return <audio className="bp-audio-player" ref={audioRef} src={track?.url} preload="auto" loop={false} />;
}

function AudioCuePlayer({ audioCues }: { audioCues: AudioCueState }) {
  const audioRef = useRef<HTMLAudioElement>(null);
  const fadeFrameRef = useRef<number | null>(null);
  const naturalFadeTimerRef = useRef<number | null>(null);
  const activeRequestIdRef = useRef<number | null>(null);
  const stoppingRequestIdRef = useRef<number | null>(null);

  const clearFade = useCallback(() => {
    if (fadeFrameRef.current !== null) window.cancelAnimationFrame(fadeFrameRef.current);
    fadeFrameRef.current = null;
  }, []);
  const clearNaturalFade = useCallback(() => {
    if (naturalFadeTimerRef.current !== null) window.clearTimeout(naturalFadeTimerRef.current);
    naturalFadeTimerRef.current = null;
  }, []);
  const finishPlayback = useCallback((requestId: number) => {
    if (activeRequestIdRef.current !== requestId) return;
    activeRequestIdRef.current = null;
    stoppingRequestIdRef.current = null;
    clearFade();
    clearNaturalFade();
    const audio = audioRef.current;
    if (audio) {
      audio.onended = null;
      audio.onerror = null;
      audio.onloadedmetadata = null;
    }
    void fetch(`${API}/api/audio-cues/complete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ requestId }),
    }).catch(() => undefined);
  }, [clearFade, clearNaturalFade]);
  const fadeTo = useCallback((targetVolume: number, duration: number, onDone?: () => void) => {
    const audio = audioRef.current;
    if (!audio) {
      onDone?.();
      return;
    }
    clearFade();
    const initialVolume = audio.volume;
    const startedAt = performance.now();
    const tick = (now: number) => {
      const progress = Math.min(1, Math.max(0, (now - startedAt) / duration));
      audio.volume = Math.min(1, Math.max(0, initialVolume + (targetVolume - initialVolume) * progress));
      if (progress < 1) fadeFrameRef.current = window.requestAnimationFrame(tick);
      else {
        fadeFrameRef.current = null;
        onDone?.();
      }
    };
    fadeFrameRef.current = window.requestAnimationFrame(tick);
  }, [clearFade]);
  const startTrack = useCallback((track: AudioCueTrack, requestId: number) => {
    const audio = audioRef.current;
    if (!audio) return;
    const begin = () => {
      clearFade();
      clearNaturalFade();
      stoppingRequestIdRef.current = null;
      activeRequestIdRef.current = requestId;
      audio.pause();
      audio.volume = 0;
      audio.onended = () => finishPlayback(requestId);
      audio.onerror = () => finishPlayback(requestId);
      const play = () => {
        if (activeRequestIdRef.current !== requestId) return;
        void audio.play().then(() => {
          if (activeRequestIdRef.current !== requestId) return;
          fadeTo(1, AUDIO_CUE_FADE_IN_MS);
          if (Number.isFinite(audio.duration) && audio.duration > 0) {
            naturalFadeTimerRef.current = window.setTimeout(() => {
              if (activeRequestIdRef.current === requestId) fadeTo(0, AUDIO_CUE_FADE_OUT_MS);
            }, Math.max(0, audio.duration * 1000 - AUDIO_CUE_FADE_OUT_MS));
          }
        }).catch(() => finishPlayback(requestId));
      };
      audio.onloadedmetadata = play;
      audio.src = track.url;
      audio.load();
      if (audio.readyState >= HTMLMediaElement.HAVE_METADATA) play();
    };
    if (!audio.paused && activeRequestIdRef.current !== null) {
      // 先让上一首淡出，再开始下一首；旧的 ended 事件不会完成新请求。
      activeRequestIdRef.current = requestId;
      clearNaturalFade();
      fadeTo(0, AUDIO_CUE_FADE_OUT_MS, begin);
    } else {
      begin();
    }
  }, [clearFade, clearNaturalFade, fadeTo, finishPlayback]);
  const stopCurrentTrack = useCallback((requestId: number) => {
    const audio = audioRef.current;
    activeRequestIdRef.current = requestId;
    clearNaturalFade();
    if (!audio || audio.paused) {
      finishPlayback(requestId);
      return;
    }
    fadeTo(0, AUDIO_CUE_FADE_OUT_MS, () => {
      audio.pause();
      audio.currentTime = 0;
      audio.removeAttribute('src');
      audio.load();
      finishPlayback(requestId);
    });
  }, [clearNaturalFade, fadeTo, finishPlayback]);

  useEffect(() => {
    const playback = audioCues.playback;
    if (playback.status === 'stopping') {
      if (stoppingRequestIdRef.current !== playback.requestId) {
        stoppingRequestIdRef.current = playback.requestId;
        stopCurrentTrack(playback.requestId);
      }
      return;
    }
    if (playback.status !== 'playing' || !playback.cue || !playback.trackId) return;
    if (activeRequestIdRef.current === playback.requestId) return;
    const track = audioCues[playback.cue].find((item) => item.id === playback.trackId);
    if (!track) {
      activeRequestIdRef.current = playback.requestId;
      finishPlayback(playback.requestId);
      return;
    }
    startTrack(track, playback.requestId);
  }, [audioCues, finishPlayback, startTrack, stopCurrentTrack]);

  useEffect(() => () => {
    clearFade();
    clearNaturalFade();
    audioRef.current?.pause();
  }, [clearFade, clearNaturalFade]);

  return <audio className="audio-cue-player" ref={audioRef} preload="auto" loop={false} aria-hidden="true" />;
}

function TodayGraphic({ data }: { data: RenderData }) {
  const matches = activeTodayMatches(data);
  const print = data.brand?.s16;
  const fit = useFit(print ? JSON.stringify(matches) : '');
  return <div className="graphic today-screen" ref={print ? fit : undefined}>
    <GraphicHeader title="赛程预告" english="SCHEDULE PREVIEW" />
    {print && <Mark art={data.brand?.print ?? {}} />}
    <div className={`today-cards count-${matches.length}`}>
      {matches.map((item, index) => <div className="today-card" key={item.id}>
        <div className="card-kicker">MATCH 0{index + 1}<span className={item.status === 'live' ? 'card-live' : ''}>{item.status === 'live' ? 'LIVE' : ''}</span></div>
        <div className="match-time">{item.time}</div>
        <div className="start-label">{item.status === 'live' ? 'IN PROGRESS' : 'START'}</div>
        <div className="card-teams">
          <Shield logo={item.teamA.logo} />
          <span data-fit={print ? item.id : undefined} className={todayTeamNameClass(item.teamA.name)}>{print ? teamLabel(item.teamA, item.teamB) : item.teamA.name}</span>
          <b>VS</b>
          <Shield logo={item.teamB.logo} />
          <span data-fit={print ? item.id : undefined} className={todayTeamNameClass(item.teamB.name)}>{print ? teamLabel(item.teamB, item.teamA) : item.teamB.name}</span>
        </div>
        <i className="orange-line" />
      </div>)}
    </div>
    <FrameFooter />
  </div>;
}
function MatchupScene({ item, brand }: { item: Match; brand?: Brand }) {
  const season = useContext(seasonContext);
  const fit = useFit(brand?.s16 ? JSON.stringify(item) : '');
  return <div className="matchup-scene" ref={brand?.s16 ? fit : undefined}>
    <div className="matchup-heading">
      {brand?.s16 ? <Mark art={brand.print ?? {}} /> : <span className="eyebrow">{season}</span>}
      <h2>本场对阵</h2><span className="subline">{season}</span>
    </div>
    <div className="matchup-body"><TeamPair item={item} large print={brand?.s16} /></div>
    <div className="matchup-meta"><span>比赛时间</span><strong>{item.time || "即将开始"}</strong><b>{item.bestOf}</b><small>BEST OF {item.bestOf.replace('BO', '')}</small></div>
    <div className="orange-slasher" />
  </div>;
}
function MatchupGraphic({ data }: { data: RenderData }) { return <div className="graphic matchup-screen"><div className="bp-backdrop" aria-hidden="true" /><MatchupScene item={data.match} brand={data.brand} /><FrameFooter /></div>; }
function BpIntroLockup({ mode }: { mode: BpConfig['mode'] }) {
  return <div className="bp-intro-screen">
    <div className="bp-intro-watermark" aria-hidden="true">BP</div>
    <div className="bp-intro-lockup">
      <div className="bp-intro-brand">
        <span className="bp-intro-slashes">///</span>
        <strong>{useContext(seasonContext)}</strong>
        <small>{mode} · MAP VETO</small>
      </div>
      <i aria-hidden="true" />
      <div className="bp-intro-title">
        <span>MAP SELECTION</span>
        <h2>地图BP环节</h2>
        <small>{useContext(seasonContext)}</small>
      </div>
    </div>
  </div>;
}
function BpGraphic({ data }: { data: RenderData }) {
  if (data.brand?.s16) return <PrintVeto data={data} brand={data.brand} finale={<MatchupScene item={data.match} brand={data.brand} />} />;
  const cards = deriveBpCards(data.bp);
  const playback = data.bpPlayback ?? { ...createDefaultBpPlayback(), phase: 'complete', revealedCount: 7 };
  const currentIndex = playback.animateIndex ?? -1;
  const teamLogo = (team?: 'teamA' | 'teamB') => team ? data.match[team].logo : undefined;
  const isIntro = playback.phase === 'intro';
  const isFinale = playback.phase === 'matchup';
  return <div className="graphic bp-screen"><div className="bp-backdrop" aria-hidden="true" />{isIntro && <BpIntroLockup mode={data.bp.mode} />}<div className={`bp-stage-main phase-${playback.phase} ${isIntro ? 'is-hidden' : ''}`}><div className={`bp-heading phase-${playback.phase}`}><span className="eyebrow">{useContext(seasonContext)}</span><h2>地图 BP 环节</h2><span>{data.bp.mode} · MAP VETO</span></div><div className="bp-cards">{cards.map((card, index) => {
    const revealed = index < playback.revealedCount;
    return <article className={`bp-card bp-${card.kind} ${revealed ? 'is-revealed' : ''} ${index === currentIndex ? 'is-dropping' : ''}`} key={`${index}-${card.map.id}`}><header><span>MAP {String(index + 1).padStart(2, '0')}</span><strong>{card.map.name}</strong></header><div className="bp-map-image">{card.map.image ? <img src={card.map.image} alt="" /> : <div className="bp-map-placeholder"><span>MAP</span><b>{String(index + 1).padStart(2, '0')}</b></div>}{card.kind === 'ban' && <Ban className="bp-ban-icon" aria-hidden="true" strokeWidth={2.4} />}</div><div className={`bp-card-actions ${card.kind === 'ban' ? 'one-row' : 'two-row'}`}>{card.kind === 'left' && <div className="bp-action-row bp-left-label"><span>最终剩余</span></div>}{card.actor && <div className="bp-action-row"><Shield logo={teamLogo(card.actor)} /><span>{card.kind === 'ban' ? '禁用' : '选择地图'}</span></div>}{card.sideChooser && <div className="bp-action-row bp-side-row"><Shield logo={teamLogo(card.sideChooser)} /><span>选择阵营 · <b>{card.side}</b></span></div>}</div></article>;
  })}</div></div>{isFinale && <><div className="bp-transition-sweep" aria-hidden="true" /><div className="bp-finale"><MatchupScene item={data.match} /></div></>}<FrameFooter /></div>;
}

function HoldingVideoStage({ videos, muted }: { videos: HoldingVideo[]; muted: boolean }) {
  const [currentIndex, setCurrentIndex] = useState(0);
  const [failedIds, setFailedIds] = useState<string[]>([]);
  const [fading, setFading] = useState(false);
  const fadeTimerRef = useRef<number | null>(null);
  const visibleVideos = getVisibleHoldingVideos(videos);
  const playlistKey = visibleVideos.map((video) => `${video.id}:${video.url}`).join('|');
  const currentVideo = visibleVideos[currentIndex] ?? visibleVideos[0];
  const failedSet = new Set(failedIds);
  const playableCount = visibleVideos.filter((video) => !failedSet.has(video.id)).length;

  useEffect(() => {
    if (fadeTimerRef.current !== null) window.clearTimeout(fadeTimerRef.current);
    fadeTimerRef.current = null;
    setCurrentIndex(0);
    setFailedIds([]);
    setFading(false);
    return () => {
      if (fadeTimerRef.current !== null) window.clearTimeout(fadeTimerRef.current);
    };
  }, [playlistKey]);

  const findNextIndex = (blocked: Set<string>) => {
    for (let offset = 1; offset <= visibleVideos.length; offset += 1) {
      const candidate = (currentIndex + offset) % visibleVideos.length;
      if (!blocked.has(visibleVideos[candidate].id)) return candidate;
    }
    return -1;
  };
  const advance = () => {
    if (playableCount <= 1 || fadeTimerRef.current !== null) return;
    const nextIndex = findNextIndex(failedSet);
    if (nextIndex < 0) return;
    setFading(true);
    fadeTimerRef.current = window.setTimeout(() => {
      setCurrentIndex(nextIndex);
      setFading(false);
      fadeTimerRef.current = null;
    }, HOLDING_VIDEO_FADE_MS);
  };
  const skipFailed = () => {
    if (!currentVideo) return;
    const blocked = new Set(failedSet).add(currentVideo.id);
    setFailedIds([...blocked]);
    const nextIndex = findNextIndex(blocked);
    if (nextIndex >= 0) setCurrentIndex(nextIndex);
    setFading(false);
  };

  if (!currentVideo || playableCount === 0) return null;
  return <div className="holding-video-stage" aria-hidden="true">
    <video
      key={currentVideo.id}
      className={fading ? 'is-fading' : ''}
      src={currentVideo.url}
      muted={muted || currentVideo.muted === true}
      autoPlay
      playsInline
      preload="auto"
      loop={playableCount === 1}
      onEnded={advance}
      onError={skipFailed}
    />
  </div>;
}

export const holdingSource = '/holding/cspl-holding-bg.jpg';

// Only the hidden strokes need a fill. Sample the unobstructed vertical of the L
// at the same height, preserving the wear gradient without repainting the master.
function HoldingInk() {
  const id = useId();
  return <svg width="1920" height="1080">
    <defs>
      <pattern id={id} width="70" height="1080" patternUnits="userSpaceOnUse">
        <image href={holdingSource} x="-1036" width="1920" height="1080" />
      </pattern>
    </defs>
    <rect width="1920" height="1080" fill={`url(#${id})`} />
  </svg>;
}

function HoldingArtwork() {
  return <div className="holding-artwork">
    <div className="holding-atmosphere">
      <img className="holding-storm" src={holdingSource} alt="" />
    </div>
    {['wordmark', 'season'].map(layer => <div key={layer} className={`holding-${layer}`}>
      <HoldingInk />
      <img className="holding-print" src={holdingSource} alt="" />
    </div>)}
    <img className="holding-figures" src={holdingSource} alt="" />
  </div>;
}

function HoldingGraphic({ data, enableVideo, videoMuted }: { data: RenderData; enableVideo: boolean; videoMuted: boolean }) {
  const fallbackCountdown: HoldingCountdown = {
    status: 'idle',
    configuredSeconds: data.holding.countdownDurationSeconds,
    remainingSeconds: data.holding.countdownDurationSeconds,
    endsAt: 0,
    revision: 0,
  };
  const countdown = data.holdingCountdown ?? fallbackCountdown;
  const remainingSeconds = useHoldingSeconds(countdown);
  const matches = data.holding.matches.slice(0, data.holding.matchCount);
  const custom = data.brand?.custom;
  const season = useContext(seasonContext);
  if (data.brand?.s16) return <PosterBoard data={data} complete={countdown.status === 'complete'}
    time={!remainingSeconds && countdown.status === 'idle' ? '∞' : formatCountdown(remainingSeconds)} />;
  const eventTitle = custom && season.trim() === 'CSPL S15' ? '' : season;
  const announcements = data.holding.announcements.map((item) => item.trim())
    .filter(item => item && !(custom && item === '感谢观看 CSPL S15'));
  const sponsors = data.holding.sponsors.filter((item) => item.logo);
  const visibleVideos = getVisibleHoldingVideos(data.holding.videos);
  return <div className={`graphic holding-screen ${countdown.status === 'running' ? 'is-counting' : ''}`}>
    <div className="holding-hero-art" aria-hidden="true">
      {!custom && <HoldingArtwork />}
      {import.meta.env.MODE !== 'legacy' || data.brand ? <div id="holding-video-host" /> : enableVideo && <HoldingVideoStage videos={visibleVideos} muted={videoMuted} />}
    </div>
    <div className="holding-brand-mask" aria-hidden="true">
      {custom ? <b className="holding-custom">{eventTitle}</b> : <div className="holding-brand-art">
        <img className="holding-title" src={holdingSource} alt="" />
        <img className="holding-number" src={holdingSource} alt="" />
        <img className="holding-emblem" src={holdingSource} alt="" />
      </div>}
      <span className="holding-stage-label">{data.holding.stageLabel}</span>
    </div>
    <div className="holding-scanline" aria-hidden="true" />
    <div className="holding-orange-node" aria-hidden="true" />
    <section className={`holding-match-panel holding-count-${matches.length}`} aria-label="比赛列表">
      {matches.map((item) => <article className={`holding-match-row is-${item.status}`} key={item.id}>
        <div className="holding-time-label">{item.timeLabel}</div>
        <div className="holding-versus-row">
          <Shield logo={item.teamA.logo} className="holding-team-logo" />
          <strong>{data.brand || item.status === 'upcoming' ? 'VS' : `${item.scoreA} : ${item.scoreB}`}</strong>
          <Shield logo={item.teamB.logo} className="holding-team-logo" />
        </div>
      </article>)}
    </section>
    <section className="holding-countdown-panel" aria-label="倒计时">
      <span>{data.holding.countdownLabel}</span>
      {data.brand && countdown.status==='complete'?<b className="holding-zero">{data.brand.zero}</b>:<strong>{!remainingSeconds && countdown.status==='idle'?'∞':formatCountdown(remainingSeconds)}</strong>}
    </section>
    <section className="holding-bottom-strip" aria-label="公告与赞助商">
      <div className="holding-ticker-panel">
        <h2>{data.holding.headline}</h2>
        <div className="holding-ticker-window">
          {announcements.length > 0 ? <div className="holding-ticker-track">
            {[0, 1].map((copy) => <div className="holding-ticker-set" key={copy} aria-hidden={copy === 1}>{announcements.map((announcement, index) => <span key={`${copy}-${index}`}>{announcement}<b>///</b></span>)}</div>)}
          </div> : <span className="holding-ticker-empty">{eventTitle}</span>}
        </div>
      </div>
      <div className="holding-sponsor-panel">
        <span>{data.holding.sponsorTitle}</span>
        <div className={`holding-sponsor-logos sponsor-count-${sponsors.length}`}>{sponsors.map((sponsor) => <img key={sponsor.id} src={sponsor.logo} alt="" />)}</div>
      </div>
    </section>
  </div>;
}

function GraphicHeader({ title, english }: { title: string; english: string }) { return <div className="graphic-header"><div><span className="eyebrow">{useContext(seasonContext)}</span><h2>{title}</h2><span className="english-title">{english}</span></div></div>; }
function FrameFooter() { return <div className="slash-mark">///</div>; }

if (import.meta.env.MODE === "legacy" && document.getElementById('root')) createRoot(document.getElementById('root')!).render(<App />);
