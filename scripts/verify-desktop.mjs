import { createBpImportExample } from '../src/shared/bp-import.ts'
import { eventMaps } from '../src/season/model.ts'
import { seedHolding, verifyHoldingArt } from './verify-holding-art.mjs'
import { isolation } from './verify-isolation.mjs'
import { windows, shortcuts, tray, verifyActionSleep, verifyLargeHistory, verifyWindowFonts } from './verify-windows.mjs'
import { verifyExportSleep } from './verify-export-sleep.mjs'
import { interlocks, damagedSecret, cueDuringSave } from './verify-interlocks.mjs'
import { runAcceptance } from './desktop-lifecycle.mjs'
import { checkReceipt, observeOutput } from './output-receipt.mjs'
import { desktopSamples, readDesktopEvidence } from './desktop-evidence.mjs'
import { fixture, freePort, seed, launch, startDesktop, until, withPublishWindow } from './desktop-harness.mjs'
import { setTimeout as sleep } from 'node:timers/promises'
import { readFile, writeFile, appendFile, mkdir } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import path from 'node:path'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { execFileSync, spawn } from 'node:child_process'
import electron from 'electron'
import { sha256 } from './verify-installer.mjs'
import {
  PERF_THRESHOLDS, SOAK_DURATION_MS, SOAK_INTERVAL_MS,
  evaluatePerfMetrics, extractPerfSamples, formatPerfNumber, parseEvidenceRows,
} from './perf-baseline.mjs'

export { PERF_THRESHOLDS, evaluatePerfMetrics, extractPerfSamples }

let soak = false
let exe = ''
let root = ''
let obsPort = 0
let port = 0
const evidenceRoots = new Map()

function startScenario(name, folder) {
  if (evidenceRoots.has(name)) throw Error('重复登记桌面场景 ' + name)
  evidenceRoots.set(name, folder)
  return launch(folder, port, exe)
}

function perfEvidenceRow(report) {
  return {
    at: new Date(),
    type: 'perf-baseline',
    data: { status: report.status, metrics: report.metrics, summary: report.summary },
  }
}

async function reportPerfBaseline(build) {
  const kind = soak ? 'soak' : process.argv.includes('--integration') ? 'integration' : 'desktop'
  const reportRoot = soak ? root : await fixture()
  const file = path.join(reportRoot, 'evidence.jsonl')
  let samples
  if (soak) {
    samples = extractPerfSamples(parseEvidenceRows(await readFile(file, 'utf8'), file))
  } else {
    const records = await readDesktopEvidence(evidenceRoots)
    // The portable evidence file contains each source row once, separate from the working libraries.
    await writeFile(file, records.map(row => JSON.stringify(row) + '\n').join(''))
    samples = desktopSamples(records, kind)
  }
  let report
  try {
    report = evaluatePerfMetrics(samples, PERF_THRESHOLDS)
  } catch (error) {
    if (error && error.report) {
      console.error(error.report.summary)
      await appendFile(file, JSON.stringify(perfEvidenceRow(error.report)) + '\n')
    }
    throw error
  }
  if (report.warnings.length) {
    const detail = report.warnings
      .map(
        (metric) =>
          metric.label +
          ' 实测最大 ' +
          formatPerfNumber(metric.measured) +
          ' ' +
          metric.unit +
          ' > 目标 ' +
          formatPerfNumber(metric.target) +
          ' ' +
          metric.unit,
      )
      .join('；')
    console.warn('[WARN] 超过性能目标（软告警，不拦截 CI）：' + detail)
  }
  console.log(report.summary)
  const row = perfEvidenceRow(report)
  Object.assign(row.data, { kind, platform: process.platform, arch: process.arch, ...build, samples })
  await appendFile(file, JSON.stringify(row) + '\n')
  return reportRoot
}

