import { useState } from 'react';
import { available, channels, command, isLocalMedia, names, type Channel, type MediaPanelProps, type Playback } from './model';
import { ChannelVolume, Source } from './controls';
import './media.css';

const states: Record<Playback['state'], string> = {
  playing: '播放中', loading: '载入中', paused: '已暂停', fading: '淡出中',
};

type MixerProps = MediaPanelProps & { videoId?: string; previewVideo?: (id: string) => void };

function Strip({ kind, panel }: { kind: Channel; panel: MixerProps }) {
  const { config, status, send } = panel;
  const [pending, select] = useState('');
  const current = status?.channels[kind];
  const items = available(config, kind).filter(v => isLocalMedia(v.url));
  const name = names[kind];
  const video = kind === 'video';
  const blocked = kind === 'holding' && config.holdingSource !== 'music';
  const selected = video ? panel.videoId : pending || current?.id || items[0]?.id;
  const item = items.find(track => track.id === selected);
  const state = current ? states[current.state] : items.length ? '待播' : '空列表';
  return <section className="cspl-media-strip" aria-label={name}>
    <div className="cspl-media-line">
      <strong>{name}</strong>
      <span className={current ? 'cspl-media-live' : ''} title={current?.name}>{state}</span>
    </div>
    <select aria-label={name + '选播'} disabled={!items.length} value={item?.id || ''}
      title={item?.name} onChange={event => {
        const id = event.currentTarget.value;
        if (video) panel.previewVideo?.(id);
        else select(id);
      }}>
      <option disabled value="">{!items.length ? '暂无素材' : video ? '换视频' : '选曲'}</option>
      {items.map(track => <option key={track.id} value={track.id}>{track.name}</option>)}
    </select>
    {item && <span className="mix-name" hidden aria-hidden="true">{item.name}</span>}
    <ChannelVolume kind={kind} panel={panel} />
    {video ? <Source {...panel} /> : <div className="mix-transport">
      <button type="button" disabled={!item || blocked} title={blocked ? '请先将中场声源切换为「中场音乐」' : item?.name}
        onClick={() => {
          if (item) send(command('play:' + kind, item.id));
        }}>播放</button>
      <button type="button" disabled={!current} onClick={() => send(command('stop:' + kind))}>停止</button>
    </div>}
  </section>;
}

export function Mixer(panel: MixerProps) {
  const muted = !!panel.status?.muted && !panel.status.cold;
  return <section className="cspl-media cspl-media-mixer" aria-label="混音">
    <div className="mix-master">
      <strong>混音</strong>
      {muted && <small>本软件已静音</small>}
      <button type="button" aria-pressed={muted}
        title={muted ? '取消本软件静音（不动 OBS 混音器）' : '只静音本软件，不影响游戏声和麦克风'}
        onClick={() => panel.send(command(muted ? 'unmute' : 'mute'))}>
        {muted ? '取消软件静音' : '软件静音'}
      </button>
    </div>
    {channels.map(kind => <Strip key={kind} kind={kind} panel={panel} />)}
  </section>;
}
