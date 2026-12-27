// One-off Windows CI only. Modes 1/2/3 = foreground/unfocused/hidden (control only).
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { until } from './desktop-harness.mjs'
import { withCleanup } from './desktop-lifecycle.mjs'
import { checkLaunch, sha256 } from './verify-installer.mjs'
import { comparePublish } from './verify-publish.mjs'

const modes = { foreground: 1, unfocused: 2, hidden: 3 }
const metrics = ['feedbackMs', 'warningsMs', 'mountedMs', 'dispatchedMs', 'receiptMs']
const emit = data => process.stdout.write(JSON.stringify(data, (_, value) => {
  assert((value && typeof value === 'object') || Number.isFinite(value))
  return value
}) + '\n')

export function counts(rows, mode) {
  const group = rows.filter(row => row.sample === mode)
  const result = {
    counts: mode, controlOnly: +(mode === modes.hidden), attempted: group.length,
    measured: group.filter(row => 'receiptMs' in row).length,
    failed: group.filter(row => row.failed).length,
  }
  for (const key of metrics) {
    const times = group.filter(row => key in row).map(row => row[key])
    assert(times.every(ms => Number.isFinite(ms) && ms >= 0))
    const over = limit => times.filter(ms => ms > limit)
    result[key] = {
      available: times.length, over100: over(100).length, over200: over(200).length,
      excess100Ms: over(100).map(ms => ms - 100), excess200Ms: over(200).map(ms => ms - 200),
    }
  }
  return result
}

