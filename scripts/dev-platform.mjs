import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

export function npmCommand(platform) {
  return platform === 'win32' ? ['cmd.exe', '/d', '/c', 'npm.cmd'] : ['npm']
}

function studioRunning() {
  const apps = execFileSync('/bin/ps', ['-axww', '-o', 'comm='], { encoding: 'utf8' })
  const suffix = '/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron'
  return apps.split('\n').some((exe) => {
    if (/\/(SENN Studio|CSPL 导播台)\.app\/Contents\/MacOS\//.test(exe)) return true
    if (!exe.endsWith(suffix)) return false
    const root = exe.slice(0, -suffix.length)
    return existsSync(join(root, 'senn.js')) && existsSync(join(root, 'server/library-lock.mjs'))
  })
}

export async function preparePreview() {
  const bin = process.platform === 'win32' ? '.cmd' : ''
  const installed = ['vite', 'electron'].every((tool) => existsSync('node_modules/.bin/' + tool + bin))
  const pathFile = 'node_modules/electron/path.txt'
  // Requiring Electron itself will download a missing binary.
  const executable = existsSync(pathFile) && readFileSync(pathFile, 'utf8')
  const binary = executable && join('node_modules/electron/dist', executable)
  if (!installed || !binary || !statSync(binary, { throwIfNoEntry: false })?.isFile())
    throw Error('预览依赖或 Electron 不完整。请在项目根目录联网执行 node senn setup 后重试。')

  const busy = 'SENN Studio 正在启动或已打开。请在菜单栏或托盘退出导播台后再试。'
  if (process.platform === 'darwin') {
    // Finder and IDEs can use different TMPDIRs, some too long for Unix socket paths.
    process.env.TMPDIR = execFileSync('/usr/bin/getconf', ['DARWIN_USER_TEMP_DIR'], { encoding: 'utf8' }).trim()
    if (studioRunning()) throw Error(busy)
  }
  const { lockLibrary } = await import('../server/library-lock.mjs')
  try {
    await lockLibrary('org.cspl.director/preview', 'SENN Studio 临时预览')
  } catch (error) {
    if (error.cause?.code === 'EADDRINUSE') throw Error(busy)
    throw error
  }
}

export function requireWindowsPack(platform, arch) {
  if (platform !== 'win32' || arch !== 'x64') throw Error('安装包仅支持在 Windows x64 构建。')
}
