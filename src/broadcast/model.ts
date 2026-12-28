import { actionLabels, customId } from '../../server/broadcast/catalog.mjs';
import type { DraftSaveState } from '../shared/save-feedback';

export type BuiltIn = keyof typeof actionLabels;
export type LocalAction = Exclude<BuiltIn, 'emergency'>;
export type Step = { delayMs: number } & (
  | { kind: 'local'; action: LocalAction }
  | { kind: 'scene'; scene: string }
  | { kind: 'source'; scene: string; source: string; visible: boolean }
);

export type Program = { id: string; label: string; steps: Step[] };

export type BroadcastConfig = {
  enabled: boolean;
  host: '127.0.0.1' | '[::1]' | 'localhost';
  port: number;
  sceneName: string;
  sourceName: string;
  actions: Program[];
};

export type Overview = {
  streaming?:boolean;
  recording?:boolean;
  version: string;
  websocketVersion: string;
  currentScene: string;
  scenes: string[];
  inputs: { name: string; kind: string }[];
  fps: number;
  activeFps: number;
  width: number;
  height: number;
  outputWidth: number;
  outputHeight: number;
  checkedAt: number;
  stale?: boolean;
};

export type Inspection = {
  sceneName: string;
  inputName: string;
  outputUrl: string;
  state: 'missing' | 'different' | 'ready';
  differences: string[];
  visible?: boolean;
  width?: number | null;
  height?: number | null;
  fps?: number | null;
  obsAudio?: boolean;
  fingerprint?: string;
};

export type BroadcastStatus = {
  connected: boolean;
  busy: string;
  obsError: string;
  overview?: Overview;
  source?: Inspection;
  canRetry: boolean;
  canLocal: boolean;
  recoveryId?: number;
  receipt?: {
    action: string;
    label: string;
    steps: { label: string; state: 'pending' | 'running' | 'success' | 'failed' | 'skipped'; error?: string }[];
  };
};

export type PanelProps = {
  eventId?: string;
  config: BroadcastConfig;
  status: BroadcastStatus | null;
  onChange: (next: BroadcastConfig) => void;
  savePassword: (password: string) => Promise<void>;
  run: (action: string, payload?: Record<string, unknown>) => Promise<unknown>;
  outputUrl: string;
  notify: (msg: string) => void;
  saveState?: DraftSaveState;
};

export function createBroadcastConfig(): BroadcastConfig {
  return { enabled: false, host: '127.0.0.1', port: 4455, sceneName: '', sourceName: 'CSPL 直播输出', actions: [] };
}

export const presets = Object.entries(actionLabels).map(([id, label]) => ({ id, label }));
export const localActions = presets.filter(({ id }) => id !== 'emergency');

export function listActions(config: BroadcastConfig): Array<{ id: string; label: string }> {
  return [...presets, ...(config.actions ?? []).filter(item => customId.test(item.id))
    .map(({ id, label }) => ({ id, label }))];
}

export function defaultProgram(id: string): Program {
  const item = localActions.find(entry => entry.id === id);
  if (!item) throw new Error('此动作没有预设');
  return { ...item, steps: [{ kind: 'local', action: item.id as LocalAction, delayMs: 0 }] };
}
