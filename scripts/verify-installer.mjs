import assert from 'node:assert/strict'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import {
  appendFileSync, constants, copyFileSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, writeFileSync,
} from 'node:fs'
import { basename, join, resolve, win32 } from 'node:path'
import { createInterface } from 'node:readline'
import { pathToFileURL } from 'node:url'
import semver from 'semver'
import { runAcceptance, withCleanup } from './desktop-lifecycle.mjs'

const repo = 'senn-ai/senn-studio'
const ref = 'refs/heads/release/windows'
const legacy = { name: 'CSPL 导播台', version: '1.0.0-rc.5' }
const legacyFile = 'CSPL-Director-1.0.0-rc.5-x64.exe'
const legacyUrl = 'https://github.com/SENN-AI/senn-studio/releases/download/v1.0.0-rc.5/' + legacyFile
const legacyHash = '7dc6f5dbaffcb9c18ac489128fea77babdac3df6b31249eb3074242d0972675e'
const executable = 'CSPL-Director.exe'
const uninstaller = 'Uninstall CSPL-Director.exe'
const inspector = ['-NoProfile', '-NonInteractive', '-STA', '-File', 'scripts/inspect-installer.ps1']

export function checkHost(env, platform, arch) {
  assert(platform === 'win32' && arch === 'x64', 'Requires hosted Windows x64')
  assert.equal(env.GITHUB_ACTIONS, 'true')
  assert.equal(env.RUNNER_ENVIRONMENT, 'github-hosted')
  assert.equal(env.RUNNER_OS, 'Windows')
  assert.equal(env.RUNNER_ARCH, 'X64')
  assert.equal(env.GITHUB_EVENT_NAME, 'push')
  assert.equal(env.GITHUB_JOB, 'check')
  assert.equal(env.GITHUB_REPOSITORY.toLowerCase(), repo)
  assert.equal(env.GITHUB_REF, ref)
  assert.equal(env.GITHUB_WORKFLOW_REF, env.GITHUB_REPOSITORY + '/.github/workflows/ci.yml@' + ref)
  assert.match(env.GITHUB_SHA, /^[0-9a-f]{40}$/)
  assert.match(env.RUNNER_TEMP, /^[CD]:\\a\\_temp$/i)
  assert.equal(env.GITHUB_WORKSPACE.toLowerCase(), win32.resolve(env.RUNNER_TEMP, '../senn-studio/senn-studio').toLowerCase())
  assert.match(env.LOCALAPPDATA, /^C:\\Users\\runneradmin\\AppData\\Local$/i)
  assert.match(env.APPDATA, /^C:\\Users\\runneradmin\\AppData\\Roaming$/i)
  for (const key of ['CSPL_INSTALL_ROOT', 'CSPL_REMOTE_DIR', 'CSPL_TEST_EXECUTABLE', 'ELECTRON_RUN_AS_NODE', 'PORT'])
    assert.equal(env[key], undefined, 'Unexpected ' + key)
}

export function scenario(version) {
  assert.equal(semver.valid(version), version)
  assert(semver.gte(version, legacy.version), 'Downgrade is outside this check')
  return semver.gt(version, legacy.version) ? 'upgrade' : 'same-version replacement'
}

export function checkPush(env, event, head) {
  assert.equal(event.repository.fork, false)
  assert.equal(event.repository.full_name.toLowerCase(), repo)
  assert.equal(String(event.repository.id), env.GITHUB_REPOSITORY_ID)
  assert.equal(event.ref, ref)
  assert.equal(event.after, env.GITHUB_SHA)
  assert.equal(head, env.GITHUB_SHA)
}

function stat(path) {
  const info = lstatSync(path, { throwIfNoEntry: false })
  if (info) {
    assert(!info.isSymbolicLink() && (info.isDirectory() || (info.isFile() && info.nlink === 1)), path)
    assert.equal(realpathSync.native(path).toLowerCase(), resolve(path).toLowerCase(), path)
  }
  return info
}

export function sha256(path) {
  assert(stat(path)?.isFile(), path)
  return createHash('sha256').update(readFileSync(path)).digest('hex')
}

