import { createHash } from 'node:crypto';

/**
 * @typedef {(type: string, data?: Record<string, any>) => Promise<any>} ObsRequest
 * @typedef {{ sourceName: string, sceneItemId: number, sceneItemEnabled?: boolean, sourceUuid?: string }} ObsSceneItem
 * @typedef {{
 *   url: string
 *   is_local_file: boolean
 *   width: number
 *   height: number
 *   fps_custom: boolean
 *   fps: number
 *   reroute_audio: boolean
 *   shutdown: boolean
 * }} BrowserSettings
 */

/**
 * @param {unknown} value
 * @param {string} field
 * @returns {string}
 */
export function name(value, field) {
  if (typeof value !== 'string' || !value.trim() || value.length > 256) {
    throw new Error(`请选择有效的${field}`);
  }
  return value;
}

/**
 * @param {ObsRequest} request
 * @returns {Promise<{ scenes: string[], currentScene: string }>}
 */
export async function readScenes(request) {
  const { scenes, currentProgramSceneName } = await request('GetSceneList', {});
  if (!Array.isArray(scenes)) throw new Error('OBS 场景列表无效');
  return {
    scenes: scenes.map(scene => name(scene.sceneName, '场景')),
    currentScene: currentProgramSceneName || '',
  };
}

/**
 * @param {ObsRequest} request
 * @returns {Promise<import('../../src/broadcast/model.ts').Overview>}
 */
export async function readOverview(request) {
  const [version, sceneInfo, { inputs }, video, stats] = await Promise.all([
    request('GetVersion', {}), readScenes(request), request('GetInputList', {}),
    request('GetVideoSettings', {}), request('GetStats', {}),
  ]);
  if (!Array.isArray(inputs)) throw new Error('OBS 来源列表无效');
  const fps = video.fpsNumerator / video.fpsDenominator;
  if (!Number.isFinite(fps) || fps <= 0 || !Number.isFinite(stats.activeFps)) {
    throw new Error('无法读取 OBS 帧率');
  }
  /** @type {(type: string) => Promise<any>} */
  const status = async type => version.availableRequests?.includes(type) ? (await request(type, {})).outputActive : undefined
  const [streaming, recording] = await Promise.all([status('GetStreamStatus'), status('GetRecordStatus')])
  return {
    streaming, recording,
    ...sceneInfo,
    version: version.obsVersion,
    websocketVersion: version.obsWebSocketVersion,
    inputs: inputs.map(input => ({
      name: name(input.inputName, '来源'), kind: input.unversionedInputKind || input.inputKind,
    })),
    fps, activeFps: stats.activeFps,
    width: video.baseWidth, height: video.baseHeight,
    outputWidth: video.outputWidth, outputHeight: video.outputHeight,
    checkedAt: Date.now(),
  };
}

/** @param {unknown} url @returns {BrowserSettings} */
function browserSettings(url) {
  if (typeof url !== 'string' || !/^http:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d{1,5})?\/render\/live$/.test(url)
    || !URL.canParse(url) || new URL(url).port === '0') {
    throw new Error('只能使用本机 /render/live 输出地址');
  }
  return {
    url, is_local_file: false, width: 1920, height: 1080,
    fps_custom: true, fps: 60, reroute_audio: true, shutdown: false,
  };
}

/** @type {Record<string, string>} */
const labels = {
  url: '输出地址', is_local_file: '本地文件', width: '宽度', height: '高度',
  fps_custom: '自定义帧率', fps: '帧率', reroute_audio: '通过 OBS 控制音频', shutdown: '不可见时关闭来源',
};

/**
 * @param {ObsRequest} request
 * @param {string} sceneName
 * @returns {Promise<ObsSceneItem[]>}
 */
export async function sceneItems(request, sceneName) {
  const { sceneItems } = await request('GetSceneItemList', { sceneName });
  if (!Array.isArray(sceneItems)) throw new Error('无法读取场景来源');
  return sceneItems;
}

/**
 * @param {string[]} scenes
 * @param {string} sceneName
 */
export function assertScene(scenes, sceneName) {
  if (!scenes.includes(sceneName)) throw new Error(`OBS 找不到场景「${sceneName}」，请重新映射`);
}

