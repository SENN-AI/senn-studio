import assert from 'node:assert/strict'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { PNG } from 'pngjs'
import { until } from './desktop-harness.mjs'
import { migrate, scene } from '../src/director/model.ts'
import { createReadyState } from '../tests/fixtures.ts'

export async function seedHolding(root) {
  const state = createReadyState()
  const studio = migrate(state)
  const live = { ...state.live, ...scene(studio, state.draft, 'break'), revision: 3, visible: false }
  delete live.season
  live.brand = { ...live.brand, custom: true, background: '/assets/teal.png' }
  const image = new PNG({ width: 16, height: 16 })
  image.data.fill(Buffer.from([0, 200, 240, 255]))
  await mkdir(join(root, 'data/assets/videos'), { recursive: true })
  await writeFile(join(root, 'data/assets/teal.png'), PNG.sync.write(image))
  await writeFile(join(root, 'data/state.json'), JSON.stringify({
    ...state, schema: 1, studio, studioRevision: 1, history: {}, live,
  }))
}

export function holdingPixels(bytes, mode) {
  const { width, height, data } = PNG.sync.read(bytes)
  assert.deepEqual([width, height], [1920, 1080])
  // Average patches inside the artwork, away from text layout, timers and edges.
  function rgb(x, y, w = 20, h = 20) {
    const sum = [0, 0, 0]
    for (let j = y; j < y + h; j++)
      for (let i = x; i < x + w; i++)
        for (let c = 0; c < 3; c++) sum[c] += data[(j * width + i) * 4 + c]
    return sum.map(v => Math.round(v / (w * h)))
  }
  const emblem = rgb(90, 151, 165, 150)[0]
  const patches = [rgb(500, 140), rgb(1850, 151), rgb(830, 372), rgb(1436, 416)]
  const [word, season, left, right] = patches.map(([r]) => r)
  const samples = { mode, emblem, patches }
  const diagnostic = message => message + ' ' + JSON.stringify(samples)
  if (mode === 'custom') {
    assert(emblem < 25 && word < 30 && season < 30, diagnostic('Unexpected CSPL artwork'))
    assert(patches.every(([r, , b]) => b - r > 18), diagnostic('Missing custom background'))
  } else if (mode === 'video') {
    assert(emblem > 55 && patches.every(([r, g, b]) => r > 160 && g < 80 && b < 80), diagnostic('Video coverage'))
  } else {
    samples.highlights = [rgb(925, 665)[0], rgb(1530, 725)[0]]
    samples.storm = rgb(1090, 810)[0]
    assert(emblem > 55 && word > 130 && season > 130, diagnostic('Missing emblem, wordmark or season'))
    assert(left < 55 && right < 55, diagnostic('Missing silhouettes over the lettering'))
    assert(samples.highlights.every(r => r > 55), diagnostic('Missing figure highlights'))
    assert(samples.storm > 32, diagnostic('Missing storm background'))
  }
  return samples
}

