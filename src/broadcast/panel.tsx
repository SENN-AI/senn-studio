import { useState } from 'react';
import { useRange } from '../shared/RangePicker';
import { Actions } from './actions';
import { Connection, Diagnostic, Sources, type Execute } from './connection';
import type { BroadcastStatus, PanelProps } from './model';
import './panel.css';

const states = { pending: '等待', running: '执行中', success: '完成', failed: '失败', skipped: '未执行' };

function Receipt({ status, execute }: { status: BroadcastStatus | null; execute: Execute }) {
  const receipt = status?.receipt;
  const range = useRange(receipt?.steps.length ?? 0, 1, '动作回执', index => {
    const step = receipt!.steps[index];
    return states[step.state] + ' · ' + step.label;
  });
  if (!receipt && !status?.busy) return null;
  return <div className="bcast-section bcast-stack">
    <div className="bcast-row">
      <strong className="bcast-grow">{receipt ? `动作回执 · ${receipt.label}` : '连接 OBS 中…'}</strong>
      {status?.busy && <button type="button" className="bcast-alert"
        title="立刻隐藏本软件画面、关掉本软件所有声音，并中断 BP 和动作（保计时，不动 OBS）"
        aria-label="急停：隐藏本软件画面、关掉本软件所有声音并中断 BP 和动作"
        onClick={() => void execute('emergency')}>急停</button>}
    </div>
    <div aria-live="polite">
      {range.picker}
      {receipt?.steps.slice(range.start, range.end).map((step, index) => <div key={index} className="bcast-result">
        <span key={step.state} className={step.state === 'failed' || step.state === 'running' ? 'bcast-alert' : ''}>{states[step.state]}</span>
        <span>{range.start + index + 1}　{step.label}{step.error && <p className="bcast-alert">{step.error}</p>}</span>
      </div>)}
    </div>
    {(status?.canRetry || status?.canLocal) && <>
      <small>仅针对本次回执恢复：「重试失败步」只重跑失败步，不补跑后续跳过步骤；执行新动作会替换回执。</small>
      <div className="bcast-row">
        {status.canRetry && <button type="button" disabled={!!status.busy} onClick={() => void execute('retry', { recoveryId: status.recoveryId })}>重试失败步</button>}
        {status.canLocal && <button type="button" disabled={!!status.busy} onClick={() => void execute('local-only', { recoveryId: status.recoveryId })}>仅跑剩余本地步</button>}
      </div>
    </>}
  </div>;
}

export function BroadcastPanel({ run, ...props }: PanelProps) {
  const { notify, status } = props;
  const [tab, setTab] = useState('OBS 联动');
  const overview = props.config.enabled && status?.connected ? status.overview : undefined;
  const advanced = '高级：动作编排（常规直播无需配置）';
  const views = ['OBS 联动', ...(overview ? ['当前场景', '浏览器来源'] : []),
    ...(status?.receipt || status?.busy ? ['动作回执'] : []), advanced];
  const view = views.includes(tab) ? tab : views[0];
  const execute: Execute = async (action, payload) => {
    try {
      await run(action, payload);
    } catch (error) {
      notify(error instanceof Error ? error.message : '导播操作失败，请查看回执');
    }
  };
  return <section className="bcast-panel" aria-label="OBS 与动作">
    <select aria-label="OBS 与动作" title="常规直播用直播台预设即可；仅需串多步、加延时或联动 OBS 场景时在此编排。" value={view} onChange={event => setTab(event.currentTarget.value)}>
      {views.map(name => <option key={name}>{name}</option>)}
    </select>
    <div hidden={view !== 'OBS 联动'}><Connection {...props} execute={execute} /></div>
    {overview && <>
      <div hidden={view !== '当前场景'}><Diagnostic info={overview} /></div>
      <div hidden={view !== '浏览器来源'}><Sources {...props} execute={execute} /></div>
    </>}
    <div hidden={view !== '动作回执'}><Receipt status={status} execute={execute} /></div>
    <div className="broadcast-advanced" hidden={view !== advanced}>
      <Actions {...props} execute={execute} />
    </div>
  </section>;
}