const png = async (file, root) => {
  const data = await readFile(path.join(root, 'exports', file))
  assert.deepEqual([data.readUInt32BE(16), data.readUInt32BE(20)], [1920, 1080])
  assert(data.length > 15000)
}
export async function snapshotStep(name, stage, run, timeout = 15000) {
  const label = '截图 ' + name + ' ' + stage
  const started = performance.now()
  console.log(label, '开始')
  let timer
  try {
    const result = await Promise.race([
      run(),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(Error(label + ' 超时 ' + timeout + 'ms')), timeout)
      }),
    ])
    console.log(label, '完成', Math.round(performance.now() - started), 'ms')
    return result
  } catch (error) {
    console.error(label, '失败', Math.round(performance.now() - started), 'ms')
    throw error
  } finally {
    clearTimeout(timer)
  }
}
async function snapshot(app, page, name) {
  await snapshotStep(name, 'fonts+rAF', () => page.evaluate(async () => {
    await document.fonts.ready
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  }))
  const url = page.url()
  const bytes = await snapshotStep(name, 'capturePage', () => app.evaluate(async ({ BrowserWindow }, url) => {
    const w = BrowserWindow.getAllWindows().find((win) => win.webContents.getURL() === url)
    if (!w || w.isDestroyed() || w.webContents.isCrashed()) throw Error('截图窗口已关闭或渲染进程崩溃')
    const image = await w.webContents.capturePage(undefined, { stayHidden: true })
    return image.toPNG().toString('base64')
  }, url))
  const data = Buffer.from(bytes, 'base64')
  assert(data.length > 2500, name + ' 截图为空')
  await snapshotStep(name, 'writeFile', () => writeFile(path.join(root, name + '.png'), data))
}
async function assertWindowsMuted(app, stage) {
  const windows = await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows().map((win) => ({
      title: win.getTitle(),
      url: win.webContents.getURL(),
      muted: win.webContents.isAudioMuted(),
    })),
  )
  assert(windows.length > 0, stage + '：未找到 Electron BrowserWindow，无法确认静音状态')
  const unmuted = windows.filter((win) => win.muted !== true)
  if (unmuted.length) {
    const list = unmuted
      .map((win) => (win.title || '未命名窗口') + ' (' + (win.url || '未加载页面') + ')')
      .join('；')
    throw Error(
      stage +
        '：以下 Electron BrowserWindow 未静音：' +
        list +
        '。所有桌面窗口必须保持 webContents.setAudioMuted(true)，确保控制台预览静音、音频仅从 OBS 输出。',
    )
  }
  return windows
}
async function verifyStartupFailure() {
  const broken = await fixture()
  const profile = broken + '.profile'
  await mkdir(profile)
  const settings = path.join(profile, 'machine.json')
  await writeFile(settings, '{')
  const app = await startDesktop(broken, port, exe)
  try {
    const page = await app.firstWindow()
    await page.getByRole('heading', { name: '启动失败' }).waitFor()
    assert.equal(await page.title(), 'SENN Studio')
    assert.equal(await page.locator('main[role=alert] strong').innerText(), 'SENN Studio')
    await snapshot(app, page, 'startup-failure')
    assert.equal(await readFile(settings, 'utf8'), '{')
  } finally {
    await app.close()
  }
}
async function verifyStudioMark(page, appearance) {
  const mark = page.locator('.studio-brand i')
  assert(await mark.isVisible())
  const pixels = await mark.evaluate(async (element) => {
    const image = new Image()
    image.src = getComputedStyle(element).backgroundImage.match(/^url\("(.+)"\)$/)[1]
    await image.decode()
    const canvas = new OffscreenCanvas(256, 256)
    const context = canvas.getContext('2d')
    context.drawImage(image, 0, 0, 256, 256)
    const sample = (x, y) => [...context.getImageData(x, y, 1, 1).data]
    return [sample(128, 128), sample(200, 40), sample(48, 36), sample(180, 220)]
  })
  assert.deepEqual(pixels, [
    appearance === 'dark' ? [248, 249, 251, 255] : [11, 12, 18, 255],
    [255, 87, 10, 255], [0, 0, 0, 0], [0, 0, 0, 0],
  ])
}
async function selectAppearance(w, id) {
  await w.getByRole('button', { name: '设置', exact: true }).click()
  await w.getByRole('button', { name: '外观与包装', exact: true }).click()
  const group = w.getByRole('group', { name: '界面外观' })
  const option = group.locator(`[data-option="${id}"]`)
  assert.deepEqual(await group.getByRole('button').allTextContents(), ['暗黑（默认）', '浅白'])
  await option.click()
  await w.locator(`.director[data-appearance="${id}"]`).waitFor()
  assert.equal(await group.locator('[aria-pressed=true]').count(), 1)
  assert.equal(await option.getAttribute('aria-pressed'), 'true')
}
async function layouts({ w, app, log }, appearance, connected) {
  for (const [x, y, scale] of [
    [1366, 768, 1],
    [1366, 768, 1.5],
    [1920, 1080, 1.25],
    [2560, 1440, 1.5],
  ]) {
    const width = Math.floor(x / scale) - 16,
      height = Math.floor(y / scale) - 70
    await app.evaluate(
      ({ BrowserWindow }, [width, height]) =>
        BrowserWindow.getAllWindows()
          .find((win) => win.webContents.getURL().endsWith('/studio'))
          .setContentSize(width, height),
      [width, height],
    )
    await w.waitForFunction((width) => Math.abs(innerWidth - width) <= 2, width)
    await w.waitForFunction(() => {
      const frame = document.querySelector('[data-monitor=preview] .preview-frame')?.getBoundingClientRect()
      const media = document.querySelector('[data-monitor=preview] .preview-canvas')?.getBoundingClientRect()
      return frame && media && ['left', 'top', 'right', 'bottom'].every((k) => Math.abs(frame[k] - media[k]) < 2)
    })
    await w.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    const name = (connected ? '' : 'disconnected-') + appearance + '-' + x + '-' + scale
    const report = await w.evaluate(() => {
      const visible = el => {
        const { x, y, right, bottom, width, height } = el.getBoundingClientRect()
        return width && height && x >= 0 && y >= 0 && right <= innerWidth + 1 && bottom <= innerHeight + 1 &&
          el.contains(document.elementFromPoint(x + width / 2, y + height / 2))
      }
      const all = selector => [...document.querySelectorAll(selector)]
      return {
        width: innerWidth, height: innerHeight,
        missed: all('.top button, .flight-desk :is(button, input, select)').filter(el => !visible(el))
          .map(el => el.getAttribute('aria-label') || el.title || el.innerText),
        overflow: all('body, main, .canvas, .live-grid, .day-rail, .flight-stage, .flight-body, .cspl-media, .cspl-media-strip')
          .filter(el => el.scrollHeight > el.clientHeight + 1 || el.scrollWidth > el.clientWidth + 1).map(el => el.className),
        feeds: all('[data-monitor]').map(el => el.dataset.monitor),
        mixer: all('.cspl-media-strip select[aria-label]').length,
        gain: all('.cspl-media-strip input[type=range]').length,
        controls: all('.flight-actions button').map(el => el.innerText),
      }
    })
    await log('layout', { name, ...report })
    assert.deepEqual(report.missed, [])
    assert.deepEqual(report.overflow, [])
    assert.deepEqual(report.feeds, ['preview', 'program'])
    assert.equal(report.mixer, 6)
    assert.equal(report.gain, 6)
    assert.deepEqual(report.controls.slice(0, 2), ['输出', '隐藏画面'])
    assert.equal(report.controls.at(-1), '急停')
    await snapshot(app, w, name)
  }
}
// Independent expectations for the fresh schedule and migrated integration fixtures.
// Keep the accessible names here so the component regression exercises these same selectors.
export const holdingSourceLabels = ['中场音乐', '视频原声', '中场无声']
export const deskMenus = {
  s16: {
    main: ['中场模板', '地图BP', '赛程', '对阵'],
    bp: '地图BP',
    pins: [],
    posters: { 赛事即将开始: '破界', 回望: '回望', 仰望: '仰望', 集结: '集结', 感谢观看: '远行' },
  },
  s15: {
    main: ['开场', '赛程', '对阵', 'BP', '中场', '公告', '结束'],
    bp: 'BP',
    pins: [],
  },
}
const previewButton = (w, name) => w.getByRole('group', { name: '准备画面', exact: true })
  .getByRole('button', { name: '预览' + name, exact: true })
const takePreview = w => w.locator('.flight-actions').getByRole('button', { name: '输出', exact: true })

async function checkMenu(w, menu) {
  const labels = (name) => w.getByRole('group', { name, exact: true }).getByRole('button')
    .evaluateAll(buttons => buttons.map(b => b.getAttribute('aria-label')))
  assert.deepEqual(await labels('准备画面'), menu.main.map(name => '预览' + name))
  assert.deepEqual(await labels('直接切画'), menu.pins)
  assert(await previewButton(w, menu.bp).isVisible())
}

export function checkPreviewUnchanged(before, after) {
  for (const key of ['signal', 'revision', 'epoch', 'live', 'clock']) assert.deepEqual(after[key], before[key], key)
  assert(before.media && after.media, '预览期间缺少声音状态')
  for (const key of ['muted', 'cold']) assert.equal(after.media[key], before.media[key], key)
}

async function previewChoices({ w, monitor, log }, menu, before) {
  await checkMenu(w, menu)
  const group = w.getByRole('group', { name: '中场模板', exact: true })
  const press = async button => {
    await button.click()
    assert.equal(await button.getAttribute('aria-pressed'), 'true')
    checkPreviewUnchanged(before, await monitor())
  }
  for (const name of menu.main) {
    await press(previewButton(w, name))
    if (name === '中场模板') {
      assert.deepEqual(await group.getByRole('button').allTextContents(), Object.keys(menu.posters))
      for (const [label, poster] of Object.entries(menu.posters)) {
        await press(group.getByRole('button', { name: '预览' + label, exact: true }))
        assert.equal(await w.locator('[data-monitor=preview] .poster-board').getAttribute('data-poster'), poster)
        assert(await takePreview(w).isVisible())
      }
    } else assert.equal(await group.count(), 0)
    if (name === menu.bp) assert(await takePreview(w).isVisible())
  }
  if (!menu.posters) {
    await press(previewButton(w, '对阵'))
    await press(previewButton(w, menu.bp))
    await takePreview(w).click()
    const decision = w.getByRole('alertdialog', { name: '输出前确认' })
    await decision.getByRole('button', { name: '取消', exact: true }).click()
    await decision.waitFor({ state: 'hidden' })
    checkPreviewUnchanged(before, await monitor())
    await press(previewButton(w, '对阵'))
  }
  await log('preview-choices', { main: menu.main, posters: Object.keys(menu.posters ?? {}),
    pins: menu.pins, signal: before.signal, revision: before.live.revision })
}

