import assert from 'node:assert/strict'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { PNG } from 'pngjs'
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

async function redClip(page) {
  return page.evaluate(async () => {
    const canvas = document.createElement('canvas')
    canvas.width = 320
    canvas.height = 180
    const ctx = canvas.getContext('2d')
    const stream = canvas.captureStream(12)
    const recorder = new MediaRecorder(stream, { mimeType: 'video/webm;codecs=vp8' })
    const clip = new Promise((resolve, reject) => {
      recorder.ondataavailable = e => resolve(e.data)
      recorder.onerror = e => reject(e.error)
    })
    recorder.start()
    const end = performance.now() + 2000
    while (performance.now() < end) {
      ctx.fillStyle = '#e02020'
      ctx.fillRect(0, 0, canvas.width, canvas.height)
      await new Promise(requestAnimationFrame)
    }
    recorder.stop()
    stream.getTracks().forEach(track => track.stop())
    return Array.from(new Uint8Array(await (await clip).arrayBuffer()))
  })
}

export async function verifyHoldingArt(a, root) {
  const { w, call, action, ack, log } = a
  const page = await a.openOutput()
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
  await w.getByRole('button', { name: 'PGM 对比' }).click()
  for (const screen of [page, w.locator('.screen[title="当前输出版本"]')]) {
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
  await capture('default')
  await captureWithSlowAsset('default', '/holding/cspl-holding-masks.svg')

  const bytes = Buffer.from(await redClip(page))
  await writeFile(join(root, 'data/assets/videos/red.webm'), bytes)
  const { studio, revision } = await call('studio')
  studio.book.events[0].profile.media.videos = [{
    id: 'red', name: 'red.webm', url: '/assets/videos/red.webm', mimeType: 'video/webm',
    sizeBytes: bytes.length, visible: true, muted: true,
  }]
  const saved = await call('studio', { studio, revision }, 'PUT')
  await action('break')
  await ack('holding video')
  await page.waitForFunction(() => document.querySelector('#holding-video-host video')?.currentTime > 0.1)
  await output('holding-video', 'video')
  await capture('default')
  await call('mixer', { action: 'stop:video', revision: saved.revision, epoch: saved.epoch })
  await page.locator('#holding-video-host video').waitFor({ state: 'detached' })
  await output('holding-stopped', 'default')
  await action('emergency')
}
