import { once } from 'node:events';
import { createHash, randomBytes } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { WebSocketServer } from 'ws';
import { describe, expect, it, onTestFinished } from 'vitest';
import { createBroadcast } from '../server/broadcast/index.mjs';
import {
  BroadcastPanel, createBroadcastConfig, listActions, type BroadcastStatus,
} from '../src/broadcast/index';
import type { Program, Step } from '../src/broadcast/model';

const outputUrl = 'http://127.0.0.1:39171/render/live';
const localStep = (action: 'show' | 'hide' | 'pause' | 'next', delayMs = 0): Step => ({ kind: 'local', action, delayMs });
const sceneStep: Step = { kind: 'scene', scene: '赛事', delayMs: 0 };
const sourceStep: Step = { kind: 'source', scene: '赛事', source: '直播', visible: false, delayMs: 0 };

function desk(port?: number) {
  const config = createBroadcastConfig();
  if (port) Object.assign(config, { enabled: true, port, sourceName: '直播' });
  const changes: BroadcastStatus[] = [];
  const localState = {
    history: [] as { action: string; payload: object }[],
    current: '', paused: false, hasMusic: false, password: randomBytes(20).toString('hex'), locked: false,
  };
  const service = createBroadcast({
    getConfig: () => config,
    getPassword: () => {
      if (localState.locked) throw new Error(localState.password);
      return localState.password;
    },
    notify: (status: BroadcastStatus) => changes.push(status),
    async local(action: string, payload: object) {
      if (action === 'pause' && !localState.hasMusic) throw new Error('没有暂停音乐');
      localState.paused = action === 'pause';
      localState.history.push({ action, payload });
      localState.current = action;
      return { current: action };
    },
  });
  const status = (): BroadcastStatus => service.status() as BroadcastStatus;
  const actions = () => localState.history.map(item => item.action);
  function set(steps: Step[], id = 'custom:stage') {
    const entry: Program = { id, label: '转场', steps };
    config.actions = [entry];
    return entry.id;
  }
  onTestFinished(() => service.close());
  return { ...service, status, actions, config, changes, set, localState };
}

type Input = { id: number; name: string; scene: string; kind: string; visible: boolean; settings: Record<string, unknown> };
type RequestData = { sceneName: string; inputName: string; inputKind: string; inputSettings: Record<string, unknown>;
  sceneItemId: number; sceneItemEnabled: boolean; overlay: boolean };

