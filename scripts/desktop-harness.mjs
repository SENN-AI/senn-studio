import { _electron as electron, chromium } from 'playwright'
import { createServer } from 'node:net'
import { once } from 'node:events'
import { setTimeout as sleep } from 'node:timers/promises'
import { mkdir, mkdtemp, realpath, writeFile, appendFile } from 'node:fs/promises'
import path from 'node:path'
import assert from 'node:assert/strict'
import { cleanupOnFailure, withCleanup } from './desktop-lifecycle.mjs'
import { checkReceipt, observeOutput, readyForReceipt } from './output-receipt.mjs'
import { createReadyState } from '../tests/fixtures.ts'

// macOS lacks physical key codes for F21–F24. Keep the Windows test bindings intact.
export function testShortcut(number) {
  return 'Ctrl+Alt+Shift+F' + (process.platform === 'darwin' ? number - 8 : number)
}

async function freePort() {
  const probe = createServer().listen(0, '127.0.0.1')
  await once(probe, 'listening')
  const port = probe.address().port
  probe.close()
  await once(probe, 'close')
  return port
}
function tone(hz) {
  const size = 48000 * 2 * 4
  const out = Buffer.alloc(size + 44)
  out.write('RIFF')
  out.writeUInt32LE(size + 36, 4)
  out.write('WAVEfmt ', 8)
  out.writeUInt32LE(16, 16)
  out.writeUInt16LE(1, 20)
  out.writeUInt16LE(1, 22)
  out.writeUInt32LE(48000, 24)
  out.writeUInt32LE(96000, 28)
  out.writeUInt16LE(2, 32)
  out.writeUInt16LE(16, 34)
  out.write('data', 36)
  out.writeUInt32LE(size, 40)
  for (let i = 0; i < size / 2; ++i)
    out.writeInt16LE(Math.round(4500 * Math.sin((2 * Math.PI * hz * i) / 48000)), 44 + 2 * i)
  return out
}
export async function fixture(folder = process.env.CSPL_E2E_ROOT || 'work/v1') {
  await mkdir(folder, { recursive: true })
  // copyLibrary resolves aliases such as /var -> /private/var before returning its destination.
  return mkdtemp(path.join(await realpath(folder), 'acceptance-'))
}
export async function seed(root) {
  const state = createReadyState()
  await mkdir(path.join(root, 'data/assets'), { recursive: true })
  for (const [id, hz] of [
    ['pause', 440],
    ['victory', 880],
  ]) {
    const sound = tone(hz)
    await writeFile(path.join(root, 'data/assets', id + '.wav'), sound)
    state.audioCues[id] = [
      { id, url: '/assets/' + id + '.wav', name: id, mimeType: 'audio/wav', sizeBytes: sound.length },
    ]
  }
  for (const item of [state.draft.match, ...state.draft.todayMatches]) item.date = '2026-12-12'
  state.draft.bp.audio.tracks = structuredClone(state.audioCues.pause)
  state.live.bp.audio.tracks = structuredClone(state.audioCues.victory)
  state.live.visible = true
  await writeFile(path.join(root, 'data/state.json'), JSON.stringify(state))
}
export async function until(check, label, ms = 9000) {
  const start = performance.now()
  while (performance.now() - start < ms) {
    const result = await check()
    if (result) return result
    await sleep(45)
  }
  throw Error('超时 ' + label)
}

export function publishWindowState(handle) {
  return handle.evaluate(win => ({
    visible: win.isVisible(), focused: win.isFocused(), minimized: win.isMinimized(),
    throttling: win.webContents.getBackgroundThrottling(), bounds: win.getBounds(),
  }))
}

