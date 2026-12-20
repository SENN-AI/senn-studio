import { build } from 'esbuild'
import { mkdir, copyFile, readFile, writeFile } from 'node:fs/promises'
const broker = process.env.SENN_REMOTE_BROKER || ''
const suffix = process.env.SENN_REMOTE_SUFFIX || ''
const domain = /^(?=.{1,210}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/
if (broker || suffix) {
  if (!domain.test(suffix) || !domain.test(broker) || broker === suffix || broker.endsWith('.' + suffix))
    throw Error('请同时指定独立的服务主机名 SENN_REMOTE_BROKER 与遥控域 SENN_REMOTE_SUFFIX')
}
await mkdir('build', { recursive: true })
const options = {
  platform: 'node',
  bundle: true,
  target: 'node22',
  external: ['electron'],
  logLevel: 'info',
  loader: { '.css': 'empty' },
}
await build({
  ...options,
  entryPoints: ['desktop/main.ts', 'desktop/preload.ts'],
  format: 'cjs',
  outdir: 'build',
  outExtension: { '.js': '.cjs' },
})
await build({
  ...options,
  entryPoints: ['server/director/index.mjs'],
  format: 'esm',
  outfile: 'build/director.mjs',
  packages: 'external',
  define: {
    'import.meta.env.MODE': '"production"',
    'import.meta.env.remoteConfig': JSON.stringify(broker ? { broker, suffix } : null),
  },
})
await copyFile('desktop/icon.ico', 'build/icon.ico')
// The macOS Dock uses the full-colour icon. The menu bar tints a separate transparent template.
for (const name of ['trayTemplate.png', 'trayTemplate@2x.png'])
  await copyFile('desktop/' + name, 'build/' + name)
const ico = await readFile('desktop/icon.ico')
for (const [size, name] of [[128, 'icon.png'], [256, 'icon@2x.png']]) {
  let entry = 6
  const end = entry + ico.readUInt16LE(4) * 16
  while (entry < end && (ico[entry] || 256) !== size) entry += 16
  if (entry >= end) throw Error('桌面图标缺少 ' + size + 'px 图层')
  const offset = ico.readUInt32LE(entry + 12)
  const data = ico.subarray(offset, offset + ico.readUInt32LE(entry + 8))
  if (data.toString('ascii', 1, 4) !== 'PNG') throw Error('桌面图标需要内嵌 PNG')
  await writeFile('build/' + name, data)
}
await build({
  entryPoints: ['src/remote/Phone.tsx'], bundle: true, minify: true,
  target: ['safari16', 'chrome108'], outfile: 'build/remote.js',
})
