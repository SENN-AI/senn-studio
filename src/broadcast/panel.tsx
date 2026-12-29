import { Actions } from './actions';
import { Connection, type Execute } from './connection';
import type { BroadcastStatus, PanelProps } from './model';
import './panel.css';

const states = { pending: '等待', running: '执行中', success: '完成', failed: '失败', skipped: '未执行' };

function Receipt({ status, execute }: { status: BroadcastStatus | null; execute: Execute }) {
  const receipt = status?.receipt;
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
      {receipt?.steps.map((step, index) => <div key={index} className="bcast-result">
        <span key={step.state} className={step.state === 'failed' || step.state === 'running' ? 'bcast-alert' : ''}>{states[step.state]}</span>
        <span>{index + 1}　{step.label}{step.error && <p className="bcast-alert">{step.error}</p>}</span>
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
  const execute: Execute = async (action, payload) => {
    try {
      await run(action, payload);
    } catch (error) {
      notify(error instanceof Error ? error.message : '导播操作失败，请查看回执');
    }
  };
  return <section className="bcast-panel" aria-label="OBS 与动作">
    <Connection {...props} execute={execute} />
    <Receipt status={status} execute={execute} />
    <details className="broadcast-advanced">
      <summary>高级：动作编排（常规直播无需配置）</summary>
      <p className="broadcast-advanced-note">常规直播用直播台预设即可；仅需串多步、加延时或联动 OBS 场景时在此编排。</p>
      <Actions {...props} execute={execute} />
    </details>
  </section>;
}