// Quiet acceptance windows can report document.visibilityState === 'visible' even
// while hidden. The preceding layout checks can also leave a monitor-sized window
// larger than the actual display. Fit the timed interaction to the work area.
export async function withPublishWindow({ app, w }, verify, verifyLayout) {
  const handle = await app.browserWindow(w)
  const inspect = () => publishWindowState(handle)
  let previous
  await withCleanup(async () => {
    previous = await inspect()
    const viewport = verifyLayout && !previous.visible && await w.evaluate(() => [innerWidth, innerHeight])
    const area = await app.evaluate(({ screen }, bounds) => screen.getDisplayMatching(bounds).workArea, previous.bounds)
    await handle.evaluate((win, area) => {
      if (win.isMinimized()) win.restore()
      if (!win.isVisible()) {
        const [width, height] = win.getSize()
        win.setSize(Math.min(width, area.width), Math.min(height, area.height))
        win.center()
        win.show()
        win.focus()
      }
      win.webContents.setBackgroundThrottling(true)
    }, area)
    await until(async () => {
      const state = await inspect()
      return state.visible && !state.minimized && (previous.visible || state.focused)
    }, '上屏验收主台显示')
    await verify(inspect, previous)
    // A previously shown and then hidden window can stall capturePage on Windows.
    // Restore the original layout now, but keep the compositor active through the last capture.
    if (verifyLayout) {
      if (viewport) {
        await handle.evaluate((win, bounds) => win.setBounds(bounds), previous.bounds)
        await w.waitForFunction(([width, height]) => innerWidth === width && innerHeight === height, viewport)
      }
      const state = await inspect()
      assert(state.visible && !state.minimized && state.throttling, '上屏后截图需要保持主台可见和正常节流')
      await verifyLayout()
    }
  }, async () => {
    try {
      if (!previous) return
      await handle.evaluate((win, state) => {
        win.webContents.setBackgroundThrottling(state.throttling)
        if (!state.visible) {
          win.hide()
          win.setBounds(state.bounds)
        }
        if (state.minimized) win.minimize()
      }, previous)
    } finally {
      await handle.dispose()
    }
  })
}
export function startDesktop(root, port, exe) {
  return electron.launch({
    ...(exe ? { executablePath: path.resolve(exe), args: [] } : { args: ['.'] }),
    env: { ...process.env, CSPL_INSTALL_ROOT: root, CSPL_ACCEPTANCE: '1', PORT: String(port) },
    timeout: 20000,
  })
}
export async function launch(root, port, exe) {
  const origin = 'http://127.0.0.1:' + port
  const started = performance.now()
  const app = await startDesktop(root, port, exe)
  const errors = []
  let closed = false
  app.once('close', () => { closed = true })
  app.context().on('weberror', (event) => {
    const url = event.page()?.url() ?? ''
    const owner = url.includes('editor=1') ? '编辑窗' : url.includes('mini=1') ? '迷你台' : '主台'
    errors.push(new Error(owner + '页面异常', { cause: event.error() }))
  })
  app.process().stderr.on('data', (x) => {
    if (!x.toString().includes('DevTools listening')) console.error(x.toString().slice(0, 500))
  })
  let w
  const log = async (type, data) => {
    const row = { at: new Date().toISOString(), type, data }
    const line = JSON.stringify(row)
    console.log(line)
    await appendFile(path.join(root, 'evidence.jsonl'), line + '\n')
    return row
  }
  const raw = (route, data, method = data ? 'POST' : 'GET', page = w) =>
    page.evaluate(
      async ({ route, data, method }) => {
        const res = await fetch('/api/' + route, {
          method,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(data),
        })
        return { status: res.status, data: await res.json().catch(() => null) }
      },
      { route, data, method },
    )
  const call = async (...args) => {
    const result = await raw(...args)
    if (result.status >= 400)
      throw Error(args[0] + ' ' + result.status + ' ' + JSON.stringify(result.data).slice(0, 500))
    return result.data
  }
  const monitor = () => call('monitor')
  const action = async (action, payload = {}) => {
    const r = await raw('action', { action, payload })
    if (r.status === 409 && r.data.approved)
      return call('action', { action, payload: { ...payload, approved: r.data.approved } })
    if (r.status !== 200) throw Error(action + ' ' + JSON.stringify(r.data))
    return r.data
  }
  const readOutput = async (label, minute) => {
    let sample
    const info = await until(async () => {
      const m = await monitor()
      sample = { ...observeOutput(label, m), minutes: minute }
      if (readyForReceipt(sample)) return m
    }, (minute ? '第 ' + minute + ' 次稳定性采样' : '') + '输出回执 ' + label).catch(async error => {
      if (sample) await log('output', sample)
      throw error
    })
    const row = await log('output', sample)
    checkReceipt(row, minute)
    return { info, row }
  }
  const ack = async label => (await readOutput(label)).info
  let browser
  const openOutput = async () => {
    browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] })
    const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } })
    page.on('pageerror', (error) => errors.push(new Error('输出页异常', { cause: error })))
    await page.goto(origin + '/render/live')
    await ack('connected')
    return page
  }
  const metrics = () =>
    app.evaluate(({ app, BrowserWindow }) => {
      const entries = app.getAppMetrics()
      const windows = new Map()
      for (const { webContents } of BrowserWindow.getAllWindows()) {
        const url = new URL(webContents.getURL() || 'about:blank')
        if (url.pathname !== '/studio') continue
        const query = url.searchParams
        const role = query.has('mini') ? 'mini' : query.has('editor') ? 'editor' : query.has('capture') ? 'capture' : 'main'
        windows.set(webContents.getOSProcessId(), role)
      }
      return {
        cpu: +entries.reduce((a, v) => a + v.cpu.percentCPUUsage, 0).toFixed(2),
        residentMB: Math.round(entries.reduce((a, v) => a + v.memory.workingSetSize, 0) / 1024),
        privateMB: entries.every((v) => Number.isFinite(v.memory.privateBytes))
          ? Math.round(entries.reduce((a, v) => a + v.memory.privateBytes, 0) / 1024)
          : null,
        processes: entries.length,
        memory: entries.map(({ pid, type, name, serviceName, memory }) => ({
          role: windows.get(pid) ?? name ?? serviceName ?? type,
          type,
          workingSetKB: memory.workingSetSize,
        })),
      }
    })
  async function close() {
    try {
      await withCleanup(
        () => browser?.close(),
        async () => {
          if (closed) return
          const done = app.waitForEvent('close', { timeout: 25000 })
          await Promise.all([done, app.evaluate(({ app }) => app.quit())])
        },
      )
    } catch (failure) {
      const child = app.process()
      if (child.exitCode === null && child.signalCode === null) {
        // Playwright force-cleans children at host exit. Keep the host alive until the protected app exits.
        child.ref()
        console.error('验收已失败，等待隔离实例正常退出', { root, port, pid: child.pid })
        child.once('exit', (code, signal) => console.error('隔离实例已退出', { port, code, signal }))
      }
      if (errors.length) throw new AggregateError([...errors, failure], '页面和退出均失败', { cause: errors[0] })
      throw failure
    }
    if (errors.length) throw new AggregateError(errors, '页面异常', { cause: errors[0] })
  }
  await cleanupOnFailure(async () => {
    w = await app.firstWindow({ timeout: 15000 })
    w.setDefaultTimeout(8000)
    await w.locator('.live-grid, .first-show').waitFor()
    await log('startup', { ms: Math.round(performance.now() - started), package: !!exe, port })
    const profile = await app.evaluate(({ app }) => [app.getPath('userData'), app.getPath('sessionData')])
    assert.deepEqual(profile, [root + '.profile', root + '.profile'])
    if (process.platform === 'darwin') {
      const roles = await app.evaluate(({ Menu }) =>
        Menu.getApplicationMenu().items.flatMap((item) => item.submenu?.items.map((child) => child.role) ?? []),
      )
      for (const role of ['quit', 'copy', 'paste', 'undo']) assert(roles.includes(role), '缺少系统菜单操作 ' + role)
    }
    assert.equal((await monitor()).live.visible, false)
    const active = (await w.evaluate(() => window.director.command('info'))).root
    assert(active === root || active.startsWith(root + '.profile' + path.sep), '工作库必须位于隔离环境')
  }, close)
  return {
    app,
    get w() { return w },
    useWindow: (page) => {
      w = page
    },
    raw,
    call,
    origin,
    log,
    action,
    monitor,
    metrics,
    run: (test) => withCleanup(test, close),
    close,
    openOutput,
    readOutput,
    ack,
    errors,
  }
}
export { freePort }
