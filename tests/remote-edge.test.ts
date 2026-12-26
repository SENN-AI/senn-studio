import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import {
  matchProfile,
  migrate,
  scene,
  validateScene,
  type Scene,
  type Studio,
} from '../src/director/model'
import type { Track } from '../src/media/model'
import type { GraphicDraft, GraphicState, HoldingCountdown } from '../src/shared/state'
import { createReadyState } from './fixtures'

const mocked = vi.hoisted(() => ({
  listenRemote: vi.fn(),
  automatic: vi.fn(),
}))

vi.mock('../server/remote/listener.mjs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../server/remote/listener.mjs')>()
  return { ...actual, listenRemote: mocked.listenRemote }
})

vi.mock('../server/remote/automatic.mjs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../server/remote/automatic.mjs')>()
  return { ...actual, automatic: mocked.automatic }
})

import { chooseNetwork } from '../server/remote/automatic.mjs'
import { remoteDesk } from '../server/remote/desk.mjs'
import { privateIP } from '../server/remote/listener.mjs'
import { networkProfiles } from '../server/remote/network-profile.mjs'
import { installPairing } from '../server/remote/pairing.mjs'

const envKeys = ['CSPL_REMOTE_DIR', 'CSPL_ACCEPTANCE'] as const
const originalEnv = new Map(envKeys.map((key) => [key, process.env[key]]))

function setEnv(key: (typeof envKeys)[number], value: string | undefined) {
  if (value === undefined) delete process.env[key]
  else process.env[key] = value
}

function restoreEnv() {
  for (const key of envKeys) setEnv(key, originalEnv.get(key))
}

const dirs: string[] = []
const pairingHandles: ReturnType<typeof installPairing>[] = []

async function tempDir() {
  const dir = await mkdtemp(path.join(tmpdir(), 'cspl-remote-edge-'))
  dirs.push(dir)
  return dir
}

beforeEach(() => {
  mocked.listenRemote.mockReset()
  mocked.automatic.mockReset()
  vi.useRealTimers()
  restoreEnv()
})

afterEach(async () => {
  for (const handle of pairingHandles.splice(0)) handle.disable()
  vi.useRealTimers()
  restoreEnv()
  for (const dir of dirs.splice(0)) {
    if (path.dirname(dir) !== path.resolve(tmpdir()) || !path.basename(dir).startsWith('cspl-remote-edge-'))
      throw Error('临时目录无效')
    await rm(dir, { recursive: true, force: true })
  }
})

const track = (id: string, url = `/assets/${id}.mp3`): Track => ({ id, name: id, url })

type NetworkInterfaceEntry = {
  address: string
  cidr?: string
  netmask?: string
  mac?: string
  internal?: boolean
}

const pickNetwork = chooseNetwork as unknown as (
  interfaces: Record<string, Array<NetworkInterfaceEntry> | undefined>,
  profiles?: Map<string, string> | null,
) => { name: string; address: string; profile?: string; wifi: boolean } | undefined

type FakeRes = {
  statusCode: number
  payload: unknown
  status(code: number): FakeRes
  json(value: unknown): FakeRes
}
type RouteHandler = (req: { body?: unknown }, res: FakeRes) => unknown

function fakeApp() {
  const routes = new Map<string, RouteHandler>()
  const register = (method: string) => (route: string, handler: RouteHandler) => {
    routes.set(method + ' ' + route, handler)
  }
  const app = { get: register('GET'), post: register('POST') }
  async function call(method: 'GET' | 'POST', route: string, body?: unknown) {
    const handler = routes.get(method + ' ' + route)
    if (!handler) throw Error('缺少路由 ' + method + ' ' + route)
    const res: FakeRes = {
      statusCode: 200,
      payload: undefined,
      status(code) {
        this.statusCode = code
        return this
      },
      json(value) {
        this.payload = value
        return this
      },
    }
    await handler({ body }, res)
    return { status: res.statusCode, body: res.payload as any }
  }
  return { app, call }
}

type SocketListener = (...args: any[]) => void
type FakeSocket = {
  readyState: number
  bufferedAmount: number
  sent: any[]
  closed: { code?: number; reason?: string }[]
  terminated: number
  on(event: string, listener: SocketListener): FakeSocket
  emit(event: string, ...args: unknown[]): void
  send(data: string): void
  close(code?: number, reason?: string): void
  terminate(): void
}

function fakeSocket(): FakeSocket {
  const handlers = new Map<string, SocketListener[]>()
  const socket: FakeSocket = {
    readyState: 1,
    bufferedAmount: 0,
    sent: [],
    closed: [],
    terminated: 0,
    on(event, listener) {
      const list = handlers.get(event) ?? []
      list.push(listener)
      handlers.set(event, list)
      return socket
    },
    emit(event, ...args) {
      for (const listener of handlers.get(event) ?? []) listener(...args)
    },
    send(data) {
      if (socket.readyState !== 1) throw Error('socket 已关闭')
      socket.sent.push(JSON.parse(data))
    },
    close(code, reason) {
      socket.closed.push({ code, reason })
      socket.readyState = 3
      socket.emit('close')
    },
    terminate() {
      socket.terminated++
      socket.readyState = 3
      socket.emit('close')
    },
  }
  return socket
}

function sendSocket(socket: FakeSocket, value: unknown) {
  socket.emit('message', Buffer.from(JSON.stringify(value)), false)
}

function ticketKey(qr: string | undefined) {
  if (!qr) throw Error('二维码缺失')
  return qr.slice(qr.indexOf('#') + 1)
}

function lastMessage(socket: FakeSocket, type: string) {
  const messages = socket.sent.filter((item) => item.type === type)
  return messages[messages.length - 1]
}

function fakeDesk() {
  const preview = {
    revision: 7,
    approved: false,
    allowed: false,
    current: {
      fixture: { a: 'Alpha 0', b: 'Bravo 0', time: '13:00', date: '', bo: 'BO3' },
      actions: ['matchup', 'bp', 'break'],
      notes: [] as string[],
      cues: ['pause'],
      scope: 'scope-current',
    },
    next: null,
    last: '',
  }
  return {
    clear: vi.fn(),
    disconnect: vi.fn(),
    preview: vi.fn(() => preview),
    state: vi.fn(() => ({ generation: 1, scene: 'game', locked: true, confirmed: false })),
    perform: vi.fn((_msg: Record<string, unknown>): unknown => ({ generation: 2 })),
    grant: vi.fn(),
    next: vi.fn(),
    desktop: vi.fn(),
  }
}

function createPairing(desk = fakeDesk()) {
  const { app, call } = fakeApp()
  const pairing = installPairing(app, desk)
  pairingHandles.push(pairing)
  return { call, desk, pairing }
}

function fakeService(expires = Date.now() + 3600000) {
  return {
    origin: 'https://127.0.0.1:4443',
    expires,
    cert: Buffer.from('cert'),
    close: vi.fn(),
    renew: vi.fn(),
  }
}

