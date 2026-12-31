import { usePanelHeight, useRange } from '../shared/RangePicker';
import { useLayoutEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronUp, GripVertical, Play, Upload } from 'lucide-react';
import { ChannelVolume, IconButton, Level, updateSettings, Warning } from './controls';
import { checkFiles, fileLimit, move, updateList, uploaded } from './library';
import {
  available, channels, command, mediaId, modes, names, tracks,
  type Channel, type MediaPanelProps, type Mode, type Track,
} from './model';
import './media.css';

function FilePicker({ panel, kind }: { panel: MediaPanelProps; kind: Channel }) {
  const [message, setMessage] = useState<{ text: string; failed: boolean }>();
  const [localProgress, update] = useState('');
  const transfer = JSON.stringify([panel.uploads?.scope, kind]);
  const progress = panel.uploads?.status[transfer] ?? localProgress;
  const setProgress = (value: string) => panel.uploads ? panel.uploads.report(transfer, value) : update(value);
  const input = useRef<HTMLInputElement>(null);
  const latest = useRef<MediaPanelProps | null>(panel);
  useLayoutEffect(() => {
    latest.current = panel;
    return () => { latest.current = null; };
  }, [panel]);
  const video = kind === 'video';
  const existing=tracks(panel.config,kind)
  const reusable=panel.catalog?.filter(item=>video===item.url.startsWith('/assets/videos/')&&!existing.some(t=>t.url===item.url))??[]
  const reuse=(url:string)=>{
    const item=reusable.find(t=>t.url===url)
    if(!item||existing.length>=fileLimit(kind))return
    panel.onChange(updateList(panel.config,kind,[...existing,{...item,id:mediaId(),visible:true,group:video?panel.config.videoGroup:''}]))
  }
  const add = async (files: File[]) => {
    if (!files.length || progress) return;
    const error = checkFiles(panel.config, kind, files);
    if (error) {
      setMessage({ text: error, failed: true });
      panel.notify(error);
      return;
    }
    setMessage(undefined);
    const added: Track[] = [];
    const failed: string[] = [];
    for (const [i, file] of files.entries()) {
      if (!latest.current && !panel.append) return;
      setProgress(`上传${names[kind]} ${i + 1}/${files.length}`);
      try {
        const url = await panel.upload(file);
        added.push(uploaded(file, url, kind, panel.config.videoGroup));
      } catch (reason) {
        failed.push(file.name + ' ' + (reason instanceof Error ? reason.message : '上传失败'));
      }
    }
    const current = latest.current;
    if (added.length && panel.append) panel.append(kind, added);
    else if (added.length && current) {
      const items = tracks(current.config, kind);
      current.onChange(updateList(current.config, kind, [...items, ...added]));
    }
    const result = [`${names[kind]}已添加 ${added.length} 项`, ...failed].join(' · ');
    setMessage({ text: result, failed: failed.length > 0 });
    if (current) current.notify(result);
    else if (failed.length) panel.notify(result);
    setProgress('');
  };
  return <div className="cspl-media-line">
    <input hidden multiple disabled={!!progress} type="file" ref={input} aria-label={'上传' + names[kind]}
      accept={video ? '.mp4,.webm' : '.mp3,.wav,.ogg'}
      onChange={event => {
        const files = Array.from(event.currentTarget.files ?? []);
        event.currentTarget.value = '';
        void add(files);
      }} />
    <button type="button" disabled={!!progress} onClick={() => input.current?.click()}>
      <Upload />{progress || (video ? '添加视频' : '添加音频')}
    </button>
    <span>{video ? 'MP4 / WebM · 单条 ≤ 1 GB' : 'MP3 / WAV / OGG · 单首 ≤ 20 MB'}</span>
    {!!reusable.length&&<select aria-label="复用已有素材" value="" onChange={e=>reuse(e.target.value)} disabled={existing.length>=fileLimit(kind)}>
      <option value="">从「素材」添加…</option>
      {reusable.map(t=><option key={t.url} value={t.url}>{t.name}</option>)}
    </select>}
    {message && <span className="cspl-media-message" role="status" data-keep-awake={message.failed}>{message.text}</span>}
  </div>;
}

const sources: ReadonlyArray<[MediaPanelProps['config']['holdingSource'], string]> = [
  ['music', '中场音乐'], ['video', '视频原声'], ['silent', '中场无声'],
];

