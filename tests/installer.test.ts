import { spawnSync } from 'node:child_process'
import {
  linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import {
  checkHost, checkLaunch, checkPush, checkRegistration, manifest, requestedPackage, scenario, sha256, verifyLegacy,
} from '../scripts/verify-installer.mjs'

const ref = 'refs/heads/release/windows'
const repo = 'SENN-AI/senn-studio'
const sha = 'a'.repeat(40)
const host = {
  GITHUB_ACTIONS: 'true', RUNNER_ENVIRONMENT: 'github-hosted', RUNNER_OS: 'Windows', RUNNER_ARCH: 'X64',
  GITHUB_EVENT_NAME: 'push', GITHUB_JOB: 'check', GITHUB_REPOSITORY: repo, GITHUB_REPOSITORY_ID: '123',
  GITHUB_REF: ref, GITHUB_WORKFLOW_REF: repo + '/.github/workflows/ci.yml@' + ref, GITHUB_SHA: sha,
  RUNNER_TEMP: 'D:\\a\\_temp', GITHUB_WORKSPACE: 'D:\\a\\senn-studio\\senn-studio',
  LOCALAPPDATA: 'C:\\Users\\runneradmin\\AppData\\Local', APPDATA: 'C:\\Users\\runneradmin\\AppData\\Roaming',
}

it('直接运行安装验收时拒绝个人电脑，受控分支以外也不能执行', () => {
  const result = spawnSync(process.execPath, ['scripts/verify-installer.mjs'], {
    encoding: 'utf8', env: { ...process.env, GITHUB_ACTIONS: 'false' }, timeout: 5000,
  })
  expect(result.status).toBe(1)
  expect(result.stderr).toContain('AssertionError')
  checkHost(host, 'win32', 'x64')
  for (const other of ['refs/heads/master', 'refs/heads/SENN-AI/rc6-studio', ref + '-preview']) {
    const env = { ...host, GITHUB_REF: other, GITHUB_WORKFLOW_REF: repo + '/.github/workflows/ci.yml@' + other }
    expect(() => checkHost(env, 'win32', 'x64')).toThrow()
  }
  for (const change of [
    { RUNNER_ENVIRONMENT: 'self-hosted' }, { RUNNER_ENVIRONMENT: undefined }, { RUNNER_ARCH: 'ARM64' },
    { GITHUB_EVENT_NAME: 'pull_request' }, { GITHUB_REPOSITORY: 'fork/senn-studio' },
    { GITHUB_WORKFLOW_REF: 'another-workflow' }, { RUNNER_TEMP: 'D:\\a\\_temp\\..' }, { LOCALAPPDATA: 'C:\\Users\\me' },
    { CSPL_INSTALL_ROOT: 'D:\\data' }, { PORT: '3190' },
  ]) expect(() => checkHost({ ...host, ...change }, 'win32', 'x64')).toThrow()
  expect(() => checkHost(host, 'win32', 'arm64')).toThrow()
  expect(() => checkHost(host, 'darwin', 'x64')).toThrow()
  const repository = { id: 123, full_name: repo, fork: false }
  const event = { repository, ref, after: sha }
  checkPush(host, event, sha)
  for (const change of [{ fork: true }, { id: 456 }, { full_name: 'other/repo' }])
    expect(() => checkPush(host, { ...event, repository: { ...repository, ...change } }, sha)).toThrow()
  expect(() => checkPush(host, event, 'b'.repeat(40))).toThrow()
  expect(() => checkPush(host, { ...event, after: 'b'.repeat(40) }, sha)).toThrow()
})

it('同版本覆盖与真正升级分开，拒绝降级和无效版本', () => {
  expect(scenario('1.0.0-rc.5')).toBe('same-version replacement')
  expect(scenario('1.0.0-rc.10')).toBe('upgrade')
  expect(scenario('1.0.0')).toBe('upgrade')
  for (const version of ['1.0.0-rc.4', '1.0.0-rc.6/other']) expect(() => scenario(version)).toThrow()
})

it('安装版主进程必须是直接启动的程序或 Playwright 系统命令行的直接子进程', () => {
  const exe = 'D:\\a\\_temp\\senn-nsis-run\\fresh\\CSPL-Director.exe'
  const version = '1.0.0-rc.5'
  const shell = { pid: 5228, spawnfile: 'C:\\Windows\\System32\\cmd.exe', exitCode: null, signalCode: null }
  const main = { pid: 9292, ppid: shell.pid, exe, arch: 'x64', packaged: true, version }
  checkLaunch(shell, main, exe, version)
  const direct = { ...shell, pid: main.pid, spawnfile: exe }
  checkLaunch(direct, main, exe, version)
  expect(() => checkLaunch({ ...direct, pid: shell.pid }, main, exe, version)).toThrow()
  for (const change of [{ spawnfile: 'D:\\other\\cmd.exe' }, { exitCode: 0 }, { signalCode: 'SIGTERM' }])
    expect(() => checkLaunch({ ...shell, ...change }, main, exe, version)).toThrow()
  for (const change of [
    { pid: 0 }, { pid: shell.pid }, { ppid: 1234 }, { exe: 'D:\\other\\CSPL-Director.exe' },
    { arch: 'arm64' }, { packaged: false }, { version: '0.3.0' },
  ]) expect(() => checkLaunch(shell, { ...main, ...change }, exe, version)).toThrow()
})

it('同名伪造 RC5、安装文件变更、硬链接或目录联接均不能作为本轮凭据', () => {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'senn-installer-')))
  try {
    const dir = join(root, 'install')
    mkdirSync(dir)
    const file = join(dir, 'CSPL-Director-1.0.0-rc.5-x64.exe')
    writeFileSync(file, 'invalid')
    expect(() => verifyLegacy(file)).toThrow(/Untrusted RC5/)
    const before = manifest(dir)
    writeFileSync(file, 'changed')
    expect(manifest(dir)).not.toEqual(before)
    linkSync(file, join(root, 'hardlink'))
    expect(() => manifest(dir)).toThrow()
    symlinkSync(dir, join(root, 'junction'), 'junction')
    expect(() => manifest(join(root, 'junction'))).toThrow()
  } finally {
    rmSync(root, { recursive: true })
  }
})