// Pre-encode the silent fixture so the output page only needs to play video.
// ffmpeg -f lavfi -i color=red:s=320x180:r=2:d=8 -an -c:v libvpx -threads 1 -map_metadata -1 -flags:v +bitexact -fflags +bitexact red.webm
const redClip = Buffer.from(`
GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQJChYECGFOAZwEAAAAAAAQYEU2bdLpNu4tTq4QVSalmU6yBoU27i1OrhBZU
rmtTrIHGTbuMU6uEElTDZ1OsggEjTbuMU6uEHFO7a1OsggQC7AEAAAAAAABZAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAVSalmoCrXsYMPQkBNgIRM
YXZmV0GETGF2ZkSJiEC/QAAAAAAAFlSua9iuAQAAAAAAAE/XgQFzxYgAAAAAAAAAAZyBACK1nIN1bmSIgQCGhVZfVlA4g4EBI+OD
hB3NZQDgkbCCAUC6gbSagQJVsIRVuYEBVe6BAOwBAAAAAAAAAgAAElTDZ9Bzc81jwItjxYgAAAAAAAAAAWfImEWjh0VOQ09ERVJE
h4tMYXZjIGxpYnZweGfIoUWjiERVUkFUSU9ORIeTMDA6MDA6MDguMDAwMDAwMDAwAB9DtnVB3+eBAKNApIEAAIDQDwCdASpAAbQA
AEcIhYWIhYSIAgICdaoD+AP6Aga2pPcGgWSfa9ubJzh7Jzh7Jzh7Jzh7Jzh7Jzh7Jzh7Jzh7Jzh7Jzh7Jzh7Jzh7Jzh7Jzh7Jzh7
Jzh7Jzh7Jzh7Jzh7Jzh7Jzh7Jzh7Jzh7Jzh7Jzh7Jzh7Jzh7Jzh7Jzh7Jzh7Jzh7Jy4A/v1u8//jmTcwxP+Obf/xYTwOKMj/8VEA
o52BAfQAsQIABRCsABgAGFgv9AAIgAQzX61yT5WAAKOdgQPoALECAAUQrAAYABhYL/QACIAEM1+tck+VgACjnYEF3ACxAgAFEKwA
GAAYWC/0AAiABDNfrXJPlYAAo52BB9AAsQIABRCsABgAGFgv9AAIgAQzX61yT5WAAKOdgQnEALECAAUQrAAYABhYL/QACIAEM1+t
ck+VgACjnYELuACxAgAFEKwAGAAYWC/0AAiABDNfrXJPlYAAo5yBDawAkQIABRAQFGAAYWC/0AAiABDNfrXJPlYAo52BD6AAsQIA
BRCsABgAGFgv9AAIgAQzX61yT5WAAKOdgRGUALECAAUQrAAYABhYL/QACIAEM1+tck+VgACjnYETiACxAgAFEKwAGAAYWC/0AAiA
BDNfrXJPlYAAH0O2dUCf54IVfKOdgQAAALECAAUQrAAYABhYL/QACIAEM1+tck+VgACjnYEB9ACxAgAFEKwAGAAYWC/0AAiABDNf
rXJPlYAAo52BA+gAsQIABRCsABgAGFgv9AAIgAQzX61yT5WAAKOdgQXcALECAAUQrAAYABhYL/QACIAEM1+tck+VgACjnYEH0ACx
AgAFEKwAGAAYWC/0AAiABDNfrXJPlYAAHFO7a5G7j7OBALeK94EB8YIBePCBAw==
`, 'base64')