function SourceSwitch({ config, onChange }: Pick<MediaPanelProps, 'config' | 'onChange'>) {
  return <div className="cspl-media-field cspl-media-source">
    <span>中场声源</span>
    <div className="cspl-media-segments" role="group" aria-label="中场声源">
      {sources.map(([value, label]) => <button key={value} type="button"
        aria-pressed={config.holdingSource === value}
        onClick={() => {
          if (config.holdingSource !== value) onChange({ ...config, holdingSource: value }, 'holdingSource');
        }}>{label}</button>)}
    </div>
  </div>;
}

function PlaylistSettings({ panel, kind }: { panel: MediaPanelProps; kind: Channel }) {
  const { config, onChange } = panel;
  return <div className="cspl-media-line">
    {(kind === 'video' || kind === 'holding') && <SourceSwitch config={config} onChange={onChange} />}
    <ChannelVolume panel={panel} kind={kind} library />
  </div>;
}

function AdvancedSettings({ panel, kind }: { panel: MediaPanelProps; kind: Channel }) {
  const { config, onChange } = panel;
  const groups = [...new Set(config.videos.map(v => v.group).filter(Boolean))];
  return <details className="media-advanced">
    <summary>高级选项（模式 / 分组 / 淡入淡出）</summary>
    <div className="cspl-media-line cspl-media-advanced-body">
      {kind !== 'effect' ? <label className="cspl-media-field">播放模式
        <select value={config.channels[kind].mode} onChange={event =>
          updateSettings(panel, kind, { mode: event.currentTarget.value as Mode })}>
          {Object.entries(modes).map(([key, title]) => <option key={key} value={key}>{title}</option>)}
        </select>
      </label> : <span>音效仅播一次</span>}
      {kind === 'video' && <label className="cspl-media-field">播出分组
        <select value={config.videoGroup} onChange={event => onChange({ ...config, videoGroup: event.currentTarget.value })}>
          <option value="">全部分组</option>
          {groups.map(group => <option key={group} value={group}>{group}</option>)}
        </select>
      </label>}
      {(['fadeInMs', 'fadeOutMs'] as const).map(key =>
        <label key={key} className="cspl-media-field">{key === 'fadeInMs' ? '淡入' : '淡出'}
          <input type="number" min={0} max={10000} step={50} value={config[key]}
            onChange={event => onChange({ ...config, [key]: Math.max(0, Math.min(10000, Number(event.currentTarget.value))) })} />
          ms
        </label>)}
      <span className="cspl-media-hint">播提示音时背景压低至 20%</span>
    </div>
  </details>;
}

function TrackEditor({ kind, item, change, remove }: {
  kind: Channel;
  item: Track;
  change: (patch: Partial<Track>) => void;
  remove: () => void;
}) {
  return <div className="cspl-media-line cspl-media-edit">
    <label className="cspl-media-field">名称
      <input type="text" maxLength={120} value={item.name} onChange={event => change({ name: event.currentTarget.value })} />
    </label>
    {kind === 'video' && <label className="cspl-media-field">分组
      <input type="text" maxLength={32} placeholder="未分组" value={item.group ?? ''}
        onChange={event => change({ group: event.currentTarget.value })} />
    </label>}
    <div className="cspl-media-line">
      <span>单条音量</span>
      <Level title={item.name + '单条音量'} value={item.volume ?? 100} change={volume => change({ volume })} />
      <button type="button" aria-pressed={!!item.muted}
        onClick={() => change({ muted: !item.muted })}>{item.muted ? '取消静音' : '静音'}</button>
    </div>
    <button type="button" onClick={remove}>移出</button>
  </div>;
}