async function enableStatic(service = fakeService()) {
  const ctx = createPairing()
  let onPhone: ((socket: FakeSocket) => void) | undefined
  mocked.listenRemote.mockImplementation(async (connect: (socket: FakeSocket) => void) => {
    onPhone = connect
    return service
  })
  setEnv('CSPL_REMOTE_DIR', '/virtual/cspl-remote')
  const response = await ctx.call('POST', '/api/remote', { action: 'enable' })
  if (response.status !== 200) throw Error('启用失败：' + JSON.stringify(response.body))
  return {
    ...ctx,
    service,
    connect: () => {
      if (!onPhone) throw Error('未捕获连接处理函数')
      return onPhone
    },
  }
}

describe('listenRemote 与网络接口边界', () => {
  it('缺少证书目录或必需文件时拒绝启动，隔离模式只允许回环主机名', async () => {
    const actual = await vi.importActual<typeof import('../server/remote/listener.mjs')>(
      '../server/remote/listener.mjs',
    )
    setEnv('CSPL_REMOTE_DIR', undefined)
    setEnv('CSPL_ACCEPTANCE', undefined)
    await expect(actual.listenRemote(() => {})).rejects.toThrow(
      '未配置可信 HTTPS。请在启动前设置 CSPL_REMOTE_DIR，目录内需有 host.txt、fullchain.pem 和 key.pem。',
    )
    const dir = await tempDir()
    setEnv('CSPL_REMOTE_DIR', dir)
    await expect(actual.listenRemote(() => {})).rejects.toThrow(/未配置可信 HTTPS/)
    await writeFile(path.join(dir, 'host.txt'), 'localhost\n')
    setEnv('CSPL_ACCEPTANCE', '1')
    await expect(actual.listenRemote(() => {})).rejects.toThrow(/未配置可信 HTTPS/)
    await writeFile(path.join(dir, 'fullchain.pem'), 'cert')
    await writeFile(path.join(dir, 'key.pem'), 'key')
    await expect(actual.listenRemote(() => {})).rejects.toThrow('隔离验收只允许回环地址')
    await writeFile(path.join(dir, 'host.txt'), '192.168.0.10\n')
    await expect(actual.listenRemote(() => {})).rejects.toThrow('隔离验收只允许回环地址')
    await writeFile(path.join(dir, 'host.txt'), 'bad host!\n')
    setEnv('CSPL_ACCEPTANCE', undefined)
    await expect(actual.listenRemote(() => {})).rejects.toThrow(
      /没有可用的局域网 IPv4|请检查 host\.txt 中的证书主机名/,
    )
  })

  it('privateIP 只认可 RFC1918 IPv4，拒绝边界地址与伪装输入', () => {
    for (const ip of [
      '10.0.0.1',
      '10.255.255.255',
      '172.16.0.1',
      '172.31.255.254',
      '192.168.0.1',
      '192.168.255.255',
    ]) {
      expect(privateIP(ip)).toBe(true)
    }
    for (const ip of [
      '172.15.255.255',
      '172.32.0.1',
      '192.169.0.1',
      '11.0.0.1',
      '169.254.1.1',
      '127.0.0.1',
      '100.64.0.1',
      '0.0.0.0',
      '8.8.8.8',
      '::1',
      '::ffff:192.168.1.2',
      '192.168.1.1 ',
      '192.168.1.1\n',
      '192.168.1',
      '192.168.1.1/24',
      '',
      'example.com',
      '010.0.0.1',
    ]) {
      expect(privateIP(ip)).toBe(false)
    }
  })

  it('chooseNetwork 遵守网络档案过滤并跳过 /31、/32 与非私网接口', () => {
    const nic = (address: string, prefix = 24) => ({
      address,
      cidr: `${address}/${prefix}`,
      netmask: '255.255.255.0',
      mac: 'm',
    })
    const interfaces = {
      Ethernet: [nic('10.0.0.5')],
      'Wi-Fi': [nic('192.168.1.9')],
      WireGuard: [nic('10.9.9.9')],
      VMware: [nic('192.168.56.1')],
      Bluetooth: [nic('169.254.1.1')],
    }
    expect(pickNetwork(interfaces, new Map([['Ethernet', 'Public']]))).toMatchObject({
      name: 'Ethernet',
      address: '10.0.0.5',
      profile: 'Public',
      wifi: false,
    })
    expect(
      pickNetwork(
        interfaces,
        new Map([
          ['Wi-Fi', 'Private'],
          ['Ethernet', 'Public'],
        ]),
      ),
    ).toMatchObject({
      name: 'Wi-Fi',
      address: '192.168.1.9',
      profile: 'Private',
      wifi: true,
    })
    expect(pickNetwork(interfaces, new Map())).toBeUndefined()
    expect(pickNetwork({ Ethernet: [nic('10.0.0.5', 31), nic('10.0.0.6', 32)] })).toBeUndefined()
    expect(pickNetwork({ Ethernet: undefined })).toBeUndefined()
  })

  it('Windows 网络监视器未轮询时不启动子进程，停止可重复调用', async () => {
    const dir = await tempDir()
    const keys = ['SystemRoot', 'TEMP', 'TMP', 'ProgramFiles', 'ProgramData', 'USERPROFILE'] as const
    const saved = new Map(keys.map((key) => [key, process.env[key]]))
    for (const key of keys) process.env[key] = dir
    try {
      const notify = vi.fn()
      const monitor = networkProfiles(notify, path.join(dir, 'lab'))
      expect(monitor.read(false)).toBeUndefined()
      expect(monitor.read()).toBeUndefined()
      expect(monitor.pending()).toBe(false)
      monitor.stop()
      monitor.stop()
      expect(monitor.pending()).toBe(false)
      expect(notify).not.toHaveBeenCalled()
    } finally {
      for (const key of keys) {
        const value = saved.get(key)
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
      }
    }
  })
})