export function verifyLegacy(path) {
  assert.equal(sha256(path), legacyHash, 'Untrusted RC5 installer')
}

export function isStableVersion(version) {
  return typeof version === 'string' && semver.valid(version) === version && /^\d+\.\d+\.\d+$/.test(version)
}

export function requestedPackage(event, version, output, hash) {
  // Actions contains() ignores case. Only one exact marker on the verified head may select the installer.
  const head = event.head_commit
  if (!head || !/^[0-9a-f]{40}$/.test(event.after) || head.id !== event.after || typeof head.message !== 'string') return
  const markers = head.message.match(/\[[^\[\]\r\n]+-windows-package\]/gi) ?? []
  if (markers.length !== 1 || !/^\[v.+-windows-package\]$/.test(markers[0])) return
  assert(isStableVersion(version), 'Only stable versions can be retained')
  assert.equal(markers[0], `[v${version}-windows-package]`, 'Installer marker must match package.json')
  const file = join(output, `CSPL-Director-${version}-x64.exe`)
  assert.equal(sha256(file), hash, 'Verified installer changed before upload')
  const { size } = stat(file)
  assert(size > 0)
  return { file, size, sha256: hash }
}

export function manifest(dir) {
  assert(stat(dir)?.isDirectory(), dir)
  return Object.fromEntries(readdirSync(dir).map(name => {
    const path = join(dir, name)
    return [name, stat(path).isDirectory() ? manifest(path) : sha256(path)]
  }))
}

export function checkRegistration({ records, links }, dir, product) {
  if (!product) {
    assert.deepEqual(records, [])
    assert.deepEqual(links, [])
    return
  }
  const { name, version } = product
  const target = win32.join(dir, executable)
  const remove = '"' + win32.join(dir, uninstaller) + '" /currentuser'
  assert.equal(records[0]?.view, 'Registry64')
  for (const { view, ...record } of records)
    assert.deepEqual(record, { dir, name, version, display: name + ' ' + version, icon: target + ',0', remove, quiet: remove + ' /S' })
  assert.deepEqual(links, ['DesktopDirectory', 'Programs'].map(kind => ({ kind, name, target, arguments: '' })))
}

async function inspect(dir, product, title = '', probe = () => {}) {
  const args = [...inspector]
  if (title) args.push('-Title', title)
  const host = spawn('pwsh', args, { stdio: ['pipe', 'pipe', 'inherit'] })
  const done = once(host, 'close')
  const lines = createInterface({ input: host.stdout })
  await withCleanup(async () => {
    const { value } = await lines[Symbol.asyncIterator]().next()
    assert(value, 'Missing Windows inspection')
    const state = JSON.parse(value)
    assert.equal(state.title, title)
    checkRegistration(state, dir, product)
    probe()
  }, async () => {
    host.stdin.end()
    assert.deepEqual(await done, [0, null], 'Windows inspection failed')
  })
}

function nsis(path, expected, dir, remove, title = '') {
  assert.equal(sha256(path), expected, 'Installer identity changed')
  // /D= and _?= must be unquoted and last. A verified copy with _?= returns the actual uninstaller status.
  const args = ['/S', '/currentuser', (remove ? '_?=' : '/D=') + dir]
  const result = spawnSync(path, args, { stdio: 'inherit', timeout: 90000 })
  if (result.error) throw result.error
  console.log({ path, expected, args, title, exit: result.status })
  if (title) assert([1, 2].includes(result.status), 'Expected NSIS abort for ' + title)
  else assert.equal(result.status, 0)
}

export function checkLaunch(launcher, { pid, ppid, ...identity }, exe, version) {
  assert.deepEqual(identity, { exe, arch: 'x64', packaged: true, version })
  assert(Number.isSafeInteger(pid) && pid > 0)
  assert(Number.isSafeInteger(launcher.pid) && launcher.pid > 0)
  assert.equal(launcher.exitCode, null)
  assert.equal(launcher.signalCode, null)
  if (launcher.spawnfile === exe) {
    assert.equal(pid, launcher.pid)
    return
  }
  // Playwright launches packaged Electron via shell: true on Windows.
  assert.equal(launcher.spawnfile.toLowerCase(), 'c:\\windows\\system32\\cmd.exe')
  assert.notEqual(pid, launcher.pid)
  assert.equal(ppid, launcher.pid, 'Electron must be a direct child of the Playwright shell')
}

