import { createHash, randomUUID } from 'node:crypto';

/**
 * @typedef {{
 *   disconnected: AbortSignal
 *   ready: Promise<void>
 *   request: (type: string, requestData?: Record<string, any>) => Promise<any>
 *   close: (reason: string) => void
 * }} ObsConnection
 */

/** @type {(value: string) => string} */
const digest = value => createHash('sha256').update(value).digest('base64');

/** @param {{ enabled?: unknown, host?: unknown, port?: unknown }} config */
export function endpoint(config) {
  if (config.enabled !== true) throw new Error('OBS 联动未开启');
  const { port, host } = config;
  if (host !== '127.0.0.1' && host !== 'localhost' && host !== '[::1]') {
    throw new Error('出于安全考虑，OBS 联动仅支持连接本机地址（127.0.0.1 或 [::1]）');
  }
  if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535) throw new Error('OBS 端口无效');
  return `ws://${host === 'localhost' ? '127.0.0.1' : host}:${port}`;
}

/**
 * @param {string} url
 * @param {() => unknown} getPassword
 * @param {(reason: string) => void} onDisconnect
 * @param {(type: string, data: any) => void} onEvent
 * @returns {ObsConnection}
 */
export function connect(url, getPassword, onDisconnect, onEvent) {
  /** @type {WebSocket} */
  let socket;
  try {
    socket = new WebSocket(url);
  } catch {
    throw new Error('无法建立 OBS WebSocket 连接，请检查端口');
  }
  let phase = 'hello';
  const lifetime = new AbortController();
  /** @type {Map<string, { resolve: (value?: any) => void, reject: (reason?: any) => void, type: string, timeout: ReturnType<typeof setTimeout> }>} */
  const pending = new Map();
  /** @type {PromiseWithResolvers<void>} */
  const ready = Promise.withResolvers();
  const timer = setTimeout(() => close('连接 OBS 超时，请检查 WebSocket 服务和端口'), 5000);

  /** @param {string} reason */
  function close(reason) {
    if (phase === 'closed') return;
    phase = 'closed';
    clearTimeout(timer);
    const error = new Error(reason);
    lifetime.abort(error);
    ready.reject(error);
    for (const command of pending.values()) {
      clearTimeout(command.timeout);
      command.reject(error);
    }
    pending.clear();
    socket.close();
    onDisconnect(reason);
  }

  /** @param {{ rpcVersion?: unknown, authentication?: { challenge?: unknown, salt?: unknown } }} data */
  function identify({ rpcVersion, authentication }) {
    if (rpcVersion !== 1) return close('OBS WebSocket 版本不兼容，需要 OBS 28 及以上自带的 WebSocket 5.x');
    /** @type {{ rpcVersion: number, eventSubscriptions: number, authentication?: string }} */
    const data = { rpcVersion: 1, eventSubscriptions: 2 | 4 | 8 | 128 };
    if (authentication) {
      const { challenge, salt } = authentication;
      if (typeof challenge !== 'string' || typeof salt !== 'string') return close('OBS 验证消息无效');
      let password;
      try {
        password = getPassword();
      } catch {
        return close('无法读取 OBS 密码，请重新保存');
      }
      if (typeof password !== 'string' || !password) return close('OBS 需要密码，请先保存密码');
      data.authentication = digest(digest(password + salt) + challenge);
    }
    phase = 'identifying';
    socket.send(JSON.stringify({ op: 1, d: data }));
  }

  /** @param {{ op?: number, d?: any }} message */
  function receive({ op, d }) {
    if (phase === 'closed') return;
    if (phase === 'hello' && op === 0) return identify(d);
    if (phase === 'identifying' && op === 2 && d.negotiatedRpcVersion === 1) {
      phase = 'ready';
      clearTimeout(timer);
      return ready.resolve();
    }
    if (phase !== 'ready') return close('OBS 握手失败，请核对版本和密码');
    if (op === 5) return onEvent(d.eventType, d.eventData);
    if (op !== 7) return close('收到不支持的 OBS 消息');
    const command = pending.get(d.requestId);
    if (!command) return;
    if (d.requestType !== command.type) return close('OBS 回执与请求不匹配');
    clearTimeout(command.timeout);
    pending.delete(d.requestId);
    if (d.requestStatus?.result !== true) {
      const code = d.requestStatus?.code;
      return command.reject(new Error(`OBS ${command.type} 失败（${Number.isInteger(code) ? code : '无状态码'}）`));
    }
    command.resolve(d.responseData ?? {});
  }

  socket.addEventListener('message', event => {
    try {
      receive(JSON.parse(event.data));
    } catch {
      close('OBS 消息无效，已断开');
    }
  });
  socket.addEventListener('error', () => close(phase === 'ready'
    ? 'OBS 连接异常断开，请重新检查'
    : '无法连接 OBS，请检查 WebSocket 服务和端口'));
  socket.addEventListener('close', event => close(
    event.code === 4009 ? 'OBS 密码验证失败' : 'OBS 已断开，请重新检查连接',
  ));

  /**
   * @param {string} type
   * @param {Record<string, any>} [requestData]
   * @returns {Promise<any>}
   */
  async function request(type, requestData) {
    if (phase !== 'ready' || socket.readyState !== WebSocket.OPEN) throw new Error('OBS 连接已断开');
    const requestId = randomUUID();
    /** @type {PromiseWithResolvers<any>} */
    const result = Promise.withResolvers();
    const timeout = setTimeout(() => close(`OBS ${type} 超时，结果未知，请先核对现场`), 5000);
    pending.set(requestId, { ...result, type, timeout });
    try {
      socket.send(JSON.stringify({ op: 6, d: { requestId, requestType: type, requestData } }));
    } catch {
      close('OBS 请求发送失败，连接已断开');
    }
    return result.promise;
  }

  return { disconnected: lifetime.signal, ready: ready.promise, request, close };
}
