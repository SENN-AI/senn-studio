import { useRange } from '../shared/RangePicker';
import { useState } from 'react';
import type { Overview, PanelProps } from './model';

export type Execute = (action: string, payload?: Record<string, unknown>) => Promise<void>;

export function Diagnostic({ info }: { info: Overview }) {
  const scenes = useRange(info.scenes.length, 1, '场景', i => info.scenes[i]);
  const inputs = useRange(info.inputs.length, 1, '来源', i => info.inputs[i].name);
  return <div className="bcast-stack">
    <div className="bcast-readings">
      <div><small>当前场景</small><strong>{info.currentScene || '未选择'}</strong></div>
      <div><small>画布 / 输出</small><strong>{info.width}×{info.height} / {info.outputWidth}×{info.outputHeight}</strong></div>
      <div><small>实测 / 设定帧率</small><strong>{info.activeFps.toFixed(1)} / {info.fps.toFixed(1)} FPS</strong></div>
    </div>
    {info.streaming!==undefined&&<small>上次检查时 OBS 状态：{info.streaming?'推流中':'未推流'}{info.recording===undefined?'':' · '+(info.recording?'正在录制':'未录制')}（本软件不会控制推流或录制）</small>}
    {info.stale && <p className="bcast-alert">上次检查结果已过期，请重新检查连接以更新列表。</p>}
    <details open>
      <summary>{info.scenes.length} 个场景 · {info.inputs.length} 个来源</summary>
      <p>场景　{info.scenes.length > 1 ? scenes.picker : info.scenes[0] || '暂无'}</p>
      <p>来源　{info.inputs.length > 1 ? inputs.picker : info.inputs[0]?.name || '暂无'}</p>
      <small>OBS {info.version} / WebSocket {info.websocketVersion} · 检查于 {new Date(info.checkedAt).toLocaleTimeString('zh-CN')}</small>
    </details>
  </div>;
}

type ConnectionProps = Omit<PanelProps, 'run'> & { execute: Execute };

export function Sources({ config, onChange, status, outputUrl, execute }: ConnectionProps) {
  const [confirmation, setConfirmation] = useState('');
  const { sceneName, sourceName } = config;
  const source = status?.source;
  const result = source?.sceneName === sceneName && source.inputName === sourceName &&
    source.outputUrl === outputUrl ? source : undefined;
  const busy = !!status?.busy;
  const scenes = status?.overview?.scenes ?? [];
  const available = scenes.includes(sceneName);
  const ready = !busy && available && !!sourceName.trim() && !!outputUrl;

  function write(action: string) {
    setConfirmation('');
    void execute(action, { outputUrl, confirm: true, fingerprint: result?.fingerprint });
  }

  return <div className="bcast-stack bcast-target">
    <div className="bcast-fields">
      <label>目标场景
        <select value={sceneName} disabled={busy} onChange={event => {
          setConfirmation('');
          onChange({ ...config, sceneName: event.target.value });
        }}>
          <option value="">请选择场景</option>
          {sceneName && !available && <option disabled value={sceneName}>{sceneName}（找不到）</option>}
          {scenes.map(scene => <option key={scene} value={scene}>{scene}</option>)}
        </select>
      </label>
      <label>来源名称
        <input value={sourceName} maxLength={256} disabled={busy} onChange={event => {
          setConfirmation('');
          onChange({ ...config, sourceName: event.target.value });
        }} />
      </label>
    </div>
    <p>{outputUrl || '输出地址暂不可用'}<br />1920 × 1080 · 60 FPS · 通过 OBS 控制音频 · 不可见时保持运行</p>
    <div className="bcast-row">
      <button type="button" disabled={!ready} onClick={() => {
        setConfirmation('');
        void execute('obs:inspect', { outputUrl });
      }}>检查来源</button>
      {result?.state === 'ready' && <span>设置匹配 · {result.visible ? '来源可见' : '来源已隐藏'}</span>}
      {result?.state === 'missing' && <button type="button" className="bcast-main" disabled={!ready}
        onClick={() => write('obs:create')}>在「{sceneName}」创建可见来源</button>}
    </div>
    {result?.state === 'different' && <>
      <p className="bcast-alert">设置不符　{result.differences.join('、')}</p>
      <p>当前来源　{result.width ?? '默认'} × {result.height ?? '默认'} · {result.fps ? `${result.fps} FPS` : '默认帧率'}
        {' · '}{result.obsAudio ? 'OBS 控制音频' : '未交给 OBS 控制音频'} · {result.visible ? '可见' : '隐藏'}</p>
      {confirmation && confirmation === result.fingerprint ? <>
        <p>将覆盖「{sourceName}」的上述设置（其他引用该来源的场景也会同步变化，来源可能短暂重新加载）。</p>
        <div className="bcast-row">
          <button type="button" disabled={!ready} className="bcast-alert" onClick={() => write('obs:repair')}>覆盖来源设置</button>
          <button type="button" onClick={() => setConfirmation('')}>取消</button>
        </div>
      </> : <div><button type="button" disabled={!ready} onClick={() => setConfirmation(result.fingerprint ?? '')}>修复来源…</button></div>}
    </>}
    <small>检查来源只读不写，不会改动 OBS 场景或来源；设置匹配后仍请在 OBS 核对实际画面与录制音轨。</small>
  </div>;
}

