import { normalizeBpAudio, type AudioCueState, type GraphicDraft, type HoldingVideo } from '../shared/state';

export const channels = ['pause', 'victory', 'bp', 'holding', 'effect', 'video'] as const;
export type Channel = typeof channels[number];
export type AudioChannel = Exclude<Channel, 'video'>;
export const names: Record<Channel, string> = {
  pause: '暂停', victory: '胜局', bp: 'BP', holding: '中场音乐', effect: '音效', video: '中场视频',
};
export const modes = {
  sequence: '顺序播放', random: '随机连播', loop: '列表循环',
  repeat: '单曲循环', once: '播一首', randomOnce: '随机一首',
};
export type Mode = keyof typeof modes;
export type Track = {
  id: string;
  name: string;
  url: string;
  volume?: number;
  muted?: boolean;
  visible?: boolean;
  group?: string;
};
export type Video = HoldingVideo & Pick<Track, 'volume' | 'group'>;
export type Settings = { volume: number; muted: boolean; mode: Mode };
export type MediaConfig = {
  playlists: Record<AudioChannel, Track[]>;
  videos: Video[];
  videoGroup: string;
  holdingSource: 'music' | 'video' | 'silent';
  channels: Record<Channel, Settings>;
  fadeInMs: number;
  fadeOutMs: number;
};
export type MediaCommand = { id: string; action: string; value?: number | string; videoId?: string };
export type Playback = {
  id: string;
  name: string;
  state: 'loading' | 'playing' | 'paused' | 'fading';
  position: number;
  duration: number;
  gain: number;
};
export type MediaStatus = {
  muted: boolean;
  cold: boolean;
  ducked: boolean;
  inBreak: boolean;
  channels: Partial<Record<Channel, Playback>>;
  warning: string;
  playbackError?: string;
  warningId: number;
};
export type MediaPanelProps = {
  catalog?: Track[];
  config: MediaConfig;
  onChange: (next: MediaConfig, field?: string) => void;
  append?: (kind: Channel, items: Track[]) => void;
  send: (command: MediaCommand) => void;
  status: MediaStatus | null;
  uploads?: {
    scope: string;
    status: Record<string, string>;
    report: (id: string, message: string) => void;
  };
  upload: (file: File) => Promise<string>;
  notify: (msg: string) => void;
};

function settings(mode: Mode): Settings {
  return { mode, volume: 100, muted: false };
}

export function createMediaConfig(draft: GraphicDraft, cues: AudioCueState): MediaConfig {
  return {
    playlists: {
      pause: (cues.pause ?? []).map(item => ({ ...item })),
      victory: (cues.victory ?? []).map(item => ({ ...item })),
      bp: normalizeBpAudio(draft.bp.audio).tracks,
      holding: [],
      effect: [],
    },
    videos: (draft.holding.videos ?? []).map(item => ({ ...item })),
    videoGroup: '',
    holdingSource: draft.holding.videoAudioEnabled ? 'video' : 'silent',
    channels: {
      pause: settings('random'), victory: settings('randomOnce'), bp: settings('randomOnce'),
      holding: settings('random'), effect: settings('once'), video: settings('loop'),
    },
    fadeInMs: 650,
    fadeOutMs: 900,
  };
}

export function tracks(config: MediaConfig, kind: Channel): Track[] {
  return kind === 'video' ? config.videos : config.playlists[kind];
}

export function available(config: MediaConfig, kind: Channel): Track[] {
  return tracks(config, kind).filter(item => item.visible !== false &&
    (kind !== 'video' || !config.videoGroup || item.group === config.videoGroup));
}

export function volume(value: number): number {
  return Number.isFinite(value) ? Math.max(0, Math.min(100, value)) : 0;
}

export function level(config: MediaConfig, kind: Channel, item: Track): number {
  const channel = config.channels[kind];
  if (channel.muted || item.muted) return 0;
  if (kind === 'video' && config.holdingSource !== 'video') return 0;
  if (kind === 'holding' && config.holdingSource !== 'music') return 0;
  return volume(channel.volume) * volume(item.volume ?? 100) / 10000;
}

export function isLocalMedia(url: string): boolean {
  if (!url || /[\\\r\n\t]/.test(url)) return false;
  if (url.startsWith('blob:')) return true;
  if (url.startsWith('/') && !url.startsWith('//')) return true;
  try {
    const parsed = new URL(url);
    return /^https?:$/.test(parsed.protocol) && ['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname);
  } catch {
    return false;
  }
}

export function mediaId() {
  return crypto.randomUUID?.() ?? crypto.getRandomValues(new Uint32Array(4)).join('-');
}

export function command(action: string, value?: string | number): MediaCommand {
  return { id: mediaId(), action, value };
}
