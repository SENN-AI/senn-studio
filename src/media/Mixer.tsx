import { useState } from 'react';
import { ChevronDown, ChevronRight, Play, RotateCcw, SkipBack, SkipForward, Square } from 'lucide-react';
import { available, channels, command, names, type Channel, type MediaPanelProps, type Playback } from './model';
import { ChannelVolume, IconButton, Source, Warning } from './controls';
import './media.css';

const states: Record<Playback['state'], string> = {
  playing: '播放中', loading: '载入中', paused: '已暂停', fading: '淡出中',
};

function time(value: number) {
  return Math.floor(value / 60) + ':' + String(Math.floor(value % 60)).padStart(2, '0');
}

function Strip({ kind, panel }: { kind: Channel; panel: MediaPanelProps }) {
  const { config, status, send } = panel;
  const current = status?.channels[kind];
  const items = available(config, kind);
  const name = names[kind];
  const blocked = kind === 'holding' && config.holdingSource !== 'music';
  const canPlay = items.length > 0 && !blocked;
  const playing = current && current.state !== 'fading';
  const action = (op: string, value?: number | string) => send(command(op + ':' + kind, value));
  const position = current?.position ?? 0;
  const duration = current?.duration ?? 0;
  const state = current ? states[current.state] : blocked ? '未选中场音乐' : items.length ? '待播' : '空列表';
  return <section className="cspl-media-strip" aria-label={name}>
    <div className="cspl-media-line">
      <strong>{name}</strong>
      <span className={playing ? 'cspl-media-live' : ''}>{state}</span>
      {current && <span>输出 {current.gain}%</span>}
    </div>
    {(canPlay || current) && <>
    <select aria-label={name + '选播'} disabled={!canPlay} value={current?.id ?? ''}
      onChange={event => action('play', event.currentTarget.value)}>
      <option disabled value="">{items.length ? '选曲播出' : '暂无素材'}</option>
      {items.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
    </select>
    <div className="cspl-media-progress">
      <input type="range" aria-label={name + '进度'} min={0} max={duration || 1} step={0.1}
        disabled={!duration || !playing} value={Math.min(duration, position)}
        onChange={event => action('seek', event.currentTarget.valueAsNumber)} />
      <span>{time(position)} / {time(duration)}</span>
    </div>
    <div className="cspl-media-line">
      <IconButton title={name + '上一条'} disabled={!canPlay || items.length < 2}
        action={() => action('previous')}><SkipBack /></IconButton>
      <IconButton title={name + (playing ? '重播' : '播放')} disabled={!canPlay}
        action={() => action(playing ? 'restart' : 'play')}>{playing ? <RotateCcw /> : <Play />}</IconButton>
      <IconButton title={name + '下一条'} disabled={!canPlay || items.length < 2}
        action={() => action('next')}><SkipForward /></IconButton>
      <IconButton title={name + '停止'} disabled={!current} action={() => action('stop')}><Square /></IconButton>
      <button type="button" disabled={!playing} onClick={() => action('fade')}>淡出</button>
    </div>
    </>}
    <ChannelVolume kind={kind} panel={panel} />
  </section>;
}

export function Mixer(panel: MediaPanelProps & { embedded?: boolean }) {
  const [open, setOpen] = useState(true);
  const { send, status } = panel;
  const active = channels.filter(kind => status?.channels[kind]);
  const muted = !!status?.muted && !status.cold;
  const output = !status ? '等待输出页回执' : status.cold ? '未播出' : muted ? '本软件已静音' :
    active.length ? active.map(kind => names[kind]).join(' · ') : '空闲';
  return <section className="cspl-media cspl-media-mixer" aria-label="混音">
    <div className="cspl-media-line">
      {panel.embedded ? <strong className="cspl-media-title">混音</strong> :
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? <ChevronDown /> : <ChevronRight />}混音
      </button>}
      <span className="cspl-media-grow">{output}{status?.ducked && !status.muted ? ' · 背景压低至 20%' : ''}</span>
      {!panel.embedded && <button
        type="button"
        aria-pressed={muted}
        title={
          muted
            ? '取消本软件静音（不动 OBS 混音器）'
            : '只静音本软件，不影响游戏声和麦克风'
        }
        onClick={() => send(command(muted ? 'unmute' : 'mute'))}
      >
        {muted ? '取消软件静音' : '软件静音'}
      </button>}
      {!panel.embedded && <button type="button" className="cspl-media-urgent"
        title="立刻隐藏本软件画面、关掉本软件所有声音，并中断 BP 和动作（保计时，不动 OBS）"
        aria-label="急停：隐藏本软件画面、关掉本软件所有声音并中断 BP 和动作"
        onClick={() => send(command('emergency'))}>急停</button>}
    </div>
    <Warning {...panel} />
    {open && <>
      <div className="cspl-media-line">
        <Source {...panel} />
        {!panel.embedded && <span>声音仅经 OBS 输出 · 控制台预览静音</span>}
      </div>
      <div className="cspl-media-strips">
        {channels.map(kind => <Strip key={kind} kind={kind} panel={panel} />)}
      </div>
    </>}
  </section>;
}