export async function verifyHoldingArt(a, root) {
  const { w, call, action, ack, log } = a
  const page = await a.openOutput()
  for (const path of ['/render/live', '/assets/teal.png']) {
    const response = await page.request.get(a.origin + path)
    assert.equal(response.status(), 200)
    assert.equal(response.headers()['cache-control'], 'no-store', path)
  }
  async function output(label, mode) {
    const bytes = await page.screenshot({ path: join(root, label + '.png') })
    await log('holding-output', { label, ...holdingPixels(bytes, mode) })
  }
  async function capture(mode) {
    const name = await w.evaluate(() => window.director.command('export', 'live'))
    assert.match(name, /^CSPL-live-\d+\.png$/)
    const bytes = await readFile(join(root, 'exports', name))
    assert.deepEqual(bytes.subarray(0, 4), Buffer.from([0x89, 0x50, 0x4e, 0x47]))
    const samples = holdingPixels(bytes, mode)
    await log('holding-export', { name, ...samples })
    return samples.patches
  }
  async function captureOnSmallScreen(reference) {
    const dimensions = () =>
      Promise.all([w, page].map(p => p.evaluate(() => [innerWidth, innerHeight, devicePixelRatio])))
    const probe = await a.app.evaluateHandle(({ app, BrowserWindow }, origin) => {
      const main = BrowserWindow.getAllWindows().find(win => win.webContents.getURL() === origin + '/studio')
      const zoom = main.webContents.getZoomFactor()
      main.webContents.setZoomFactor(1.25)
      const state = { windows: 0, shown: false }
      function constrain(_, win) {
        state.windows++
        if (!win.webContents.isOffscreen()) return
        win.setContentSize(1024, 768)
        state.host = win.getContentSize()
        state.shown = win.isVisible()
        win.once('show', () => { state.shown = true })
        win.webContents.once('did-start-loading', () => { state.muted = win.webContents.isAudioMuted() })
        win.webContents.once('did-finish-load', () => {
          state.live = win.webContents.getURL() === origin + '/studio?capture=live'
          state.zoom = win.webContents.getZoomFactor()
        })
        win.once('closed', () => { state.closed = true })
      }
      app.on('browser-window-created', constrain)
      return {
        state,
        restore() {
          app.off('browser-window-created', constrain)
          main.webContents.setZoomFactor(zoom)
        },
      }
    }, a.origin)
    try {
      const before = await dimensions()
      const patches = await capture('custom')
      const info = await probe.evaluate(p => p.state)
      await log('holding-small-screen', { ...info, before })
      assert.equal(info.windows, 1)
      assert(info.host[0] > 0 && info.host[0] <= 1024 && info.host[1] > 0 && info.host[1] <= 768)
      assert.equal(Math.round(info.zoom * 100), 125)
      assert(info.muted && !info.shown && info.closed && info.live)
      assert.deepEqual(await dimensions(), before)
      // A zoomed crop can retain teal at every point but shift the gradient.
      assert(patches.every(([, , b], i) => Math.abs(b - reference[i][2]) <= 2), 'Export gradient shifted')
    } finally {
      await probe.evaluate(p => p.restore())
      await probe.dispose()
    }
  }
  async function captureWithSlowAsset(mode, path) {
    // Delay only the export window's real CSS image request, never the screenshot.
    const probe = await a.app.evaluateHandle(({ session }, path) => {
      const state = { requests: 0 }
      session.defaultSession.webRequest.onBeforeRequest((request, next) => {
        if (!request.webContents?.isOffscreen() || new URL(request.url).pathname !== path) return next({})
        state.requests++
        setTimeout(() => next({}), 350)
      })
      return state
    }, path)
    try {
      await capture(mode)
      assert(await probe.evaluate(state => state.requests > 0), 'Slow asset was not requested')
    } finally {
      await a.app.evaluate(({ session }) => session.defaultSession.webRequest.onBeforeRequest(null))
      await probe.dispose()
    }
  }
  await action('show')
  const { live } = await ack('schema 1 holding')
  assert(live.visible && live.revision === 3 && !('season' in live))
  const program = w.locator('[data-monitor=program]')
  for (const screen of [page, program]) {
    const holding = screen.locator('.custom-brand .holding-screen')
    await holding.waitFor()
    assert.doesNotMatch(await holding.innerText(), /CSPL|S15/)
  }
  await page.evaluate(async () => {
    const image = new Image()
    image.src = '/assets/teal.png'
    await image.decode()
  })
  await output('holding-custom', 'custom')
  const reference = await capture('custom')
  await captureWithSlowAsset('custom', '/assets/teal.png')
  await captureOnSmallScreen(reference)

  await action('break')
  await ack('default holding')
  await page.locator('.holding-figures').waitFor()
  await page.evaluate(async () => {
    await Promise.all([...document.images].map(image => image.decode()))
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  })
  await output('holding-default', 'default')
  for (const layer of layers) await verifyMask(page, log, layer)
  await capture('default')
  await captureWithSlowAsset('default', '/holding/cspl-holding-masks.svg')

  await writeFile(join(root, 'data/assets/videos/red.webm'), redClip)
  const { studio, revision } = await call('studio')
  studio.book.events[0].profile.media.videos = [{
    id: 'red', name: 'red.webm', url: '/assets/videos/red.webm', mimeType: 'video/webm',
    sizeBytes: redClip.length, visible: true, muted: true,
  }]
  const saved = await call('studio', { studio, revision }, 'PUT')
  await action('break')
  const firstVideo = await ack('holding video')
  await page.waitForFunction(() => document.querySelector('#holding-video-host video')?.currentTime > 0.1)
  await output('holding-video', 'video')
  await until(async () => {
    const { media, videoUrl } = await a.monitor()
    return media?.channels.video?.id === 'red' && videoUrl === '/assets/videos/red.webm'
  }, '核对输出页当前视频与实时窗素材')
  for (const pane of [program]) {
    await until(async () => pane.locator('#holding-video-host video').evaluateAll(nodes =>
      nodes.length === 1 && nodes[0].muted && !nodes[0].paused && nodes[0].currentTime > 0.1),
    '实时画面应静音跟播中场视频')
  }
  assert.equal(await w.locator('[data-monitor=preview] video').count(), 0)
  // This eight-second clip repeats with the same ID. Position alone can move
  // through seeks on a paused monitor, so verify continuous playback as well.
  for (const cycle of [2, 3]) {
    await page.waitForFunction(() => document.querySelector('#holding-video-host video')?.currentTime > 6, null, { timeout: 12000 })
    await page.waitForFunction(() => document.querySelector('#holding-video-host video')?.currentTime < 2, null, { timeout: 5000 })
    const times = await until(async () => {
      const [output, ...mirrors] = await Promise.all([page, program].map(pane =>
        pane.locator('#holding-video-host video').evaluateAll(nodes => {
          const video = nodes[0]
          if (nodes.length === 1 && !video.paused && !video.ended) return { time: video.currentTime, muted: video.muted }
        })))
      if (!output || output.time < 0.5 || output.time > 3) return
      if (mirrors.every(m => m?.muted && Math.abs(m.time - output.time) < 0.75)) return { output, mirrors }
    }, '中场视频循环跟播 ' + cycle, 4000)
    const current = await ack('holding video cycle ' + cycle)
    assert.equal(current.signal, firstVideo.signal)
    assert.equal(current.live.revision, firstVideo.live.revision)
    assert.equal(current.media?.channels.video?.id, 'red')
    await log('holding-video-cycle', { cycle, ...times, signal: current.signal, revision: current.live.revision })
  }
  await capture('default')
  await call('mixer', { action: 'stop:video', revision: saved.revision, epoch: saved.epoch })
  await page.locator('#holding-video-host video').waitFor({ state: 'detached' })
  await program.locator('video').waitFor({ state: 'detached' })
  assert.equal((await a.monitor()).videoUrl, undefined)
  await output('holding-stopped', 'default')
  await action('emergency')
}