async function checkLive(a, until, root, info, probes, product) {
  const { app, w, action, call, monitor, ack, log } = a
  const page = await a.openOutput()
  await action('opening')
  await call('clock', { action: 'start', seconds: 300 })
  const before = await ack('running guard')
  assert(before.live.visible && before.live.card === 'opening')
  assert.equal(before.clock.status, 'running')
  const heading = await page.waitForSelector('.event-copy h1')
  const state = join(root, 'data/state.json')
  const digest = sha256(state)
  for (const mode of product === legacy ? ['main', 'editor', 'tray'] : ['main', 'tray']) {
    if (mode === 'editor') {
      await w.evaluate(() => window.director.command('editor'))
      const editor = await until(() => app.windows().find(p => p.url().includes('editor=1')), 'editor window')
      await editor.waitForFunction(() => /^(CSPL 独立编辑窗口|SENN Studio · 独立窗口) · /.test(document.title))
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()
        .find(win => win.webContents.getURL().endsWith('/studio')).close())
      await until(() => app.windows().length === 1 && app.windows()[0] === editor, 'editor only')
      a.useWindow(editor)
    }
    if (mode === 'tray') {
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close())
      await until(() => app.windows().length === 0, 'tray only')
    }
    const windows = mode === 'tray' ? 0 : 1
    const count = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)
    assert.equal(await count(), windows)
    for (const probe of probes) {
      probe(mode)
      assert.equal(await app.evaluate(() => process.pid), info.pid)
      assert.equal(await count(), windows)
      assert.equal(await heading.evaluate(el => el.isConnected && el.textContent), before.live.brand.opening)
      assert.equal(sha256(state), digest)
    }
    if (mode === 'tray') {
      await app.evaluate(({ app }) => app.emit('second-instance'))
      const main = await until(() => app.windows().find(p => p.url().endsWith('/studio')), 'restore from tray')
      await main.locator('.live-grid, .first-show').waitFor()
      a.useWindow(main)
    }
    const finished = Date.now()
    await until(async () => (await monitor()).receipt?.at > finished, 'new receipt after refusal')
    const after = await ack('refused ' + mode)
    assert.deepEqual(after.live, before.live)
    assert.equal(after.signal, before.signal)
    assert.equal(after.clock.endsAt, before.clock.endsAt)
    assert.equal(after.clock.status, 'running')
    await log('refused', { mode, windows, pid: info.pid, version: info.version, probes: probes.length, digest })
  }
  await action('emergency')
}