export function Connection(props: ConnectionProps) {
  const { config, status, onChange, savePassword, notify, execute } = props;
  const [password, setPassword] = useState('');
  const [saving, setSaving] = useState(false);
  const [clearing, setClearing] = useState(false);
  const busy = !!status?.busy || saving;
  const portValid = Number.isInteger(config.port) && config.port > 0 && config.port <= 65535;
  const connected = status?.connected && config.enabled;

  async function updatePassword(value: string) {
    setClearing(false);
    setSaving(true);
    try {
      await savePassword(value);
      setPassword('');
      if (connected) await execute('obs:disconnect');
      notify(value ? 'OBS 密码已加密存至本机，请检查连接' : '已清除本机 OBS 密码');
    } catch {
      notify('密码保存失败，请检查本机加密服务');
    } finally {
      setSaving(false);
    }
  }

  return <div className="bcast-stack" data-entry="password" data-unsaved={!!password} data-saving-password={saving}>
    <div className="bcast-row">
      <strong className="bcast-title bcast-grow">OBS 联动</strong>
      <span role="status">{!config.enabled ? '已关闭' : connected ? '已连接' : '未连接'}</span>
      <label className="bcast-toggle">
        <input type="checkbox" checked={config.enabled} disabled={saving} onChange={event => {
          const enabled = event.target.checked;
          if (!enabled) {
            setClearing(false);
            void execute('obs:disconnect');
          }
          onChange({ ...config, enabled });
        }} />启用联动
      </label>
    </div>
    {!config.enabled && password && <div className="bcast-row">
      <span>密码尚未保存，仅保留在本窗口；重开联动并保存后才会加密存到本机，不随草稿备份。</span>
      <button type="button" disabled={saving} onClick={() => setPassword('')}>放弃密码输入</button>
    </div>}
    {!config.enabled ? <p>默认仅在本软件内执行（不联动 OBS）。开启后可连本机 OBS WebSocket 5.x。</p> : <>
      <div className="bcast-fields">
        <label>本机地址
          <select value={config.host} disabled={busy || connected} onChange={e =>
            onChange({ ...config, host: e.target.value as typeof config.host })}>
            <option value="127.0.0.1">127.0.0.1</option>
            <option value="[::1]">[::1]</option>
            {config.host === 'localhost' && <option value="localhost">localhost</option>}
          </select>
        </label>
        <label>端口
          <input type="number" min={1} max={65535} disabled={busy || connected} value={config.port || ''}
            onChange={e => onChange({ ...config, port: Number(e.target.value) })} />
        </label>
      </div>
      {!portValid && <p role="alert" className="bcast-alert">端口须为 1 至 65535 的整数</p>}
      <div className="bcast-row">
        <label className="bcast-grow">WebSocket 密码
          <input type="password" autoComplete="new-password" value={password} disabled={saving}
            placeholder="留空沿用已保存的密码" onChange={e => { setClearing(false); setPassword(e.target.value); }} />
        </label>
        <button type="button" disabled={busy || !password} onClick={() => void updatePassword(password)}>保存密码</button>
        {clearing ? <>
          <button type="button" disabled={busy} className="bcast-alert" onClick={() => void updatePassword('')}>清除已存密码</button>
          <button type="button" onClick={() => setClearing(false)}>取消</button>
        </> : <button type="button" disabled={busy || !!password} onClick={() => setClearing(true)}>清除密码</button>}
      </div>
      <div className="bcast-row">
        <button type="button" className="bcast-main" disabled={busy || !portValid || !!password}
          onClick={() => void execute('obs:check')}>{status?.busy === 'obs:check' ? '检查中…' : '检查连接'}</button>
        {connected && <button type="button" disabled={busy} onClick={() => void execute('obs:disconnect')}>断开</button>}
        {password && <small>请先保存密码或清空输入</small>}
      </div>
      {status?.obsError && <p className="bcast-alert" role="alert">上次联动 · {status.obsError}</p>}
    </>}
  </div>;
}
