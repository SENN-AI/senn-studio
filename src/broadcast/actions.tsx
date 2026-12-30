import { useRange } from '../shared/RangePicker';
import { useId, useState } from 'react';
import { ArrowDown, ArrowUp, Trash2 } from 'lucide-react';
import { maxDelay, maxSteps } from '../../server/broadcast/catalog.mjs';
import { draftSaveFeedback } from '../shared/save-feedback';
import { defaultProgram, listActions, localActions } from './model';
import type { LocalAction, PanelProps, Program, Step } from './model';

type EditorProps = Pick<PanelProps, 'eventId' | 'config' | 'onChange' | 'status' | 'notify' | 'saveState'> & {
  execute: (id: string) => void;
};

function move<T>(items: T[], index: number, delta: number) {
  const result = items.slice();
  result.splice(index + delta, 0, ...result.splice(index, 1));
  return result;
}

function invalid(program: Program) {
  if (!program.label.trim()) return '请填写动作名称';
  if (!program.steps.length) return '请至少保留一个步骤';
  for (const step of program.steps) {
    if (!Number.isInteger(step.delayMs) || step.delayMs < 0 || step.delayMs > maxDelay) {
      return '每步延时须为 0 至 60000 毫秒的整数';
    }
    if (step.kind !== 'local' && !step.scene.trim()) return '请填写 OBS 场景';
    if (step.kind === 'source' && !step.source.trim()) return '请填写 OBS 来源';
  }
  return '';
}