async function editDuringBroadcast(a) {
  const { w, app, call, monitor, log } = a
  const before = await monitor()
  const event = async () => (await call('studio')).studio.book.events[0]
  const current = (await event()).currentId
  const { studio } = await call('studio')
  const bpText = createBpImportExample('BO1', eventMaps(await event(), studio.library), '暮光', '北极')
  const button = (p, name) => p.getByRole('button', { name, exact: true })
  const first = (p) => p.getByRole('tab', { name: /星火/ })
  const second = (p) => p.getByRole('tab', { name: /暮光/ })
  const note = (p) => p.getByLabel('内部备注', { exact: true })
  assert.equal(await w.locator('.cspl-media-strip').count(), 6)
  const initial = await w.locator('.director').getAttribute('data-appearance')
  for (const theme of [initial === 'light' ? 'dark' : 'light', initial]) {
    await button(w, theme === 'dark' ? '切换深色' : '切换浅色').click()
    await w.locator(`.director.ticket[data-appearance="${theme}"]`).waitFor()
    const current = await monitor()
    assert.deepEqual(current.live, before.live)
    assert.equal(current.signal, before.signal)
    assert.deepEqual(current.clock, before.clock)
  }
  assert.equal(await w.locator('.flight-monitors .screen:visible').count(), 2)
  await previewChoices(a, deskMenus.s16, before)
  await button(w, '编辑场次').click()
  const dialog = w.getByRole('dialog', { name: '编辑场次' })
  assert(await dialog.locator('.panic').isVisible())
  assert.equal(await dialog.locator('.ss-maps li:visible').count(), 7)
  await second(w).click()
  const bp = w.getByLabel('本场 BP 文本')
  await note(w).fill('第二场备注')
  await bp.fill('尚未导入')
  await w.evaluate(() => window.director.command('quit'))
  await w.getByRole('alertdialog').getByText('放弃未导入的 BP 并退出？').waitFor()
  await button(w, '取消').click()
  assert.equal(await bp.inputValue(), '尚未导入')
  assert(await button(dialog, '导入BP').isDisabled())
  assert.equal((await event()).matches[1].bp, undefined)
  await bp.fill(bpText)
  await button(dialog, '导入BP').click()
  await until(async () => (await event()).matches[1].bp?.mode === 'BO1', '确认后写入第二场 BP')
  assert.equal(await dialog.locator('.ss-maps li:visible').count(), 7)
  await second(w).press('ArrowLeft')
  assert.equal(await first(w).getAttribute('aria-selected'), 'true')
  assert.equal(await note(w).inputValue(), '')
  await button(dialog, '关闭').click()
  await dialog.waitFor({ state: 'hidden' })
  await button(w, '编辑场次').click()
  await second(w).click()
  assert.equal(await note(w).inputValue(), '第二场备注')
  await button(dialog, '关闭').click()
  await dialog.waitFor({ state: 'hidden' })
  assert.equal((await event()).currentId, current)
  const afterEdit = await monitor()
  assert.deepEqual(afterEdit.live, before.live)
  assert.equal(afterEdit.signal, before.signal)
  assert.deepEqual(afterEdit.clock, before.clock)
  assert.equal(afterEdit.epoch, before.epoch)
  await assertWindowsMuted(app, '同窗编辑后')
  await log('editing', { inlineBP: true, previewOnly: true, reopen: true, keyboard: true, liveUnchanged: true })
}

async function switchTools({ w, monitor }) {
  const frame = w.locator('[data-monitor=preview] .preview-frame')
  const bounds = await frame.boundingBox()
  const before = await monitor()
  await w.locator('.flight-actions [aria-haspopup=dialog]').click()
  const timer = w.getByRole('dialog', { name: '中场计时' })
  await timer.getByText('开始计时', { exact: true }).waitFor()
  assert.equal(await w.locator('.cspl-media-strip').count(), 6)
  assert.deepEqual(await frame.boundingBox(), bounds)
  await w.keyboard.press('Escape')
  await timer.waitFor({ state: 'hidden' })
  checkPreviewUnchanged(before, await monitor())
}

// This fixture starts off air and has exactly one local matchup step. A receipt
// matching a later monitor snapshot alone would not identify the clicked action.
export function checkMatchupAction(before, after, matchId, sample) {
  const { requestedMs, warningsMs, mountedMs, feedbackMs, nextFrameMs, confirmedMs, dispatchedMs } = sample
  const times = [0, requestedMs, warningsMs, mountedMs, feedbackMs, nextFrameMs, confirmedMs, dispatchedMs]
  assert(times.every((ms, i) => Number.isFinite(ms) && (!i || ms >= times[i - 1])), '上屏确认时序异常')
  assert(matchId && !before.live.visible && after.live.visible && after.live.template === 'matchup' &&
    after.live.match.id === matchId && after.signal === before.signal + 1 &&
    after.live.revision === before.live.revision + 1 && after.receipt.signal === after.signal &&
    after.receipt.revision === after.live.revision, '上屏回执与本次对阵动作不符')
}

export function checkMatchupFeedback(before, after, matchId, sample) {
  assert(sample.visible && !sample.minimized && sample.throttling && sample.visibility === 'visible',
    '上屏确认需要可见主台和正常节流')
  checkMatchupAction(before, after, matchId, sample)
}

