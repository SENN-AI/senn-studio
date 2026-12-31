import type { ReactNode } from 'react';
import type { Channel, MediaPanelProps, Settings } from './model';
import { command, names } from './model';

export function updateSettings(
  { config, onChange }: MediaPanelProps, kind: Channel, changes: Partial<Settings>,
) {
  const next = { ...config.channels[kind], ...changes };
  onChange({ ...config, channels: { ...config.channels, [kind]: next } }, kind + '.' + Object.keys(changes)[0]);
}

export function IconButton({ title, disabled, action, children }: {
  title: string;
  disabled?: boolean;
  action: () => void;
  children: ReactNode;
}) {
  return <button type="button" className="cspl-media-icon" disabled={disabled}
    aria-label={title} title={title} onClick={action}>{children}</button>;
}

export function Level({ title, value, change }: {
  title: string;
  value: number;
  change: (value: number) => void;
}) {
  return <div className="cspl-media-level">
    <input type="range" aria-label={title} min={0} max={100} value={value}
      onChange={event => change(event.currentTarget.valueAsNumber)} />
    <output>{value}%</output>
  </div>;
}

export function Source({ config, onChange }: MediaPanelProps) {
  return <label className="cspl-media-field" title="仅控制中场画面声源，不影响提示音与 OBS 其他音源">中场声源
    <select value={config.holdingSource} onChange={event => onChange({
      ...config, holdingSource: event.currentTarget.value as typeof config.holdingSource,
    }, 'holdingSource')}>
      <option value="music">中场音乐</option>
      <option value="video">视频原声</option>
      <option value="silent">静音</option>
    </select>
  </label>;
}

export function Warning({ status, send }: MediaPanelProps) {
  if (!status?.warning) return null;
  return <div className="cspl-media-warning" role="alert" key={status.warningId}>
    <span>{status.warning}</span>
    <button type="button" onClick={() => send(command('dismiss'))}>知道了</button>
  </div>;
}

export function ChannelVolume({ kind, panel, library }: { kind: Channel; panel: MediaPanelProps; library?: boolean }) {
  const settings = panel.config.channels[kind];
  const label = library ? (settings.muted ? '通道已静音' : '通道静音') : (settings.muted ? '已静音' : '静音');
  return <div className="cspl-media-gain">
    <Level title={names[kind] + '音量'} value={settings.volume}
      change={volume => updateSettings(panel, kind, { volume })} />
    <button
      type="button"
      aria-pressed={settings.muted}
      aria-label={names[kind] + (library ? label : '静音')}
      title={settings.muted ? '取消' + names[kind] + '静音' : '仅静音' + names[kind] + '声道'}
      onClick={() => updateSettings(panel, kind, { muted: !settings.muted })}
    >
      {label}
    </button>
  </div>;
}
