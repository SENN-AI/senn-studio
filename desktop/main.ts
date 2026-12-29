import { app, BrowserWindow, globalShortcut, ipcMain, Menu, session, Tray, utilityProcess } from 'electron'
import fs from 'node:fs'
import { randomBytes } from 'node:crypto'
import path from 'node:path'
import { logEvent, separate } from './storage'
import { preferences, protectedLibraries } from './settings'
import { exportPng } from './capture'
import { acceptsShortcuts, controlsLoaded, interruptShortcuts, request, watchRequests } from './requests'
import { showFailure } from './failure'
import { remoteIdentity } from './remote-identity'
import { inspectIsolation, resolveIsolation } from './isolation'
import {
  exitPending, initialLifecycle, isQuitting, shouldQuitIdle, sleepBlocked, transition, type LifecycleEvent,
} from './lifecycle-state'
import type { Question } from '../src/shared/desktop'

export { resolveIsolation }

const mac = process.platform === 'darwin'
const localData = process.platform === 'win32' && process.env.LOCALAPPDATA
const normalProfile = path.join(localData || app.getPath('appData'), 'CSPL-Director')
const startup = inspectIsolation(process.env, app.isPackaged)
const acceptance = process.env.CSPL_ACCEPTANCE === '1'
const port = startup.port
const isolated = startup.isolated
// Electron keys its Windows singleton by userData. Neither a shortcut nor an executable copy owns it.
const profile = isolated ? isolated + '.profile' : normalProfile
app.commandLine.removeSwitch('user-data-dir')
app.setPath('userData', profile)
app.setPath('sessionData', profile)
if (process.platform === 'win32') app.setAppUserModelId('org.cspl.director')
const origin = 'http://127.0.0.1:' + port
const token = randomBytes(32).toString('hex')
const icon = path.join(__dirname, mac ? 'icon.png' : 'icon.ico')
const quiet = !!isolated && acceptance
let main: BrowserWindow | undefined
let editor: BrowserWindow | undefined
let mini: BrowserWindow | undefined
let tray: Tray
let lifecycle = initialLifecycle
let libraryId = ''
let service: Electron.UtilityProcess | undefined
let prefs: ReturnType<typeof preferences>
const sleeping = new Map<'main' | 'editor', string>()
// A hidden window keeps its marker until it reopens or closes, even if a task prevented sleep.
// An undefined timer marks only a sleep check interrupted by the exit checks.
const sleepTimers = new Map<BrowserWindow, ReturnType<typeof setTimeout> | undefined>()
let exitCheckRevision = 0
// The renderer clears its busy flag on either outcome. A hidden export error must
// survive other sleep retries until the operator opens that window again.
const windowExports = new WeakMap<BrowserWindow, { pending: number; failed: boolean }>()