export async function measureMatchup({ w, monitor, ack }, inspect, verifyOutput) {
  const before = await monitor()
  const publish = takePreview(w)
  const trace = await publish.evaluateHandle(button => {
    const selector = 'dialog[open][role=alertdialog]:not([inert]) .decision'
    if (document.querySelector(selector)) throw Error('上屏前已有确认框')
    const sample = { frames: [] }
    performance.clearResourceTimings()
    button.addEventListener('click', event => {
      sample.click = event.timeStamp
      const observer = new MutationObserver(() => {
        const dialog = document.querySelector(selector)
        if (!dialog) return
        observer.disconnect()
        sample.mountedMs = performance.now() - sample.click
        dialog.querySelector('footer .primary').addEventListener('click', e => {
          sample.confirmedMs = e.timeStamp - sample.click
        }, { once: true, capture: true })
      })
      observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['open'] })
      const measure = () => {
        const dialog = document.querySelector(selector)
        sample.frames.push(performance.now() - sample.click)
        if (!dialog?.checkVisibility({ opacityProperty: true, visibilityProperty: true })) {
          requestAnimationFrame(measure)
          return
        }
        sample.visibility = document.visibilityState
        const box = dialog.getBoundingClientRect()
        if (!dialog.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)))
          throw Error('上屏确认框被遮挡')
        // Keep the first visible frame as the metric. Allow it to paint before confirming.
        sample.feedbackMs = performance.measure('publish-confirmation', { start: sample.click }).duration
        requestAnimationFrame(() => { sample.nextFrameMs = performance.now() - sample.click })
      }
      requestAnimationFrame(measure)
    }, { once: true, capture: true })
    return sample
  })
  try {
    const start = performance.now()
    await publish.click()
    await w.waitForFunction(t => Number.isFinite(t.nextFrameMs), trace, { timeout: PERF_THRESHOLDS.feedbackMs.fail })
    const state = await inspect()
    await w.getByRole('alertdialog', { name: '输出前确认' }).getByRole('button', { name: '仍然输出' }).click()
    await until(async () => (await monitor()).live.visible, '对阵上屏')
    const after = await ack('UI matchup')
    await verifyOutput()
    const ms = Math.round(performance.now() - start)
    const timing = await trace.evaluate(({ click, ...sample }) => {
      const actions = performance.getEntriesByName(location.origin + '/api/action', 'resource')
      if (actions.length !== 2 || actions[0].responseStatus !== 409 || actions[1].responseStatus !== 200)
        throw Error('上屏需要一次素材确认和一次获准动作')
      return {
        ...sample, requestedMs: actions[0].startTime - click, warningsMs: actions[0].responseEnd - click,
        dispatchedMs: actions[1].startTime - click,
      }
    })
    const sample = { ms, ...state, ...timing, signal: after.signal, revision: after.live.revision }
    return { before, after, sample }
  } finally {
    await trace.dispose()
  }
}

export async function verifyMatchup(a, matchId, verifyOutput, verifyLayout) {
  await withPublishWindow(a, async (inspect, previous) => {
    const { before, after, sample } = await measureMatchup(a, inspect, verifyOutput)
    await a.log('interaction', { ...sample, clicks: 2, withMaterialConfirmation: true })
    assert(previous.visible || sample.focused, '上屏确认时主台已失去前台焦点')
    checkMatchupFeedback(before, after, matchId, sample)
    assert(sample.ms <= PERF_THRESHOLDS.feedbackMs.fail, '包含素材确认的完整上屏超过硬上限')
  }, verifyLayout)
}

