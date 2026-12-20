import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { Packager, WinPackager } from 'app-builder-lib'
import { getEffectiveOptions, DesktopShortcutCreationPolicy } from 'app-builder-lib/out/options/CommonWindowsInstallerConfiguration.js'
import { getWindowsInstallationDirName } from 'app-builder-lib/out/targets/targetUtil.js'
import { expect, it } from 'vitest'

const { PNG } = createRequire(import.meta.url)('pngjs')
const text = (file: string) => readFileSync(file, 'utf8')

it('Windows 安装、卸载和旧快捷方式继续使用原程序及 App ID，显示 SENN Studio', async () => {
  const project = new Packager({})
  await project.validateConfig()
  const windows = new WinPackager(project)
  const nsis = project.config.nsis!
  expect(windows.appInfo).toMatchObject({
    productName: 'SENN Studio', name: 'cspl-obs-graphics', id: 'org.cspl.director', productFilename: 'CSPL-Director',
  })
  expect(getWindowsInstallationDirName(windows.appInfo, true)).toBe('CSPL-Director')
  expect(windows.expandMacro(project.config.artifactName!, 'x64', { ext: 'exe' }))
    .toBe('CSPL-Director-' + windows.appInfo.version + '-x64.exe')
  expect(getEffectiveOptions(nsis, windows)).toMatchObject({
    shortcutName: 'SENN Studio', isCreateDesktopShortcut: DesktopShortcutCreationPolicy.FRESH_INSTALL,
    isCreateStartMenuShortcut: true, isPerMachine: false, isAssisted: true,
  })
  expect(nsis.deleteAppDataOnUninstall).toBe(false)
  expect(await windows.getIconPath()).toBe(resolve('desktop/icon.ico'))
  expect(await windows.getResource(nsis.installerIcon)).toBe(resolve('desktop/icon.ico'))
  expect(project.config.files).toEqual(expect.arrayContaining([expect.objectContaining({
    filter: expect.arrayContaining(['build/icon.ico']),
  })]))
  const installer = text(nsis.include!).replaceAll('\r\n', '\n')
  const guard = installer.match(/!macro checkDirector([\s\S]*?)!macroend/)![1]
  for (const name of ['CSPL 导播台', 'SENN Studio', 'CSPL · 迷你台', 'SENN Studio · 迷你台'])
    expect(guard).toContain('FindWindow $0 "" "' + name + '"')
  expect(guard).toMatch(/\$0 != 0[\s\S]*?Abort/)
  for (const hook of ['customInit', 'checkRemoval'])
    expect(installer).toContain('!macro ' + hook + '\n  !insertmacro checkDirector')
  expect(installer).toContain('!insertmacro guardUninstallPath')
  expect(installer).toContain('$LOCALAPPDATA\\CSPL-Director')
})

it('安装及静默卸载在默认终止路径和旧卸载器之前拒绝仍在运行的导播台', () => {
  const template = (file: string) => text('node_modules/app-builder-lib/templates/nsis/' + file)
  const check = template('include/allowOnlyOneInstallerInstance.nsh')
  expect(check).toMatch(/!ifmacrodef customCheckAppRunning\s+!insertmacro customCheckAppRunning\s+!else[\s\S]*?!insertmacro _CHECK_APP_RUNNING/)
  expect(template('installSection.nsh')).toMatch(/!insertmacro CHECK_APP_RUNNING[\s\S]+!insertmacro uninstallOldVersion SHELL_CONTEXT/)
  expect(template('uninstaller.nsh')).toMatch(/Function un.checkAppRunning\s+!insertmacro CHECK_APP_RUNNING[\s\S]+call un.checkAppRunning[\s\S]+!insertmacro customUnInit/)
  const installer = text('desktop/installer.nsh')
  expect(installer).toMatch(/!macro customCheckAppRunning\s+!insertmacro checkDirector/)
  const director = installer.match(/!macro checkDirector([\s\S]*?)!macroend/)![1]
  expect(director).toMatch(/GetProcessesByName\('CSPL-Director'\)[^\n]+\s+!insertmacro requireIdle/)
  const idle = installer.match(/!macro requireIdle([\s\S]*?)!macroend/)![1]
  expect(idle).toMatch(/\$0 != "0"\s+\$\{OrIf\} \$1 != "idle"[\s\S]+SetErrorLevel 43\s+Quit/)
  expect(installer).toMatch(/ExecutablePath\.StartsWith\(\$\$dir,'CurrentCultureIgnoreCase'\)[^\n]+\s+!insertmacro requireIdle/)
  expect(installer).toMatch(/!macro customCheckAppRunning[\s\S]+?!ifndef BUILD_UNINSTALLER[^!]+!insertmacro checkRegistered HKCU\s+!insertmacro checkRegistered HKLM/)
  expect(installer).not.toMatch(/Stop-Process|taskkill|KillProcess|CloseProcess|TerminateProcess|WM_CLOSE|_CHECK_APP_RUNNING/i)
})