describe('installPairing 配对码与权限边界', () => {
  it('配对码到期失效并按版本刷新，声明后的配对码不能重放', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'))
    const ctx = await enableStatic()
    let status = await ctx.call('GET', '/api/remote')
    expect(status.status).toBe(200)
    expect(status.body).toMatchObject({ enabled: true, ready: true, version: 2, canRotate: false })
    expect(status.body.qr).toBe(ctx.service.origin + '/#' + ticketKey(status.body.qr))
    expect(status.body.seconds).toBeGreaterThan(50)
    expect(status.body.phone).toBeUndefined()
    const firstKey = ticketKey(status.body.qr)
    vi.advanceTimersByTime(60001)
    status = await ctx.call('GET', '/api/remote')
    expect(status.body).toMatchObject({ enabled: true, ready: true, canRotate: false, seconds: 0 })
    expect(status.body.qr).toBeUndefined()
    const expired = fakeSocket()
    ctx.connect()(expired)
    sendSocket(expired, { claim: firstKey })
    expect(expired.closed).toContainEqual({ code: 4001, reason: 'expired' })
    const stale = await ctx.call('POST', '/api/remote', { action: 'refresh', version: 0 })
    expect(stale).toMatchObject({ status: 409, body: { error: '遥控状态已改变，请重新核对' } })
    const refreshed = await ctx.call('POST', '/api/remote', {
      action: 'refresh',
      version: status.body.version,
    })
    expect(refreshed.status).toBe(200)
    expect(refreshed.body).toMatchObject({ enabled: true, ready: true, version: 3 })
    expect(refreshed.body.qr).toBeTruthy()
    const secondKey = ticketKey(refreshed.body.qr)
    expect(secondKey).not.toBe(firstKey)
    const phone = fakeSocket()
    ctx.connect()(phone)
    sendSocket(phone, { claim: secondKey })
    const joined = lastMessage(phone, 'joined')
    expect(joined).toMatchObject({ type: 'joined', key: expect.any(String) })
    expect(joined.code).toMatch(/^\d{6}$/)
    const info = await ctx.call('GET', '/api/remote')
    expect(info.body.qr).toBeUndefined()
    expect(info.body.phone).toMatchObject({ online: true, approved: false, code: joined.code })
    expect(info.body.phone.id).toEqual(expect.any(String))
    const replay = fakeSocket()
    ctx.connect()(replay)
    sendSocket(replay, { claim: secondKey })
    expect(replay.closed).toContainEqual({ code: 4001, reason: 'expired' })
    const replayOld = fakeSocket()
    ctx.connect()(replayOld)
    sendSocket(replayOld, { claim: firstKey })
    expect(replayOld.closed).toContainEqual({ code: 4001, reason: 'expired' })
  })

  it('畸形消息与未授权操作被终止或拒绝，恢复密钥可重连但错误密钥被拒', async () => {
    const ctx = await enableStatic()
    const status = (await ctx.call('GET', '/api/remote')).body
    const onPhone = ctx.connect()
    const malformed = [
      { payload: Buffer.from('{bad json'), binary: false },
      { payload: Buffer.from(JSON.stringify({})), binary: true },
      { payload: Buffer.from(JSON.stringify([])), binary: false },
      { payload: Buffer.from(JSON.stringify(null)), binary: false },
      { payload: Buffer.from(JSON.stringify('text')), binary: false },
    ]
    for (const item of malformed) {
      const socket = fakeSocket()
      onPhone(socket)
      socket.emit('message', item.payload, item.binary)
      expect(socket.terminated).toBe(1)
    }
    const phone = fakeSocket()
    onPhone(phone)
    sendSocket(phone, { claim: ticketKey(status.qr) })
    const joined = lastMessage(phone, 'joined')
    expect(joined.code).toMatch(/^\d{6}$/)
    sendSocket(phone, { seq: 1, action: 'matchup' })
    expect(phone.closed).toContainEqual({ code: 4003, reason: undefined })
    expect(ctx.desk.disconnect).toHaveBeenCalledTimes(2)
    expect(ctx.desk.perform).not.toHaveBeenCalled()
    const wrong = fakeSocket()
    onPhone(wrong)
    sendSocket(wrong, { resume: 'wrong-key' })
    expect(wrong.closed).toContainEqual({ code: 4001, reason: 'expired' })
    const resumed = fakeSocket()
    onPhone(resumed)
    sendSocket(resumed, { resume: joined.key })
    const reconnected = lastMessage(resumed, 'joined')
    expect(reconnected).toMatchObject({ type: 'joined', key: joined.key, code: joined.code })
    sendSocket(resumed, { type: 'ping' })
    expect(lastMessage(resumed, 'pong')).toEqual({ type: 'pong' })
    const info = (await ctx.call('GET', '/api/remote')).body
    expect(info.phone).toMatchObject({ online: true, approved: false, code: joined.code })
  })

  it('批准后仅接受当前脉冲和递增序号，重放、过期脉冲与非法动作被拒，撤销后旧连接与旧密钥失效', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'))
    const ctx = await enableStatic()
    const initial = (await ctx.call('GET', '/api/remote')).body
    const onPhone = ctx.connect()
    const phone = fakeSocket()
    onPhone(phone)
    sendSocket(phone, { claim: ticketKey(initial.qr) })
    const joined = lastMessage(phone, 'joined')
    let info = (await ctx.call('GET', '/api/remote')).body
    const staleVersion = await ctx.call('POST', '/api/remote', {
      action: 'approve',
      version: info.version - 1,
      id: info.phone.id,
      revision: info.revision,
      scope: info.current.scope,
    })
    expect(staleVersion).toMatchObject({ status: 409, body: { error: '遥控状态已改变，请重新核对' } })
    expect(ctx.desk.grant).not.toHaveBeenCalled()
    ctx.desk.grant.mockImplementationOnce(() => {
      throw Error('场次或素材已变化，请重新核对可播版本')
    })
    const failedGrant = await ctx.call('POST', '/api/remote', {
      action: 'approve',
      version: info.version,
      id: info.phone.id,
      revision: info.revision,
      scope: info.current.scope,
    })
    expect(failedGrant).toMatchObject({
      status: 409,
      body: { error: '场次或素材已变化，请重新核对可播版本' },
    })
    expect(ctx.desk.grant).toHaveBeenCalledTimes(1)
    let current = (await ctx.call('GET', '/api/remote')).body
    expect(current.phone).toMatchObject({ id: info.phone.id, approved: false })
    const wrongId = await ctx.call('POST', '/api/remote', {
      action: 'approve',
      version: current.version,
      id: 'other-phone',
      revision: current.revision,
      scope: current.current.scope,
    })
    expect(wrongId).toMatchObject({ status: 409, body: { error: '配对已失效，请刷新二维码' } })
    const notApproved = await ctx.call('POST', '/api/remote', {
      action: 'next',
      version: current.version,
      id: info.phone.id,
      revision: current.revision,
      scope: current.current.scope,
    })
    expect(notApproved).toMatchObject({
      status: 409,
      body: { error: '操作已失效，请重新核对连接' },
    })
    const approved = await ctx.call('POST', '/api/remote', {
      action: 'approve',
      version: current.version,
      id: info.phone.id,
      revision: current.revision,
      scope: current.current.scope,
    })
    expect(approved.status).toBe(200)
    expect(approved.body.phone).toMatchObject({ approved: true, online: true })
    expect(approved.body.phone.code).toBeUndefined()
    expect(ctx.desk.grant).toHaveBeenLastCalledWith(current.revision, current.current.scope)
    const state = lastMessage(phone, 'state')
    expect(state).toMatchObject({
      type: 'state',
      now: expect.any(Number),
      generation: 1,
      pulse: expect.any(String),
    })
    sendSocket(phone, {
      seq: 1,
      action: 'matchup',
      pulse: state.pulse,
      generation: state.generation,
    })
    expect(ctx.desk.perform).toHaveBeenCalledTimes(1)
    expect(ctx.desk.perform.mock.calls[0][0]).toMatchObject({
      seq: 1,
      action: 'matchup',
      pulse: state.pulse,
    })
    expect(lastMessage(phone, 'received')).toMatchObject({
      type: 'received',
      seq: 1,
      generation: 2,
    })
    sendSocket(phone, { seq: 1, action: 'matchup', pulse: state.pulse })
    expect(lastMessage(phone, 'reject')).toMatchObject({ type: 'reject', seq: 1 })
    expect(ctx.desk.perform).toHaveBeenCalledTimes(1)
    sendSocket(phone, { seq: '2', action: 'matchup', pulse: state.pulse })
    expect(lastMessage(phone, 'reject')).toMatchObject({ type: 'reject', seq: '2' })
    sendSocket(phone, { seq: 2.5, action: 'matchup', pulse: state.pulse })
    expect(lastMessage(phone, 'reject')).toMatchObject({ type: 'reject', seq: 2.5 })
    sendSocket(phone, { seq: undefined, action: 'matchup', pulse: state.pulse })
    expect(lastMessage(phone, 'reject').type).toBe('reject')
    expect(ctx.desk.perform).toHaveBeenCalledTimes(1)
    sendSocket(phone, { seq: 2, action: 'matchup', pulse: 'wrong' })
    expect(lastMessage(phone, 'reject')).toMatchObject({ type: 'reject', seq: 2 })
    expect(ctx.desk.perform).toHaveBeenCalledTimes(1)
    ctx.desk.perform.mockReturnValueOnce(false)
    sendSocket(phone, { seq: 3, action: 'custom:go', pulse: state.pulse })
    expect(ctx.desk.perform).toHaveBeenCalledTimes(2)
    expect(ctx.desk.perform.mock.calls[1][0]).toMatchObject({ action: 'custom:go' })
    expect(lastMessage(phone, 'reject')).toMatchObject({ type: 'reject', seq: 3 })
    vi.advanceTimersByTime(1600)
    sendSocket(phone, { seq: 4, action: 'matchup', pulse: state.pulse })
    expect(ctx.desk.perform).toHaveBeenCalledTimes(2)
    expect(lastMessage(phone, 'reject')).toMatchObject({ type: 'reject', seq: 4 })
    info = (await ctx.call('GET', '/api/remote')).body
    const revoked = await ctx.call('POST', '/api/remote', {
      action: 'revoke',
      id: info.phone.id,
      version: info.version,
    })
    expect(revoked.status).toBe(200)
    expect(revoked.body.phone).toBeUndefined()
    expect(revoked.body.qr).toBeUndefined()
    expect(revoked.body).toMatchObject({ enabled: true, ready: true, canRotate: false })
    expect(ctx.desk.clear).toHaveBeenCalled()
    expect(phone.closed).toContainEqual({ code: 4001, reason: 'revoked' })
    sendSocket(phone, { seq: 5, action: 'matchup', pulse: state.pulse })
    expect(phone.terminated).toBe(1)
    expect(ctx.desk.perform).toHaveBeenCalledTimes(2)
    const resumeSocket = fakeSocket()
    ctx.connect()(resumeSocket)
    sendSocket(resumeSocket, { resume: joined.key })
    expect(resumeSocket.closed).toContainEqual({ code: 4001, reason: 'expired' })
  })

  it('批准后放行与收回下一场转发到桌面，陈旧版本或未配对 ID 被拒绝', async () => {
    const ctx = await enableStatic()
    const initial = (await ctx.call('GET', '/api/remote')).body
    const onPhone = ctx.connect()
    const phone = fakeSocket()
    onPhone(phone)
    sendSocket(phone, { claim: ticketKey(initial.qr) })
    const info = (await ctx.call('GET', '/api/remote')).body
    const approved = await ctx.call('POST', '/api/remote', {
      action: 'approve',
      version: info.version,
      id: info.phone.id,
      revision: info.revision,
      scope: info.current.scope,
    })
    expect(approved.status).toBe(200)
    const nextOk = await ctx.call('POST', '/api/remote', {
      action: 'next',
      version: approved.body.version,
      id: info.phone.id,
      revision: 9,
      scope: 'next-scope',
    })
    expect(nextOk.status).toBe(200)
    expect(ctx.desk.next).toHaveBeenLastCalledWith(true, 9, 'next-scope')
    expect(nextOk.body.version).toBe(approved.body.version + 1)
    const stale = await ctx.call('POST', '/api/remote', {
      action: 'withdraw',
      version: approved.body.version,
      id: info.phone.id,
    })
    expect(stale).toMatchObject({ status: 409, body: { error: '遥控状态已改变，请重新核对' } })
    expect(ctx.desk.next).toHaveBeenCalledTimes(1)
    const withdraw = await ctx.call('POST', '/api/remote', {
      action: 'withdraw',
      version: nextOk.body.version,
      id: info.phone.id,
    })
    expect(withdraw.status).toBe(200)
    expect(ctx.desk.next).toHaveBeenLastCalledWith(false, undefined, undefined)
    ctx.desk.next.mockImplementationOnce(() => {
      throw Error('场次或素材已变化，请重新核对可播版本')
    })
    const nextError = await ctx.call('POST', '/api/remote', {
      action: 'next',
      version: withdraw.body.version,
      id: info.phone.id,
      revision: 1,
      scope: 's',
    })
    expect(nextError).toMatchObject({
      status: 409,
      body: { error: '场次或素材已变化，请重新核对可播版本' },
    })
    const badId = await ctx.call('POST', '/api/remote', {
      action: 'next',
      version: withdraw.body.version,
      id: 'other',
    })
    expect(badId).toMatchObject({ status: 409, body: { error: '配对已失效，请刷新二维码' } })
    const off = await ctx.call('POST', '/api/remote', { action: 'disable' })
    expect(off.status).toBe(200)
    expect(off.body).toMatchObject({ enabled: false, starting: false })
    expect(ctx.service.close).toHaveBeenCalledTimes(1)
    expect(ctx.desk.clear).toHaveBeenCalled()
  })

  it('自动证书模式到期可轮换二维码，仅当前版本可轮换，关闭时停止自动监视', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'))
    const ctx = createPairing()
    let connectFn: ((socket: FakeSocket) => void) | undefined
    let changeFn: ((service: unknown, message?: string, available?: boolean) => void) | undefined
    const stop = vi.fn()
    mocked.automatic.mockImplementation(
      (
        connect: (socket: FakeSocket) => void,
        change: (service: unknown, message?: string, available?: boolean) => void,
      ) => {
        connectFn = connect
        changeFn = change
        return stop
      },
    )
    setEnv('CSPL_REMOTE_DIR', undefined)
    const enabled = await ctx.call('POST', '/api/remote', { action: 'enable' })
    expect(enabled.status).toBe(200)
    expect(enabled.body).toMatchObject({ enabled: false, starting: true })
    expect(ctx.pairing.active()).toBe(true)
    if (!changeFn || !connectFn) throw Error('自动证书回调未注册')
    changeFn(undefined, '正在识别 Windows 网络…')
    let status = (await ctx.call('GET', '/api/remote')).body
    expect(status).toMatchObject({
      enabled: false,
      starting: true,
      notice: '正在识别 Windows 网络…',
    })
    expect(connectFn).toBeTypeOf('function')
    const service = fakeService()
    changeFn(service, '', true)
    status = (await ctx.call('GET', '/api/remote')).body
    expect(status).toMatchObject({
      enabled: true,
      ready: true,
      version: 2,
      canRotate: false,
      notice: undefined,
    })
    const firstKey = ticketKey(status.qr)
    vi.advanceTimersByTime(60000)
    status = (await ctx.call('GET', '/api/remote')).body
    expect(status).toMatchObject({ enabled: true, ready: true, canRotate: true, qr: undefined })
    expect(service.close).not.toHaveBeenCalled()
    const stale = await ctx.call('POST', '/api/remote', {
      action: 'rotate',
      version: status.version - 1,
    })
    expect(stale).toMatchObject({ status: 409, body: { error: '遥控状态已改变，请重新核对' } })
    const rotated = await ctx.call('POST', '/api/remote', {
      action: 'rotate',
      version: status.version,
    })
    expect(rotated.status).toBe(200)
    expect(rotated.body).toMatchObject({
      enabled: true,
      ready: true,
      version: status.version + 1,
      canRotate: false,
    })
    expect(ticketKey(rotated.body.qr)).not.toBe(firstKey)
    const disabled = await ctx.call('POST', '/api/remote', { action: 'disable' })
    expect(disabled.status).toBe(200)
    expect(disabled.body).toMatchObject({ enabled: false, starting: false })
    expect(stop).toHaveBeenCalledTimes(1)
    expect(service.close).not.toHaveBeenCalled()
    expect(ctx.pairing.active()).toBe(false)
    expect((await ctx.call('GET', '/api/remote')).body).toMatchObject({
      enabled: false,
      starting: false,
    })
  })

  it('自动证书暂时不可用后恢复时会重建一次性二维码且不重复轮换', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'))
    const ctx = createPairing()
    let changeFn: ((service: unknown, message?: string, available?: boolean) => void) | undefined
    mocked.automatic.mockImplementation(
      (_connect: (socket: FakeSocket) => void, change: typeof changeFn) => {
        changeFn = change
        return vi.fn()
      },
    )
    setEnv('CSPL_REMOTE_DIR', undefined)
    const enabled = await ctx.call('POST', '/api/remote', { action: 'enable' })
    expect(enabled.status).toBe(200)
    if (!changeFn) throw Error('自动证书回调未注册')
    const service = fakeService()
    changeFn(service, '', true)
    let status = (await ctx.call('GET', '/api/remote')).body
    expect(status).toMatchObject({ enabled: true, ready: true, canRotate: false })
    const first = ticketKey(status.qr)
    changeFn(service, '域名还未指向这台电脑', false)
    status = (await ctx.call('GET', '/api/remote')).body
    expect(status).toMatchObject({ enabled: true, ready: false, qr: undefined })
    changeFn(service, '', true)
    status = (await ctx.call('GET', '/api/remote')).body
    expect(status).toMatchObject({ enabled: true, ready: true, canRotate: false })
    expect(ticketKey(status.qr)).not.toBe(first)
    const stable = ticketKey(status.qr)
    changeFn(service, '', true)
    status = (await ctx.call('GET', '/api/remote')).body
    expect(ticketKey(status.qr)).toBe(stable)
    vi.advanceTimersByTime(60000)
    status = (await ctx.call('GET', '/api/remote')).body
    expect(status).toMatchObject({ enabled: true, ready: true, canRotate: true, qr: undefined })
    changeFn(service, '', true)
    status = (await ctx.call('GET', '/api/remote')).body
    expect(status).toMatchObject({ ready: true, canRotate: true, qr: undefined })
  })

  it('启用失败返回 409 并清理启动状态，权限错误统一提示检查 HTTPS 配置', async () => {
    const missingEnv = createPairing()
    setEnv('CSPL_REMOTE_DIR', undefined)
    mocked.automatic.mockImplementation(() => {
      throw Error('此版本未接入自动证书服务')
    })
    const noAuto = await missingEnv.call('POST', '/api/remote', { action: 'enable' })
    expect(noAuto).toMatchObject({ status: 409, body: { error: '此版本未接入自动证书服务' } })
    expect(missingEnv.pairing.active()).toBe(false)
    expect((await missingEnv.call('GET', '/api/remote')).body).toMatchObject({
      enabled: false,
      starting: false,
    })
    expect(mocked.listenRemote).not.toHaveBeenCalled()

    const denied = createPairing()
    setEnv('CSPL_REMOTE_DIR', '/virtual/cspl-remote')
    mocked.listenRemote.mockRejectedValueOnce(
      Object.assign(new Error('permission denied'), { code: 'EACCES' }),
    )
    const permission = await denied.call('POST', '/api/remote', { action: 'enable' })
    expect(permission).toMatchObject({
      status: 409,
      body: { error: '请检查 HTTPS 配置与文件权限' },
    })
    expect(denied.pairing.active()).toBe(false)
    expect((await denied.call('GET', '/api/remote')).body).toMatchObject({
      enabled: false,
      starting: false,
    })

    const failed = createPairing()
    mocked.listenRemote.mockRejectedValueOnce(
      new Error('HTTPS 自检失败，请检查证书信任链、有效期、主机名和本机网络'),
    )
    const selfCheck = await failed.call('POST', '/api/remote', { action: 'enable' })
    expect(selfCheck).toMatchObject({
      status: 409,
      body: { error: 'HTTPS 自检失败，请检查证书信任链、有效期、主机名和本机网络' },
    })
    expect(failed.pairing.active()).toBe(false)
    const status = await failed.call('GET', '/api/remote')
    expect(status.body.enabled).toBe(false)
    expect(status.body.starting).toBe(false)
  })
})