function dispatch(event: LifecycleEvent) {
  lifecycle = transition(lifecycle, event)
}
function log(key: string, params: Record<string, string | number | boolean> = {}) {
  logEvent(prefs.logDir, key, params)
}
function activateMain() {
  dispatch('activate')
  if (lifecycle.phase === 'stop-sent' || isQuitting(lifecycle)) return
  if (lifecycle.service === 'ready' || main) openWindow(false)
  else if (lifecycle.service !== 'cold') launch()
}
function backgroundNotice() {
  if (quiet || process.platform !== 'win32' || tray.isDestroyed()) return
  tray.displayBalloon({
    title: 'SENN Studio 已留在后台',
    content: '双击托盘图标返回。收工时从托盘选择「退出导播台」。',
    noSound: true,
  })
}
function scheduleSleep(win: BrowserWindow) {
  clearTimeout(sleepTimers.get(win))
  const timer = setTimeout(async () => {
    const eligible = () => {
      if (sleepTimers.get(win) !== timer || win.isDestroyed() || win.isVisible()) return false
      const jobs = windowExports.get(win)
      if (jobs?.pending || jobs?.failed) return false
      if (lifecycle.phase === 'checking') sleepTimers.set(win, undefined)
      return !sleepBlocked(lifecycle) && lifecycle.service === 'ready' && (win !== main || !prefs.needsShortcutWindow())
    }
    if (!eligible()) return
    const revision = exitCheckRevision
    let session: string | undefined
    const canSleep = await request(win, 'sleep', (data) => { session = data })
    if (!canSleep || !eligible()) return
    // A confirmation may have opened and closed while the renderer was saving.
    // Ask again before accepting a session from before that check.
    if (revision !== exitCheckRevision) return scheduleSleep(win)
    if (win !== mini && session) sleeping.set(win === editor ? 'editor' : 'main', session)
    win.destroy()
  }, 1400)
  sleepTimers.set(win, timer)
}
// Reopening clears the marker. Completion of an old task must not put a reopened window to sleep.
function recheckSleep(win?: BrowserWindow) {
  if (win && sleepTimers.has(win)) scheduleSleep(win)
}
async function exportFromWindow(win: BrowserWindow, value: unknown) {
  const jobs = windowExports.get(win) ?? { pending: 0, failed: false }
  windowExports.set(win, jobs)
  jobs.pending++
  try {
    const mode = typeof value === 'string' && /^draft-[a-z]+$/.test(value) ? value : 'live'
    return await exportPng(origin, prefs.root, mode)
  } catch (error) {
    if (sleepTimers.has(win)) jobs.failed = true
    throw error
  } finally {
    jobs.pending--
    if (!jobs.pending && !jobs.failed) recheckSleep(win)
  }
}
function hideWindow(win: BrowserWindow) {
  win.hide()
  scheduleSleep(win)
}
function openWindow(small: boolean, editing = false, background = false) {
  const old = small ? mini : editing ? editor : main
  if (old && !old.isDestroyed()) {
    clearTimeout(sleepTimers.get(old))
    sleepTimers.delete(old)
    const jobs = windowExports.get(old)
    if (jobs) jobs.failed = false
    if (old.isMinimized()) old.restore()
    if (!quiet) {
      old.show()
      old.focus()
    }
    return old
  }
  const role = editing ? 'editor' : 'main'
  const mainDesk = !small && !editing
  const appearance = prefs.currentAppearance()
  const win = new BrowserWindow({
    width: small ? 364 : 1320,
    height: small ? 370 : editing ? 820 : 788,
    useContentSize: mainDesk,
    minWidth: small ? 305 : editing ? 690 : 894,
    minHeight: small ? 300 : editing ? 480 : 442,
    title: small ? 'SENN Studio · 迷你台' : 'SENN Studio',
    show: false,
    enableLargerThanScreen: mac && quiet,
    alwaysOnTop: small,
    icon,
    backgroundColor: appearance === 'light' ? '#eef1f6' : '#0b0d10',
    autoHideMenuBar: true,
    webPreferences: {
      additionalArguments: [
        '--senn-appearance=' + appearance,
        ...(!small && sleeping.has(role) ? ['--senn-resume'] : []),
      ],
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: !quiet,
      preload: path.join(__dirname, 'preload.cjs'),
    },
  })
  if (small) mini = win
  else if (editing) editor = win
  else main = win
  if (background) scheduleSleep(win)
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (event) => event.preventDefault())
  win.webContents.setAudioMuted(true)
  watchRequests(win)
  win.on('close', (event) => {
    if (isQuitting(lifecycle)) return
    event.preventDefault()
    if (exitPending(lifecycle)) return
    hideWindow(win)
    if (win === main) dispatch('main-closed')
    // An editor or mini desk can still be opening or minimized. Only its own close releases it.
    const auxiliaryOpen = [editor, mini].some((w) => w && !w.isDestroyed() && !sleepTimers.has(w))
    if (shouldQuitIdle(lifecycle, auxiliaryOpen, !!main?.isVisible()))
      void quit(win, 'idle')
  })
  win.on('closed', () => {
    clearTimeout(sleepTimers.get(win))
    sleepTimers.delete(win)
    if (win === mini) mini = undefined
    if (win === editor) editor = undefined
    if (win === main) main = undefined
  })
  win.once('ready-to-show', () => {
    if (!quiet && !background && !sleepTimers.has(win)) win.show()
  })
  win.webContents.on('render-process-gone', (_event, details) => {
    log('renderer.gone', { reason: details.reason, mini: small })
    if (!isQuitting(lifecycle) && !win.isDestroyed())
      setTimeout(() => {
        if (isQuitting(lifecycle) || win.isDestroyed()) return
        const reopen = win.isVisible() || (!small && !editing)
        win.destroy()
        if (small) mini = undefined
        else if (editing) editor = undefined
        else main = undefined
        if (reopen || quiet) openWindow(small, editing)
      }, 300)
  })
  const url = origin + '/studio' + (small ? '?mini=1' : editing ? '?editor=1' : '')
  void win.loadURL(url).catch(() => {
    if (!win.isDestroyed() && !isQuitting(lifecycle)) {
      log('renderer.load-failed')
      win.destroy()
      if (!editing && !small && !editor && !mini)
        failStudio('无法打开导播台', '请检查安装文件和本机服务后重新启动。')
    }
  })
  return win
}