function StepFields({ step, update, prefix }: { step: Step; update: (value: Step) => void; prefix: string }) {
  function changeKind(kind: string) {
    const { delayMs } = step;
    const scene = step.kind === 'local' ? '' : step.scene;
    if (kind === 'local') update({ kind, delayMs, action: 'show' });
    if (kind === 'scene') update({ kind, delayMs, scene });
    if (kind === 'source') update({ kind, delayMs, scene, source: '', visible: true });
  }

  return <div className="bcast-fields">
    <label>步骤类型
      <select value={step.kind} onChange={e => changeKind(e.target.value)}>
        <option value="local">本地指令</option>
        <option value="scene">OBS 切换场景</option>
        <option value="source">OBS 来源显隐</option>
      </select>
    </label>
    {step.kind === 'local' ?
      <label>本地操作
        <select value={step.action} onChange={e => update({ ...step, action: e.target.value as LocalAction })}>
          {localActions.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
        </select>
      </label> :
      <label>场景
        <input value={step.scene} maxLength={256} list={prefix + '-scenes'} placeholder="选择或输入名称"
          onChange={e => update({ ...step, scene: e.target.value })} />
      </label>}
    {step.kind === 'source' && <>
      <label>来源
        <input value={step.source} maxLength={256} list={prefix + '-inputs'} placeholder="场景内的直接来源"
          onChange={e => update({ ...step, source: e.target.value })} />
      </label>
      <label>可见性
        <select value={String(step.visible)} onChange={e => update({ ...step, visible: e.target.value === 'true' })}>
          <option value="true">显示</option><option value="false">隐藏</option>
        </select>
      </label>
    </>}
    <label>延时 (ms)
      <input type="number" min={0} max={maxDelay} step={1} value={Number.isNaN(step.delayMs) ? '' : step.delayMs}
        onChange={e => update({ ...step, delayMs: e.target.valueAsNumber })} />
    </label>
  </div>;
}

export function Actions({ eventId, config, onChange, status, execute, notify, saveState }: EditorProps) {
  const [selected, setSelected] = useState('today');
  const [editing, setEditing] = useState<{ draft: Program; original: string }>();
  const draft = editing?.draft;
  const stamp = (key: string) => JSON.stringify([eventId, key, config.actions.find(item => item.id === key)]);
  const [confirm, setConfirm] = useState('');
  const prefix = useId();
  const all = listActions(config);
  const choices = all.filter(item => item.id !== 'emergency');
  const id = choices.some(item => item.id === selected) ? selected : 'today';
  const saved = config.actions.find(item => item.id === id);
  const program = draft ?? saved ?? defaultProgram(id);
  const range = useRange(program.steps.length, 1, '步骤', index => {
    const step = program.steps[index];
    return step.kind === 'local' ? localActions.find(a => a.id === step.action)?.label ?? step.action : step.scene || (step.kind === 'source' ? 'OBS 来源显隐' : 'OBS 切换场景');
  });
  const custom = program.id.startsWith('custom:');
  const customItems = config.actions.filter(item => item.id.startsWith('custom:'));
  const position = customItems.findIndex(item => item.id === id);
  const stale = editing && editing.original !== stamp(program.id);
  const issue = stale ? '此动作已在别处变更或移除。输入已保留，请记下修改，放弃更改后核对最新步骤。'
    : invalid(program) || (custom && all.some(item =>
    item.id !== program.id && item.label.trim() === program.label.trim()) ? '请使用不同的动作名称' : '');
  const mapped = program.steps.some(step => step.kind !== 'local');
  const busy = Boolean(status?.busy);

  function edit(next: Program | null) {
    setConfirm('');
    setEditing(next ? { draft: next, original: editing?.original ?? stamp(next.id) } : undefined);
  }

  function steps(next: Step[]) {
    edit({ ...program, steps: next });
  }

  function apply() {
    if (issue) return;
    const next = { ...program, label: program.label.trim() };
    const actions = config.actions.some(item => item.id === next.id)
      ? config.actions.map(item => item.id === next.id ? next : item)
      : [...config.actions, next];
    onChange({ ...config, actions });
    setSelected(next.id);
    edit(null);
    notify(draftSaveFeedback('已应用动作编排到草稿', saveState));
  }

  function remove() {
    if (confirm !== stamp(id)) return;
    onChange({ ...config, actions: config.actions.filter(item => item.id !== id) });
    if (custom) setSelected('today');
    edit(null);
  }

  function sort(delta: number) {
    const presets = config.actions.filter(item => !item.id.startsWith('custom:'));
    onChange({ ...config, actions: [...presets, ...move(customItems, position, delta)] });
  }

  return <div className="bcast-section bcast-stack" data-unsaved={!!draft} data-entry="action">
    <div className="bcast-row">
      <label className="bcast-grow">选择动作
        <select disabled={!!draft} value={program.id} onChange={e => { setSelected(e.target.value); range.change(0); setConfirm(''); }}>
          {draft && draft.id !== id && <option value={draft.id}>{stale ? '原动作已移除' : '新建动作'}</option>}
          {choices.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
        </select>
      </label>
      <small>{customItems.length} 个自定义</small>
      <button type="button" disabled={!!draft} onClick={() => edit({
        id: 'custom:' + crypto.randomUUID(), label: '', steps: [{ kind: 'local', action: 'show', delayMs: 0 }],
      })}>+ 动作</button>
      {!draft && custom && <>
        <button type="button" disabled={position <= 0} onClick={() => sort(-1)}>前移</button>
        <button type="button" disabled={position >= customItems.length - 1} onClick={() => sort(1)}>后移</button>
      </>}
    </div>
    {custom && <label>动作名称
      <input value={program.label} maxLength={48} placeholder="快捷区显示名称"
        onChange={e => edit({ ...program, label: e.target.value })} />
    </label>}
    <p>本地步骤只在本软件内按默认执行，不会嵌套触发；「急停」始终生效且不能改写。</p>
    <datalist id={prefix + '-scenes'}>{status?.overview?.scenes.map(scene => <option key={scene} value={scene} />)}</datalist>
    <datalist id={prefix + '-inputs'}>{status?.overview?.inputs.map(item => <option key={item.name} value={item.name} />)}</datalist>
    {program.steps.map((step, index) => index === range.start && <div className="bcast-step" key={index}>
      <div className="bcast-row">
        <strong>步骤 {String(index + 1).padStart(2, '0')}</strong>
        {range.picker}
        <button type="button" aria-label={`上移步骤 ${index + 1}`} disabled={!index}
          onClick={() => { steps(move(program.steps, index, -1)); range.change(index - 1); }}><ArrowUp size={16} /></button>
        <button type="button" aria-label={`下移步骤 ${index + 1}`} disabled={index === program.steps.length - 1}
          onClick={() => { steps(move(program.steps, index, 1)); range.change(index + 1); }}><ArrowDown size={16} /></button>
        <button type="button" aria-label={`删除步骤 ${index + 1}`} disabled={program.steps.length === 1}
          onClick={() => steps(program.steps.filter((_, i) => i !== index))}><Trash2 size={16} /></button>
      </div>
      <StepFields step={step} prefix={prefix}
        update={value => steps(program.steps.map((item, i) => i === index ? value : item))} />
    </div>)}
    {mapped && <p>{config.enabled ? '执行前会先检查目标 OBS 场景和来源是否存在，任一项缺失都会停止整个动作。' : '含 OBS 步骤，需先开 OBS 联动；没开时失败后可只跑本地步骤。'}</p>}
    {issue && <p className="bcast-alert" role="alert">{issue}</p>}
    <div className="bcast-row">
      <button type="button" disabled={program.steps.length >= maxSteps}
        onClick={() => { range.change(program.steps.length); steps([...program.steps, { kind: 'local', action: 'show', delayMs: 0 }]); }}>+ 步骤</button>
      {draft ? <>
        <button type="button" className="bcast-main" disabled={!!issue} onClick={apply}>应用步骤</button>
        <button type="button" onClick={() => edit(null)}>放弃</button>
      </> : <>
        <button type="button" disabled={busy} onClick={() => execute(id)}>执行「{program.label}」</button>
        {saved && (confirm === stamp(id) ? <>
          <button className="bcast-alert" type="button" onClick={remove}>{custom ? '删除动作' : '恢复默认步骤'}</button>
          <button type="button" onClick={() => setConfirm('')}>取消</button>
        </> : <button type="button" onClick={() => setConfirm(stamp(id))}>{custom ? '删动作' : '恢复预设'}</button>)}
      </>}
    </div>
  </div>;
}