async function diagnose() {
  assert(process.platform === 'win32' && process.arch === 'x64' && process.env.RUNNER_ENVIRONMENT === 'github-hosted')
  assert.equal(process.env.CSPL_TEST_EXECUTABLE, 'releases/windows/win-unpacked/CSPL-Director.exe')
  assert(path.isAbsolute(process.env.RUNNER_TEMP))
  process.env.CSPL_E2E_ROOT = process.env.RUNNER_TEMP
  const exe = path.resolve(process.env.CSPL_TEST_EXECUTABLE)
  const binary = sha256(exe)
  const { version } = JSON.parse(readFileSync('package.json', 'utf8'))
  const rows = []
  let round, mode, input, output, cadence, row
  // Stages 1 launch, 2 executable/preview, 3 output, 4 window, 5 action, 6 checks, 7 cleanup, 8 final integrity.
  let stage = 0

  async function connect({ app, origin, ack, monitor }, team) {
    stage = 3
    assert.equal((await monitor()).connected, 0)
    const url = origin + '/render/live'
    output = await app.evaluateHandle(({ BrowserWindow }, origin) => {
      const desk = BrowserWindow.getAllWindows().find(w => w.webContents.getURL() === origin + '/studio')
      const win = new BrowserWindow({
        show: false, focusable: false, frame: false, width: 1920, height: 1080, useContentSize: true,
        webPreferences: {
          partition: 'publish-output', sandbox: true, contextIsolation: true, nodeIntegration: false,
          backgroundThrottling: false, offscreen: true,
        },
      })
      win.webContents.setAudioMuted(true)
      const state = { desk, win, outputFocus: 0, deskChanges: 0 }
      win.on('focus', () => state.outputFocus++)
      return state
    }, origin)
    await output.evaluate(({ win }, url) => win.loadURL(url), url)
    const page = await until(() => app.windows().find(w => w.url() === url), 'output')
    await page.setViewportSize({ width: 1920, height: 1080 })
    assert.deepEqual(await page.evaluate(() => [innerWidth, innerHeight]), [1920, 1080])
    assert.equal((await ack('connected')).connected, 1)
    // Observe actual output frame gaps separately from the desk's first visible frame.
    cadence = await page.evaluateHandle(() => {
      const data = { outputFrames: 0, outputMaxGapMs: 0 }
      let previous = performance.now()
      const tick = () => {
        const now = performance.now()
        data.outputFrames++
        data.outputMaxGapMs = Math.max(data.outputMaxGapMs, now - previous)
        previous = now
        requestAnimationFrame(tick)
      }
      requestAnimationFrame(tick)
      return data
    })
    stage = 4
    return () => page.getByText(team, { exact: true }).first().waitFor({ timeout: 5000 })
  }

  const probe = {
    start(index, name, folder) {
      stage = 1
      round = index
      mode = modes[name]
      row = { sample: mode, round }
      rows.push(row)
      const hashes = ['state.json', 'assets/pause.wav', 'assets/victory.wav'].map(file => sha256(path.join(folder, 'data', file)))
      input ??= hashes
      assert.deepEqual(hashes, input)
    },
    async arm() {
      await output.evaluate(state => {
        for (const event of ['focus', 'blur', 'hide', 'show', 'minimize'])
          state.desk.on(event, () => state.deskChanges++)
      })
      stage = 5
    },
    async measured(before, after, s) {
      stage = 6
      Object.assign(row, {
        visible: +s.visible, focused: +s.focused, minimized: +s.minimized, width: s.bounds.width, height: s.bounds.height,
        documentVisible: +(s.visibility === 'visible'), throttling: +s.throttling,
        requestedMs: s.requestedMs, warningsMs: s.warningsMs, mountedMs: s.mountedMs, feedbackMs: s.feedbackMs,
        frameIntervalMs: (s.nextFrameMs - s.frames[0]) / s.frames.length,
        frames: s.frames, nextFrameMs: s.nextFrameMs, mountToFeedbackMs: s.feedbackMs - s.mountedMs,
        confirmedMs: s.confirmedMs, dispatchedMs: s.dispatchedMs, totalMs: s.ms,
        priorSignal: before.signal, priorRevision: before.live.revision, signal: after.signal, revision: after.live.revision,
        receiptSignal: after.receipt.signal, receiptRevision: after.receipt.revision, receiptMs: after.receipt.delay,
        outputFps: after.receipt.fps, connected: after.connected,
      })
      try {
        Object.assign(row, await cadence.jsonValue(), await output.evaluate(({ win, outputFocus, deskChanges }) => ({
          outputFocus, deskChanges, outputVisible: +win.isVisible(), outputThrottling: +win.webContents.getBackgroundThrottling(),
          offscreen: +win.webContents.isOffscreen(), painting: +win.webContents.isPainting(), frameRate: win.webContents.getFrameRate(),
        })))
      } finally {
        emit(row)
      }
      assert.equal(before.connected, 1)
      assert(!row.outputFocus && !row.outputVisible && !row.deskChanges && !row.outputThrottling)
      assert(row.offscreen && row.painting && row.frameRate > 0)
    },
    finish() { stage = 8; mode = round = 0 },
    async run(a, verify) {
      stage = 2
      const info = await a.app.evaluate(({ app }) => ({
        pid: process.pid, ppid: process.ppid, exe: process.execPath,
        arch: process.arch, packaged: app.isPackaged, version: app.getVersion(),
      }))
      checkLaunch(a.app.process(), info, exe, version)
      await withCleanup(async () => {
        try {
          await verify()
        } catch (error) {
          // Preserve a hard failure, then continue with the next fresh case. Never rerun a sample.
          process.exitCode = 1
          row.failed = 1
          const failure = { failure: mode, round, stage, timeout: +(error?.name === 'TimeoutError') }
          if (stage === 5) {
            // A later receipt or rendering timeout must not erase an already measured slow first frame.
            const partial = await a.w.evaluate(() => {
              const [feedback] = performance.getEntriesByName('publish-confirmation', 'measure')
              if (!feedback) return { missingFeedback: 1 }
              const actions = performance.getEntriesByName(location.origin + '/api/action', 'resource')
              const sample = { feedbackMs: feedback.duration }
              if (actions[0]?.responseStatus === 409) sample.warningsMs = actions[0].responseEnd - feedback.startTime
              if (actions[1]?.responseStatus === 200) sample.dispatchedMs = actions[1].startTime - feedback.startTime
              return sample
            }).catch(() => ({ traceUnavailable: 1 }))
            Object.assign(row, partial)
            Object.assign(failure, partial)
          }
          emit(failure)
          if (error instanceof AggregateError) throw error
        }
      }, async () => {
        stage = 7
        if (output) {
          await output.evaluate(({ win }) => win.destroy())
          cadence = undefined
          await output.dispose()
          output = undefined
          await until(async () => (await a.monitor()).connected === 0, 'disconnect')
        }
      })
    },
  }

  try {
    await comparePublish(connect, probe)
    assert.equal(sha256(exe), binary)
    assert.equal(rows.length, 30)
  } catch {
    process.exitCode = 1
    emit({ failure: mode ?? 0, round: round ?? 0, stage })
  } finally {
    for (const mode of Object.values(modes)) emit(counts(rows, mode))
    emit({ complete: +!process.exitCode, measured: rows.filter(row => 'receiptMs' in row).length })
  }
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url)
  await diagnose().catch(() => {
    process.exitCode = 1
    emit({ failure: 0, round: 0, stage: 0 })
  })