async function pasteSchedule(a) {
  const { w, monitor, call, openOutput, log } = a
  await assertWindowsMuted(a.app, '主窗口加载后')
  assert.equal(await a.app.evaluate(({ app }) => app.getName()), 'SENN Studio')
  assert.equal(await w.title(), 'SENN Studio')
  if (process.platform === 'darwin') {
    const icons = await a.app.evaluate(({ app, nativeImage }) => {
      const image = (file) => nativeImage.createFromPath(app.getAppPath() + '/build/' + file)
      const tray = image('trayTemplate.png')
      const dock = image('icon.png')
      return { tray: tray.getSize(), template: tray.isTemplateImage(), dock: dock.getSize() }
    })
    assert.deepEqual(icons, { tray: { width: 16, height: 16 }, template: true, dock: { width: 128, height: 128 } })
    await log('mac-icons', icons)
  }
  assert.equal(await w.evaluate(() => window.director.initialAppearance), 'dark')
  assert.equal(await w.locator('.director').getAttribute('data-appearance'), 'dark')
  await assert.rejects(w.evaluate(() => window.director.command('appearance', 'unknown')), /未知的界面外观/)
  const button = (name) => w.getByRole('button', { name, exact: true })
  await button('设置').click()
  await button('开播检查').click()
  const onboarding = w.locator('.onboarding-bar')
  await onboarding.waitFor()
  assert.equal(await onboarding.locator('.onboarding-step').count(), 3)
  assert.equal(await onboarding.getByText('0 / 3', { exact: true }).isVisible(), true)
  assert.equal(
    await onboarding.locator('.onboarding-step[data-state=current]').getAttribute('data-step'),
    '1',
  )
  const onboardingFits = await onboarding.evaluate((el) => {
    const bar = el.getBoundingClientRect()
    const canvas = document.querySelector('.canvas').getBoundingClientRect()
    return (
      bar.left >= canvas.left - 1 &&
      bar.right <= canvas.right + 1 &&
      el.scrollWidth <= el.clientWidth + 2 &&
      document.documentElement.scrollWidth <= innerWidth + 2
    )
  })
  assert(onboardingFits, '空态 3 步开播引导横向溢出')
  await snapshot(a.app, w, 'start')
  await button('直播台').click()
  await button('导入赛程').click()
  const schedule = w.getByRole('dialog', { name: '导入赛程' })
  const lines = Array.from({ length: 17 }, (_, i) => '2027-01-' + String(10 + Math.floor(i / 4)).padStart(2, '0') + ' 18:30 主队' + i + ' vs 客队' + i + ' BO3')
  await schedule.locator('textarea').fill([...lines, lines[16]].join('\n'))
  await schedule.getByText('查看待确认').click()
  await schedule.getByLabel('第 17 行处理方式').waitFor()
  assert(await schedule.getByRole('button', { name: '合并 16 场' }).isDisabled())
  await schedule.getByLabel('第 17 行处理方式').selectOption('new')
  await schedule.getByText('查看待确认').click()
  await schedule.getByLabel('第 18 行处理方式').selectOption('skip')
  assert(await schedule.getByRole('button', { name: '合并 17 场' }).isEnabled())
  await schedule.getByRole('combobox', { name: '导入赛程' }).selectOption('0')
  await schedule.getByLabel('第 1 行处理方式').waitFor()
  assert(await schedule.locator('.dialog').evaluate(panel => panel.scrollHeight <= panel.clientHeight + 1))
  const closing = await schedule.evaluateHandle((dialog) => {
    const panel = dialog.querySelector('.dialog')
    const initial = panel.getBoundingClientRect().width
    const result = {}
    const observe = new MutationObserver(() => {
      if (dialog.open) return
      observe.disconnect()
      result.inert = dialog.inert
      result.delta = Math.abs(initial - panel.getBoundingClientRect().width)
    })
    observe.observe(dialog, { attributes: true, attributeFilter: ['open'] })
    return result
  })
  await w.keyboard.press('Escape')
  const abandon = w.getByRole('alertdialog')
  await abandon.getByRole('button', { name: '取消' }).click()
  assert.equal(await schedule.locator('textarea').inputValue(), [...lines, lines[16]].join('\n'))
  assert(await schedule.getByRole('button', { name: '合并 17 场' }).isEnabled())
  await schedule.getByRole('button', { name: '返回' }).click()
  await abandon.getByRole('button', { name: '放弃输入' }).click()
  await schedule.waitFor({ state: 'hidden' })
  const exit = await closing.jsonValue()
  await closing.dispose()
  assert(exit.inert && exit.delta < 1, '关闭时应立即归还焦点并保持弹窗宽度')
  assert(await button('导入赛程').evaluate((el) => document.activeElement === el))
  assert.equal((await call('studio')).studio.book.events[0].matches.length, 0)
  await log('schedule-review', { crossPage: true, cancelled: true })
  await button('素材').click()
  await button('+ 战队').click()
  const name = w.locator('.editor input').first()
  await name.fill('未保存的战队')
  await button('直播台').click()
  await w.getByRole('alertdialog').getByRole('button', { name: '取消' }).click()
  assert.equal(await name.inputValue(), '未保存的战队')
  await w.locator('dialog.shade').waitFor({ state: 'detached' })
  await snapshot(a.app, w, 'team')
  await button('地图').click()
  await w.getByRole('alertdialog').getByRole('button', { name: '放弃修改' }).click()
  assert.equal((await call('studio')).studio.library.teams.length, 0)
  await button('音视频').click()
  await w.locator('.cspl-media-tabs').getByRole('button', { name: /^中场音乐/ }).click()
  const source = w.getByRole('group', { name: '中场声源' })
  assert.deepEqual(await source.getByRole('button').allTextContents(), holdingSourceLabels)
  assert.equal(await source.locator('[aria-pressed=true]').count(), 1)
  await w.locator('.media-advanced > summary').click()
  await w.locator('.media-advanced[open]').waitFor()
  await snapshot(a.app, w, 'media')
  await button('直播台').click()
  const decision = w.getByRole('alertdialog')
  const importSchedule = async () => {
    await button('导入赛程').click()
    const dialog = w.getByRole('dialog', { name: '导入赛程' })
    await dialog.locator('textarea').fill('2026年12月12日 小组赛\n18:30 星火 vs 北辰 BO3\n20:00 暮光 vs 北极 BO1')
    await button('合并 2 场').click()
    {
      await w.locator('.day-list button').first().waitFor()
      const s = await call('studio')
      assert.equal(s.studio.book.events[0].currentId, '')
      assert.equal(s.studio.book.events[0].matches.length, 2)
      assert.equal(await button('预览赛程').getAttribute('aria-pressed'), 'true')
    }
  }
  await importSchedule()
  for (const channel of ['暂停', '胜局']) {
    const strip = w.locator('.cspl-media-strip').filter({ hasText: channel })
    assert(await strip.getByRole('button', { name: '播放', exact: true }).isDisabled())
  }
  await previewButton(w, deskMenus.s16.bp).click()
  await w.locator('.no-bp').waitFor()
  assert(await takePreview(w).isDisabled())
  await button('撤销').click()
  await until(async () => !(await call('studio')).studio.book.events[0].matches.length, '整批撤销')
  await importSchedule()
  await w.locator('.day-list button').filter({ hasText: '星火' }).click()
  await w.locator('.day-list [aria-pressed=true]').filter({ hasText: '星火' }).waitFor()
  await w.locator('.save-label[data-saving=false]').waitFor()
  await button('导入BP').click()
  const field = w.locator('.dialog textarea')
  const example = await field.getAttribute('placeholder')
  await field.fill('错误内容')
  const bpDialog = w.getByRole('dialog', { name: '导入BP', exact: true })
  const apply = bpDialog.getByRole('button', { name: '导入BP', exact: true })
  assert(await apply.isDisabled())
  await field.fill(example)
  await w.keyboard.press('Escape')
  await decision.getByRole('button', { name: '取消' }).click()
  assert.equal(await field.inputValue(), example)
  await apply.click()
  await w.locator('.save-label').getByText('已保存').waitFor()
  const s = await call('studio')
  assert.equal(s.studio.book.events[0].matches.length, 2)
  assert.equal(s.studio.book.events[0].matches[0].bp.maps.length, 7)
  const notice = w.locator('.inline-message[role=status]')
  await notice.getByRole('button', { name: '关闭提示' }).press('Enter')
  await notice.waitFor({ state: 'detached' })
  assert.equal(s.studio.book.events[0].profile.brand.s16, true)
  await checkMenu(w, deskMenus.s16)
  assert(!s.live.visible)
  assert.equal(await previewButton(w, deskMenus.s16.bp).getAttribute('aria-pressed'), 'true')
  assert(await takePreview(w).isEnabled())
  await button('预览对阵').click()
  const checkLayouts = async (connected) => {
    await button('设置').click()
    await button('开播检查').click()
    await onboarding.getByText(connected ? '2 / 3' : '1 / 3', { exact: true }).waitFor()
    for (const id of ['dark', 'light']) {
      await selectAppearance(w, id)
      await button('直播台').click()
      await layouts(a, id, connected)
    }
  }
  assert.equal((await monitor()).connected, 0)
  await checkLayouts(false)
  const page = await openOutput()
  await checkLayouts(true)
  await switchTools(a)
  await verifyMatchup(a, s.studio.book.events[0].currentId,
    () => page.getByText('星火', { exact: true }).first().waitFor({ timeout: 5000 }),
    () => verifyOnAirLayout(a, page, s))
  await finishSchedule(a, lines)
}
// This fixture has one local BP step. The intro creates one signal and a new live
// revision. Later card reveals advance the signal without replacing that revision.
export function checkBpAction(before, after, fromVisible) {
  const { live, receipt } = after
  assert(before.live.visible === fromVisible && before.live.template === 'matchup' && !before.live.card &&
    live.visible && live.template === 'bp' && live.match.id && live.match.id === before.live.match.id &&
    live.eventId && live.eventId === before.live.eventId && live.bp.maps.length === 7 &&
    live.bpPlayback.phase === 'intro' && live.bpPlayback.playing && live.bpPlayback.revealedCount === 0 &&
    live.bpPlayback.runId === before.live.bpPlayback.runId + 1 &&
    after.previous === before.live.revision && after.signal === before.signal + 1 &&
    live.revision === before.live.revision + 1 && receipt.signal === after.signal &&
    receipt.revision === live.revision, 'BP 回执与此次输出不符')
}

async function publishBp({ w, monitor, ack }, { fromVisible, cancelFirst = false }) {
  const before = await monitor()
  const preview = previewButton(w, deskMenus.s16.bp)
  await preview.click()
  assert.equal(await preview.getAttribute('aria-pressed'), 'true')
  checkPreviewUnchanged(before, await monitor())
  const take = takePreview(w)
  const decision = w.getByRole('alertdialog', { name: '输出前确认' })
  if (cancelFirst) {
    await take.click()
    await decision.getByRole('button', { name: '取消', exact: true }).click()
    await decision.waitFor({ state: 'hidden' })
    checkPreviewUnchanged(before, await monitor())
  }
  await take.click()
  await decision.waitFor()
  checkPreviewUnchanged(before, await monitor())
  await decision.getByRole('button', { name: '仍然输出', exact: true }).click()
  await until(async () => (await monitor()).live.template === 'bp', 'BP')
  const intro = await ack('UI BP')
  checkBpAction(before, intro, fromVisible)
  return intro
}