async function smoke(dir, root, product, marker, probes) {
  const { launch, freePort, until } = await import('./desktop-harness.mjs')
  const port = await freePort()
  assert.notEqual(port, 3190)
  const exe = join(dir, executable)
  const a = await launch(root, port, exe)
  const { app, w, run, monitor, call } = a
  const launcher = app.process()
  let watched
  await run(async () => {
    const info = await app.evaluate(({ app }) => ({
      pid: process.pid, ppid: process.ppid, exe: process.execPath,
      arch: process.arch, packaged: app.isPackaged, version: app.getVersion(),
    }))
    console.log({ launcher: launcher.spawnfile, launcherPid: launcher.pid, ...info })
    checkLaunch(launcher, info, exe, product.version)
    assert.equal(await w.title(), product.name)
    assert.equal((await w.evaluate(() => window.director.command('info'))).root, root)
    if (marker) {
      const { revision, studio } = await call('studio')
      if (product === legacy) {
        studio.book.events[0].name = marker
        await call('studio', { revision, studio }, 'PUT')
      }
      assert.equal((await call('studio')).studio.book.events[0].name, marker)
    }
    const activation = await app.evaluateHandle(({ app }) => {
      const state = { received: false }
      app.once('second-instance', () => { state.received = true })
      return state
    })
    const second = spawn(exe, [], {
      env: { ...process.env, CSPL_INSTALL_ROOT: root, CSPL_ACCEPTANCE: '1', PORT: String(port) },
      stdio: 'ignore',
    })
    assert.deepEqual(await once(second, 'exit', { signal: AbortSignal.timeout(20000) }), [0, null])
    await until(() => activation.evaluate(state => state.received), 'second-instance')
    assert.equal(app.windows().length, 1)
    assert.equal((await monitor()).live.visible, false)
    if (probes.length) await checkLive(a, until, root, info, probes, product)
    // Acquire the main process handle before run() requests a graceful quit.
    const watcher = spawn('pwsh', [...inspector, '-WatchPid', String(info.pid)], { stdio: ['ignore', 'pipe', 'inherit'] })
    watched = once(watcher, 'close')
    const lines = createInterface({ input: watcher.stdout })
    const { value } = await lines[Symbol.asyncIterator]().next()
    assert.equal(value, exe, 'Unexpected main process image')
  })
  await until(() => launcher.exitCode !== null, 'installed app launcher exit')
  assert.equal(launcher.exitCode, 0)
  const mainExit = await watched
  assert.deepEqual(mainExit, [0, null], 'Installed Electron process did not exit cleanly')
  console.log({ ...product, exe, singleInstance: true, launcherExit: launcher.exitCode, mainExit: mainExit[0] })
}

