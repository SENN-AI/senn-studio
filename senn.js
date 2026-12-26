import { spawnSync } from 'node:child_process'
import { lstatSync, mkdirSync, mkdtempSync } from 'node:fs'
import { once } from 'node:events'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { npmCommand, preparePreview, requireWindowsPack } from './scripts/dev-platform.mjs'

const actions = new Map([
  ['dev', preview],
  ['check', verify],
  ['setup', setup],
  ['pack', pack],
])

export function isSennCommand(name) {
  return name === 'help' || actions.has(name)
}

function help() {
  console.log(`
  SENN Studio  ·  本机开发

  node senn dev      构建并启动隔离导播台，每次新建测试库并分配端口
  node senn check    类型、Lint、测试、构建、导出环境、旧版兼容、桌面验收
  node senn setup    按锁文件重装依赖，准备 Electron 和 Chromium 并构建
  node senn pack     仅 Windows x64，在 releases/windows 下独立打包，不发布

  维护入口  SOURCE_OF_TRUTH.md    开发约定  AGENTS.md
  退出预览请用设置、系统托盘或 Mac 菜单栏的「退出导播台」。
`)
}

function run(executable, args) {
  const result = spawnSync(executable, args, { stdio: 'inherit' })
  if (result.error) throw result.error
  if (result.status !== 0) process.exit(result.status ?? 1)
}

function npm(...args) {
  const [command, ...prefix] = npmCommand(process.platform)
  run(command, [...prefix, ...args])
}

function setup() {
  npm('ci', '--include=dev', '--include=optional', '--prefer-offline')
  run(process.execPath, ['node_modules/electron/install.js'])
  process.env.PLAYWRIGHT_SKIP_BROWSER_GC = '1'
  npm('run', 'export:install')
  npm('run', 'export:check')
  npm('run', 'setup')
}

async function preview() {
  try {
    await preparePreview()
  } catch (error) {
    console.error('无法启动临时预览：' + error.message)
    process.exit(1)
  }
  npm('run', 'build')
  const probe = createServer().listen(0, '127.0.0.1')
  await once(probe, 'listening')
  const { port } = probe.address()
  await new Promise((resolve) => probe.close(resolve))
  if (port === 3190) throw Error('系统分配了正式端口 3190，请重新启动临时预览。')
  process.env.CSPL_INSTALL_ROOT = join(mkdtempSync(join(resolve(tmpdir()), 'senn-dev-')), 'Library')
  process.env.PORT = String(port)
  console.log('独立资料库', process.env.CSPL_INSTALL_ROOT)
  console.log('预览输出  http://127.0.0.1:' + port + '/render/live')
  npm('start')
  // The preview lock is held until process exit, including during the build.
  process.exit(0)
}

function verify() {
  process.env.CSPL_E2E_ROOT = resolve(process.env.CSPL_E2E_ROOT || mkdtempSync(join(tmpdir(), 'senn-e2e-')))
  delete process.env.CSPL_TEST_EXECUTABLE
  delete process.env.CSPL_REMOTE_DIR
  delete process.env.CSPL_REMOTE_LAB
  for (const script of ['check', 'export:check', 'test:legacy', 'test:e2e']) npm('run', script)
}

function pack() {
  requireWindowsPack(process.platform, process.arch)
  mkdirSync('releases/windows', { recursive: true })
  const output = mkdtempSync('releases/windows/local-')
  npm('run', 'dist:win', '--', '--config.directories.output=' + output)
  console.log('本地安装包', resolve(output))
}

async function main() {
  process.chdir(import.meta.dirname)
  const [task, ...extra] = process.argv.slice(2)
  if (!actions.has(task) || extra.length) {
    help()
    process.exit(task === undefined || (task === 'help' && !extra.length) ? 0 : 2)
  }
  const [major, minor] = process.versions.node.split('.').map(Number)
  if (major < 22 || (major === 22 && minor < 12))
    throw Error('需要 Node.js 22.12+（推荐 Node.js 24）和 npm，请先安装。')
  for (const dir of ['node_modules', 'build', 'dist', 'work', 'work/legacy-dist', 'releases', 'releases/windows']) {
    if (lstatSync(dir, { throwIfNoEntry: false })?.isSymbolicLink())
      throw Error(dir + ' 是链接，请改用独立工作区，避免改写其他目录。')
  }
  // IDE terminals can inherit Electron flags from the host application.
  delete process.env.ELECTRON_RUN_AS_NODE
  delete process.env.ELECTRON_OVERRIDE_DIST_PATH
  delete process.env.CSPL_ACCEPTANCE
  await actions.get(task)()
}

// Node 22.12 lacks import.meta.main and keeps the extensionless "node senn" in argv.
if (import.meta.main ?? (process.argv[1] === import.meta.filename || process.argv[1] + '.js' === import.meta.filename))
  await main()