it('两套控制台标识沿用 FRAME 母版的常规轮廓和橙色灯位', () => {
  const source = text('desktop/icon.svg')
  const paths = (svg: string) => svg.match(/<path [^>]+>/g)?.map(path => path.replace(/\s+/g, ' '))
  const regular = paths(source.match(/<g id="regular">([\s\S]*?)<\/g>/)![1])
  expect(regular).toHaveLength(2)
  expect(source).toContain('id="micro"')
  for (const [mode, color] of [['dark', '#F8F9FB'], ['light', '#0B0C12']]) {
    const mark = text('src/director/appearance/' + mode + '-mark.svg')
    expect(paths(mark)).toEqual(regular)
    expect(mark).toContain('fill="' + color + '"')
    expect(mark).toContain('fill="#FF570A"')
  }
})

it('实际 ICO 每档均为方形 32 位 PNG，底色衬托白色 S，16 px 保留 1 px 取景角和 2 px 灯位', () => {
  const ico = readFileSync('desktop/icon.ico')
  const sizes = [16, 20, 24, 32, 40, 48, 64, 96, 128, 256]
  expect(ico.readUInt32LE(0)).toBe(0x00010000)
  expect(ico.readUInt16LE(4)).toBe(sizes.length)
  for (const [index, size] of sizes.entries()) {
    const entry = 6 + index * 16
    expect([ico[entry] || 256, ico[entry + 1] || 256, ico.readUInt16LE(entry + 6)]).toEqual([size, size, 32])
    const offset = ico.readUInt32LE(entry + 12)
    const png = PNG.sync.read(ico.subarray(offset, offset + ico.readUInt32LE(entry + 8)))
    expect([png.width, png.height]).toEqual([size, size])
    const pixel = (x: number, y: number) => png.data.readUInt32BE(4 * (y * size + x))
    const white = 0xf8f9fbff, orange = 0xff570aff, base = 0x101318ff
    expect(pixel(size / 2, size / 2)).toBe(white)
    expect(pixel(size / 2, Math.floor(size / 3))).toBe(base)
    expect(pixel(Math.floor(size * .78), Math.floor(size * .17))).toBe(orange)
    if (size === 16) {
      expect([pixel(3, 2), pixel(3, 4), pixel(5, 2), pixel(12, 11), pixel(10, 13)]).toEqual(Array(5).fill(base))
      expect([pixel(11, 2), pixel(12, 2), pixel(11, 3), pixel(12, 3)]).toEqual(Array(4).fill(orange))
      expect([pixel(4, 3), pixel(11, 12), pixel(13, 3)]).toEqual(Array(3).fill(white))
    }
  }
})

it.each([16, 32])('Mac %i px 菜单栏图标只有黑色和透明度，录制灯与取景角镂空', size => {
  const name = size === 16 ? 'trayTemplate.png' : 'trayTemplate@2x.png'
  const { width, height, data } = PNG.sync.read(readFileSync('desktop/' + name))
  expect([width, height]).toEqual([size, size])
  const alpha = (x: number, y: number) => data[4 * (size * y + x) + 3]
  expect(data.every((channel: number, i: number) => i % 4 === 3 || channel === 0)).toBe(true)
  expect(alpha(size / 2, size / 2)).toBe(255)
  expect(alpha(size * .75, size / 8)).toBe(0)
  expect(alpha(3 * size / 16, size / 8)).toBe(0)
  expect(alpha(size / 2, 0)).toBe(0)
})
