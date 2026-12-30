import assert from 'node:assert/strict'
import { once } from 'node:events'
import { setTimeout as sleep } from 'node:timers/promises'
import { readFile, unlink, chmod } from 'node:fs/promises'
import path from 'node:path'
import { extractFile } from '@electron/asar'
import { remoteDeployment } from '../build/director.mjs'
import { get } from 'node:https'
import { WebSocket } from 'ws'
import { lab } from './remote-lab.mjs'
import { fixture, seed, launch, freePort, until } from './desktop-harness.mjs'

const root = await fixture()
console.log('evidence', root)
const { SENN_REMOTE_BROKER: broker, SENN_REMOTE_SUFFIX: suffix, CSPL_TEST_EXECUTABLE: exe } = process.env
assert.deepEqual(remoteDeployment, broker || suffix ? { broker, suffix } : null)
if (exe) {
  const archive = path.join(path.dirname(exe), 'resources/app.asar')
  assert.deepEqual(extractFile(archive, 'build/director.mjs'), await readFile('build/director.mjs'))
}
console.log('deployment matching build settings', { packaged: !!exe, configured: !!remoteDeployment })
await seed(root)
const start = async () => launch(root, await freePort(), process.env.CSPL_TEST_EXECUTABLE)
delete process.env.CSPL_REMOTE_DIR
delete process.env.CSPL_REMOTE_LAB
const clean = await start()
await clean.run(async () => {
  const failure = await clean.raw('remote', { action: 'enable' })
  assert.equal(failure.status, 409)
  assert.match(failure.data.error, /未接入/)
  assert.deepEqual(await clean.call('remote'), { enabled: false, starting: false })
  await clean.log('unconfigured', { refused: true })
})

const { ca, loopback, set, stats, close } = await lab(true)
const identity = root + '.profile/remote-identity.json'
const leaf = (origin) =>
  new Promise((resolve, reject) => {
    get(origin, { ...loopback, ca, agent: false }, (res) => {
      resolve(res.socket.getPeerCertificate().fingerprint256)
      res.resume()
    }).on('error', reject)
  })
async function join(qr, resume) {
  const { origin, hash } = new URL(qr)
  const ws = new WebSocket(origin.replace('https:', 'wss:') + '/control', { ca, origin, ...loopback })
  await once(ws, 'open')
  ws.send(JSON.stringify(resume ? { resume } : { claim: hash.slice(1) }))
  return ws
}
const waitFor = (app, test, label, ms = 45000) =>
  until(
    async () => {
      const r = await app.call('remote')
      if (test(r)) return r
    },
    label,
    ms,
  )