type DeskHarnessOptions = {
  exists?: (url: string) => boolean
  busy?: boolean
  failed?: boolean
  mediaSetup?: (studio: Studio) => void
}

type PreviewSlot = {
  fixture: { a: string; b: string; time: string; date: string; bo: string } | null
  actions: string[]
  notes: string[]
  cues: string[]
  scope: string
}

type PreviewState = {
  revision: number
  approved: boolean
  allowed: boolean
  current: PreviewSlot
  next: PreviewSlot | null
  last: string
}

type DeskState = {
  generation: number
  locked: boolean
  confirmed: boolean
  scene: string
  reason: string
  actions: string[]
  cues: string[]
  confirm?: string
  fixture?: { a: string; b: string; time: string; date: string; bo: string }
  volume?: number
  levels?: number[]
  playing?: string
  mediaPending: boolean
}

type DeskLike = {
  preview(): PreviewState
  state(): DeskState
  perform(payload: Record<string, unknown>): { generation: number } | { review: true } | false
  grant(revision: number, scope: string): void
  next(allow: boolean, revision: number, scope: string | undefined): void
  desktop(action: string): void
  disconnect(): void
  clear(): void
}

function deskHarness(options: DeskHarnessOptions = {}) {
  const data = createReadyState()
  data.library.maps = data.library.maps.map((map) => ({ ...map, image: '/assets/map.png' }))
  const lists = [data.draft.todayMatches, [data.draft.match], data.draft.holding.matches]
  for (const list of lists) {
    for (const match of list) {
      match.teamA.logo = '/assets/logo-a.png'
      match.teamB.logo = '/assets/logo-b.png'
    }
  }
  const studio = migrate(data)
  if (options.mediaSetup) options.mediaSetup(studio)
  const initialScene = scene(studio, data.draft, 'matchup')
  const state: {
    studio: Studio
    studioRevision: number
    draft: GraphicDraft
    live: Scene & { visible: boolean; revision: number; bpPlayback: GraphicState['live']['bpPlayback'] }
    liveMedia: ReturnType<typeof matchProfile>['media']
    holdingCountdown: HoldingCountdown
  } = {
    studio,
    studioRevision: 1,
    draft: data.draft,
    live: {
      ...structuredClone(initialScene),
      visible: false,
      revision: 0,
      bpPlayback: structuredClone(data.live.bpPlayback),
    },
    liveMedia: matchProfile(studio).media,
    holdingCountdown: {
      status: 'idle',
      configuredSeconds: 600,
      remainingSeconds: 600,
      endsAt: 0,
      revision: 0,
    },
  }
  let confirmedAllowed = true
  let busy = options.busy ?? false
  let failedFlag = options.failed ?? false
  const receipt = { at: Date.now(), fps: 60, signal: 1, revision: 0 }
  const mediaStatus: {
    muted: boolean
    channels: Record<string, { state: string; volume: number; muted: boolean; id: string }>
  } = { muted: false, channels: {} }
  const output = {
    status: () => {
      receipt.at = Date.now()
      return { media: mediaStatus, receipt }
    },
    confirmed: (predicate: (status: typeof mediaStatus) => boolean) =>
      confirmedAllowed && predicate(mediaStatus),
    channels: () => matchProfile(state.studio).media.channels,
    itemMuted: (_kind: string, id: string) => {
      const tracks = Object.values(matchProfile(state.studio).media.playlists).flat()
      return tracks.some((item) => item.id === id && item.muted)
    },
  }
  const exists = options.exists ?? (() => true)
  const check = (action: string, source: { studio: Studio }) => {
    const draft = scene(source.studio, state.draft, action)
    const validation = validateScene(draft, exists)
    return {
      draft,
      errors: [...validation.errors],
      warnings: validation.warnings.map((warning) => warning.message),
      proof: 'proof-' + action,
    }
  }
  const published: { action: string; studio: Studio }[] = []
  const publish = (action: string, target: Studio) => {
    published.push({ action, studio: target })
    const draft = scene(target, state.draft, action)
    state.live = {
      ...structuredClone(draft),
      visible: action !== 'bp',
      revision: state.live.revision + 1,
      bpPlayback: {
        ...state.live.bpPlayback,
        runId: state.live.bpPlayback?.runId ?? 0,
      },
    }
    state.liveMedia = matchProfile(target).media
  }
  const hidden: (boolean | undefined)[] = []
  const hideMock = vi.fn((emergency?: boolean) => {
    hidden.push(emergency)
    state.live = { ...state.live, visible: false }
  })
  const clock = vi.fn()
  const mix = vi.fn()
  const broadcast = {
    status: () => ({ busy }),
    cancelActive: vi.fn(),
  }
  const desk = remoteDesk({
    get: () => state,
    check,
    output,
    clock,
    broadcast,
    publish,
    hide: hideMock,
    mix,
    failed: () => failedFlag,
    exists,
  }) as unknown as DeskLike
  return {
    desk,
    state,
    output,
    mediaStatus,
    receipt,
    broadcast,
    clock,
    mix,
    hideMock,
    published,
    hidden,
    setConfirmed: (value: boolean) => {
      confirmedAllowed = value
    },
    setBusy: (value: boolean) => {
      busy = value
    },
    setFailed: (value: boolean) => {
      failedFlag = value
    },
  }
}

