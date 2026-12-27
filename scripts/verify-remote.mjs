import { firefox } from 'playwright'
import { createHash } from 'node:crypto'
import { PNG } from 'pngjs'
import jsQR from 'jsqr'
import { lab } from './remote-lab.mjs'
import { unlink } from 'node:fs/promises'
import { get } from 'node:https'
import { once } from 'node:events'
import { WebSocket } from 'ws'
import { setTimeout as sleep } from 'node:timers/promises'
import path from 'node:path'
import assert from 'node:assert/strict'
import { fixture, seed, launch, freePort, until } from './desktop-harness.mjs'

const root = await fixture()
console.log('evidence', root)
const auto = process.argv.includes('--auto')
const { cert, ca, executablePath, loopback, stats, close } = await lab(auto)
try {
  await verify()
} finally {
  await close()
  if (auto) await unlink(root + '.profile/remote-identity.json').catch(e => { if (e.code !== 'ENOENT') throw e })
}
async function verify() {
await seed(root)
const a = await launch(root, await freePort(), process.env.CSPL_TEST_EXECUTABLE)
const { w, log, call, monitor, action } = a
const button = (page, name) => page.getByRole('button', { name, exact: typeof name === 'string' })
const pc = (name) => button(w, name).click()
const remote = () => call('remote')
const screenshot = (page, name) =>
  page.screenshot({
    path: path.join(root, name + '.png'),
    fullPage: page !== w,
    mask: page === w ? [w.locator('.remote-access :is(svg,strong,small)')]
      : ['paired', 'error'].includes(name) ? [page.locator('strong')] : [],
    maskColor: '#292929',
  })
const rejectRotation = async (version) =>
  assert.equal((await a.raw('remote', { action: 'rotate', version })).status, 409)
async function scan(name) {
  await w.locator('.remote-access svg').waitFor()
  await w.locator('.remote-access svg').scrollIntoViewIfNeeded()
  await w.evaluate(async () => {
    await document.fonts.ready
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
  })
  const image = PNG.sync.read(await w.screenshot())
  const url = jsQR(new Uint8ClampedArray(image.data), image.width, image.height)?.data
  const current = await remote()
  assert(url && url === current.qr)
  if (auto) assert.match(new URL(url).hostname, /^[a-f0-9]{32}\.senn\.test$/)
  else assert.equal(new URL(url).hostname, '127.0.0.1')
  await screenshot(w, name)
  await log('decoded', {
    name, version: current.version, seconds: current.seconds,
    sha256: createHash('sha256').update(url).digest('hex'),
  })
  return url
}
async function waitForRotation(initial, old, since, signal) {
  const operations = []
  const record = (req) => {
    if (req.method() === 'POST' && req.url() === a.origin + '/api/remote') {
      operations.push(req.postDataJSON().action)
    }
  }
  w.on('request', record)
  try {
    const fresh = await until(async () => {
      await sleep(250)
      const r = await remote()
      assert(r.enabled && r.ready && !r.phone)
      if (r.qr && r.qr !== old) return r
      assert.equal(r.version, initial.version)
      if (!r.qr) assert(r.canRotate)
    }, '可见的等待扫码面板自动换码', 70000)
    const elapsedMs = Date.now() - since
    assert(elapsedMs >= (initial.seconds - 1) * 1000 && fresh.seconds >= 55)
    assert.equal(fresh.version, initial.version + 1)
    assert.deepEqual(operations, ['rotate'])
    await w.locator('.remote-access span').filter({ hasText: /剩余 (5\d|60) 秒/ }).waitFor()
    const output = await a.ack('after automatic QR rotation')
    assert(output.live.visible && output.signal === signal)
    await log('automaticRotation', { elapsedMs, initialSeconds: initial.seconds, operations, outputSignal: signal })
  } finally {
    w.off('request', record)
  }
}
const request = (url, anchor) =>
  new Promise((resolve, reject) => {
    get(url, { ca: anchor, ...loopback }, (res) => {
      res.resume()
      resolve(res.statusCode)
    }).on('error', reject)
  })
async function join(url, auth, origin = new URL(url).origin) {
  const ws = new WebSocket(origin.replace('https:', 'wss:') + '/control', { origin, ca, ...loopback })
  await once(ws, 'open')
  ws.send(JSON.stringify(auth))
  return ws
}
async function protocol() {
  const qr = (await remote()).qr
  const claim = new URL(qr).hash.slice(1)
  const denied = await join(qr, { claim })
  await once(denied, 'message')
  denied.send(JSON.stringify({ seq: 1, action: 'matchup' }))
  assert.equal((await once(denied, 'close'))[0], 4003)
  const pending = await remote()
  assert.equal((await a.raw('remote', { action: 'refresh', version: pending.version })).status, 409)
  assert.equal((await remote()).phone.id, pending.phone.id)
  await call('remote', { action: 'revoke', version: pending.version, id: pending.phone.id })
  const fresh = await call('remote', { action: 'refresh', version: (await remote()).version })
  const phone = await join(fresh.qr, { claim: new URL(fresh.qr).hash.slice(1) })
  const inbox = []
  phone.on('message', (raw) => inbox.push(JSON.parse(String(raw))))
  const receive = (type, seq) =>
    until(
      () => {
        const index = inbox.findIndex((p) => p.type === type && (!seq || p.seq === seq))
        if (index !== -1) return inbox.splice(index, 1)[0]
      },
      type + seq,
      2500,
    )
  const { key } = await receive('joined')
  const info = await remote()
  const grant = {
    action: 'approve',
    version: info.version,
    id: info.phone.id,
    scope: info.current.scope,
    revision: info.revision,
  }
  assert.equal((await a.raw('remote', { ...grant, revision: grant.revision + 1 })).status, 409)
  assert.equal((await a.raw('remote', { ...grant, scope: 'changed' })).status, 409)
  assert.equal((await remote()).phone.approved, false)
  await call('remote', grant)
  const state = await receive('state')
  assert.equal(state.confirmed, true)
  assert(!JSON.stringify(state).includes('/assets/'))
  assert.equal(state.next, undefined)
  const heartbeat = setInterval(() => phone.send(JSON.stringify({ type: 'ping' })), 300)
  try {
    function send(seq, action, s = state) {
      phone.send(JSON.stringify({ seq, action, generation: s.generation, pulse: s.pulse }))
    }
    for (const [i, name] of ['custom:go', 'obs:connect', 'next', 'show', 'restore', 'mixer'].entries()) {
      send(i + 1, name)
      await receive('reject', i + 1)
    }
    await sleep(1550)
    send(7, 'matchup')
    await receive('reject', 7)
    const latest = () => inbox.findLast((p) => p.type === 'state')
    const prior = latest()
    await action('emergency')
    send(8, 'matchup', prior)
    await receive('reject', 8)
    await until(() => latest()?.confirmed && latest().generation !== prior.generation, 'desktop precedence')
    const current = latest()
    send(9, 'matchup', current)
    send(9, 'matchup', current)
    send(10, 'emergency', current)
    send(11, 'break', current)
    await receive('received', 9)
    await receive('reject', 9)
    await receive('received', 10)
    await receive('reject', 11)
    await a.ack('concurrent emergency')
    assert(!(await monitor()).live.visible)
    const grantState = await remote()
    const closed = once(phone, 'close')
    await call('remote', { action: 'revoke', id: grantState.phone.id, version: grantState.version })
    await closed
    const stolen = await join(qr, { resume: key })
    assert.equal((await once(stolen, 'close'))[0], 4001)
    await log('protocol', {
      unauthorized: true,
      wrongScope: true,
      deniedActions: 6,
      expiredPulse: true,
      desktopPriority: true,
      duplicate: true,
      preemption: true,
      resumeDenied: true,
    })
  } finally {
    clearInterval(heartbeat)
    phone.terminate()
  }
}
async function test() {
  let out = await a.openOutput()
  assert.deepEqual(await remote(), { enabled: false, starting: false })
  assert.equal((await fetch(a.origin + '/api/remote')).status, 403)
  await action('matchup')
  const previous = await a.ack('original matchup')
  const editing = await call('studio')
  const current = editing.studio.book.events[0]
  current.matches.find((m) => m.id === current.currentId).teamA.name = 'Updated'
  current.profile.media.channels.victory.volume = 25
  current.profile.media.playlists.victory[0].muted = true
  await call('studio', { revision: editing.revision, studio: editing.studio }, 'PUT')
  await pc('设置')
  await w.locator('#setting-6 > summary').click()
  await pc('开启遥控')
  const initial = await until(
    async () => {
      const r = await remote()
      if (!r.enabled && !r.starting) console.log((await w.locator('#setting-6').innerText()).slice(0, 160))
      return r.enabled && r.qr && r
    },
    'HTTPS 启动',
    auto ? 45000 : 3500,
  )
  const since = Date.now()
  const old = await scan('desktop-first')
  assert(old === initial.qr && initial.seconds >= 55 && !initial.canRotate)
  await rejectRotation(initial.version)
  if (auto) await waitForRotation(initial, old, since, previous.signal)
  else {
    await pc('刷新二维码')
    await until(async () => (await remote()).qr !== old, '刷新')
  }
  const url = await scan('desktop-replacement')
  assert(url !== old)
  await rejectRotation(initial.version)
  const { origin, hash } = new URL(url)
  if (auto) {
    const s = await stats()
    assert.equal(s.orders, 1)
    assert.equal(s.issued, 1)
    assert.equal(s.validated, 1)
    assert.deepEqual(s.dns.map(row => row.type), ['A'])
    await log('automatic', s)
  }
  await assert.rejects(request(origin), /certificate|issuer|verify/i)
  for (const route of [
    '/api/studio',
    '/api/action',
    '/api/remote',
    '/render/live',
    '/assets/pause.wav',
    '/socket.io/',
  ])
    assert.equal(await request(origin + route, ca), 404)
  assert.equal(await request(origin, ca), 200)
  const invalid = await join(old, { claim: new URL(old).hash.slice(1) })
  assert.equal((await once(invalid, 'close'))[0], 4001)
  await log('oldTicket', { rejected: 4001, automatic: auto })
  const bad = new WebSocket(origin.replace('https:', 'wss:') + '/control', {
    origin: 'https://localhost',
    ...loopback,
    ca,
  })
  await assert.rejects(once(bad, 'open'))
  await log('transport', {
    origin,
    isolated: true,
    privateApi: false,
    untrustedRejected: true,
    wrongOriginRejected: true,
  })
  const ctx = await firefox.launchPersistentContext(path.join(cert, 'profile'), {
    executablePath,
    firefoxUserPrefs: auto ? { 'network.dns.localDomains': new URL(url).hostname, 'network.trr.mode': 5,
      'network.proxy.type': 0, 'network.dns.disableIPv6': true } : {},
    viewport: { width: 390, height: 844 },
    hasTouch: true,
  })
  const page = ctx.pages()[0]
  page.setDefaultTimeout(5000)
  page.on('pageerror', (e) => a.errors.push(e))
  try {
    await page.goto(url).catch(() => { throw Error('手机浏览器无法打开已解码的地址') })
    await page.getByText('手机已扫码').waitFor()
    assert.equal(new URL(page.url()).hash, '')
    const code = (await page.locator('strong').innerText()).replace(/\s/g, '')
    const pending = await remote()
    assert(/^\d{6}$/.test(code) && code === pending.phone.code)
    await rejectRotation(pending.version)
    await sleep(1600)
    const waiting = await remote()
    assert(!waiting.qr && !waiting.canRotate && waiting.phone.id === pending.phone.id)
    assert(waiting.seconds < pending.seconds)
    assert.equal(await page.locator('.deck').count(), 0)
    await screenshot(page, 'paired')
    const replay = await join(url, { claim: hash.slice(1) })
    assert.equal((await once(replay, 'close'))[0], 4001)
    await pc('允许控本场')
    const key = (name) => button(page, name)
    const tap = (name) => key(name).tap()
    const ready = async () => page.locator('.screen span').filter({ hasText: '已确认' }).waitFor()
    await page.locator('.screen').waitFor()
    const approved = await remote()
    await rejectRotation(approved.version)
    assert(!approved.qr && !approved.canRotate && approved.phone.approved && approved.phone.id === pending.phone.id)
    await page.getByText('此前版本').waitFor()
    assert.equal((await monitor()).live.match.teamA.name, previous.live.match.teamA.name)
    assert.equal(await page.locator('output').innerText(), '暂停 100% / 胜局 25%')
    await screenshot(page, 'approved')
    await log('pair', { matched: true, duplicatesDenied: true, pendingPreserved: true, approvedPreserved: true })
    await tap('对阵')
    await until(async () => (await monitor()).live.match.teamA.name === 'Updated', '上屏')
    await page.getByText('输出已确认', { exact: true }).waitFor()
    await screenshot(out, 'matchup')
    const original = await call('studio')
    const apply = async (name) => {
      const before = (await monitor()).signal
      await tap(name)
      await until(async () => (await monitor()).signal > before, 'action ' + name)
      await ready()
      const info = await monitor()
      assert.equal(info.signal, info.receipt?.signal)
      return info
    }
    assert.equal(await key(/下一场/).count(), 0)
    assert(await key('对阵').isDisabled())
    assert.equal((await apply('地图 BP')).live.template, 'bp')
    const holding = await apply('中场')
    assert.equal(holding.live.template, 'holding')
    assert.equal((await apply('+ 1 分')).clock.remainingSeconds, holding.clock.remainingSeconds + 60)
    assert.equal((await apply('− 1 分')).clock.remainingSeconds, holding.clock.remainingSeconds)
    assert.equal((await apply('开始计时')).clock.status, 'running')
    assert.equal((await apply('暂停计时')).clock.status, 'paused')
    const start = await apply('继续计时')
    for (const [width, height] of [
      [320, 568],
      [667, 375],
      [390, 844],
    ]) {
      await page.setViewportSize({ width, height })
      const layout = await page.evaluate(() => ({
        overflow: document.documentElement.scrollWidth - innerWidth,
        panic: document.querySelector('footer button').getBoundingClientRect().bottom <= innerHeight,
        keys: document.querySelector('.keys').getBoundingClientRect().bottom <= innerHeight,
      }))
      await screenshot(page, 'phone-' + width)
      await log('layout', { width, height, ...layout })
      assert.deepEqual(layout, { overflow: 0, panic: true, keys: true })
    }
    await page.emulateMedia({ reducedMotion: 'reduce' })
    assert.equal(await page.locator('article').evaluate((e) => getComputedStyle(e).animationName), 'none')
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    assert.equal((await apply('播暂停曲')).media.channels.pause.state, 'playing')
    const slider = page.locator('input')
    await slider.press('ArrowLeft')
    await until(async () => (await page.locator('output').innerText()) === '99%', 'volume')
    await ready()
    const victory = await apply('播胜局曲')
    assert(!victory.media.channels.pause && victory.media.channels.victory)
    await apply('停胜局曲 · 静音')
    await apply('播暂停曲')
    const game = await apply(/^进游戏/)
    assert(!game.live.visible && !game.media.channels.pause)
    assert.equal(game.clock.endsAt, start.clock.endsAt)
    async function hold(name) {
      const rect = await key(name).boundingBox()
      await page.mouse.move(rect.x + 10, rect.y + 10)
      await page.mouse.down()
    }
    await hold('对阵')
    await action('emergency')
    await key(/^已急停/).waitFor()
    await page.keyboard.press('Shift')
    await page.mouse.up()
    await page.getByText(/状态已变/).waitFor()
    assert(!(await monitor()).live.visible)
    await apply('对阵')
    await apply('播胜局曲')
    await hold('停胜局曲 · 静音')
    await key('播胜局曲').waitFor({ timeout: 7000 })
    await page.mouse.up()
    await sleep(250)
    assert(!(await monitor()).media.channels.victory)
    const second = await out.context().browser().newPage()
    await second.route('**/assets/pause.wav', (route) => route.abort())
    await second.goto(a.origin + '/render/live')
    await until(async () => (await monitor()).connected === 2, 'two outputs')
    await ready()
    await tap('播暂停曲')
    await page.getByText('输出状态未知').waitFor()
    assert((await monitor()).media.channels.pause)
    await tap(/^急停/)
    await ready()
    await second.close()
    await out.route('**/assets/pause.wav', (route) => route.abort())
    await apply('对阵')
    await tap('播暂停曲')
    await page.getByText('输出状态未知').waitFor()
    await pc('允许切下场')
    await until(async () => (await remote()).allowed, 'authorized while media failed')
    await sleep(450)
    assert.equal(await page.locator('button:enabled').count(), 1)
    await pc('取消下场授权')
    await sleep(450)
    assert.equal(await page.locator('button:enabled').count(), 1)
    await tap(/^急停/)
    await ready()
    await tap('地图 BP')
    await page.getByText(/媒体播放未确认/).waitFor()
    await tap(/^急停/)
    await ready()
    await out.unroute('**/assets/pause.wav')
    await log('mediaFailure', { unknownAfterPermissionChange: true, bpFailed: true, trackMuted: true })
    await action('opening')
    await action('emergency')
    await key(/^已急停/).waitFor()
    await call('clock', { action: 'infinite' })
    await page.getByText('∞').waitFor()
    await call('clock', { action: 'start', seconds: 7200 })
    await apply('中场')
    const longTimer = (await apply('+ 1 分')).clock
    assert(longTimer.remainingSeconds > 7200)
    await apply(/^进游戏/)
    await log('interlocks', {
      oldVersion: true,
      pressInterrupted: true,
      naturalEnd: true,
      multipleOutputs: true,
      hiddenCard: true,
      longClock: true,
    })
    await log('control', { bp: true, timer: true, cues: true, game: true })
    await page.evaluate(() => {
      const times = (window.samples = [])
      let sample
      document.addEventListener(
        'pointerdown',
        (e) => {
          if (e.target.closest('.keys button')) {
            sample = { start: performance.now() }
            times.push(sample)
          }
        },
        true,
      )
      const status = document.querySelector('footer p')
      new MutationObserver(() => {
        if (!sample) return
        const t = performance.now() - sample.start
        if (status.textContent === '发送中') sample.feedback = t
        if (status.textContent.startsWith('电脑已接收')) sample.accepted = t
        if (status.textContent === '输出已确认') {
          sample.confirmed = t
          sample = null
        }
      }).observe(status, { subtree: true, childList: true, characterData: true })
    })
    for (let i = 0; i < 20; i++) await apply(i % 2 ? /^进游戏/ : '对阵')
    const samples = await page.evaluate(() => window.samples)
    assert.equal(samples.length, 20)
    assert(
      samples.every(
        (x) => Number.isFinite(x.feedback) && Number.isFinite(x.accepted) && Number.isFinite(x.confirmed),
      ),
      JSON.stringify(samples),
    )
    const p95 = (k) => samples.map((x) => x[k]).sort((x, y) => x - y)[Math.ceil(0.95 * samples.length) - 1]
    await log('latency', {
      n: samples.length,
      p95FeedbackMs: p95('feedback'),
      p95ReceivedMs: p95('accepted'),
      p95ConfirmedMs: p95('confirmed'),
      samples,
    })
    await pc('允许切下场')
    assert((await key(/下一场/).boundingBox()).height >= 44)
    await tap(/下一场/)
    await key('播下场对阵').waitFor()
    await screenshot(page, 'next')
    await pc('取消下场授权')
    await key('播下场对阵').waitFor({ state: 'hidden' })
    await pc('允许切下场')
    await tap(/下一场/)
    await key('播下场对阵').waitFor()
    const stop = await apply(/^急停/)
    assert(!stop.live.visible)
    assert.equal(stop.clock.endsAt, longTimer.endsAt)
    assert.equal(await key('播下场对阵').count(), 0)
    await apply('对阵')
    await tap(/下一场/)
    await tap('留在本场')
    await tap(/下一场/)
    const crossed = await apply('播下场对阵')
    assert(crossed.live.visible && crossed.live.match.id !== original.live.match.id)
    const saved = await call('studio')
    assert.deepEqual(saved.draft, original.draft)
    assert.deepEqual(saved.studio, original.studio)
    await log('cross', { withdraw: true, cancel: true, panic: true, protected: true })
    await page.evaluate(() => window.dispatchEvent(new Event('pagehide')))
    await page.getByText('手机已断线', { exact: true }).waitFor()
    assert(await key(/^急停/).isDisabled())
    await action('emergency')
    await page.evaluate(() => window.dispatchEvent(new Event('pageshow')))
    await key(/^已急停/).waitFor()
    await ready()
    await apply('对阵')
    await call('clock', { action: 'start', seconds: 1 })
    await until(async () => (await monitor()).clock.status === 'complete', 'zero')
    assert((await monitor()).live.visible)
    await log('resume', { foreground: true, noReplay: true, noAutoSwitch: true })
    await page.evaluate(() => {
      document.addEventListener(
        'pointerdown',
        () => {
          window.down = performance.now()
        },
        { once: true },
      )
      const observer = new MutationObserver(() => {
        if (document.querySelector('.screen').textContent.includes('输出状态未知')) {
          window.unknownDelay = performance.now() - window.down
          observer.disconnect()
        }
      })
      observer.observe(document.querySelector('.screen'), {
        childList: true,
        subtree: true,
        characterData: true,
      })
    })
    const frozen = out.evaluate(() => {
      const end = performance.now() + 3200
      while (performance.now() < end) {
        /* block the real renderer and its receipt */
      }
    })
    await sleep(80)
    await tap('中场')
    await page.getByText('输出状态未知').waitFor()
    await page.locator('footer p').filter({ hasText: '结果未知' }).waitFor()
    const delay = await page.evaluate(() => window.unknownDelay)
    await log('timeout', { delay })
    assert(delay >= 1950 && delay < 2300)
    assert.equal(await page.locator('button:enabled').count(), 1)
    await screenshot(page, 'timeout')
    await tap(/^急停/)
    await frozen
    await ready()
    assert(!(await monitor()).live.visible)
    await apply('对阵')
    const outputBrowser = out.context().browser()
    await out.close()
    await page.getByText('输出状态未知').waitFor()
    assert.equal(await page.locator('button:enabled').count(), 1)
    await screenshot(page, 'unknown')
    await tap(/^急停/)
    await until(async () => !(await monitor()).live.visible, 'no output emergency')
    await screenshot(page, 'panic-without-receipt')
    out = await outputBrowser.newPage()
    await out.goto(a.origin + '/render/live')
    await ready()
    await log('noReceipt', { panicOnly: true })
    await pc('允许切下场')
    await tap(/下一场/)
    await key('播下场对阵').waitFor()
    const edit = await call('studio')
    edit.studio.book.events[0].matches[2].teamA.name = 'Revised'
    const media = edit.studio.book.events[0].profile.media
    media.playlists.bp[0].url = '/assets/missing.wav'
    media.holdingSource = 'music'
    media.playlists.holding = structuredClone(media.playlists.bp)
    await call('studio', { revision: edit.revision, studio: edit.studio }, 'PUT')
    await page.getByText(/版本已变/).waitFor()
    assert.equal(await key('播下场对阵').count(), 0)
    await pc('收回控制权')
    await page.getByText('电脑已收回控制权').waitFor()
    const revoked = await remote()
    await rejectRotation(revoked.version)
    await rejectRotation(initial.version)
    await sleep(1700)
    const idle = await remote()
    assert(idle.enabled && !idle.qr && !idle.canRotate && !idle.phone && idle.version === revoked.version)
    await screenshot(w, 'desktop-revoked')
    await pc('刷新二维码')
    assert.deepEqual((await remote()).current.actions, ['matchup'])
    await log('missingMedia', { bpDenied: true, holdingDenied: true })
    await protocol()
    await pc('关闭遥控')
    await button(w, '开启遥控').waitFor()
    await rejectRotation(initial.version)
    await sleep(1700)
    assert.deepEqual(await remote(), { enabled: false, starting: false })
    await assert.rejects(request(origin, ca))
    await screenshot(w, 'desktop-disabled')
    await log('revoke', { edit: true, closed: true, noAutomaticRestart: true, staleRotationDenied: true })
  } catch (e) {
    await screenshot(page, 'error')
    await screenshot(w, 'desktop-error')
    throw e
  } finally {
    await ctx.close()
  }
}
await a.run(test)
}
