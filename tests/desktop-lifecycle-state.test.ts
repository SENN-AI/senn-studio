import { EventEmitter, once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { exitPending, initialLifecycle, sleepBlocked, transition } from '../desktop/lifecycle-state'

describe('生命周期纯状态迁移', () => {
  const ready = transition(initialLifecycle, 'service-ready')
  const checking = transition(ready, 'request-exit')
  const waiting = transition(checking, 'stop-sent')

  it('检查和等待回执均阻止重复退出，只有检查阶段阻止窗口休眠', () => {
    for (const state of [checking, waiting]) {
      expect(exitPending(state)).toBe(true)
      expect(transition(state, 'request-exit')).toEqual(state)
    }
    expect(sleepBlocked(checking)).toBe(true)
    expect(sleepBlocked(waiting)).toBe(false)
    expect(transition(waiting, 'checks-finished')).toEqual(waiting)
    expect(transition(ready, 'stop-sent')).toEqual(ready)
  })

  it('停服发送失败时仍等待错误提示完成，收到拒绝则直接解除退出锁', () => {
    const failed = transition(waiting, 'send-failed')
    expect(failed).toEqual(checking)
    expect(transition(failed, 'checks-finished')).toEqual(ready)
    expect(transition(waiting, 'stop-rejected')).toEqual(ready)
  })

  it('检查中掉线保留检查，停服中异常掉线清理重开意图，正常回执保留重开意图', () => {
    expect(transition(checking, 'service-lost')).toMatchObject({ phase: 'checking', service: 'disconnected' })
    const reopen = transition(waiting, 'activate')
    expect(transition(reopen, 'service-lost')).toMatchObject({ phase: 'running', intent: 'none' })
    const quit = transition(transition(reopen, 'service-stopped'), 'quit')
    expect(quit).toMatchObject({ phase: 'quitting', intent: 'reopen', service: 'disconnected' })
    expect(transition(quit, 'request-exit')).toEqual(quit)
  })

  it('并行文件任务跨退出检查和断线分别结算，不改写先前快照', () => {
    const both = transition(transition(ready, 'task-started'), 'task-started')
    const one = transition(transition(both, 'request-exit'), 'task-finished')
    const done = transition(transition(one, 'service-lost'), 'task-finished')
    expect([ready.busyTasks, both.busyTasks, one.busyTasks, done.busyTasks]).toEqual([0, 2, 1, 0])
  })
})

// 主进程集成测试。仅替换 Electron 原生边界，使用真实设置、IPC 请求队列和回环 HTTP。
async function desktop() {
  const root = await mkdtemp(path.join(tmpdir(), 'senn-lifecycle-'))
  const calls: string[] = []
  const activity = { active: false }
  const http = createServer((req, res) => {
    calls.push(req.url!)
    res.writeHead(activity.active ? 409 : 200).end('{}')
  }).listen(0, '127.0.0.1')
  await once(http, 'listening')
  const address = http.address()
  if (!address || typeof address === 'string') throw Error('缺少隔离端口')
  vi.stubEnv('PORT', String(address.port))
  vi.stubEnv('CSPL_INSTALL_ROOT', path.join(root, 'Library'))
  vi.stubEnv('CSPL_ACCEPTANCE', '0')
  vi.stubEnv('LOCALAPPDATA', root)
  vi.stubGlobal('__dirname', root)

  const app = Object.assign(new EventEmitter(), {
    commandLine: { removeSwitch() {} }, setPath() {}, setAppUserModelId() {},
    getPath: () => root, getAppPath: () => root, getVersion: () => 'test',
    isPackaged: false, requestSingleInstanceLock: () => true, whenReady: async () => {},
    quit: () => calls.push('quit'), relaunch: () => calls.push('relaunch'),
  })
  type Sender = { sender: object; senderFrame: object }
  let invoke: (event: Sender, key: string, value?: unknown) => Promise<unknown>
  const ipcMain = Object.assign(new EventEmitter(), {
    handle(channel: string, handler: typeof invoke) {
      if (channel === 'director') invoke = handler
    },
  })
  const windows: Desk[] = []
  const replies = new Map<string, boolean>()
  let failExport: () => void
  class Desk extends EventEmitter {
    visible = false
    destroyed = false
    hold = new Set<string>()
    pending = new Map<string, (ok: boolean, session?: string) => void>()
    webContents = Object.assign(new EventEmitter(), {
      setWindowOpenHandler() {}, setAudioMuted() {}, stopPainting() {}, mainFrame: {},
      send: (channel: string, id: string, action: string | { title: string }) => {
        if (channel !== 'request') return
        const key = typeof action === 'string' ? action : action.title
        calls.push(key)
        if (!id) return
        const reply = (ok: boolean, session?: string) => {
          this.pending.delete(key)
          ipcMain.emit('completed', this.event(), id, ok, session)
        }
        if (this.hold.delete(key)) this.pending.set(key, reply)
        else reply(replies.get(key) ?? key !== 'prepare-exit')
      },
    })
    event() { return { sender: this.webContents, senderFrame: this.webContents.mainFrame } }
    command(key: string, value?: unknown) { return invoke(this.event(), key, value) }
    fromSubframe(key: string) { return invoke({ ...this.event(), senderFrame: {} }, key) }
    reload() {
      this.webContents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false })
      ipcMain.emit('listening', this.event())
    }
    async loadURL(url: string) {
      if (new URL(url).searchParams.has('capture')) {
        return new Promise<void>((_resolve, reject) => {
          failExport = () => reject(Error('PNG 加载失败'))
        })
      }
      windows.push(this)
      ipcMain.emit('listening', this.event())
      this.emit('ready-to-show')
    }
    isMinimized() { return false }
    isVisible() { return this.visible }
    isDestroyed() { return this.destroyed }
    show() { this.visible = true }
    focus() { calls.push('focus') }
    hide() { this.visible = false }
    close() { this.emit('close', { preventDefault() {} }) }
    destroy() {
      this.destroyed = true
      this.webContents.emit('destroyed')
      this.emit('closed')
    }
  }
  const children: Service[] = []
  class Service extends EventEmitter {
    constructor(readonly env: NodeJS.ProcessEnv) {
      super()
      children.push(this)
    }
    ready() { this.emit('message', { type: 'ready', libraryId: 'library' }) }
    postMessage(message: { type?: string; idleOnly?: boolean }) {
      if (message.type === 'stop-service') calls.push(message.idleOnly ? 'stop-idle' : 'stop')
    }
  }
  let finishBackup: () => void
  const writeText = vi.fn<(text: string) => Promise<void>>().mockResolvedValue(undefined)
  vi.resetModules()
  vi.doMock('electron', () => ({
    app, BrowserWindow: Desk, ipcMain,
    clipboard: { writeText },
    Tray: class extends EventEmitter {
      setToolTip() {} setContextMenu() {} destroy() {} isDestroyed() { return false }
      displayBalloon() { calls.push('balloon') }
    },
    Menu: { setApplicationMenu() {}, buildFromTemplate: (items: unknown) => items },
    session: { defaultSession: { setPermissionRequestHandler() {}, webRequest: { onBeforeSendHeaders() {} } } },
    globalShortcut: { register: () => true, unregisterAll() {} },
    utilityProcess: { fork: (_file: string, _args: string[], options: { env: NodeJS.ProcessEnv }) => new Service(options.env) },
    dialog: { showOpenDialog: () => new Promise(resolve => { finishBackup = () => resolve({ filePaths: [] }) }) },
  }))
  cleanup = async () => {
    for (const win of windows) if (!win.destroyed) win.destroy()
    http.closeAllConnections()
    await new Promise<void>(resolve => http.close(() => resolve()))
    await rm(root, { recursive: true, force: true, maxRetries: 3 })
  }
  await import('../desktop/main')
  await vi.waitFor(() => expect(children).toHaveLength(1))
  const child = children[0]
  async function start() {
    child.ready()
    await vi.waitFor(() => expect(windows).toHaveLength(1))
    return windows[0]
  }
  const quit = () => app.emit('before-quit', { preventDefault: () => calls.push('prevented') })
  const activate = () => app.emit('activate')
  const wait = (event: string) => vi.waitFor(() => expect(calls).toContain(event), { interval: 5 })
  return { start, activate, quit, wait, child, children, windows, calls, replies, activity, writeText,
    finishBackup: () => finishBackup(), failExport: () => failExport() }
}