async function verifyBpRun({ w, monitor, ack, log }, intro) {
  const decision = w.getByRole('alertdialog')
  await previewButton(w, '对阵').click()
  const takeMatchup = takePreview(w)
  await takeMatchup.click()
  await decision.getByRole('button', { name: '取消', exact: true }).click()
  await decision.waitFor({ state: 'hidden' })
  const checkRun = ({ live, previous }) => {
    assert.equal(live.template, 'bp')
    assert(live.visible)
    assert.equal(live.revision, intro.live.revision)
    assert.equal(live.bpPlayback.runId, intro.live.bpPlayback.runId)
    assert.equal(previous, intro.previous)
  }
  checkRun(await monitor())
  // Record short-lived drops on the actual monitor while independently checking output receipts.
  const program = w.locator('[data-monitor=program]')
  const observed = await program.evaluateHandle(pane => {
    const cards = new Set()
    const observer = new MutationObserver(() => {
      for (const card of pane.querySelectorAll('.ink-map.drop, .bp-card.is-dropping')) {
        cards.add([...card.parentElement.children].indexOf(card))
      }
    })
    observer.observe(pane, { subtree: true, childList: true, attributes: true, attributeFilter: ['class'] })
    return { cards, observer }
  })
  const phases = []
  for (let index = 0; index <= 8; index++) {
    const phase = index < 7 ? 'cards' : index === 7 ? 'complete' : 'matchup'
    const revealed = Math.min(index, 7)
    await until(async () => {
      const current = await monitor()
      checkRun(current)
      const bp = current.live.bpPlayback
      if (bp.phase === phase && bp.revealedCount === revealed) return true
      await sleep(200)
      return false
    }, 'BP ' + phase + ' ' + revealed, 12000)
    const current = await ack('UI BP ' + phase + ' ' + revealed)
    checkRun(current)
    assert.equal(current.live.bpPlayback.phase, phase)
    assert.equal(current.live.bpPlayback.revealedCount, revealed)
    assert.equal(current.live.bpPlayback.playing, phase !== 'matchup')
    assert(current.signal > (phases.at(-1)?.signal ?? intro.signal), 'BP 阶段复用旧信号')
    await program.locator('.bp-stage-main.phase-' + phase).waitFor({ state: 'attached' })
    if (revealed && phase !== 'matchup') {
      await until(() => observed.evaluate(({ cards }, n) => cards.has(n), revealed - 1), '实时窗 BP 落牌 ' + revealed, 2000)
      assert.equal(await program.locator('.ink-map.shown, .bp-card.is-revealed').count(), revealed)
    }
    phases.push({ phase, revealed, signal: current.signal })
  }
  const drops = await observed.evaluate(({ observer, cards }) => {
    observer.disconnect()
    return [...cards]
  })
  await observed.dispose()
  assert.deepEqual(drops, [0, 1, 2, 3, 4, 5, 6])
  const finale = await monitor()
  await takeMatchup.click()
  await decision.getByRole('button', { name: '仍然输出', exact: true }).click()
  await until(async () => (await monitor()).live.template === 'matchup', 'BP 重新输出对阵')
  const restored = await ack('UI BP take matchup')
  assert(restored.live.visible && !restored.live.card && restored.live.template === 'matchup')
  assert.equal(restored.live.eventId, intro.live.eventId)
  assert.equal(restored.live.match.id, intro.live.match.id)
  assert.equal(restored.live.revision, intro.live.revision + 1)
  assert.equal(restored.signal, finale.signal + 1)
  assert.equal(restored.previous, intro.live.revision)
  await decision.waitFor({ state: 'hidden' })
  assert(await takeMatchup.isVisible())
  await log('bp-flow', { revision: intro.live.revision, phases, drops, restored: restored.live.revision })
}