it('安装与卸载标识、目录及两个快捷方式必须同时匹配，旧名残留或被重定向则停止', () => {
  const dir = 'D:\\a\\_temp\\senn-nsis-run\\replace'
  const target = dir + '\\CSPL-Director.exe'
  const remove = '"' + dir + '\\Uninstall CSPL-Director.exe" /currentuser'
  checkRegistration({ records: [], links: [] }, dir, undefined)
  for (const name of ['CSPL 导播台', 'SENN Studio']) {
    const product = { name, version: '1.0.0-rc.5' }
    const record = {
      ...product, dir, view: 'Registry64', display: name + ' ' + product.version, icon: target + ',0',
      remove, quiet: remove + ' /S',
    }
    const links = ['DesktopDirectory', 'Programs'].map(kind => ({ kind, name, target, arguments: '' }))
    const state = { records: [record], links }
    checkRegistration(state, dir, product)
    expect(() => checkRegistration(state, dir, undefined)).toThrow()
    for (const change of [
      { dir: 'D:\\real' }, { view: 'Registry32' }, { name: 'wrong' }, { version: '0.3.0' },
      { remove: '"D:\\real\\uninstall.exe"' }, { quiet: remove + ' /S --delete-app-data' },
    ]) expect(() => checkRegistration({ ...state, records: [{ ...record, ...change }] }, dir, product)).toThrow()
    for (const invalid of [
      links.slice(1), [...links, links[0]], [{ ...links[0], target: 'other' }, links[1]],
      links.map(link => ({ ...link, target: '' })),
    ])
      expect(() => checkRegistration({ ...state, links: invalid }, dir, product)).toThrow()
    for (const kind of ['DesktopDirectory', 'Programs']) {
      for (const change of [{ target: '' }, { target: 'D:\\other\\CSPL-Director.exe' }, { arguments: '--unexpected' }]) {
        const invalid = links.map(link => link.kind === kind ? { ...link, ...change } : link)
        expect(() => checkRegistration({ ...state, links: invalid }, dir, product)).toThrow()
      }
    }
  }
})

it.each(['1.0.0', '1.2.34'])('仅接受当前提交匹配 %s 的正式版留存标记和验证过的单文件', version => {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'senn-v1-')))
  try {
    const head = { id: sha, message: `test\n\n[v${version}-windows-package]` }
    const event = { after: sha, head_commit: head }
    for (const invalid of [
      undefined, { ...head, id: 'b'.repeat(40) }, { ...head, message: 'ordinary push' },
      { ...head, message: 'rc6-windows-package' }, { ...head, message: '[RC6-WINDOWS-PACKAGE]' },
      { ...head, message: `v${version}-windows-package` }, { ...head, message: head.message.toUpperCase() },
      { ...head, message: head.message + '\n[v0.1.0-windows-package]' },
      { ...head, message: '[rc6-windows-package]' }, { ...head, message: head.message + '\n[rc6-windows-package]' },
      { ...head, message: '[RC6-WINDOWS-PACKAGE] ' + head.message },
    ]) expect(requestedPackage({ after: sha, head_commit: invalid }, version, root, sha)).toBeUndefined()
    const file = join(root, `CSPL-Director-${version}-x64.exe`)
    writeFileSync(join(root, 'other.exe'), 'other')
    writeFileSync(join(root, 'CSPL-Director-1.0.0-rc.6-x64.exe'), 'other')
    expect(() => requestedPackage(event, version, root, sha)).toThrow()
    writeFileSync(file, 'verified')
    const hash = sha256(file)
    expect(requestedPackage(event, version, root, hash)).toEqual({ file, size: 8, sha256: hash })
    for (const mismatch of ['1.0.0-rc.6', '1.0.0-rc.7', '2.0.5'])
      expect(() => requestedPackage(event, mismatch, root, hash)).toThrow()
    for (const invalid of [version + '-rc.1', '../' + version, version + '+meta']) {
      const marked = { ...event, head_commit: { id: sha, message: `[v${invalid}-windows-package]` } }
      expect(() => requestedPackage(marked, invalid, root, hash)).toThrow()
    }
    expect(() => requestedPackage(event, version, root, sha)).toThrow()
    linkSync(file, join(root, 'alias'))
    expect(() => requestedPackage(event, version, root, hash)).toThrow()
  } finally {
    rmSync(root, { recursive: true })
  }
})