let cleanup: (() => Promise<void>) | undefined
afterEach(async () => {
  vi.useRealTimers()
  await cleanup?.()
  cleanup = undefined
  vi.doUnmock('electron')
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

describe('桌面主进程生命周期集成', () => {
  it('主台仅复制本实例来源地址，剪贴板写入失败传回窗口', async () => {
    const d = await desktop()
    const main = await d.start()
    const url = 'http://127.0.0.1:' + d.child.env.PORT + '/render/live'
    await main.command('copy-output', url)
    expect(d.writeText.mock.calls).toEqual([[url]])
    d.writeText.mockRejectedValueOnce(Error('写入失败'))
    await expect(main.command('copy-output', url)).rejects.toThrow('写入失败')
  })

  it('错误地址、子框架和服务断开时不改写剪贴板', async () => {
    const d = await desktop()
    const main = await d.start()
    const url = 'http://127.0.0.1:' + d.child.env.PORT + '/render/live'
    await expect(main.command('copy-output', url + '?extra')).rejects.toThrow('来源地址无效')
    await expect(main.fromSubframe('copy-output')).rejects.toThrow('操作来源无效')
    d.child.emit('exit', 1)
    await expect(main.command('copy-output', url)).rejects.toThrow('重新连接')
    expect(d.writeText).not.toHaveBeenCalled()
  })

  it('冷启动前激活不重复派生，收到就绪后只开一次主台', async () => {
    const d = await desktop()
    d.activate()
    expect(d.windows).toHaveLength(0)
    expect(d.child.env.CSPL_SERVICE_EPOCH).toBe('0')
    const main = await d.start()
    d.child.ready()
    d.activate()
    expect(d.children).toHaveLength(1)
    expect(d.windows).toEqual([main])
    expect(d.calls).toEqual(['focus'])
  })

  it('启动中退出排队，就绪后确认，重复退出仅发一次停服', async () => {
    const d = await desktop()
    d.quit()
    d.quit()
    expect(d.calls).toEqual(['prevented', 'prevented'])
    const main = await d.start()
    await d.wait('stop')
    d.quit()
    await expect(main.command('copy-output')).rejects.toThrow('正在退出')
    await expect(main.command('info')).resolves.toMatchObject({ version: 'test' })
    expect(d.calls.filter(x => x === 'prepare-exit' || x === 'stop')).toEqual(['prepare-exit', 'stop'])
    d.child.emit('exit', 0)
    expect(d.calls.at(-1)).toBe('quit')
  })

  it('取消确认后恢复编辑，再次退出可放弃未导入 BP', async () => {
    const d = await desktop()
    const main = await d.start()
    d.replies.set('退出导播台？', false)
    await main.command('quit')
    await d.wait('resume-editing')
    expect(d.calls).not.toContain('flush')
    d.replies.set('prepare-exit', true)
    await main.command('quit')
    await d.wait('stop')
    expect(d.calls).toContain('flush-exit')
  })

  it('待办文件任务阻止退出，任务结束后可以重试', async () => {
    const d = await desktop()
    const main = await d.start()
    const pending = main.command('backup')
    d.quit()
    await d.wait('暂未退出')
    expect(d.calls).not.toContain('flush')
    d.finishBackup()
    await pending
    d.quit()
    await d.wait('stop')
  })

  it('拒绝子框架退出，窗口拒绝保存后恢复编辑并允许重试', async () => {
    const d = await desktop()
    const main = await d.start()
    await expect(main.fromSubframe('quit')).rejects.toThrow('操作来源无效')
    expect(d.calls).toEqual([])
    d.replies.set('flush', false)
    d.quit()
    await d.wait('暂未退出')
    expect(d.calls).toContain('resume-editing')
    expect(d.calls).not.toContain('stop')
    d.replies.set('flush', true)
    d.quit()
    await d.wait('stop')
  })

  it('冷启动排队的退出即使取消，重连就绪时仍会再次确认', async () => {
    const d = await desktop()
    d.replies.set('退出导播台？', false)
    d.quit()
    const main = await d.start()
    await d.wait('resume-editing')
    d.child.emit('exit', 1)
    await main.command('reconnect')
    d.calls.length = 0
    d.children[1].ready()
    await d.wait('退出导播台？')
    expect(d.calls).not.toContain('stop')
  })

  it('服务断开后仍可通过窗口确认退出，无需等待停服回执', async () => {
    const d = await desktop()
    await d.start()
    d.child.emit('exit', 1)
    d.quit()
    await d.wait('quit')
    expect(d.calls.slice(-2)).toEqual(['flush', 'quit'])
    expect(d.calls).not.toContain('stop')
  })

  it('旧辅助窗口指令不能创建其他工作台，主台收起后仍可空闲停服', async () => {
    const d = await desktop()
    const main = await d.start()
    for (const key of ['mini', 'editor', 'pin']) await main.command(key).catch(() => {})
    expect(d.windows).toHaveLength(1)
    main.close()
    await d.wait('stop-idle')
    expect(d.calls.filter(x => x === 'flush-idle')).toHaveLength(1)
    expect(d.calls).not.toContain('prepare-exit')
  })

  it('活动输出留后台，重开后取消进行中的空闲退出', async () => {
    const d = await desktop()
    const main = await d.start()
    d.activity.active = true
    main.close()
    await d.wait('resume-editing')
    expect(main.visible).toBe(false)
    expect(d.calls).not.toContain('flush-idle')
    d.activate()
    d.activity.active = false
    d.calls.length = 0
    main.close()
    d.activate()
    await d.wait('resume-editing')
    expect(main.visible).toBe(true)
    expect(d.calls).not.toContain('flush-idle')
    expect(d.calls).not.toContain('stop-idle')
  })

  it('退出检查跨过休眠时间后只释放仍收起的窗口', async () => {
    const d = await desktop()
    const main = await d.start()
    d.activity.active = true
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    main.close()
    // 在真实回环 HTTP 响应返回前，让主台的休眠计时器到期。
    vi.advanceTimersByTime(1400)
    expect(d.calls).not.toContain('sleep')
    await d.wait('resume-editing')
    d.activate()
    await vi.advanceTimersByTimeAsync(1400)
    expect(main.destroyed).toBe(false)
    expect(main.visible).toBe(true)
    expect(d.calls).not.toContain('sleep')
  })

  it('窗口已拒绝休眠时取消退出不重试，收到任务完成通知后再检查', async () => {
    const d = await desktop()
    const main = await d.start()
    d.replies.set('sleep', false)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    await main.command('background')
    await vi.advanceTimersByTimeAsync(1400)
    expect(d.calls).toContain('sleep')
    d.replies.set('退出导播台？', false)
    d.quit()
    await d.wait('resume-editing')
    d.replies.set('sleep', true)
    await vi.advanceTimersByTimeAsync(1400)
    expect(main.destroyed).toBe(false)
    expect(d.calls.filter(key => key === 'sleep')).toHaveLength(1)
    expect(main.visible).toBe(true)
    await main.command('background')
    await main.command('activity-finished')
    await vi.advanceTimersByTimeAsync(1400)
    expect(main.destroyed).toBe(true)
  })

  it.each([
    { cancel: false, failureAt: 500 },
    { cancel: false, failureAt: 1900 },
    { cancel: true, failureAt: 1900 },
    { cancel: true, failureAt: 3200 },
  ])('隐藏主台导出失败保留原窗，取消退出=$cancel，失败时间=$failureAt ms', async ({ cancel, failureAt }) => {
    const d = await desktop()
    const main = await d.start()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const exporting = main.command('export', 'draft-matchup')
    d.replies.set('sleep', false)
    await main.command('background')
    if (cancel) {
      main.hold.add('退出导播台？')
      d.quit()
      await vi.advanceTimersByTimeAsync(1500)
      main.pending.get('退出导播台？')!(false)
    }
    await vi.advanceTimersByTimeAsync(failureAt - (cancel ? 1500 : 0))
    expect(main.destroyed).toBe(false)
    d.failExport()
    await expect(exporting).rejects.toThrow('PNG 加载失败')
    d.replies.set('sleep', true)
    await vi.advanceTimersByTimeAsync(3000)
    expect(main.destroyed).toBe(false)
    d.activate()
    expect(main.visible).toBe(true)
    await main.command('background')
    await vi.advanceTimersByTimeAsync(1400)
    expect(main.destroyed).toBe(true)
  })

  it('休眠回执晚于导出启动时不关窗，失败后其他任务的通知不能清除错误保护', async () => {
    const d = await desktop()
    const main = await d.start()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    main.hold.add('sleep')
    await main.command('background')
    await vi.advanceTimersByTimeAsync(1400)
    const exporting = main.command('export')
    main.pending.get('sleep')!(true, '旧会话')
    await vi.advanceTimersByTimeAsync(0)
    expect(main.destroyed).toBe(false)
    d.failExport()
    await expect(exporting).rejects.toThrow('PNG 加载失败')
    await main.command('activity-finished')
    await main.command('activity-finished')
    await vi.advanceTimersByTimeAsync(3000)
    expect(main.destroyed).toBe(false)
    d.activate()
    expect(main.visible).toBe(true)
    await expect(main.command('resume')).resolves.toBeUndefined()
  })

  it.each(['检查中同意', '取消后同意', '检查中否决'])('休眠先发出，退出检查期间的旧回执不能覆盖新编辑，%s', async order => {
    const d = await desktop()
    const main = await d.start()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    main.hold.add('sleep')
    await main.command('background')
    await vi.advanceTimersByTimeAsync(1400)
    main.hold.add('退出导播台？')
    d.quit()
    await vi.advanceTimersByTimeAsync(0)
    const reply = main.pending.get('sleep')!
    if (order !== '取消后同意') reply(order === '检查中同意', '旧会话')
    await vi.advanceTimersByTimeAsync(0)
    expect(main.destroyed).toBe(false)
    main.pending.get('退出导播台？')!(false)
    await vi.advanceTimersByTimeAsync(0)
    d.replies.set('sleep', false)
    if (order === '取消后同意') reply(true, '旧会话')
    await vi.advanceTimersByTimeAsync(1400)
    expect(main.destroyed).toBe(false)
    expect(main.visible).toBe(true)
    expect(d.calls.filter(key => key === 'sleep')).toHaveLength(1)
    await expect(main.command('resume')).resolves.toBeUndefined()
  })

  it.each(['重开', '重新加载', '替换休眠计时器'])('%s后忽略旧休眠回执，重复通知只触发一次有效检查', async mode => {
    const d = await desktop()
    const main = await d.start()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    main.hold.add('sleep')
    await main.command('background')
    await vi.advanceTimersByTimeAsync(1400)
    if (mode === '重开') d.activate()
    if (mode === '重新加载') {
      main.reload()
      await main.command('controls-loaded')
    }
    await main.command('activity-finished')
    await main.command('activity-finished')
    main.pending.get('sleep')!(true, '过期会话')
    await vi.advanceTimersByTimeAsync(1399)
    expect(main.destroyed).toBe(false)
    await expect(main.command('resume')).resolves.toBeUndefined()
    await vi.advanceTimersByTimeAsync(1)
    expect(main.destroyed).toBe(mode !== '重开')
    expect(d.calls.filter(key => key === 'sleep')).toHaveLength(mode === '重开' ? 1 : 2)
  })

  it('托盘驻留和启用快捷键后的关闭都不探测空闲', async () => {
    const d = await desktop()
    const main = await d.start()
    await main.command('background')
    expect(main.visible).toBe(false)
    d.activate()
    const base = await main.command('info') as Record<string, unknown>
    await main.command('settings', { base, edit: { ...base, enabled: true } })
    main.close()
    expect(d.calls).toContain('resume-editing')
    expect(d.calls).not.toContain('/api/service/activity')
    expect(d.calls).not.toContain('stop-idle')
  })

  it('停服期间再次激活，停服成功时先重启再退出', async () => {
    const d = await desktop()
    await d.start()
    d.quit()
    d.quit()
    await d.wait('stop')
    d.activate()
    expect(d.calls.filter(x => x === 'prepare-exit')).toHaveLength(1)
    d.child.emit('exit', 0)
    expect(d.calls.slice(-2)).toEqual(['relaunch', 'quit'])
  })

  it('停服被拒后恢复重开请求，重复拒绝无效', async () => {
    const d = await desktop()
    const main = await d.start()
    main.close()
    await d.wait('stop-idle')
    d.activate()
    expect(main.visible).toBe(false)
    d.child.emit('message', { type: 'stop-rejected', code: 'ACTIVE' })
    expect(main.visible).toBe(true)
    d.child.emit('message', { type: 'stop-rejected', code: 'WRITE' })
    expect(d.calls).not.toContain('暂未退出')
    d.quit()
    await d.wait('stop')
    d.child.emit('message', { type: 'stop-rejected', code: 'WRITE' })
    await d.wait('暂未退出')
    expect(d.calls).not.toContain('quit')
  })

  it('停服异常退出后要求重连，沿用资料库标识并忽略旧进程事件', async () => {
    const d = await desktop()
    const main = await d.start()
    d.quit()
    await d.wait('stop')
    d.activate()
    d.child.emit('exit', 1)
    await expect(main.command('copy-output')).rejects.toThrow('重新连接')
    await main.command('reconnect')
    await main.command('reconnect')
    expect(d.children).toHaveLength(2)
    const next = d.children[1]
    expect(next.env.CSPL_SERVICE_EPOCH).not.toBe('0')
    expect(next.env.CSPL_LIBRARY_ID).toBe('library')
    d.child.ready()
    d.child.emit('exit', 0)
    await expect(main.command('copy-output')).rejects.toThrow('重新连接')
    d.calls.length = 0
    next.ready()
    await d.wait('focus')
    await main.command('main')
    expect(d.windows).toHaveLength(1)
    expect(d.calls).not.toContain('quit')
  })

  it('服务断开且无窗口时激活重连，退出则直接结束', async () => {
    const d = await desktop()
    const main = await d.start()
    main.destroy()
    d.child.emit('exit', 1)
    d.activate()
    expect(d.children).toHaveLength(2)
    d.children[1].emit('exit', 1)
    d.quit()
    expect(d.calls.slice(-2)).toEqual(['prevented', 'quit'])
  })
})
