import fs from 'node:fs'
import { cp, mkdir, rename, stat, lstat, readdir, readFile } from 'node:fs/promises'
import { createHash, randomUUID } from 'node:crypto'
import path from 'node:path'
import { readState, mediaPath } from '../server/state-format.mjs'

export function writeJson(file: string, value: unknown) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = file + '.' + randomUUID() + '.tmp'
  fs.writeFileSync(tmp, JSON.stringify(value), { flag: 'wx', flush: true })
  fs.renameSync(tmp, file)
}

export function readJson<T>(file: string, fallback: T): T {
  if (!fs.existsSync(file)) return fallback
  return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))
}

function contains(root: string, file: string) {
  const rel = path.relative(root, file)
  return rel === '' || (!path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep))
}

export function separate(first: string, second: string) {
  const real = (dir: string): string => {
    if (fs.existsSync(dir)) return fs.realpathSync(dir)
    if (path.dirname(dir) === dir) throw Error('目标磁盘不可用，请检查磁盘连接后重试')
    return path.join(real(path.dirname(dir)), path.basename(dir))
  }
  const left = real(path.resolve(first)),
    right = real(path.resolve(second))
  if (contains(left, right) || contains(right, left)) throw Error('安装、资料和副本目录不能重合或嵌套')
}

async function digest(name: string) {
  const hash = createHash('sha256')
  for await (const part of fs.createReadStream(name)) hash.update(part)
  return hash.digest('hex')
}

async function inventory(root: string) {
  const out: Record<string, string> = Object.create(null)
  async function visit(rel: string) {
    const file = path.join(root, rel)
    const info = await lstat(file)
    if (info.isSymbolicLink()) throw Error('资料目录包含快捷方式或符号链接，无法校验，请改用普通文件夹备份')
    if (info.isFile()) {
      if (
        rel.startsWith('data' + path.sep + 'assets' + path.sep) &&
        !mediaPath('/' + path.relative('data/assets', rel).split(path.sep).join('/'))
      )
        throw Error('资料目录含不支持的素材类型')
      out[rel] = await digest(file)
      return
    }
    if (!info.isDirectory()) throw Error('资料目录包含无法识别的特殊文件，已停止操作')
    for (const next of (await readdir(file)).sort()) await visit(path.join(rel, next))
  }
  await visit('data')
  if (fs.existsSync(path.join(root, 'exports'))) await visit('exports')
  return JSON.stringify(out)
}

export async function copyLibrary(from: string, into: string) {
  const src = fs.realpathSync(from)
  const parent = fs.realpathSync(path.dirname(path.resolve(into)))
  const dest = path.join(parent, path.basename(into))
  separate(src, dest)
  if (fs.existsSync(dest)) throw Error('目标必须是独立的新目录，不能与原目录重合或嵌套')
  const sourceState = path.join(src, 'data/state.json')
  const before = await inventory(src)
  const data = readState(await readFile(sourceState, 'utf8'))
  const stage = dest + '.staging-' + randomUUID()
  await mkdir(stage)
  for (const name of ['data', 'exports']) {
    const source = path.join(src, name)
    if (fs.existsSync(source))
      await cp(source, path.join(stage, name), { recursive: true, force: false, errorOnExist: true })
  }
  if (before !== (await inventory(stage)) || before !== (await inventory(src)))
    throw Error('源文件正在变化或副本校验失败，未切换资料')
  const refs = JSON.stringify(data).match(/\/assets\/[^"]+/g) ?? []
  let missing = 0
  for (const ref of new Set(refs)) {
    const decoded = decodeURIComponent(ref)
    if (!mediaPath(decoded.slice(7))) throw Error('资料中包含不支持的素材路径或格式，未切换资料库')
    const file = path.resolve(stage, 'data', '.' + decoded)
    if (!contains(path.join(stage, 'data', 'assets'), file)) throw Error('资料中的素材路径超出本机资料目录，已拒绝读取')
    if (!(await stat(file).catch(() => null))?.isFile()) missing++
  }
  await rename(stage, dest)
  return { dest, missing }
}

export function logEvent(folder: string, event: string, detail: Record<string, string | boolean | number> = {}) {
  try {
    fs.mkdirSync(folder, { recursive: true })
    const today = new Date().toISOString().slice(0, 10)
    for (const file of fs.readdirSync(folder)) {
      if (!/^\d{4}-\d{2}-\d{2}\.jsonl$/.test(file)) continue
      const full = path.join(folder, file)
      if (Date.parse(file.slice(0, 10)) < Date.parse(today) - 13 * 86400000) fs.unlinkSync(full)
    }
    const file = path.join(folder, today + '.jsonl')
    if (fs.existsSync(file) && fs.statSync(file).size > 2_000_000) return
    fs.appendFileSync(file, JSON.stringify({ at: Date.now(), event, ...detail }) + '\n')
  } catch {
    console.warn('诊断目录不可写')
  }
}