async function main() {
  const env = process.env
  checkHost(env, process.platform, process.arch)
  assert.equal(process.cwd().toLowerCase(), env.GITHUB_WORKSPACE.toLowerCase())
  const event = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, 'utf8'))
  checkPush(env, event, execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim())
  const { version, productName, build } = JSON.parse(readFileSync('package.json', 'utf8'))
  const mode = scenario(version)
  const current = { name: 'SENN Studio', version }
  assert.equal(productName, current.name)
  assert.equal(build.appId, 'org.cspl.director')
  assert.equal(build.nsis.perMachine, false)
  assert.equal(build.nsis.deleteAppDataOnUninstall, false)
  const output = resolve('releases/windows')
  const installer = join(output, 'CSPL-Director-' + version + '-x64.exe')
  const hash = env.SENN_INSTALLER_SHA256.toLowerCase()
  assert.equal(sha256(installer), hash)
  assert.notEqual(hash, legacyHash)
  const payload = manifest(join(output, 'win-unpacked'))
  assert.equal(payload.resources['app.asar'], env.SENN_ASAR_SHA256.toLowerCase())
  assert(payload[executable])
  console.log({ commit: env.GITHUB_SHA, mode, version, hash, asar: payload.resources['app.asar'] })

  const profile = join(env.LOCALAPPDATA, 'CSPL-Director')
  const cache = join(env.LOCALAPPDATA, 'cspl-obs-graphics-updater')
  const defaults = [env.APPDATA, join(env.LOCALAPPDATA, 'Programs'), env.ProgramFiles, env['ProgramFiles(x86)']]
  for (const base of defaults)
    for (const name of ['CSPL-Director', legacy.name, current.name, 'cspl-obs-graphics'])
      assert(!stat(join(base, name)), 'Existing application or data in ' + base)
  for (const base of [env.LOCALAPPDATA, env.RUNNER_TEMP, env.GITHUB_WORKSPACE]) assert(stat(base).isDirectory())
  assert(!stat(profile) && !stat(cache), 'Existing profile or installer cache')
  await inspect()
  const work = mkdtempSync(join(env.RUNNER_TEMP, 'senn-nsis-'))
  const old = join(work, legacyFile)
  const response = await fetch(legacyUrl, { signal: AbortSignal.timeout(60000) })
  assert(response.ok, 'RC5 download failed ' + response.status)
  writeFileSync(old, new Uint8Array(await response.arrayBuffer()), { flag: 'wx' })
  verifyLegacy(old)

  // Only create canaries in previously absent directories. Leave disposal to the hosted VM.
  const markers = new Map()
  function mark(root) {
    mkdirSync(root)
    for (const sub of ['data', 'exports']) {
      const file = join(root, sub, 'senn-acceptance.txt')
      mkdirSync(join(root, sub))
      writeFileSync(file, randomUUID(), { flag: 'wx' })
      markers.set(file, sha256(file))
    }
  }
  mkdirSync(profile)
  mark(join(profile, 'Library'))
  let lastHash
  for (const fresh of [true, false]) {
    const dir = join(work, fresh ? 'fresh' : 'replace')
    const root = dir + '-library'
    const marker = fresh ? '' : 'RC5-' + randomUUID().slice(0, 8)
    mark(root)
    let product, files, uninstall
    const check = () => {
      for (const [file, digest] of markers) assert.equal(sha256(file), digest, file)
      if (lastHash) assert.deepEqual(manifest(cache), { 'installer.exe': lastHash })
      else assert(!stat(cache))
      if (files) assert.deepEqual(manifest(dir), files, 'Installed files changed')
      else assert(!stat(dir), 'Unexpected installation')
    }
    for (const next of fresh ? [current] : [legacy, current]) {
      await inspect(dir, product)
      check()
      const original = next === legacy
      lastHash = original ? legacyHash : hash
      nsis(original ? old : installer, lastHash, dir, false)
      product = next
      await inspect(dir, product)
      files = manifest(dir)
      assert(files[uninstaller] && files[executable] && files.resources['app.asar'])
      if (original) assert.notEqual(files.resources['app.asar'], payload.resources['app.asar'])
      else assert.deepEqual(files, { ...payload, [uninstaller]: files[uninstaller] })
      check()
      // Only the new installer may be exercised against a running RC5.
      // Never copy or invoke RC5's terminating uninstaller for a live probe.
      const probes = []
      if (original || fresh) probes.push(mode => nsis(installer, hash, dir, false, mode))
      if (!original) {
        const copy = join(work, 'uninstall-' + randomUUID() + '.exe')
        copyFileSync(join(dir, uninstaller), copy, constants.COPYFILE_EXCL)
        uninstall = (title = '') => nsis(copy, files[uninstaller], dir, true, title)
        if (fresh) probes.push(uninstall)
      }
      await smoke(dir, root, product, marker, probes)
      const state = join(root, 'data/state.json')
      if (marker) assert.equal(JSON.parse(readFileSync(state, 'utf8')).studio.book.events[0].name, marker)
      markers.set(state, sha256(state))
      check()
    }
    if (fresh) {
      for (const title of [legacy.name, current.name, 'CSPL · 迷你台', 'SENN Studio · 迷你台']) {
        await inspect(dir, product, title, () => {
          check()
          nsis(installer, hash, dir, false, title)
        })
        await inspect(dir, product, title, () => {
          check()
          uninstall(title)
        })
      }
    }
    await inspect(dir, product)
    check()
    uninstall()
    await inspect()
    files = undefined
    check()
    console.log({ verified: fresh ? 'fresh' : mode, uninstalled: true, preserved: markers.size })
  }
  const artifact = requestedPackage(event, version, output, hash)
  if (artifact) {
    assert.equal(artifact.file, installer)
    const signature = execFileSync('pwsh', [
      '-NoProfile', '-NonInteractive', '-Command',
      '(Get-AuthenticodeSignature -LiteralPath $env:SENN_CHECKED_EXE -ErrorAction Stop).Status.ToString()',
    ], { encoding: 'utf8', timeout: 15000, env: { ...env, SENN_CHECKED_EXE: artifact.file } }).trim()
    assert.match(signature, /^[A-Za-z]+$/)
    console.log({ bytes: artifact.size, sha256: artifact.sha256, Authenticode: signature })
    appendFileSync(env.GITHUB_OUTPUT, `verified_installer=releases/windows/${basename(artifact.file)}\n`)
  }
  console.log(JSON.stringify({
    kind: 'nsis', status: 'pass', version, commit: env.GITHUB_SHA,
    installerSha256: hash, asarSha256: payload.resources['app.asar'],
  }))
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) await runAcceptance(main)