async function verifyOnAirLayout(a, page, s) {
  const { w, monitor, call, log } = a
  const button = (name) => w.getByRole('button', { name, exact: true })
  const decision = w.getByRole('alertdialog')
  const onAir = await monitor()
  for (const id of ['dark', 'light']) {
    await selectAppearance(w, id)
    await button('直播台').click()
    await w.locator('.flight-actions [aria-haspopup=dialog]').click()
    assert(await button('开始计时').isVisible())
    const dial = w.locator('.timer-tools .clock-readout i')
    const face = dial.locator('svg')
    assert(await dial.isVisible())
    assert(await face.isVisible())
    // The dialog translates during entry. Compare both rectangles in the same frame.
    const [box, faceBox] = await dial.evaluate(el =>
      [el, el.querySelector('svg')].map(node => node.getBoundingClientRect().toJSON()))
    assert(box.width >= 60 && box.width === box.height)
    assert.deepEqual(faceBox, box)
    assert(await face.locator('circle[pathLength="72"][stroke-dasharray]').isVisible())
    assert(await face.locator('circle[pathLength="1"][stroke-dasharray]').isVisible())
    await snapshot(a.app, w, id + '-timer')
    await w.keyboard.press('Escape')
    await w.locator('dialog[open]').waitFor({ state: 'hidden' })
    const status = await monitor()
    assert.deepEqual(status.live, onAir.live)
    assert.deepEqual(status.clock, onAir.clock)
    assert.equal(status.revision, onAir.revision)
    assert.equal(status.signal, onAir.signal)
    assert.equal(await page.locator('[data-appearance]').count(), 0)
  }
  await log('appearance', { themes: 2, liveUnchanged: true, clockUnchanged: true, draftUnchanged: true })
  await editDuringBroadcast(a)
  const before = await monitor()
  await switchTools(a)
  await w.locator('.day-list button').filter({ hasText: '暮光' }).click()
  assert.equal(await decision.count(), 0)
  await until(
    async () => (await call('studio')).studio.book.events[0].currentId === s.studio.book.events[0].matches[1].id,
    '等待下一场',
  )
  {
    const after = await monitor()
    assert.deepEqual(after.live, before.live)
    assert.deepEqual(after.signal, before.signal)
  }
  const labels = w.locator('.monitor-label')
  await labels.first().filter({ hasText: '暮光' }).waitFor()
  await labels.last().filter({ hasText: '星火' }).waitFor()
  await page.screenshot({ path: path.join(root, 'program.png') })
  const prepared = await monitor()
  await takePreview(w).click()
  await decision.waitFor()
  await w.keyboard.press('Escape')
  await decision.waitFor({ state: 'hidden' })
  checkPreviewUnchanged(prepared, await monitor())
  await button('隐藏画面').click()
  await until(async () => !(await monitor()).live.visible, '撤下 SENN 画面')
  const hidden = await a.ack('UI hide matchup')
  assert.equal(hidden.live.visible, false)
  assert.equal(hidden.live.revision, prepared.live.revision)
  assert.equal(hidden.signal, prepared.signal + 1)
  await w.locator('.day-list button').filter({ hasText: '星火' }).click()
  await until(async () => (await call('studio')).studio.book.events[0].currentId === s.studio.book.events[0].currentId, '重新选中原场')
  const intro = await publishBp(a, { fromVisible: false, cancelFirst: true })
  await verifyBpRun(a, intro)
  // Leave a running BP with a previous version for the existing exit and emergency checks.
  await publishBp(a, { fromVisible: true })
  await button('设置').click()
  await w.locator('dialog.shade').waitFor({ state: 'detached' })
  await snapshot(a.app, w, 'settings')
}
async function finishSchedule(a, lines) {
  const { w, monitor, call, raw, log } = a
  const button = (name) => w.getByRole('button', { name, exact: true })
  const decision = w.getByRole('alertdialog')
  await button('资料与版本').click()
  await button('退出').click()
  await decision.getByRole('button', { name: '取消' }).click()
  assert((await monitor()).live.visible)
  await button('直播台').click()
  const running = await monitor()
  assert(running.live.visible && running.live.template === 'bp' && running.live.bpPlayback.playing)
  await previewButton(w, '对阵').click()
  await takePreview(w).click()
  await decision.getByRole('button', { name: '急停：隐藏本软件画面、关掉本软件所有声音并中断 BP 和动作' }).click()
  await until(async () => !(await monitor()).live.visible, '紧急停止')
  const stopped = await a.ack('UI BP emergency')
  assert.equal(stopped.live.template, 'bp')
  assert.equal(stopped.live.revision, running.live.revision)
  assert(!stopped.live.visible && !stopped.live.bpPlayback.playing && stopped.signal > running.signal)
  await until(async () => {
    const { media } = await monitor()
    return media?.cold && media.muted && !Object.keys(media.channels).length
  }, '急停后声音已停')
  await log('dialogs', { cancel: true, focus: true, switch: true, exitCancel: true, emergency: true })
  await button('导入赛程').click()
  const text = w.locator('.ss-split textarea')
  const batch = [...lines.slice(0, 10), '19:00 星火 vs 北辰 BO3'].join('\n')
  await text.fill('原始输入')
  await text.fill(batch)
  await text.press('ControlOrMeta+z')
  assert.equal(await text.inputValue(), '原始输入')
  await text.press('ControlOrMeta+Shift+z')
  assert.equal(await text.inputValue(), batch)
  await button('查看待确认').click()
  const data = await call('studio')
  const match = data.studio.book.events[0].matches[0]
  await w.locator('.ss-diffs li').filter({ hasText: '星火 vs 北辰' }).locator('select').selectOption('match:' + match.id)
  await w.getByRole('combobox', { name: '导入赛程' }).selectOption('0')
  await button('返回').click()
  await decision.getByRole('button', { name: '取消' }).click()
  assert.equal(await text.inputValue(), batch)
  assert(await button('合并 11 场').isEnabled())
  const replacement = lines.join('\n')
  await text.fill(replacement)
  await text.fill(replacement.replace('主队0', '新队'))
  await text.press('ControlOrMeta+z')
  assert.equal(await text.inputValue(), replacement)
  await w.getByLabel('默认日期').fill('2026-12-13')
  await text.press('ControlOrMeta+z')
  assert.equal(await text.inputValue(), batch)
  assert(await button('合并 10 场').isDisabled())
  await button('查看待确认').click()
  await w.locator('.ss-diffs li').filter({ hasText: '星火 vs 北辰' }).locator('select').selectOption('match:' + match.id)
  assert(await button('合并 11 场').isEnabled())
  const stale = structuredClone(data)
  stale.studio.book.events[0].matches[0].time = '19:00'
  match.time = '21:00'
  await call('studio', { revision: data.revision, studio: data.studio }, 'PUT')
  const rejected = await raw('studio', {
    revision: stale.revision, studio: stale.studio, importEvent: data.studio.book.activeId,
  }, 'PUT')
  assert.equal(rejected.status, 409)
  assert.match(rejected.data.error, /重新核对/)
  await button('重新核对').waitFor()
  assert(await button('合并 11 场').isDisabled())
  await button('重新核对').click()
  assert(await button('合并 10 场').isDisabled())
  await w.keyboard.press('Escape')
  await decision.getByRole('button', { name: '放弃输入' }).click()
  assert.equal((await call('studio')).studio.book.events[0].matches[0].time, '21:00')
  await log('review-change', { staleBlocked: true, batchUndo: true, explicitDiscard: true })
  assert.equal(await w.locator('video,audio').count(), 0)
}
async function integration(a) {
  const { w, app, call, raw, action, ack, monitor, origin, log, openOutput } = a
  await assertWindowsMuted(app, '集成流程主窗口加载后')
  assert((await w.evaluate(() => window.director.command('info'))).warning.includes('密钥'))
  const issue = w.locator('button.issue', { hasText: '密钥' })
  await issue.locator('.issue-arrow').waitFor()
  await issue.click()
  await w.locator('#setting-0').waitFor()
  await w.getByRole('button', { name: '直播台', exact: true }).click()
  const page = await openOutput()
  for (const route of ['/studio', '/api/studio', '/api/state', '/api/monitor', '/api/trigger', '/control']) {
    assert.equal((await fetch(origin + route)).status, 403, route)
  }
  assert.equal(
    (
      await fetch(origin + '/api/trigger', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{"action":"hide"}',
      })
    ).status,
    403,
  )
  const second = spawn(exe || electron, exe ? [] : ['.'], {
    windowsHide: true,
    env: { ...process.env, CSPL_ACCEPTANCE: '1', CSPL_INSTALL_ROOT: root, PORT: String(port) },
    stdio: 'ignore',
  })
  try {
    const [exit] = await once(second, 'exit', { signal: AbortSignal.timeout(9000) })
    assert.equal(exit, 0)
  } finally {
    if (second.exitCode === null) second.kill()
  }
  const library = (await w.evaluate(() => window.director.command('info'))).root
  const migrated = JSON.parse(await readFile(path.join(library, 'data/state.json'), 'utf8'))
  assert.equal(migrated.liveMedia.playlists.bp[0]?.id, 'victory')
  assert.equal(migrated.studio.book.events[0].profile.media.playlists.bp[0]?.id, 'pause')
  await cueDuringSave(a)
  await action('matchup')
  const m = await ack('matchup')
  assert(m.live.visible)
  assert.equal(m.previous, undefined)
  assert(!migrated.studio.book.events[0].profile.brand.s16)
  await w.locator('[data-monitor=program] .preview-frame').waitFor()
  await previewChoices(a, deskMenus.s15, m)
  assert.equal((await raw('action', { action: 'restore', payload: { expected: 0 } })).status, 422)
  assert.notEqual(library, root)
  assert.equal(JSON.parse(await readFile(path.join(root, 'data/state.json'), 'utf8')).studio, undefined)
  await png(await w.evaluate(() => window.director.command('export', 'live')), library)
  await png(await w.evaluate(() => window.director.command('export', 'draft-bp')), library)
  const clock = await call('clock', { action: 'start', seconds: 120 })
  const old = await call('studio')
  const first = structuredClone(old)
  first.studio.book.events[0].matches[0].note = 'private note'
  const put = (s) => raw('studio', { studio: s.studio, revision: s.revision }, 'PUT')
  assert.equal((await put(first)).status, 200)
  const next = structuredClone(old)
  next.studio.book.events[0].matches[1].note = 'independent'
  const saved = await put(next)
  assert.equal(saved.status, 200)
  assert.deepEqual(
    saved.data.studio.book.events[0].matches.slice(0, 2).map((m) => m.note),
    ['private note', 'independent'],
  )
  next.studio.book.events[0].matches[0].note = 'different'
  assert.equal((await put(next)).status, 409)
  assert.deepEqual((await monitor()).live, m.live)
  await action('bp')
  const r = (await monitor()).live.revision
  await action('bp')
  assert.equal((await monitor()).live.revision, r)
  await action('game')
  await ack('game')
  assert(!(await monitor()).live.visible)
  for (const cue of ['pause', 'victory']) {
    await action(cue)
    await until(async () => (await monitor()).media?.channels[cue]?.state === 'playing', cue)
    await action(cue === 'pause' ? 'resume' : 'stop')
    await until(async () => !(await monitor()).media?.channels[cue], '停止 ' + cue)
  }
  await action('break')
  assert.equal((await ack('break')).clock.endsAt, clock.endsAt)
  await action('ending')
  const last = await monitor()
  await action('restore', { expected: last.previous })
  const restored = await ack('restore')
  assert.equal(restored.clock.endsAt, clock.endsAt)
  assert.equal(restored.live.template, 'holding')
  await action('emergency')
  assert.equal((await raw('action', { action: 'show', payload: { epoch: last.epoch } })).status, 409)
  await ack('emergency')
  assert(!JSON.stringify((await monitor()).live).includes('private note'))
  await until(async () => (await monitor()).media?.cold, '急停静音')
  await page.reload()
  await until(async () => (await monitor()).media?.cold, '输出重连')
  await interlocks(a, library, page)
  await windows(a)
  await assertWindowsMuted(app, '窗口切换流程后')
  await shortcuts(a)
  const beforeStop = await monitor()
  await verifyStudioMark(w, 'dark')
  await selectAppearance(w, 'light')
  await verifyStudioMark(w, 'light')
  const windowsAfterSwitch = await assertWindowsMuted(app, '切换浅白外观后')
  const titles = windowsAfterSwitch.map(win => win.title)
  assert.deepEqual(titles, ['SENN Studio'])
  await log('studio-brand', { titles, themes: ['dark', 'light'] })
  await w.getByRole('button', { name: '直播台', exact: true }).click()
  await verifyWindowFonts(a)
  const settings = JSON.parse(await readFile(path.join(root + '.profile', 'machine.json'), 'utf8'))
  assert.equal(settings.appearance, 'light')
  await log('appearance-sync', { windows: 1, muted: true, appearance: settings.appearance })
  await w.locator('.flight-actions .panic').click()
  await until(async () => (await monitor()).epoch > beforeStop.epoch, '主台急停')
  const recovered = app.waitForEvent('window', { timeout: 12000 })
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()
      .find((win) => win.webContents.getURL().endsWith('/studio'))
      .webContents.forcefullyCrashRenderer(),
  )
  const replacement = await recovered
  await replacement.locator('.live-grid').waitFor({ timeout: 9000 })
  await assertWindowsMuted(app, '主窗口恢复后')
  assert.equal(await replacement.locator('.director').getAttribute('data-appearance'), 'light')
  assert.equal(await replacement.evaluate(() => window.director.initialAppearance), 'light')
  a.useWindow(replacement)
  assert.equal((await call('studio')).studio.book.events[0].matches[1].note, 'independent')
  assert(!(await monitor()).live.visible)
  await log('desktop', await a.metrics())
  await tray(a)
  await assertWindowsMuted(app, '托盘重开后')
  await verifyExportSleep(a)
  await assertWindowsMuted(app, '长导出休眠重开后')
  await verifyActionSleep(a)
  await assertWindowsMuted(app, '后台计时休眠重开后')
  await action('opening')
  const good = await ack('opening')
  await page.evaluate(() => {
    const broken = document.createElement('img')
    broken.src = '/assets/missing-late-receipt.png'
    document.body.append(broken)
  })
  const late = await until(async () => {
    const m = await monitor()
    if (m.receipt?.error === '有图片加载失败') return m
  }, '上屏后才出现的图片错误')
  assert.equal(late.signal, good.signal)
  const row = await log('late-image-fault', { minutes: 1, ...observeOutput('opening', late) })
  assert.throws(() => checkReceipt(row, 1), /分钟末.*画面报错/)
  await action('emergency')
}
async function endurance(a) {
  const { w, log, action, readOutput, monitor, metrics } = a
  if (obsPort) await until(async () => (await monitor()).connected === 1, '等待隔离 OBS', 150000)
  else await a.openOutput()
  await metrics()
  await action('matchup')
  const start = performance.now()
  await log('endurance-start', { obs: !!obsPort })
  let i = 0
  do {
    const name = ['matchup', 'opening', 'bp', 'game', 'break', 'ending', 'emergency'][i % 7]
    await action(name)
    const { row } = await readOutput(name, i + 1)
    if (i === 0) await snapshot(a.app, w, 'soak-' + i)
    await sleep(SOAK_INTERVAL_MS)
    i++
    const memory = await metrics()
    const sample = observeOutput(name, await monitor())
    checkReceipt(await log('soak', { minutes: i, ...sample, ...memory }), i, row)
    assert.deepEqual(a.errors, [])
  } while (performance.now() - start < SOAK_DURATION_MS)
  await action('emergency')
  await log('endurance-complete', { elapsed: performance.now() - start })
}
async function run(name, test) {
  const a = await startScenario(name, root)
  await a.run(async () => {
    try {
      await test(a)
    } catch (e) {
      console.error(e)
      console.error(
        (
          await a.w
            .locator('body')
            .innerText({ timeout: 2000 })
            .catch(() => '')
        ).slice(-600),
      )
      await a.w.screenshot({ path: path.join(root, 'failure.png'), timeout: 2500 }).catch(() => {})
      throw e
    }
  })
}