let renewed, hostname
try {
  await set('life', '70')
  await set('dns-down', '1')
  const a = await start()
  await a.run(async () => {
    await a.openOutput()
    await a.action('matchup')
    const live = await a.ack('before registration')
    const enable = await a.call('remote', { action: 'enable' })
    assert(enable.starting && !enable.qr)
    const down = await waitFor(a, (r) => r.notice?.includes('DNS'), 'DNS not ready')
    assert(!down.enabled && !down.qr)
    assert.equal((await a.monitor()).signal, live.signal)
    await set('offline', '1')
    await set('dns-down', null)
    const first = await waitFor(a, (r) => r.qr, 'dns recovery')
    await set('offline', null)
    const section = (name) => a.w.getByRole('button', { name, exact: true }).click()
    await section('设置')
    await section('手机遥控')
    await a.w.locator('.remote-access svg').waitFor()
    await section('高级')
    const panelOffscreen = () => a.w.locator('#setting-6').isHidden()
    assert(await panelOffscreen())
    hostname = new URL(first.origin).hostname
    const pem = await readFile(identity, 'utf8')
    assert(!pem.includes('PRIVATE KEY') && JSON.parse(pem).encrypted.length > 120)
    assert(!JSON.stringify(first).includes('BEGIN'))
    const old = await leaf(first.origin)
    await set('life', '100')
    await chmod(identity, 0o444)
    await until(async () => (await stats()).issued === 2, 'renewal order', 85000)
    renewed = await until(
      async () => {
        const current = await leaf(first.origin)
        return current !== old && current
      },
      'renewed listener',
      20000,
    )
    assert.equal((await stats()).validated, 2)
    await waitFor(a, (r) => r.notice?.includes('缓存写入失败'), 'cache failure', 10000)
    assert.equal(await readFile(identity, 'utf8'), pem)
    await set('offline', '1')
    await chmod(identity, 0o600)
    await until(async () => (await readFile(identity, 'utf8')) !== pem, 'persistence retry')
    assert.equal(await leaf(first.origin), renewed)
    await set('offline', null)
    await a.log('renewal', { old, renewed, dnsGate: true, keyProtected: true, cacheRetry: true })
    const expired = await waitFor(a, (r) => !r.qr && r.enabled, '60s expiry', 65000)
    await sleep(1800)
    const hidden = await a.call('remote')
    assert(await panelOffscreen())
    assert(hidden.canRotate && !hidden.qr && hidden.version === first.version)
    const stale = await join(first.qr)
    assert.equal((await once(stale, 'close'))[0], 4001)
    await set('dns-down', '1')
    await waitFor(a, (r) => !r.ready && !r.canRotate && !r.qr, 'rotation blocked by DNS')
    const late = { action: 'rotate', version: expired.version }
    assert.equal((await a.raw('remote', late)).status, 409)
    await set('dns-down', null)
    const restored = await waitFor(a, (r) => r.ready, 'DNS restored')
    assert(!restored.qr && !restored.canRotate)
    assert.equal((await a.raw('remote', late)).status, 409)
    await a.log('rotationGuard', { offscreenExpired: true, dnsLossInvalidated: true, lateDeniedAfterRecovery: true })
    const fresh = await a.call('remote', { action: 'refresh', version: restored.version })
    assert(fresh.qr && fresh.qr !== first.qr)
    const phone = await join(fresh.qr)
    const { key } = JSON.parse(String((await once(phone, 'message'))[0]))
    assert(key)
    const ping = setInterval(() => phone.send(JSON.stringify({ type: 'ping' })), 350)
    try {
      const pending = await a.call('remote')
      assert.equal((await a.raw('remote', { action: 'refresh', version: pending.version })).status, 409)
      await a.call('remote', {
        action: 'approve',
        id: pending.phone.id,
        version: pending.version,
        revision: pending.revision,
        scope: pending.current.scope,
      })
      await set('offline', '1')
      await set('dns-down', '1')
      const offline = await waitFor(a, (r) => !r.ready && r.phone?.approved, 'loss of DNS')
      assert(offline.phone.online && !offline.qr)
      assert.equal(await leaf(first.origin), renewed)
      assert.equal((await a.monitor()).signal, live.signal)
      await set('dns-down', null)
      const cached = await waitFor(a, (r) => r.ready && r.notice?.includes('连不上'), 'offline cached')
      assert(cached.phone.online && cached.phone.approved)
      await set('offline', null)
      await set('profile-id', 'second')
      await once(phone, 'close')
      await assert.rejects(leaf(first.origin))
      const moved = await waitFor(a, (r) => r.qr && r.origin !== first.origin, 'same IP other profile')
      assert(!moved.phone)
      assert.equal((await a.raw('remote', late)).status, 409)
      const resumed = await join(moved.origin, key)
      assert.equal((await once(resumed, 'close'))[0], 4001)
      await set('profile-id', 'delayed')
      await waitFor(a, (r) => !r.qr && !r.enabled, 'profile query timeout', 4500)
      await assert.rejects(leaf(moved.origin))
      await set('profile-id', 'third')
      await set('address', '10.23.42.11')
      const changed = await waitFor(a, (r) => r.qr && r.origin !== moved.origin, 'new address')
      assert.equal(new URL(changed.origin).hostname, hostname)
      assert.equal((await stats()).dns[0].content, '10.23.42.11')
      assert.equal((await stats()).dns.length, 1)
      assert(!changed.phone)
      const replay = await join(changed.origin + '/#' + new URL(fresh.qr).hash.slice(1))
      assert.equal((await once(replay, 'close'))[0], 4001)
      await a.log('network', {
        changed: true,
        sameAddressProfile: true,
        stalledProfileRevoked: true,
        staleResumeDenied: true,
        oldPortClosed: true,
        offlineRetained: true,
        dnsFailure: true,
        noControlReplay: true,
        ticketExpired: true,
        pendingNotStolen: true,
      })
    } finally {
      clearInterval(ping)
      phone.terminate()
    }
    await a.call('remote', { action: 'disable' })
    await until(async () => !(await stats()).dns.length, 'A cleanup')
  })
  const b = await start()
  await b.run(async () => {
    await b.call('remote', { action: 'enable' })
    const restarted = await waitFor(b, (r) => r.qr, 'reuse')
    assert.equal(new URL(restarted.origin).hostname, hostname)
    assert.equal(await leaf(restarted.origin), renewed)
    assert.equal((await stats()).orders, 2)
    await set('offline', '1')
    await waitFor(b, (r) => r.notice?.includes('连不上'), 'offline')
    const expired = await waitFor(b, (r) => !r.enabled, 'expired certificate', 110000)
    assert(!expired.qr)
    assert.equal((await b.raw('remote', { action: 'rotate', version: restarted.version })).status, 409)
    await assert.rejects(leaf(restarted.origin))
    await b.call('remote', { action: 'disable' })
    await b.log('restart', { cacheReused: true, orders: 2, expiryClosed: true, expiredCertificateRotationDenied: true })
  })
} finally {
  await close()
  await chmod(identity, 0o600).catch((e) => {
    if (e.code !== 'ENOENT') throw e
  })
  await unlink(identity).catch((e) => {
    if (e.code !== 'ENOENT') throw e
  })
}