async function studio(password?: string) {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await once(server, 'listening');
  onTestFinished(async () => {
    for (const peer of server.clients) peer.terminate();
    await new Promise<void>(resolve => server.close(() => resolve()));
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('无法建立隔离端口');
  const inputs: Input[] = [];
  const requests: string[] = [];
  const changes: string[] = [];
  const state = { scenes: ['等待', '赛事'], scene: '等待', connections: 0 };
  function dispatch(type: string, data: RequestData) {
    const input = inputs.find(item => item.name === data.inputName);
    switch (type) {
      case 'GetVersion': return { obsVersion: '31.0.0', obsWebSocketVersion: '5.5.0' };
      case 'GetSceneList': return { scenes: state.scenes.map(sceneName => ({ sceneName })), currentProgramSceneName: state.scene };
      case 'GetInputList': return { inputs: inputs.map(item => ({ inputName: item.name, inputKind: item.kind })) };
      case 'GetStats': return { activeFps: 59.94 };
      case 'GetVideoSettings': return { baseWidth: 1920, baseHeight: 1080, outputWidth: 1280, outputHeight: 720, fpsNumerator: 60, fpsDenominator: 1 };
      case 'GetSceneItemList': return { sceneItems: inputs.filter(item => item.scene === data.sceneName)
        .map(item => ({ sceneItemId: item.id, sourceName: item.name, sceneItemEnabled: item.visible })) };
      case 'GetInputSettings': return input && { inputSettings: input.settings, inputKind: input.kind };
      case 'CreateInput':
        if (input || !state.scenes.includes(data.sceneName)) return;
        inputs.push({ id: inputs.length + 1, name: data.inputName, kind: data.inputKind, visible: data.sceneItemEnabled,
          scene: data.sceneName, settings: data.inputSettings });
        break;
      case 'SetInputSettings':
        if (!input) return;
        input.settings = data.overlay ? { ...input.settings, ...data.inputSettings } : data.inputSettings;
        break;
      case 'SetCurrentProgramScene':
        if (!state.scenes.includes(data.sceneName)) return;
        state.scene = data.sceneName;
        break;
      case 'SetSceneItemEnabled': {
        const item = inputs.find(entry => entry.id === data.sceneItemId && entry.scene === data.sceneName);
        if (!item) return;
        item.visible = data.sceneItemEnabled;
        break;
      }
      default: return;
    }
    changes.push(type);
    return {};
  }

  server.on('connection', peer => {
    state.connections++;
    const salt = randomBytes(32).toString('base64');
    const challenge = randomBytes(32).toString('base64');
    const hash = (value: string) => createHash('sha256').update(value).digest('base64');
    const auth = password ? hash(hash(password + salt) + challenge) : undefined;
    let ready = false;
    const send = (op: number, d: object) => peer.send(JSON.stringify({ op, d }));
    send(0, { rpcVersion: 1, authentication: password ? { salt, challenge } : undefined });
    peer.on('message', message => {
      const { op, d } = JSON.parse(message.toString());
      if (op === 1 && !ready && d.rpcVersion === 1 && d.authentication === auth) {
        ready = true;
        return send(2, { negotiatedRpcVersion: 1 });
      }
      if (op !== 6 || !ready) return peer.close(4009, password?.slice(0, 20));
      const { requestId, requestType, requestData } = d;
      requests.push(requestType);
      const responseData = dispatch(requestType, requestData);
      const requestStatus = responseData ? { result: true, code: 100 } : { result: false, code: 600, comment: password };
      send(7, { requestId, requestType, requestStatus, responseData });
      if (requestType === 'SetCurrentProgramScene' && responseData) {
        send(5, { eventType: 'CurrentProgramSceneChanged', eventData: { sceneName: state.scene } });
      }
    });
  });
  function disconnect() {
    for (const client of server.clients) client.terminate();
  }
  return { port: address.port, inputs, requests, changes, state, disconnect, server };
}

describe('本机导播动作', () => {
  it('默认禁用 OBS，每个内建动作只交给本地一次，急停清空参数', async () => {
    const d = desk();
    d.localState.hasMusic = true;
    expect(d.config.enabled).toBe(false);
    const commands = listActions(d.config);
    expect(commands).toHaveLength(19);
    for (const { id } of commands) {
      expect(await d.run(id, { match: 'A' })).toEqual({ current: id });
      expect(d.localState.history.at(-1)?.payload).toEqual(id === 'emergency' ? {} : { match: 'A' });
    }
    expect(d.actions()).toEqual(commands.map(item => item.id));
    expect(d.status().connected).toBe(false);
    await expect(d.run('obs:check')).rejects.toThrow('未开启');
    await expect(d.run('StartStream')).rejects.toThrow('未知');
    await expect(d.run('StartRecord')).rejects.toThrow('未知');
  });

  it('连按去重，参数变化与主动重播分别执行', async () => {
    const d = desk();
    const id = d.set([localStep('show', 30), localStep('next')]);
    const pending = d.run('custom', { id, round: 1 });
    const same = d.run(id, { round: 1 });
    await expect(d.run('hide')).rejects.toThrow('正在执行');
    await Promise.all([pending, same]);
    await d.run(id, { round: 1 });
    await d.run(id, { round: 2 });
    await d.run('replay');
    await d.run('replay');
    expect(d.actions()).toEqual(['show', 'next', 'show', 'next', 'replay', 'replay']);
    expect(d.localState.history[0].payload).toEqual({ round: 1 });
  });

  it('已成功的步骤不重跑，后续依赖不自动执行，保留原始参数', async () => {
    const d = desk();
    const id = d.set([localStep('show'), localStep('pause'), localStep('hide')]);
    const payload = { turn: 3 };
    await expect(d.run(id, payload)).rejects.toThrow('第 2 步');
    payload.turn = 4;
    expect(d.status().receipt?.steps.map(step => step.state)).toEqual(['success', 'failed', 'skipped']);
    d.localState.hasMusic = true;
    await d.run('retry');
    expect(d.actions()).toEqual(['show', 'pause']);
    expect(d.localState.history[1].payload).toEqual({ turn: 3 });
    await expect(d.run('retry')).rejects.toThrow('没有');
    await d.run('local-only');
    expect(d.actions()).toEqual(['show', 'pause', 'hide']);
    expect(d.status().canLocal).toBe(false);
  });

  it('替换失败回执后，旧窗口不得重试新回执或补跑剩余步骤', async () => {
    const d = desk();
    const id = d.set([localStep('pause'), localStep('show')]);
    await expect(d.run(id)).rejects.toThrow('第 1 步');
    const recoveryId = d.status().recoveryId;
    expect(recoveryId).toBeDefined();
    await expect(d.run(id)).rejects.toThrow('第 1 步');
    const latest = d.status().recoveryId;
    expect(latest).not.toBe(recoveryId);
    d.localState.hasMusic = true;
    for (const action of ['retry', 'local-only']) {
      await expect(d.run(action, { recoveryId })).rejects.toThrow('回执已变化');
    }
    expect(d.actions()).toEqual([]);
    await d.run('retry', { recoveryId: latest });
    expect(d.actions()).toEqual(['pause']);
  });

  it('急停忽略覆盖并立即取消延时，关闭后也不会补跑', async () => {
    const d = desk();
    const id = d.set([localStep('show'), localStep('hide', 100)]);
    d.config.actions.push({ id: 'emergency', label: '错误覆盖', steps: [localStep('next', 5000)] });
    const action = d.run(id);
    await wait(5);
    const cancelled = expect(action).rejects.toThrow('紧急停止');
    const stop = d.run('emergency', { match: 1 });
    expect(d.actions()).toEqual(['show', 'emergency']);
    await Promise.all([stop, cancelled]);
    await expect(d.run('retry')).rejects.toThrow('没有');
    const interrupted = expect(d.run(id)).rejects.toThrow('已关闭');
    d.close();
    await interrupted;
    await wait(120);
    expect(d.actions()).not.toContain('hide');
    await expect(d.run('show')).rejects.toThrow('已关闭');
  });

  it('整组预检拒绝非法操作、嵌套急停和无效延时', async () => {
    const d = desk();
    for (const step of [
      { kind: 'local', action: 'emergency', delayMs: 0 },
      { kind: 'local', action: 'StartRecord', delayMs: 0 },
      { kind: 'rpc', action: 'StartStream', delayMs: 0 }, localStep('hide', -1),
    ]) {
      await expect(d.run(d.set([localStep('show'), step as Step]))).rejects.toThrow();
    }
    expect(d.actions()).toEqual([]);
  });

  it('自定义动作不能冒用紧急停止名称，也不能重复占用同一标识', async () => {
    const d = desk();
    const id = d.set([localStep('show')]);
    d.config.actions[0].label = ' 紧急停止 ';
    await expect(d.run(id)).rejects.toThrow('名称重复');
    d.config.actions.push({ id, label: '另一个动作', steps: [localStep('hide')] });
    await expect(d.run(id)).rejects.toThrow('标识重复');
    await d.run('emergency');
    expect(d.actions()).toEqual(['emergency']);
  });
});

describe('本机 WebSocket v5 集成', () => {
  it('凭据解密失败仅反馈处理建议，空密码停止握手', async () => {
    const obs = await studio('test-only');
    const d = desk(obs.port);
    d.localState.locked = true;
    await expect(d.run('obs:check')).rejects.toThrow('无法读取 OBS 密码');
    expect(JSON.stringify(d.changes)).not.toContain(d.localState.password);
    d.localState.locked = false;
    d.localState.password = '';
    await expect(d.run('obs:check')).rejects.toThrow('需要密码');
    expect(d.status().connected).toBe(false);
    expect(obs.requests).toEqual([]);
  });

  it('拒绝非回环地址与错误密码，重连只读诊断，不泄露凭据', async () => {
    const password = randomBytes(10).toString('hex');
    const obs = await studio(password);
    const d = desk(obs.port);
    Object.assign(d.config, { host: '192.168.0.1' });
    await expect(d.run('obs:check')).rejects.toThrow('本机');
    expect(obs.state.connections).toBe(0);
    d.config.host = '127.0.0.1';
    await expect(d.run('obs:check')).rejects.toThrow('密码');
    d.localState.password = password;
    await d.run('obs:check');
    expect(d.status()).toMatchObject({ connected: true, overview: {
      scenes: ['等待', '赛事'], fps: 60, activeFps: 59.94, currentScene: '等待', inputs: [],
    } });
    expect(JSON.stringify([d.config, d.status(), d.changes])).not.toContain(password);
    expect(obs.changes).toEqual([]);
    d.config.enabled = false;
    expect(d.status().connected).toBe(false);
  });

  it('显式选场景和检查后创建来源，覆盖需匹配最近检查的设置并读回', async () => {
    const obs = await studio();
    const d = desk(obs.port);
    await d.run('obs:check');
    await expect(d.run('obs:create', { outputUrl })).rejects.toThrow('目标场景');
    d.config.sceneName = '赛事';
    for (const url of ['http://example.com/render/live', 'http://127.0.0.1/control', outputUrl + '?password=test']) {
      await expect(d.run('obs:inspect', { outputUrl: url })).rejects.toThrow('本机');
    }
    await expect(d.run('obs:create', { outputUrl })).rejects.toThrow('检查');
    await d.run('obs:inspect', { outputUrl });
    expect(d.status().source?.state).toBe('missing');
    expect(obs.changes).toEqual([]);
    await d.run('obs:create', { outputUrl });
    const input = obs.inputs[0];
    expect(input).toMatchObject({ name: '直播', scene: '赛事', kind: 'browser_source', settings: {
      url: outputUrl, is_local_file: false, width: 1920, height: 1080, fps_custom: true, fps: 60,
      shutdown: false, reroute_audio: true,
    } });
    expect(d.status().source?.state).toBe('ready');
    await expect(d.run('obs:create', { outputUrl })).rejects.toThrow('覆盖');
    Object.assign(input.settings, { width: 800, css: 'body{}', url: 'https://example.org/private' });
    await d.run('obs:inspect', { outputUrl });
    expect(d.status().source?.differences).toEqual(['输出地址', '宽度']);
    expect(JSON.stringify(d.changes)).not.toContain('private');
    const html = renderToStaticMarkup(createElement(BroadcastPanel, {
      config: d.config, status: d.status(), outputUrl, run: d.run,
      onChange: next => Object.assign(d.config, next),
      savePassword: async value => { d.localState.password = value; },
      notify: value => { throw new Error(value); },
    }));
    expect(html).toContain('修复来源');
    expect(html).toContain('800 × 1080');
    expect(html).not.toContain('private');
    expect(html).not.toContain('覆盖来源设置');
    const fingerprint = d.status().source?.fingerprint;
    await expect(d.run('obs:repair', { outputUrl, fingerprint })).rejects.toThrow('确认');
    input.settings.height = 600;
    await expect(d.run('obs:repair', { outputUrl, fingerprint, confirm: true })).rejects.toThrow('有变');
    expect(obs.changes).toEqual(['CreateInput']);
    await d.run('obs:repair', { outputUrl, fingerprint: d.status().source?.fingerprint, confirm: true });
    expect(obs.changes).toEqual(['CreateInput', 'SetInputSettings']);
    expect(input.settings).toMatchObject({ css: 'body{}', width: 1920, height: 1080, url: outputUrl });
    expect(d.status().source?.state).toBe('ready');
    expect(obs.state.scene).toBe('等待');
  });

  it('同名非浏览器来源、跨场景同名与歧义来源均阻止写入', async () => {
    const obs = await studio();
    const d = desk(obs.port);
    d.config.sceneName = '赛事';
    const input = { name: '直播', id: 1, scene: '赛事', kind: 'image_source', visible: true, settings: {} };
    obs.inputs.push(input);
    await expect(d.run('obs:inspect', { outputUrl })).rejects.toThrow('不是浏览器');
    input.kind = 'browser_source';
    input.scene = '等待';
    await expect(d.run('obs:create', { outputUrl })).rejects.toThrow('其他位置');
    input.scene = '赛事';
    obs.inputs.push({ ...input, id: 2 });
    await expect(d.run('obs:repair', { outputUrl, confirm: true })).rejects.toThrow(/多个同名来源.*重命名或移除重复项/);
    expect(obs.changes).toEqual([]);
  });

  it('映射预检在首次副作用前结束，允许仅执行本地和单步重试', async () => {
    const obs = await studio();
    const d = desk(obs.port);
    const id = d.set([localStep('show'), sceneStep, sourceStep, localStep('hide')]);
    await expect(d.run(id)).rejects.toThrow('缺少来源');
    expect(d.actions()).toEqual([]);
    expect(obs.changes).toEqual([]);
    await d.run('local-only');
    expect(d.actions()).toEqual(['show', 'hide']);
    await expect(d.run('local-only')).rejects.toThrow('没有');
    obs.inputs.push({ name: '直播', id: 12, scene: '赛事', kind: 'browser_source', visible: true, settings: {} });
    await d.run('retry');
    expect(obs.changes).toEqual(['SetSceneItemEnabled']);
    expect(obs.inputs[0].visible).toBe(false);
    await d.run(id);
    expect(obs.changes).toEqual(['SetSceneItemEnabled', 'SetCurrentProgramScene', 'SetSceneItemEnabled']);
    expect(obs.state.scene).toBe('赛事');
    expect(obs.requests.every(type => /^(Get|SetSceneItemEnabled|SetCurrentProgramScene)/.test(type))).toBe(true);
  });

  it('已关闭联动时没有网络活动，恢复仅执行本地未完成步骤', async () => {
    const obs = await studio();
    const d = desk(obs.port);
    d.config.enabled = false;
    const id = d.set([localStep('show'), sceneStep], 'today');
    await expect(d.run(id)).rejects.toThrow('未开启');
    expect(d.actions()).toEqual([]);
    await d.run('local-only');
    expect(d.actions()).toEqual(['show']);
    expect(obs.state.connections).toBe(0);
    d.config.enabled = true;
    await d.run('retry');
    expect(obs.changes).toEqual(['SetCurrentProgramScene']);
    expect(d.actions()).toEqual(['show']);
  });

  it('OBS 仍在等待读取请求时急停抢占，取消任务不阻塞下一次手动操作', async () => {
    const obs = await studio();
    const d = desk(obs.port);
    await d.run('obs:check');
    for (const peer of obs.server.clients) peer.pause();
    const id = d.set([sceneStep, localStep('show')]);
    const aborted = expect(d.run(id)).rejects.toThrow('紧急停止');
    await wait(10);
    const stop = d.run('emergency', { untrusted: true });
    expect(d.localState.history).toEqual([{ action: 'emergency', payload: {} }]);
    for (const peer of obs.server.clients) peer.resume();
    await Promise.all([stop, aborted]);
    await d.run('next');
    expect(d.status().connected).toBe(false);
    expect(d.status().receipt?.label).toBe('下一场');
    expect(d.actions()).toEqual(['emergency', 'next']);
    expect(obs.changes).toEqual([]);
  });

  it('断线立即取消映射前的本地长延时，不能在重连后执行', async () => {
    const obs = await studio();
    const d = desk(obs.port);
    const id = d.set([localStep('show', 60000), sceneStep]);
    const aborted = expect(d.run(id)).rejects.toThrow('断开');
    await expect.poll(() => d.status().receipt?.steps[0].state, { interval: 5 }).toBe('running');
    obs.disconnect();
    await aborted;
    expect(d.status().receipt?.steps.map(step => step.state)).toEqual(['skipped', 'failed']);
    await d.run('obs:check');
    expect(d.actions()).toEqual([]);
    expect(obs.changes).toEqual([]);
  });

  it('动作中断连会拒绝并停在失败步骤，检查重连不回放', async () => {
    const obs = await studio();
    const d = desk(obs.port);
    await d.run('obs:check');
    const id = d.set([localStep('show'), { ...sceneStep, delayMs: 200 }, localStep('next')]);
    const failed = expect(d.run(id)).rejects.toThrow('断开');
    await expect.poll(() => d.actions(), { interval: 5 }).toEqual(['show']);
    obs.disconnect();
    await failed;
    expect(d.status().connected).toBe(false);
    await d.run('obs:check');
    expect(obs.changes).toEqual([]);
    expect(d.actions()).toEqual(['show']);
    await d.run('retry');
    expect(obs.changes).toEqual(['SetCurrentProgramScene']);
    expect(d.actions()).toEqual(['show']);
    await expect.poll(() => d.status().overview?.currentScene).toBe('赛事');
  });

  it('OBS 拒绝操作时保留错误码，忽略远端私密错误内容', async () => {
    const password = randomBytes(8).toString('hex');
    const obs = await studio(password);
    const d = desk(obs.port);
    d.localState.password = password;
    const id = d.set([localStep('show'), { ...sceneStep, delayMs: 120 }, localStep('hide')]);
    const failure = expect(d.run(id)).rejects.toThrow('600');
    await expect.poll(() => d.actions(), { interval: 5 }).toEqual(['show']);
    obs.state.scenes.pop();
    await failure;
    expect(JSON.stringify(d.changes)).not.toContain(password);
    expect(d.status().canRetry).toBe(true);
    expect(d.actions()).toEqual(['show']);
  });
});

it('中文面板渲染真实失败回执，凭据不进入配置或 HTML，紧急停止不可编排', async () => {
  const d = desk();
  d.set([localStep('pause')]);
  await expect(d.run('custom:stage')).rejects.toThrow('没有暂停音乐');
  const html = renderToStaticMarkup(createElement(BroadcastPanel, {
    config: d.config, status: d.status(), outputUrl,
    onChange: next => Object.assign(d.config, next), run: d.run,
    savePassword: async value => { d.localState.password = value; },
    notify: value => { throw new Error(value); },
  }));
  expect(html).toContain('重试失败步');
  expect(html).toContain('没有暂停音乐');
  expect(html).toContain('转场');
  expect(html).not.toContain('value="emergency"');
  expect(html).not.toContain(d.localState.password);
});