it('Windows 只在 Chromium 准备期间并行静态检查与 Electron 安装，仍执行完整 check 和独立打包', () => {
  const { load } = createRequire(import.meta.url)('js-yaml')
  const workflow = load(readFileSync('.github/workflows/ci.yml', 'utf8'))
  const { scripts } = JSON.parse(readFileSync('package.json', 'utf8'))
  expect(workflow.on).toEqual({ push: { branches: ['**'] }, pull_request: null })
  expect(workflow.jobs.check.strategy).toEqual({
    'fail-fast': false, matrix: { os: ['ubuntu-latest', 'windows-latest'] },
  })
  const steps = workflow.jobs.check.steps
  const install = steps.findIndex((step: { run?: string }) => step.run === 'npm ci')
  expect(install).toBeGreaterThan(-1)
  const [chromium, check, prepare, test, runtime] = steps.slice(install + 1)
  const linux = "runner.os == 'Linux'"
  const windows = "runner.os == 'Windows'"
  const browser = 'npx playwright install --with-deps chromium'
  expect(chromium).toMatchObject({ if: linux, run: browser })
  expect(check).toMatchObject({ if: linux, run: 'npm run check' })
  expect(prepare).toMatchObject({ if: windows, shell: 'bash' })
  for (const step of [chromium, check, prepare, test]) expect(step['continue-on-error']).toBeFalsy()
  const staticChecks = 'npm run typecheck && npm run lint && npm run check:contracts'
  expect(prepare.run.trim().split(/\s*\n\s*/)).toEqual([
    browser + ' &', 'chromium=$!', 'result=0',
    staticChecks + ' &&', 'node node_modules/electron/install.js || result=$?',
    'wait "$chromium" || exit $?', 'exit "$result"',
  ])
  expect(test).toMatchObject({ if: windows, run: 'npm test && npm run build' })
  expect(staticChecks + ' && ' + test.run).toBe(scripts.check)
  for (const hook of ['precheck', 'postcheck'])
    expect(scripts, `Windows 分拆执行 check 不会自动运行 ${hook}，请同步调整 CI 和契约`).not.toHaveProperty(hook)
  expect(runtime.run).toBe('npm run export:check')
  const pack = steps.findIndex((step: { id?: string }) => step.id === 'windows')
  expect(steps[pack - 1].run).toBe('npm run test:legacy')
  expect(scripts['test:legacy']).toContain('--outDir work/legacy-dist && node scripts/verify-source.mjs')
  expect(steps[pack].if).toBe(windows)
  expect(steps[pack].run).toContain('npm run dist:win')
  expect(scripts['dist:win']).toMatch(/^npm run build && install-electron && electron-builder --win nsis --x64 --publish never /)
})

it('沿用只读 CI、25 分钟预算和打包版 E2E，安装操作只在托管 Windows 分支 push 追加', () => {
  const { load } = createRequire(import.meta.url)('js-yaml')
  const workflow = load(readFileSync('.github/workflows/ci.yml', 'utf8'))
  expect(workflow.permissions).toEqual({ contents: 'read' })
  const job = workflow.jobs.check
  expect(job['timeout-minutes']).toBe(25)
  const [e2e, installer, upload] = job.steps.slice(-3)
  expect(e2e).toMatchObject({ run: 'npm run test:e2e', env: { CSPL_TEST_EXECUTABLE: 'releases/windows/win-unpacked/CSPL-Director.exe' } })
  expect(installer).toMatchObject({
    id: 'nsis', run: 'node --import tsx scripts/verify-installer.mjs', 'timeout-minutes': 6,
    env: { SENN_INSTALLER_SHA256: '${{ steps.windows.outputs.installer }}', SENN_ASAR_SHA256: '${{ steps.windows.outputs.asar }}' },
  })
  const hostedPush = [
    "github.event_name == 'push'", "github.repository == '" + repo + "'", "github.ref == '" + ref + "'",
    '!github.event.repository.fork', "runner.environment == 'github-hosted'", "runner.os == 'Windows'", "runner.arch == 'X64'",
  ]
  expect(installer.if.split(/\s*&&\s*/)).toEqual(hostedPush)
  expect(job.steps.filter((step: { uses?: string }) => step.uses?.startsWith('actions/upload-artifact@'))).toEqual([upload])
  expect(upload.if.split(/\s*&&\s*/)).toEqual([
    'success()', "steps.nsis.outcome == 'success'", "steps.nsis.outputs.verified_installer != ''", ...hostedPush,
    "contains(github.event.head_commit.message, '-windows-package]')",
  ])
  expect(upload.uses).toBe('actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9')
  expect(upload.with).toEqual({
    path: '${{ steps.nsis.outputs.verified_installer }}',
    archive: false, 'retention-days': 7, 'if-no-files-found': 'error',
  })
})