describe('remoteDesk 授权、动作与输出边界', () => {
  it('授权前锁定，授权后只放行已核对动作，版本或范围失效需重新授权', () => {
    const h = deskHarness()
    const preview = h.desk.preview()
    expect(preview.approved).toBe(false)
    expect(preview.allowed).toBe(false)
    expect(preview.current.actions).toEqual(['matchup', 'bp', 'break'])
    expect(preview.current.notes).toEqual([])
    expect(preview.current.cues).toEqual([])
    expect(preview.last).toBe('')
    expect(h.desk.state()).toMatchObject({
      locked: true,
      reason: '版本已变，请在电脑重新授权',
      scene: 'game',
      actions: [],
      cues: [],
      confirm: undefined,
    })
    expect(h.desk.perform({ action: 'matchup', generation: preview.revision })).toBe(false)
    h.desk.grant(preview.revision, preview.current.scope)
    const granted = h.desk.state()
    expect(granted).toMatchObject({ locked: false, confirmed: true, scene: 'game', reason: '' })
    expect(granted.actions).toEqual(['matchup', 'bp', 'break'])
    expect(() => h.desk.grant(preview.revision + 1, preview.current.scope)).toThrow(
      '场次或素材已变化，请重新核对可播版本',
    )
    expect(() => h.desk.grant(preview.revision, 'wrong-scope')).toThrow(
      '场次或素材已变化，请重新核对可播版本',
    )
    h.state.studioRevision = 2
    const cleared = h.desk.state()
    expect(cleared).toMatchObject({ locked: true, reason: '版本已变，请在电脑重新授权' })
    expect(cleared.actions).toEqual([])
    expect(h.desk.preview().approved).toBe(false)
    expect(h.desk.preview().current.actions).toEqual(['matchup', 'bp', 'break'])
  })

  it('未授权急停仍可执行，陈旧代号、未确认输出、故障与繁忙锁定都会拒绝操作', () => {
    const h = deskHarness()
    expect(h.desk.perform({ action: 42 as unknown as string })).toBe(false)
    const emergency = h.desk.perform({ action: 'emergency' })
    expect(emergency).toMatchObject({ generation: expect.any(Number) })
    expect(h.broadcast.cancelActive).toHaveBeenCalledWith('手机紧急停止已取消操作')
    expect(h.hideMock).toHaveBeenLastCalledWith(true)
    expect(h.desk.preview().last).toBe('紧急停止')
    expect(h.desk.state().scene).toBe('emergency')
    h.broadcast.cancelActive.mockClear()
    h.hideMock.mockClear()
    const preview = h.desk.preview()
    h.desk.grant(preview.revision, preview.current.scope)
    let generation = h.desk.state().generation
    for (const action of ['show', 'restore', 'mixer', 'custom:go', 'obs:connect', 'next']) {
      expect(h.desk.perform({ action, generation })).toBe(false)
    }
    expect(h.published).toEqual([])
    expect(h.mix).not.toHaveBeenCalled()
    expect(h.hideMock).not.toHaveBeenCalled()
    expect(h.desk.perform({ action: 'matchup', generation: generation - 1 })).toBe(false)
    h.setConfirmed(false)
    expect(h.desk.perform({ action: 'matchup', generation })).toBe(false)
    h.setConfirmed(true)
    h.setFailed(true)
    expect(h.desk.state()).toMatchObject({ locked: true, reason: '请在电脑核对当前操作' })
    expect(h.desk.perform({ action: 'matchup', generation })).toBe(false)
    h.setFailed(false)
    h.setBusy(true)
    expect(h.desk.state()).toMatchObject({ locked: true, reason: '请在电脑核对当前操作' })
    expect(h.desk.perform({ action: 'matchup', generation })).toBe(false)
    h.setBusy(false)
    const result = h.desk.perform({ action: 'matchup', generation })
    expect(result).toEqual({ generation: generation + 1 })
    generation = h.desk.state().generation
    expect(h.published).toHaveLength(1)
    expect(h.published[0]).toMatchObject({ action: 'matchup' })
    expect(h.desk.state()).toMatchObject({ locked: false, scene: 'matchup', confirmed: true })
    expect(h.desk.preview().last).toBe('本场对阵')
  })

  it('缺失播放素材在核对阶段拦截动作并跳过提示音，原因进入提示列表', () => {
    const missing = new Set<string>()
    const h = deskHarness({
      exists: (url) => !missing.has(url),
      mediaSetup: (studio) => {
        const media = matchProfile(studio).media
        media.playlists.pause = [track('pause-missing', '/assets/pause-missing.mp3')]
        media.playlists.bp = [track('bp-missing', '/assets/bp-missing.mp3')]
      },
    })
    missing.add('/assets/pause-missing.mp3')
    missing.add('/assets/bp-missing.mp3')
    const preview = h.desk.preview()
    expect(preview.current.actions).toEqual(['matchup', 'break'])
    expect(preview.current.cues).toEqual([])
    expect(preview.current.notes).toEqual(
      expect.arrayContaining([
        '地图 BP · 配置的播放素材缺失，暂不放行',
        '暂停曲 · 文件缺失，暂不放行',
      ]),
    )
    h.desk.grant(preview.revision, preview.current.scope)
    const generation = h.desk.state().generation
    expect(h.desk.state().cues).toEqual([])
    expect(h.desk.perform({ action: 'bp', generation })).toBe(false)
    expect(h.desk.perform({ action: 'pause', generation })).toBe(false)
    expect(h.published).toEqual([])
    expect(h.mix).not.toHaveBeenCalled()
  })

  it('提示音与音量边界严格校验，播放确认、停止与混音异常回滚生成新代号', () => {
    const h = deskHarness({
      mediaSetup: (studio) => {
        const media = matchProfile(studio).media
        media.playlists.pause = [track('pause-1')]
        media.playlists.victory = [track('victory-1')]
        media.channels.pause.volume = 20
        media.channels.victory.volume = 80
      },
    })
    const preview = h.desk.preview()
    expect(preview.current.cues).toEqual(['pause', 'victory'])
    h.desk.grant(preview.revision, preview.current.scope)
    let generation = h.desk.state().generation
    expect(h.desk.state().levels).toEqual([20, 80])
    expect(h.desk.state().volume).toBe(20)
    for (const value of [-1, 101, 1.5, Number.NaN, '50' as unknown as number, undefined as unknown as number]) {
      expect(h.desk.perform({ action: 'volume', value, generation })).toBe(false)
    }
    expect(h.mix).not.toHaveBeenCalled()
    expect(h.desk.perform({ action: 'volume', value: 40, generation })).toEqual({
      generation: generation + 1,
    })
    generation = h.desk.state().generation
    expect(h.mix).toHaveBeenLastCalledWith('volume', matchProfile(h.state.studio).media, 40)
    expect(h.desk.preview().last).toBe('提示音量 40%')
    expect(h.desk.state()).toMatchObject({ volume: 40, levels: undefined })
    expect(h.desk.perform({ action: 'pause', generation })).toEqual({ generation: generation + 1 })
    generation = h.desk.state().generation
    expect(h.mix).toHaveBeenLastCalledWith('pause', matchProfile(h.state.studio).media, 40)
    expect(h.desk.preview().last).toBe('播放暂停曲')
    expect(h.desk.state()).toMatchObject({ playing: undefined, confirmed: false, mediaPending: true })
    h.mediaStatus.channels.pause = { state: 'playing', volume: 40, muted: false, id: 'pause-1' }
    expect(h.desk.state()).toMatchObject({ playing: 'pause', confirmed: true, mediaPending: false })
    expect(h.desk.perform({ action: 'stop:pause', generation })).toEqual({ generation: generation + 1 })
    generation = h.desk.state().generation
    expect(h.mix).toHaveBeenLastCalledWith('stop:pause')
    expect(h.desk.preview().last).toBe('停止暂停曲')
    expect(h.desk.state().confirmed).toBe(false)
    delete h.mediaStatus.channels.pause
    expect(h.desk.state().confirmed).toBe(true)
    expect(h.desk.perform({ action: 'stop:bp', generation })).toBe(false)
    h.mix.mockImplementationOnce(() => {
      throw Error('mixer unavailable')
    })
    expect(h.desk.perform({ action: 'victory', generation })).toBe(false)
    expect(h.desk.preview().last).toBe('操作失败，请检查资料、素材及写入权限')
    expect(h.desk.state().generation).toBe(generation + 1)
    expect(h.desk.perform({ action: 'victory', generation })).toBe(false)
  })

  it('放行下一场必须核对范围，确认只对单次核对有效，断开与取消清理确认状态', () => {
    const h = deskHarness()
    const preview = h.desk.preview()
    h.desk.grant(preview.revision, preview.current.scope)
    const before = h.desk.preview()
    expect(before.allowed).toBe(false)
    expect(before.next).toMatchObject({ actions: expect.arrayContaining(['matchup']) })
    expect(() => h.desk.next(true, before.revision, 'bad-scope')).toThrow(
      '场次或素材已变化，请重新核对可播版本',
    )
    expect(() => h.desk.next(true, before.revision + 1, before.next!.scope)).toThrow(
      '场次或素材已变化，请重新核对可播版本',
    )
    h.desk.next(true, before.revision, before.next!.scope)
    let generation = h.desk.state().generation
    expect(h.desk.preview().allowed).toBe(true)
    expect(h.desk.perform({ action: 'inspect', generation })).toEqual({ review: true })
    expect(h.desk.perform({ action: 'matchup', generation })).toBe(false)
    expect(h.desk.perform({ action: 'next', generation })).toBe(false)
    expect(h.desk.perform({ action: 'next', generation, confirm: 'wrong' })).toBe(false)
    const confirmId = h.desk.state().confirm
    expect(confirmId).toEqual(expect.any(String))
    expect(h.desk.perform({ action: 'cancel', generation })).toEqual({ review: true })
    expect(h.desk.state().confirm).toBeUndefined()
    expect(h.desk.perform({ action: 'next', generation, confirm: confirmId })).toBe(false)
    expect(h.desk.perform({ action: 'inspect', generation })).toEqual({ review: true })
    const pendingConfirm = h.desk.state().confirm
    h.desk.disconnect()
    expect(h.desk.state().confirm).toBeUndefined()
    expect(h.desk.perform({ action: 'next', generation, confirm: pendingConfirm })).toBe(false)
    expect(h.published).toEqual([])
    expect(h.desk.perform({ action: 'inspect', generation })).toEqual({ review: true })
    const finalConfirm = h.desk.state().confirm
    expect(h.desk.perform({ action: 'next', generation, confirm: finalConfirm })).toEqual({
      generation: generation + 1,
    })
    generation = h.desk.state().generation
    expect(h.published).toHaveLength(1)
    expect(h.published[0].studio.book.events[0].currentId).toBe('match-02')
    expect(h.desk.state().fixture).toEqual({
      a: 'Alpha 1',
      b: 'Bravo 1',
      time: '14:00',
      date: '',
      bo: 'BO3',
    })
    expect(h.mix).toHaveBeenCalledWith('stop')
    expect(h.desk.state().confirm).toBeUndefined()
    expect(h.desk.preview().last).toBe('播出下一场')

    const withdraw = deskHarness()
    const wp = withdraw.desk.preview()
    withdraw.desk.grant(wp.revision, wp.current.scope)
    const wpNext = withdraw.desk.preview()
    withdraw.desk.next(true, wpNext.revision, wpNext.next!.scope)
    expect(withdraw.desk.preview().allowed).toBe(true)
    withdraw.desk.next(false, 0, '')
    expect(withdraw.desk.preview().allowed).toBe(false)
    expect(withdraw.desk.preview().next).toBeDefined()
    const fresh = deskHarness()
    expect(() => fresh.desk.next(true, 1, 'scope')).toThrow('版本已变化，请重新配对')
  })

  it('配对核对确认 30 秒后过期，过期确认无法重放', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'))
    const h = deskHarness()
    const preview = h.desk.preview()
    h.desk.grant(preview.revision, preview.current.scope)
    const afterGrant = h.desk.preview()
    h.desk.next(true, afterGrant.revision, afterGrant.next!.scope)
    const generation = h.desk.state().generation
    expect(h.desk.perform({ action: 'inspect', generation })).toEqual({ review: true })
    const confirmId = h.desk.state().confirm
    expect(confirmId).toEqual(expect.any(String))
    vi.advanceTimersByTime(30001)
    expect(h.desk.state().confirm).toBeUndefined()
    expect(h.desk.perform({ action: 'next', generation, confirm: confirmId })).toBe(false)
    expect(h.published).toEqual([])
  })

  it('桌面事件优先：冲突锁定、混音器重置音量与急停/比赛状态切换', () => {
    const h = deskHarness({
      mediaSetup: (studio) => {
        const media = matchProfile(studio).media
        media.channels.pause.volume = 20
        media.channels.victory.volume = 80
      },
    })
    const preview = h.desk.preview()
    h.desk.grant(preview.revision, preview.current.scope)
    const generation = h.desk.state().generation
    expect(h.desk.state().levels).toEqual([20, 80])
    expect(h.desk.perform({ action: 'volume', value: 33, generation })).toEqual({
      generation: generation + 1,
    })
    expect(h.desk.state()).toMatchObject({ volume: 33, levels: undefined })
    h.desk.desktop('mixer')
    expect(h.desk.state()).toMatchObject({ volume: 20, levels: [20, 80] })
    h.state.live = {
      ...h.state.live,
      visible: true,
      eventId: h.state.live.eventId,
      match: { ...h.state.live.match, id: 'match-02' },
    }
    const conflict = h.desk.state()
    expect(conflict).toMatchObject({
      scene: 'desktop',
      locked: true,
      reason: '另一场正在输出，请用电脑接管',
    })
    expect(h.desk.perform({ action: 'matchup', generation: conflict.generation })).toBe(false)
    h.state.live = { ...h.state.live, visible: false }
    h.desk.desktop('resume')
    expect(h.desk.state()).toMatchObject({ scene: 'game', locked: false, reason: '' })
    h.desk.desktop('emergency')
    expect(h.desk.state()).toMatchObject({ scene: 'emergency' })
    h.desk.desktop('game')
    expect(h.desk.state()).toMatchObject({ scene: 'game' })
  })

  it('中场计时调整遵循时钟状态与 604800 秒边界，无效操作不触发时钟指令', () => {
    const h = deskHarness()
    const preview = h.desk.preview()
    h.desk.grant(preview.revision, preview.current.scope)
    let generation = h.desk.state().generation
    expect(h.desk.perform({ action: 'break', generation })).toEqual({ generation: generation + 1 })
    generation = h.desk.state().generation
    expect(h.desk.state().scene).toBe('break')
    h.clock.mockClear()
    const run = (action: string) => {
      expect(h.desk.perform({ action, generation })).toEqual({ generation: generation + 1 })
      generation = h.desk.state().generation
    }
    h.state.holdingCountdown = {
      status: 'idle',
      configuredSeconds: 600,
      remainingSeconds: 600,
      endsAt: 0,
      revision: 0,
    }
    run('toggle')
    expect(h.clock).toHaveBeenLastCalledWith({ action: 'start', seconds: 600 })
    h.state.holdingCountdown = {
      status: 'running',
      configuredSeconds: 120,
      remainingSeconds: 120,
      endsAt: Date.now() + 120000,
      revision: 1,
    }
    run('toggle')
    expect(h.clock).toHaveBeenLastCalledWith({ action: 'pause', seconds: expect.any(Number) })
    h.state.holdingCountdown = {
      status: 'paused',
      configuredSeconds: 120,
      remainingSeconds: 90,
      endsAt: 0,
      revision: 2,
    }
    run('toggle')
    expect(h.clock).toHaveBeenLastCalledWith({ action: 'resume', seconds: 90 })
    h.state.holdingCountdown = {
      status: 'idle',
      configuredSeconds: 0,
      remainingSeconds: 0,
      endsAt: 0,
      revision: 3,
    }
    expect(h.desk.perform({ action: 'toggle', generation })).toBe(false)
    expect(h.desk.perform({ action: 'minus', generation })).toBe(false)
    h.state.holdingCountdown = {
      status: 'complete',
      configuredSeconds: 0,
      remainingSeconds: 0,
      endsAt: 0,
      revision: 4,
    }
    run('plus')
    expect(h.clock).toHaveBeenLastCalledWith({ action: 'prepare', seconds: 60 })
    h.state.holdingCountdown = {
      status: 'idle',
      configuredSeconds: 600,
      remainingSeconds: 600,
      endsAt: 0,
      revision: 5,
    }
    run('plus')
    expect(h.clock).toHaveBeenLastCalledWith({ action: 'prepare', seconds: 660 })
    run('minus')
    expect(h.clock).toHaveBeenLastCalledWith({ action: 'prepare', seconds: 540 })
    h.state.holdingCountdown = {
      status: 'idle',
      configuredSeconds: 604740,
      remainingSeconds: 604740,
      endsAt: 0,
      revision: 6,
    }
    run('plus')
    expect(h.clock).toHaveBeenLastCalledWith({ action: 'prepare', seconds: 604800 })
    h.state.holdingCountdown = {
      status: 'running',
      configuredSeconds: 600,
      remainingSeconds: 600,
      endsAt: Date.now() + 600000,
      revision: 7,
    }
    run('plus')
    expect(h.clock).toHaveBeenLastCalledWith({ action: 'adjust', seconds: 60 })
    run('minus')
    expect(h.clock).toHaveBeenLastCalledWith({ action: 'adjust', seconds: -60 })
    h.state.holdingCountdown = {
      status: 'running',
      configuredSeconds: 604800,
      remainingSeconds: 604800,
      endsAt: Date.now() + 610000000,
      revision: 8,
    }
    expect(h.desk.perform({ action: 'plus', generation })).toBe(false)
    h.state.holdingCountdown = {
      status: 'running',
      configuredSeconds: 0,
      remainingSeconds: 0,
      endsAt: Date.now() - 1000,
      revision: 9,
    }
    expect(h.desk.perform({ action: 'minus', generation })).toBe(false)
    expect(h.clock).toHaveBeenCalledTimes(9)
  })
})