// Rebuild from the designer's SVG in the same browser used for pixel checks.
// After editing the SVG: node --import tsx scripts/verify-holding-art.mjs --write-mask
const layers = [
  { name: 'storm', ids: ['storm'], selector: '.holding-storm' },
  { name: 'ink', ids: ['wordmark', 'season'], selector: '.holding-wordmark svg' },
  { name: 'foreground', ids: ['print', 'figures'], selector: '.holding-figures' },
]

async function renderMask(page, ids) {
  const svg = await readFile(new URL('../public/holding/cspl-holding-masks.svg', import.meta.url), 'utf8')
  const png = await page.evaluate(async ({ source, ids }) => {
    const url = URL.createObjectURL(new Blob([source], { type: 'image/svg+xml' }))
    try {
      const canvas = document.createElement('canvas')
      canvas.width = 1920
      canvas.height = 1080
      for (const id of ids) {
        const image = new Image()
        image.src = url + '#' + id
        await image.decode()
        canvas.getContext('2d').drawImage(image, 0, 0)
      }
      return canvas.toDataURL('image/png').split(',')[1]
    } finally {
      URL.revokeObjectURL(url)
    }
  }, { source: svg, ids })
  return PNG.sync.read(Buffer.from(png, 'base64'))
}

async function verifyMask(page, log, { name, ids, selector }) {
  const expected = await renderMask(page, ids)
  const mask = await page.locator(selector).evaluate(el => getComputedStyle(el).maskImage)
  const url = /^url\("(.+\.png)"\)$/.exec(mask)?.[1]
  assert(url && new URL(url).origin === new URL(page.url()).origin, '输出页未使用本地遮罩 ' + name)
  const response = await page.request.get(url)
  assert.match(response.headers()['cache-control'], /private.*immutable/)
  const actual = PNG.sync.read(await response.body())
  assert.equal(actual.width, 1920)
  assert.equal(actual.height, 1080)
  assert.equal(actual.data.length, expected.data.length)
  let difference = 0
  for (let i = 3; i < actual.data.length; i += 4)
    difference += Math.abs(actual.data[i] - expected.data[i])
  const mean = difference / (actual.width * actual.height)
  await log('holding-mask', { name, mean })
  assert(mean < 0.5, '中场遮罩与 SVG 不一致，请重新生成 ' + name)
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url && process.argv.includes('--write-mask')) {
  const { chromium } = await import('playwright')
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage({ offline: true })
    for (const { name, ids } of layers) {
      const image = await renderMask(page, ids)
      assert(image.data.some((byte, i) => i % 4 === 3 && byte > 240), '空遮罩 ' + name)
      await writeFile(new URL('../src/director/holding-' + name + '.png', import.meta.url), PNG.sync.write(image))
    }
  } finally {
    await browser.close()
  }
}