function Rows({ panel, kind, query }: { panel: MediaPanelProps; kind: Channel; query: string }) {
  const [dragging, setDragging] = useState('');
  const { config, onChange, send, status } = panel;
  const items = tracks(config, kind);
  const playable = available(config, kind);
  const commit = (next: Track[]) => onChange(updateList(config, kind, next));
  const matches = items.map((item, index) => ({ item, index }))
    .filter(({ item }) => `${item.name} ${item.group ?? ''}`.toLowerCase().includes(query));
  const height = usePanelHeight();
  const range = useRange(matches.length, Math.max(1, Math.floor((height - 366) / 112)), names[kind], i => matches[i].item.name);
  const shift = (from: number, to: number) => {
    commit(move(items, from, to));
    range.change(to);
  };
  const rows = matches.slice(range.start, range.end).map(({ item, index }) => {
    const change = (patch: Partial<Track>) => commit(items.map(t => t === item ? { ...item, ...patch } : t));
    const live = status?.channels[kind]?.id === item.id;
    const blocked = kind === 'holding' && config.holdingSource !== 'music';
    const excluded = item.visible === false;
    return <li key={item.id} className="cspl-media-row" data-dragging={dragging === item.id} aria-current={live}
      onDragOver={event => { if (dragging) event.preventDefault(); }}
      onDrop={event => {
        event.preventDefault();
        if (dragging) shift(items.findIndex(t => t.id === dragging), index);
        setDragging('');
      }}>
      <div className="cspl-media-line">
        <span className="cspl-media-handle" title="拖动排序" draggable={!query && range.end - range.start > 1}
          onDragStart={event => {
            event.dataTransfer.effectAllowed = 'move';
            event.dataTransfer.setData('text/plain', item.id);
            setDragging(item.id);
          }} onDragEnd={() => setDragging('')}><GripVertical />{String(index + 1).padStart(2, '0')}</span>
        <span className="cspl-media-name" title={item.name}>
          <strong>{item.name || '未命名'}</strong>
          {(excluded || live || item.muted) && <small>{[excluded && '已停用', item.muted && '已静音', live && '当前曲目'].filter(Boolean).join(' · ')}</small>}
        </span>
        <div className="cspl-media-line">
          {kind !== 'video' && <IconButton title={'播放 ' + item.name} disabled={blocked || !playable.includes(item) || live}
            action={() => send(command('play:' + kind, item.id))}><Play /></IconButton>}
          <IconButton title={'上移 ' + item.name} disabled={!!query || index === 0}
            action={() => shift(index, index - 1)}><ChevronUp /></IconButton>
          <IconButton title={'下移 ' + item.name} disabled={!!query || index === items.length - 1}
            action={() => shift(index, index + 1)}><ChevronDown /></IconButton>
          <button
            type="button"
            aria-pressed={excluded}
            title={excluded ? '恢复参与该列表播放' : '停用后不参与播放，保留文件'}
            onClick={() => change({ visible: excluded })}
          >
            {excluded ? '恢复' : '停用'}
          </button>
        </div>
      </div>
      <TrackEditor kind={kind} item={item} change={change}
        remove={() => commit(items.filter(t => t !== item))} />
    </li>;
  });
  if (!rows.length) return <div className="cspl-media-empty">{query ? '无匹配素材' : '暂无素材，可批量添加本机文件'}</div>;
  return <>{range.picker}<ol className="cspl-media-list">{rows}</ol></>;
}

export function MediaPanel(panel: MediaPanelProps & { selection?: { kind: Channel; setKind: (kind: Channel) => void } }) {
  const [local, choose] = useState<Channel>('pause');
  const { kind, setKind } = panel.selection ?? { kind: local, setKind: choose };
  const [query, setQuery] = useState('');
  const { config, status } = panel;
  return <section className="cspl-media cspl-media-panel" aria-label="播放列表" data-keep-awake={!!query}>
    <div className="cspl-media-line">
      <strong className="cspl-media-title">播放列表</strong>
      <span>控制台预览静音 · 声音仅经 OBS 输出</span>
      <span className="cspl-media-grow">{!status ? '等待输出页回执' : status.cold ? '未播出' : status.muted ? '本软件已静音' : ''}</span>
    </div>
    <Warning {...panel} />
    <div className="cspl-media-tabs" role="group" aria-label="媒体分类">
      {channels.map(key => <button key={key} type="button" aria-pressed={kind === key}
        onClick={() => { setKind(key); setQuery(''); }}>{names[key]} <span>{tracks(config, key).length}</span></button>)}
    </div>
    <PlaylistSettings panel={panel} kind={kind} />
    <div className="media-files">
      <FilePicker key={'upload-' + kind + panel.uploads?.scope} panel={panel} kind={kind} />
      <div className="cspl-media-line">
        <input className="cspl-media-search" type="search" aria-label="搜索素材" placeholder="搜索名称或分组"
          value={query} onChange={event => setQuery(event.currentTarget.value)} />
        <span>{tracks(config, kind).length} / {fileLimit(kind)}</span>
      </div>
    </div>
    <Rows key={'tracks-' + kind + ':' + query} panel={panel} kind={kind} query={query.trim().toLowerCase()} />
    <AdvancedSettings panel={panel} kind={kind} />
  </section>;
}