/**
 * @param {ObsSceneItem[]} items
 * @param {string} source
 * @returns {ObsSceneItem | undefined}
 */
function singleItem(items, source) {
  const matches = items.filter(item => item.sourceName === source);
  if (matches.length > 1) throw new Error(`场景中有多个同名来源「${source}」，请先在 OBS 中重命名或移除重复项`);
  return matches[0];
}

/**
 * @param {ObsRequest} request
 * @param {Awaited<ReturnType<typeof readOverview>>} overview
 * @param {{ sceneName?: unknown, sourceName?: unknown }} config
 * @param {unknown} outputUrl
 * @returns {Promise<import('../../src/broadcast/model.ts').Inspection>}
 */
export async function inspectSource(request, overview, config, outputUrl) {
  const sceneName = name(config.sceneName, '目标场景');
  const inputName = name(config.sourceName, '浏览器来源名称');
  const settings = browserSettings(outputUrl);
  assertScene(overview.scenes, sceneName);
  const items = await sceneItems(request, sceneName);
  const item = singleItem(items, inputName);
  const input = overview.inputs.find(entry => entry.name === inputName);
  const target = { sceneName, inputName, outputUrl: settings.url };
  if (!input && !item && !overview.scenes.includes(inputName)) {
    return { ...target, state: 'missing', differences: [] };
  }
  if (input?.kind !== 'browser_source') throw new Error('同名对象不是浏览器来源，请更换名称');
  if (!item) throw new Error('同名来源已存在于其他位置，请在 OBS 中添加现有来源或更换名称');
  const { inputSettings, inputKind } = await request('GetInputSettings', { inputName });
  if (inputKind !== 'browser_source' || !inputSettings) throw new Error('请核对 OBS 浏览器来源类型');
  const differences = Object.keys(settings)
    .filter(key => (inputSettings[key] ?? false) !== (/** @type {Record<string, any>} */ (settings))[key])
    .map(key => labels[key]);
  const fingerprint = createHash('sha256').update(JSON.stringify([
    target, item.sceneItemId, item.sourceUuid, inputSettings,
  ])).digest('hex');
  return {
    ...target, state: differences.length ? 'different' : 'ready', differences, fingerprint,
    visible: item.sceneItemEnabled === true,
    width: Number(inputSettings.width) || null,
    height: Number(inputSettings.height) || null,
    fps: inputSettings.fps_custom ? Number(inputSettings.fps) || null : null,
    obsAudio: inputSettings.reroute_audio === true,
  };
}

/**
 * @param {ObsRequest} request
 * @param {string} action
 * @param {Awaited<ReturnType<typeof inspectSource>>} source
 * @param {Record<string, any>} payload
 */
export async function writeSource(request, action, source, payload) {
  const { sceneName, inputName, outputUrl } = source;
  const inputSettings = browserSettings(outputUrl);
  if (action === 'obs:create') {
    if (source.state !== 'missing') throw new Error('已有同名来源，已阻止覆盖');
    return request('CreateInput', {
      sceneName, inputName, inputKind: 'browser_source', inputSettings, sceneItemEnabled: true,
    });
  }
  if (action !== 'obs:repair' || source.state !== 'different' ||
    payload.confirm !== true || !source.fingerprint || payload.fingerprint !== source.fingerprint) {
    throw new Error('覆盖前请重新检查来源并确认设置差异');
  }
  return request('SetInputSettings', { inputName, inputSettings, overlay: true });
}

/**
 * @param {ObsRequest} request
 * @param {string[]} scenes
 * @param {{ kind: 'scene', scene: string } | { kind: 'source', scene: string, source: string, visible: boolean }} step
 * @returns {Promise<[string, Record<string, any>]>}
 */
export async function resolveMapping(request, scenes, step) {
  assertScene(scenes, step.scene);
  const sceneName = step.scene;
  if (step.kind === 'scene') return ['SetCurrentProgramScene', { sceneName }];
  const item = singleItem(await sceneItems(request, sceneName), step.source);
  if (!item || !Number.isInteger(item.sceneItemId)) {
    throw new Error(`场景「${sceneName}」缺少来源「${step.source}」`);
  }
  return ['SetSceneItemEnabled', {
    sceneName, sceneItemId: item.sceneItemId, sceneItemEnabled: step.visible,
  }];
}
