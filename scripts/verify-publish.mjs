// Opt-in comparison only. Never feed the hidden control or this summary to release checks.
// CSPL_TEST_EXECUTABLE points at the same packaged executable as test:e2e.
import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { fixture, freePort, launch, seed, until, withPublishWindow, publishWindowState } from './desktop-harness.mjs'
import { runAcceptance, withCleanup } from './desktop-lifecycle.mjs'
import { checkMatchupAction, checkMatchupFeedback, measureMatchup, PERF_THRESHOLDS } from './verify-desktop.mjs'
import { sha256 } from './verify-installer.mjs'

const modes = ['hidden', 'foreground', 'unfocused']
const rounds = 10

function distribution(values) {
  const sorted = [...values].sort((a, b) => a - b)
  assert(sorted.every(n => Number.isFinite(n) && n >= 0), '上屏诊断样本无效')
  const half = sorted.length / 2
  const median = (sorted[Math.ceil(half) - 1] + sorted[Math.floor(half)]) / 2
  return { min: sorted[0], p50: median, p95: sorted[Math.ceil(sorted.length * .95) - 1], max: sorted.at(-1) }
}

export function summarizePublish(samples) {
  assert.equal(samples.length, rounds * modes.length)
  return modes.map(mode => {
    const group = samples.filter(row => row.mode === mode)
    assert.deepEqual(group.map(row => row.round), Array.from({ length: rounds }, (_, i) => i + 1))
    const metric = key => distribution(group.map(row => row[key]))
    const feedbackMs = metric('feedbackMs')
    const receiptMs = metric('receiptMs')
    return {
      mode, count: group.length, feedbackMs, receiptMs, warningsMs: metric('warningsMs'),
      mountedMs: metric('mountedMs'), frameIntervalMs: metric('frameIntervalMs'),
      status: mode === 'hidden' ? 'diagnostic-only' :
        feedbackMs.max <= PERF_THRESHOLDS.feedbackMs.warn && receiptMs.max <= PERF_THRESHOLDS.receiptMs.warn
          ? 'within-target' : 'over-target',
    }
  })
}

async function inWindow(a, mode, run) {
  if (mode === 'hidden') {
    const win = await a.app.browserWindow(a.w)
    return withCleanup(() => run(() => publishWindowState(win)), () => win.dispose())
  }
  await withPublishWindow(a, async inspect => {
    if (mode === 'foreground') return run(inspect)
    // A small native focus target covers neither the publish button nor the centered decision.
    const other = await a.app.evaluateHandle(({ BrowserWindow, screen }) => {
      const { x, y } = screen.getPrimaryDisplay().workArea
      const win = new BrowserWindow({ x, y, width: 80, height: 60, frame: false, show: false })
      win.webContents.setAudioMuted(true)
      win.show()
      win.focus()
      return win
    })
    await withCleanup(async () => {
      await until(async () => !(await inspect()).focused && await other.evaluate(win => win.isFocused()), '主台失焦')
      await run(inspect)
    }, async () => {
      await other.evaluate(win => win.destroy())
      await other.dispose()
    })
  })
}

async function openProgram(a, team) {
  const page = await a.openOutput()
  return () => page.getByText(team, { exact: true }).first().waitFor({ timeout: 5000 })
}

export async function comparePublish(connect = openProgram, probe) {
  const exe = process.env.CSPL_TEST_EXECUTABLE && path.resolve(process.env.CSPL_TEST_EXECUTABLE)
  const asar = exe && path.join(path.dirname(exe), 'resources/app.asar')
  const asarSha256 = asar && sha256(asar)
  const root = await fixture()
  const samples = []
  for (let round = 1; round <= rounds; round++) {
    for (const mode of modes) {
      const folder = await fixture(root)
      await seed(folder)
      probe?.start(round, mode, folder)
      const a = await launch(folder, await freePort(), exe)
      const verify = async () => {
        const event = (await a.call('studio')).studio.book.events[0]
        const match = event.matches.find(item => item.id === event.currentId)
        await a.w.getByRole('button', { name: '预览对阵', exact: true }).click()
        const checkOutput = await connect(a, match.teamA.name)
        await inWindow(a, mode, async inspect => {
          const checkWindow = async () => {
            const state = await inspect()
            assert(
              state.visible === (mode !== 'hidden') && !state.minimized &&
              state.focused === (mode === 'foreground') && state.throttling === (mode !== 'hidden'),
              '上屏对照窗口状态错误 ' + mode,
            )
            return state
          }
          await checkWindow()
          if (probe) await probe.arm()
          const { before, after, sample } = await measureMatchup(a, checkWindow, checkOutput)
          if (probe) {
            await probe.measured(before, after, sample)
            await checkWindow()
          }
          if (mode === 'hidden') checkMatchupAction(before, after, match.id, sample)
          else {
            checkMatchupFeedback(before, after, match.id, sample)
            assert(sample.ms <= PERF_THRESHOLDS.feedbackMs.fail && after.receipt.delay <= PERF_THRESHOLDS.receiptMs.fail,
              '上屏或回执超出硬上限')
          }
          assert.equal(after.connected, 1)
          const library = (await a.w.evaluate(() => window.director.command('info'))).root
          const disk = JSON.parse(await readFile(path.join(library, 'data/state.json'), 'utf8'))
          assert.deepEqual(disk.live, after.live)
          const { frames, nextFrameMs, bounds } = sample
          const frameIntervalMs = (nextFrameMs - frames[0]) / frames.length
          const row = {
            round, mode, visible: sample.visible, focused: sample.focused, minimized: sample.minimized,
            visibility: sample.visibility,
            throttling: sample.throttling, width: bounds.width, height: bounds.height,
            requestedMs: sample.requestedMs, warningsMs: sample.warningsMs, mountedMs: sample.mountedMs,
            frames, frameIntervalMs, feedbackMs: sample.feedbackMs, nextFrameMs,
            confirmedMs: sample.confirmedMs, dispatchedMs: sample.dispatchedMs, ms: sample.ms,
            signal: after.signal, revision: after.live.revision, receiptSignal: after.receipt.signal,
            receiptRevision: after.receipt.revision, receiptMs: after.receipt.delay,
          }
          samples.push(row)
          await a.log('publish-diagnostic', row)
        })
      }
      await a.run(() => probe ? probe.run(a, verify) : verify())
    }
  }
  probe?.finish()
  if (asar) assert.equal(sha256(asar), asarSha256, '验收期间应用已变更')
  const summary = summarizePublish(samples)
  const report = { platform: process.platform, arch: process.arch, asarSha256, summary, samples }
  await writeFile(path.join(root, 'publish-comparison.json'), JSON.stringify(report, null, 2))
  console.log(JSON.stringify({ summary, folder: path.basename(root) }))
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url)
  await runAcceptance(() => comparePublish())
