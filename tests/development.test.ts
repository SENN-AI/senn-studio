import { spawnSync } from 'node:child_process'
import {
  copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync,
  rmSync, statSync, symlinkSync, writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { expect, it } from 'vitest'
import { npmCommand, requireWindowsPack } from '../scripts/dev-platform.mjs'
import { fixture, seed } from '../scripts/desktop-harness.mjs'
import { copyLibrary } from '../desktop/storage'

it('临时目录有别名时，迁移前后使用同一物理路径校验隔离范围', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'senn-alias-'))
  try {
    const target = join(parent, 'physical')
    const alias = join(parent, 'alias')
    mkdirSync(target)
    symlinkSync(target, alias, 'junction')
    const root = await fixture(alias)
    expect(root).toBe(realpathSync(root))
    await seed(root)
    const profile = root + '.profile'
    mkdirSync(profile)
    const dest = join(profile, 'Migrated')
    expect((await copyLibrary(root, dest)).dest).toBe(dest)
  } finally {
    rmSync(parent, { recursive: true, force: true })
  }
})

it('Mac 直接调用 npm，安装程序只允许 Windows x64 构建', () => {
  expect(npmCommand('darwin')).toEqual(['npm'])
  expect(npmCommand('win32')).toEqual(['cmd.exe', '/d', '/c', 'npm.cmd'])
  for (const arch of ['arm64', 'x64']) expect(() => requireWindowsPack('darwin', arch)).toThrow(/Windows x64/)
  expect(() => requireWindowsPack('win32', 'x64')).not.toThrow()
})

it('新工作区不依赖已装模块，拒绝额外参数和共享依赖目录', () => {
  const root = mkdtempSync(join(tmpdir(), 'senn 测试 '))
  try {
    mkdirSync(join(root, 'scripts'))
    for (const name of ['senn.js', 'package.json', 'scripts/dev-platform.mjs'])
      copyFileSync(new URL('../' + name, import.meta.url), join(root, name))
    const run = (...args: string[]) => spawnSync(process.execPath, ['senn', ...args], {
      cwd: root, encoding: 'utf8', timeout: 5000,
    })
    const help = run()
    expect(help.status).toBe(0)
    expect(help.stdout).toContain('node senn setup')
    expect(run('dev', '--port=3190').status).toBe(2)
    expect(run('unknown').status).toBe(2)
    const missing = run('dev')
    expect(missing.status).toBe(1)
    expect(missing.stderr).toContain('node senn setup')
    expect(existsSync(join(root, 'node_modules'))).toBe(false)
    expect(existsSync(join(root, 'dist'))).toBe(false)

    if (process.platform === 'darwin') {
      const name = '预览 SENN Studio（临时库）.command'
      const command = join(root, name)
      copyFileSync(new URL('../' + name, import.meta.url), command)
      expect(statSync(command).mode & 0o100).toBe(0o100)
      const opened = spawnSync(command, [], {
        cwd: '/', encoding: 'utf8', timeout: 5000,
        env: { ...process.env, PATH: '/usr/bin:/bin:' + dirname(process.execPath) },
      })
      expect(opened.status).toBe(1)
      expect(opened.stdout).toContain('独立资料库')
      expect(opened.stderr).toContain('预览依赖或 Electron 不完整')
      expect(opened.stderr).toContain('node senn setup')
      expect(existsSync(join(root, 'node_modules'))).toBe(false)
    }

    const shared = join(root, 'shared')
    mkdirSync(shared)
    writeFileSync(join(shared, 'marker'), 'original')
    mkdirSync(join(root, 'releases'))
    symlinkSync(shared, join(root, 'releases/windows'), 'junction')
    const pack = run('pack')
    expect(pack.status).toBe(1)
    expect(pack.stderr).toContain('releases/windows 是链接')
    rmSync(join(root, 'releases/windows'))
    symlinkSync(shared, join(root, 'node_modules'), 'junction')
    const setup = run('setup')
    expect(setup.status).toBe(1)
    expect(setup.stderr).toContain('node_modules 是链接')
    expect(readFileSync(join(shared, 'marker'), 'utf8')).toBe('original')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