async function main() {
  soak = process.argv.includes('--soak')
  exe = process.env.CSPL_TEST_EXECUTABLE ? path.resolve(process.env.CSPL_TEST_EXECUTABLE) : ''
  const asar = exe && path.join(path.dirname(exe), 'resources/app.asar')
  const build = exe ? {
    commit: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: import.meta.dirname, encoding: 'utf8' }).trim(),
    asarSha256: sha256(asar),
  } : null
  root = await fixture()
  console.log('evidence', root)
  obsPort = soak ? Number(process.env.CSPL_TEST_OBS_PORT) : 0
  port = obsPort || (await freePort())
  await runAcceptance(async () => {
    if (!soak && !process.argv.includes('--integration')) {
      await verifyStartupFailure()
      await run('schedule', pasteSchedule)
    }
    if (!soak) {
      await isolation(port, startScenario)
      const fresh = await fixture()
      const previous = root
      root = fresh
      console.log('evidence', root)
      await seed(fresh)
      await damagedSecret(fresh)
      await run('integration', integration)
      root = await fixture()
      await seedHolding(root)
      await run('holding', async a => {
        await verifyHoldingArt(a, root)
        await verifyLargeHistory(a)
      })
      if (!process.argv.includes('--integration')) await readFile(path.join(previous, 'data/state.json'))
    } else {
      await seed(root)
      await run('soak', endurance)
    }
    if (build) assert.equal(sha256(asar), build.asarSha256, '验收期间 app.asar 已变更')
    const reportRoot = await reportPerfBaseline(build)
    console.log(JSON.stringify({ ok: true, soak, root: reportRoot }))
  })
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) await main()