async function post(route: string, body: unknown, onConflict?: (code: string) => void) {
  if (lifecycle.service !== 'ready') throw Error('本机服务未连接，请重试连接后再操作。')
  const response = await fetch(origin + '/api/' + route, {
    method: 'POST',
    headers: { 'x-cspl-token': token, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(4000),
  })
  if (response.status === 409 && onConflict) return onConflict((await response.json()).code)
  if (response.status === 507) throw Error('退出前写入失败，请检查磁盘空间和资料目录权限')
  if (!response.ok) throw Error('本机服务未能完成该操作，请查看当前状态后重试')
}
function trigger(action: string) {
  if (isQuitting(lifecycle) || (exitPending(lifecycle) && action !== 'emergency')) return
  if (lifecycle.service !== 'ready') return activateMain()
  if (action === 'emergency') {
    void post('action', { action }).catch(() => openWindow(false))
    for (const win of [main, editor, mini]) interruptShortcuts(win)
    return
  }
  const uncertain = () => request(openWindow(false), 'shortcut-uncertain')
  // Never queue a broadcast command for a snapshot that hasn't been loaded yet.
  if (!acceptsShortcuts(main)) {
    if (['hide', 'stop', 'mute'].includes(action)) {
      void post('action', { action, payload: { immediateOnly: true } }, (code) => {
        if (code === 'ACTION_BUSY') void request(openWindow(false), 'shortcut-busy')
        else if (code === 'REMAPPED') void request(openWindow(false), 'shortcut-remapped')
        else void uncertain()
      }).catch(uncertain)
    } else void request(openWindow(false), 'shortcut-unavailable')
    return
  }
  void request(main, action).then((ok) => {
    if (!ok) void uncertain()
  })
}
async function quit(owner?: BrowserWindow, mode: 'confirm' | 'idle' | 'silent' = 'confirm') {
  if (lifecycle.phase !== 'running') return
  dispatch('request-exit')
  if (lifecycle.service === 'cold') return
  exitCheckRevision++
  const idle = mode === 'idle'
  const participants = [main, editor, mini].filter((w): w is BrowserWindow => !!w && !w.isDestroyed())
  let blocked: BrowserWindow | undefined
  const resume = () => {
    for (const win of participants) {
      if (!win.isDestroyed()) win.webContents.send('request', '', 'resume-editing')
    }
  }
  try {
    // A tray-only session after a child crash has no editor or active output left to confirm.
    if (!service && !participants.length && !lifecycle.busyTasks && !idle) return finishExit()
    if (idle) {
      if (lifecycle.service === 'ready' && prefs.hasShortcuts()) return backgroundNotice()
      let active = false
      await post('service/activity', {}, () => { active = true })
      if (lifecycle.intent !== 'idle-close') return
      if (active) return backgroundNotice()
    }
    let discardBp = false
    if (mode === 'confirm') {
      const pending = await Promise.all(participants.map((win) => request(win, 'prepare-exit')))
      discardBp = pending.includes(true)
      const notice = '先保存草稿，再隐藏画面、停止声音和手机遥控，关闭本机服务。'
      const prompt = owner ?? (main || lifecycle.service === 'ready' ? openWindow(false) : openWindow(!editor, !!editor))
      if (!participants.includes(prompt)) participants.push(prompt)
      const accepted = await request(prompt, {
        title: discardBp ? '放弃未导入的 BP 并退出？' : '退出导播台？',
        message: discardBp
          ? ['场次编辑框中还有未导入的 BP，退出会清空这些输入。取消后可回到「赛程」继续核对。', notice]
          : notice,
        action: discardBp ? '放弃输入并退出' : '退出导播台',
        danger: true,
      })
      if (!accepted) return
    }
    if (lifecycle.busyTasks) throw Error('正在处理文件或保存设置，请完成后再退出。')
    const operation = idle ? 'flush-idle' : discardBp ? 'flush-exit' : 'flush'
    const flushed = await Promise.all(participants.map((win) => request(win, operation)))
    if (idle && lifecycle.intent !== 'idle-close') return
    blocked = participants.find((_win, i) => !flushed[i])
    if (blocked) throw Error('这个窗口还有未保存内容、未导入的 BP 或上传任务。输入已保留，请先处理。')
    if (lifecycle.busyTasks || [main, editor, mini].some((win) => win && !participants.includes(win)))
      throw Error('刚才打开了新窗口或启动了新任务，请先核对后再退出。')
    if (idle && prefs.hasShortcuts()) return backgroundNotice()
    if (!service && mode === 'confirm') {
      finishExit()
      return
    }
    if (!service || lifecycle.service !== 'ready') throw Error('本机服务未就绪，请重新连接后再试。')
    // The child either rejects this request or exits. A slow disk must not release the edit lock early.
    dispatch('stop-sent')
    service.postMessage({ type: 'stop-service', idleOnly: idle })
  } catch (error) {
    dispatch('send-failed')
    log('desktop.exit-blocked', { editor: !!blocked && blocked === editor, mode })
    resume()
    if (!isQuitting(lifecycle) && mode !== 'silent') {
      const target = blocked ?? main ?? editor ?? mini
      await request(openWindow(!!target && target === mini, !!target && target === editor), {
        title: '暂未退出',
        message: (error as Error).message,
      })
    }
  } finally {
    dispatch('checks-finished')
    if (lifecycle.phase === 'running') {
      resume()
      if (lifecycle.intent === 'reopen') activateMain()
    }
    if (!sleepBlocked(lifecycle)) {
      for (const [win, timer] of sleepTimers) if (timer === undefined) scheduleSleep(win)
    }
  }
}
function finishExit() {
  dispatch('quit')
  log('desktop.exit')
  if (lifecycle.intent === 'reopen' && !quiet) app.relaunch()
  app.quit()
}
let credentialQueue = Promise.resolve()
function serializeCredentials<T>(operation: () => Promise<T>): Promise<T> {
  const task = credentialQueue.then(operation)
  credentialQueue = task.then(
    () => undefined,
    () => undefined,
  )
  return task
}
async function syncCredentials(child: Electron.UtilityProcess | undefined) {
  const credentials = await prefs.secrets()
  if (child && service === child) child.postMessage(credentials)
}
function failStudio(title: string, message: string) {
  if (isQuitting(lifecycle)) return
  dispatch('quit')
  globalShortcut.unregisterAll()
  tray?.destroy()
  editor?.destroy()
  mini?.destroy()
  showFailure(main, title, message, icon, quiet)
}

function launch() {
  if (service || isQuitting(lifecycle)) return
  const child = utilityProcess.fork(path.join(app.getAppPath(), 'server', 'index.mjs'), [], {
    env: {
      ...process.env,
      CSPL_INSTALL_ROOT: prefs.root,
      PORT: String(port),
      CSPL_DESKTOP_TOKEN: token,
      CSPL_SERVICE_EPOCH: lifecycle.service !== 'cold' ? String(Date.now()) : '0',
      CSPL_LIBRARY_ID: libraryId,
      CSPL_TEST_LEGACY: '0',
    },
    stdio: 'pipe',
    serviceName: 'SENN Studio 本地播出',
  })
  service = child
  child.on('message', async (message) => {
    if (service !== child) return
    if (message?.type === 'stop-rejected' && lifecycle.phase === 'stop-sent') {
      dispatch('stop-rejected')
      for (const win of [main, editor, mini]) {
        if (win && !win.isDestroyed()) win.webContents.send('request', '', 'resume-editing')
      }
      const restore = lifecycle.intent === 'reopen'
      if (restore) activateMain()
      if (message.code === 'ACTIVE') {
        if (!restore) backgroundNotice()
        return
      }
      log('desktop.exit-write-failed')
      await request(openWindow(false), { title: '暂未退出', message: '退出前写入失败，请检查磁盘空间和资料目录权限。' })
      return
    }
    if (message?.type === 'remote-identity') {
      const result = await serializeCredentials(() =>
        remoteIdentity(profile, message.suffix, message.cert),
      ).catch(() => null)
      if (service === child) child.postMessage({ type: message.type, id: message.id, result })
      return
    }
    if (message?.type === 'ready' && lifecycle.service !== 'ready' && service === child && !isQuitting(lifecycle)) {
      try {
        if (lifecycle.service === 'cold') {
          prefs.activate()
          libraryId = message.libraryId
        }
        await serializeCredentials(() => syncCredentials(child))
      } catch {
        if (service === child) child.postMessage({ type: 'abort-start' })
        return
      }
      if (service !== child || isQuitting(lifecycle)) return
      dispatch('service-ready')
      log('service.ready')
      activateMain()
      prefs.bind(trigger)
      if (lifecycle.onReady === 'quit') void quit(main, quiet ? 'silent' : 'confirm')
    }
    if (message?.type === 'audit' && /^[\w.-]{1,40}$/.test(message.event)) {
      // Stop commands can also come from another window while the main window is waking up.
      if (message.event === 'emergency' && message.ok)
        for (const win of [main, editor, mini]) interruptShortcuts(win)
      log(message.event, { ok: !!message.ok, ms: Number(message.ms) || 0 })
    }
  })
  child.stdout?.on('data', (data) => {
    if (quiet) console.log(data.toString())
  })
  child.stderr?.on('data', (data) => {
    log('service.stderr')
    if (!app.isPackaged || quiet) console.error(data.toString())
  })
  child.on('exit', (code) => {
    if (service !== child) return
    service = undefined
    if (lifecycle.phase === 'stop-sent' && code === 0) {
      dispatch('service-stopped')
      finishExit()
      return
    }
    dispatch('service-lost')
    if (isQuitting(lifecycle)) return
    if (lifecycle.service === 'cold' && prefs.fallback()) {
      log('migration.reverted')
      launch()
      return
    }
    log('service.exit', { code })
    if (lifecycle.service !== 'cold') {
      globalShortcut.unregisterAll()
      for (const win of [main, editor, mini]) {
        interruptShortcuts(win)
        if (win && !win.isDestroyed()) win.webContents.send('request', '', 'resume-editing')
      }
      const win = main ?? editor ?? mini
      if (win) openWindow(win === mini, win === editor)
      else if (!quiet && process.platform === 'win32') tray.displayBalloon({
        title: 'SENN Studio 服务已断开',
        content: '请核对 OBS 输出。双击托盘图标重新连接，已保存的草稿会保留。',
        noSound: true,
      })
      return
    }
    failStudio('本地服务已停止', '请检查资料目录和端口 ' + port + '，确认 OBS 状态后重新启动。')
  })
}

async function boot() {
  if (mac) app.dock?.setIcon(icon)
  if (startup.error) throw Error(startup.error)
  const protectedRoots = isolated ? protectedLibraries(normalProfile) : []
  if (isolated) {
    for (const dir of protectedRoots) {
      separate(dir, isolated)
      separate(dir, profile)
    }
  }
  prefs = preferences(profile, isolated, protectedRoots)
  await prefs.prepare()
  fs.mkdirSync(prefs.root, { recursive: true })
  log('desktop.start')
  Menu.setApplicationMenu(mac ? Menu.buildFromTemplate([
    { role: 'appMenu' },
    { role: 'editMenu' },
    { role: 'windowMenu' },
  ]) : null)
  session.defaultSession.setPermissionRequestHandler((_web, _permission, answer) => answer(false))
  session.defaultSession.webRequest.onBeforeSendHeaders((details, done) => {
    if (new URL(details.url).origin === origin) {
      if (lifecycle.service !== 'ready') return done({ cancel: true })
      details.requestHeaders['x-cspl-token'] = token
    }
    done({ requestHeaders: details.requestHeaders })
  })
  tray = new Tray(mac ? path.join(__dirname, 'trayTemplate.png') : icon)
  tray.setToolTip('SENN Studio')
  if (!mac) {
    tray.on('double-click', activateMain)
    tray.on('balloon-click', activateMain)
  }
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: '打开 SENN Studio', click: activateMain },
      { label: '打开迷你台', click: () => { if (lifecycle.service === 'ready' && !exitPending(lifecycle)) openWindow(true) } },
      { type: 'separator' },
      { label: '紧急停止播出', click: () => trigger('emergency') },
      { label: '退出导播台', click: () => void quit() },
    ]),
  )
  ipcMain.handle('director', async (event, key: string, value: unknown) => {
    const owner = [main, mini, editor].find(
      (win) => win && !win.isDestroyed() && win.webContents === event.sender,
    )
    if (isQuitting(lifecycle) || !owner || event.senderFrame !== event.sender.mainFrame) throw Error('操作来源无效，已拒绝执行')
    const ask = (question: Question) => request(owner, question)
    const role = owner === editor ? 'editor' : 'main'
    if (key === 'resume' && owner !== mini) return sleeping.get(role)
    if (key === 'controls-loaded') {
      if (owner !== mini) sleeping.delete(role)
      controlsLoaded(owner.webContents)
      recheckSleep(owner)
      return
    }
    if (key === 'reconnect') {
      if (!service && lifecycle.phase !== 'checking' && lifecycle.service !== 'cold') launch()
      return
    }
    if (key === 'quit') {
      void quit(owner)
      return
    }
    if (key === 'background' && owner === main && !exitPending(lifecycle)) {
      dispatch('background')
      hideWindow(owner)
      backgroundNotice()
      return
    }
    if (key === 'activity-finished') {
      recheckSleep(owner)
      return
    }
    if (exitPending(lifecycle) && key !== 'info') throw Error('导播台正在退出')
    if (lifecycle.service !== 'ready' && ['mini', 'editor', 'export'].includes(key)) throw Error('本机服务尚未连接，请先重新连接后再操作')
    if (key === 'appearance') {
      const appearance = await prefs.command(key, value, ask)
      for (const win of [main, editor, mini]) {
        if (win && !win.isDestroyed()) win.webContents.send('appearance', appearance)
      }
      return appearance
    }
    if (key === 'editor') {
      openWindow(false, true)
      return
    }
    if (key === 'mini') {
      openWindow(true)
      return
    }
    if (key === 'main') {
      activateMain()
      return
    }
    if (key === 'pin') {
      mini?.setAlwaysOnTop(!!value)
      return
    }
    dispatch('task-started')
    try {
      if (key === 'export') return await exportFromWindow(owner, value)
      if (!['settings', 'password', 'rotateKey', 'showKey', 'info'].includes(key))
        return await prefs.command(key, value, ask)
      return await serializeCredentials(async () => {
        const result = await prefs.command(key, value, ask)
        if (key === 'showKey' || key === 'info') return result
        if (key === 'settings' && lifecycle.service === 'ready') {
          const neededWindow = prefs.needsShortcutWindow()
          prefs.bind(trigger)
          if (prefs.needsShortcutWindow() && !main) openWindow(false, false, true)
          if (neededWindow && !prefs.needsShortcutWindow()) recheckSleep(main)
        }
        await syncCredentials(service)
        for (const win of [main, editor, mini]) {
          if (win && win !== owner && !win.isDestroyed()) win.webContents.send('settings-changed')
        }
        return prefs.info()
      })
    } finally {
      dispatch('task-finished')
    }
  })
  launch()
}
if (!app.requestSingleInstanceLock()) app.quit()
else {
  app.on('window-all-closed', () => {})
  app.on('second-instance', activateMain)
  app.on('activate', activateMain)
  app.on('before-quit', (event) => {
    if (!isQuitting(lifecycle)) {
      event.preventDefault()
      void quit(undefined, quiet ? 'silent' : 'confirm')
    }
  })
  app.on('will-quit', () => {
    globalShortcut.unregisterAll()
    tray?.destroy()
  })
  void app
    .whenReady()
    .then(boot)
    .catch((error) => {
      console.error(error)
      const message =
        error instanceof SyntaxError
          ? '无法读取本机配置或资料库。请保留原文件，检查资料完整性后重启。'
          : String(error)
      failStudio('启动失败', message)
    })
}
