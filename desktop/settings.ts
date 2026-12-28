import { app, dialog, safeStorage, shell, globalShortcut } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import { randomBytes } from 'node:crypto'
import { readState } from '../server/state-format.mjs'
import { copyLibrary, readJson, writeJson, separate } from './storage'
import {
  defaultAppearance,
  isAppearance,
  mergeSettings,
  normalizeAppearance,
  type Appearance,
  type LocalSettings,
  type Question,
} from '../src/shared/desktop'

const repository = 'SENN-AI/senn-studio'
const releasesUrl = `https://github.com/${repository}/releases`

async function latestRelease() {
  const signal = AbortSignal.timeout(9000)
  const response = await fetch(`https://api.github.com/repos/${repository}/releases/latest`, { signal })
  if (response.ok) {
    const data = (await response.json()) as { tag_name: string; body: string }
    return { tag: data.tag_name, notes: data.body?.slice(0, 2000) }
  }
  const limited = response.status === 403 && response.headers.get('x-ratelimit-remaining') === '0'
  const unavailable = Error('暂时无法检查版本，请稍后再试')
  if (!limited && response.status !== 429) throw unavailable

  const page = await fetch(`${releasesUrl}/latest`, { method: 'HEAD', signal })
  const prefix = `${releasesUrl}/tag/`
  if (!page.ok || !page.url.startsWith(prefix)) throw unavailable
  const tag = decodeURIComponent(page.url.slice(prefix.length).split(/[?#]/)[0])
  if (!tag) throw unavailable
  return { tag, notes: '请在 GitHub 查看此版本的更新说明。' }
}

export const defaults = {
  appearance: defaultAppearance,
  enabled: false,
  keys: {
    pause: 'Ctrl+Alt+1',
    victory: 'Ctrl+Alt+2',
    stop: 'Ctrl+Alt+3',
    emergency: 'Ctrl+Alt+0',
    mute: 'Ctrl+Alt+M',
  } as Record<string, string>,
  startAtLogin: false,
  external: false,
}
type Local = typeof defaults & {
  root?: string
  pending?: string
  moveTo?: string
  obsKey?: string
  externalKey?: string
}
export function protectedLibraries(profile: string) {
  const { root, pending, moveTo } = readJson<Partial<Local>>(path.join(profile, 'machine.json'), {})
  return [profile, root, pending, moveTo].filter((dir): dir is string => !!dir)
}
export function preferences(profile: string, isolated: string | undefined, protectedRoots: string[], version = app.getVersion()) {
  const file = path.join(profile, 'machine.json')
  let config: Local = { ...defaults, ...readJson(file, {}) }
  config.appearance = normalizeAppearance(config.appearance)
  const original = config.root || isolated || path.join(profile, 'Library')
  let root = original
  let warning = ''
  let migratingLegacy = false
  let secretWarning = ''
  function checkRoot(dest: string) {
    for (const dir of protectedRoots) separate(dir, dest)
    if (app.isPackaged) separate(path.dirname(process.execPath), dest)
  }
  function activate() {
    if (root !== original) update({ root, pending: undefined, moveTo: undefined })
  }
  function fallback() {
    if (root === original || isolated || migratingLegacy) return false
    update({ pending: undefined, moveTo: undefined })
    root = original
    warning = '新资料未能启用，已回到原资料。请核对副本。'
    return true
  }
  async function prepare() {
    checkRoot(original)
    const file = path.join(original, 'data', 'state.json')
    if (config.root && !fs.existsSync(file)) throw Error('未找到资料库，请检查磁盘连接')
    const old = fs.existsSync(file) && !readState(fs.readFileSync(file, 'utf8')).studio
    if (old) {
      migratingLegacy = true
      const dest = path.join(profile, 'Migrated-' + Date.now())
      checkRoot(dest)
      const copy = await copyLibrary(original, dest)
      root = copy.dest
      if (copy.missing) warning = '迁移保留了 ' + copy.missing + ' 个缺失素材引用，请在上屏前检查。'
      return
    }
    if (!config.pending && !config.moveTo) return
    try {
      root = config.moveTo || config.pending!
      checkRoot(root)
      if (config.moveTo) await copyLibrary(original, root)
      readState(fs.readFileSync(path.join(root, 'data/state.json'), 'utf8'))
    } catch (error) {
      if (!fallback()) throw error
    }
  }
  const logDir = path.join(profile, 'diagnostics')
  const update = (patch: Partial<Local>) => {
    const next = { ...config, ...patch }
    writeJson(file, next)
    config = next
  }
  const encrypt = async (value: string) => {
    if (!value) return ''
    if (!(await safeStorage.isAsyncEncryptionAvailable())) throw Error('系统密钥服务暂不可用，无法加密保存密码或密钥，请检查系统账户状态')
    return (await safeStorage.encryptStringAsync(value)).toString('base64')
  }
  const decrypt = async (value?: string) => {
    if (!value) return ''
    try {
      return (await safeStorage.decryptStringAsync(Buffer.from(value, 'base64'))).result
    } catch {
      secretWarning = '系统无法读取联动密钥。请重新保存 OBS 密码或更换本机控制密钥。'
      return ''
    }
  }
  const secrets = async () => {
    secretWarning = ''
    return {
      password: await decrypt(config.obsKey),
      key: config.external ? await decrypt(config.externalKey) : '',
    }
  }
  let conflicts: string[] = []
  // Emergency is dispatched directly by the main process. It keeps the service
  // alive, but only other registered shortcuts need a renderer for confirmation.
  const bound = new Set<string>()
  function bind(trigger: (action: string) => void) {
    globalShortcut.unregisterAll()
    bound.clear()
    conflicts = []
    if (!config.enabled) return
    for (const [action, key] of Object.entries({ emergency: config.keys.emergency, ...config.keys })) {
      if (!key) continue
      try {
        if (globalShortcut.register(key, () => trigger(action))) bound.add(action)
        else conflicts.push(key)
      } catch {
        conflicts.push(key)
      }
    }
  }
  const currentAppearance = (): Appearance => config.appearance
  const info = () => ({
    appearance: currentAppearance(),
    enabled: config.enabled,
    keys: config.keys,
    startAtLogin: config.startAtLogin,
    external: config.external,
    conflicts,
    root,
    warning: secretWarning || warning,
    nextRoot: config.moveTo ?? config.pending,
    version,
    freeGB: Math.floor((fs.statfsSync(root).bavail * fs.statfsSync(root).bsize) / 2 ** 30),
    passwordSet: !!config.obsKey,
  })
  async function command(key: string, value: unknown, ask: (question: Question) => Promise<boolean>) {
    if (key === 'info') return info()
    if (key === 'appearance') {
      if (!isAppearance(value)) throw Error('未知的界面外观')
      update({ appearance: value })
      return value
    }
    if (key === 'password') {
      update({ obsKey: await encrypt(String(value)) })
      return
    }
    if (key === 'showKey' && config.external) return decrypt(config.externalKey)
    if (key === 'rotateKey' && config.external) {
      update({ externalKey: await encrypt(randomBytes(32).toString('hex')) })
      return
    }
    if (key === 'settings') {
      const { base, edit } = value as { base: LocalSettings; edit: LocalSettings }
      for (const input of [base, edit]) {
        if (!input?.keys || typeof input.keys !== 'object' || Array.isArray(input.keys) ||
          !Object.values(input.keys).every((k) => typeof k === 'string' && k.length < 90) ||
          ![input.enabled, input.external, input.startAtLogin].every((v) => typeof v === 'boolean'))
          throw Error('本机设置数据不完整，已阻止保存，请重新打开设置后再试')
      }
      const merged = mergeSettings(base, edit, config)
      if (merged.conflict) throw Error('另一窗口已更改快捷键，未保存。请核对最新快捷键。')
      const { enabled, keys, startAtLogin, external } = merged.value
      update({
        enabled,
        keys,
        startAtLogin,
        external,
        externalKey: external
          ? config.externalKey || (await encrypt(randomBytes(32).toString('hex')))
          : undefined,
      })
      if (!isolated && app.isPackaged) app.setLoginItemSettings({ openAtLogin: !!startAtLogin })
      return
    }
    if (key === 'folder') return shell.openPath(root)
    if (key === 'exports') return shell.openPath(path.join(root, 'exports'))
    if (key === 'update') return latestRelease()
    if (key === 'releases') return shell.openExternal(releasesUrl)
    if (key === 'diagnostics') {
      const dest = await dialog.showSaveDialog({
        title: '导出脱敏日志',
        defaultPath: 'CSPL-diagnostics-' + Date.now() + '.json',
      })
      if (!dest.filePath) return
      const logs = fs
        .readdirSync(logDir)
        .filter((name) => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(name))
        .map((name) => fs.readFileSync(path.join(logDir, name), 'utf8'))
      writeJson(dest.filePath, { version, arch: process.arch, logs })
      return '脱敏日志已导出'
    }
    if (['migrate', 'backup', 'relocate'].includes(key)) {
      if (isolated && key !== 'backup') throw Error('当前为独立隔离启动模式，不支持在设置中切换资料目录')
      const selection = await dialog.showOpenDialog({
        title: key === 'migrate' ? '选择含 data 目录的旧版或备份目录' : '选择独立存放位置，将新建子目录',
        properties: ['openDirectory', 'createDirectory'],
      })
      if (!selection.filePaths.length) return
      const stamp = new Date().toISOString().replace(/[:.]/g, '-')
      const base = selection.filePaths[0]
      const isImport = key === 'migrate'
      const dest = path.join(
        isImport ? profile : base,
        'CSPL-' + (key === 'backup' ? 'Backup-' : 'Library-') + stamp,
      )
      checkRoot(dest)
      separate(isImport ? base : root, dest)
      if (key === 'relocate') {
        update({ moveTo: dest, pending: undefined })
        return '下次启动时，将复制退出前保存的全部资料。原目录保留。'
      }
      const copy = await copyLibrary(isImport ? base : root, dest)
      if (key === 'backup') return '备份已核验并保存至 ' + copy.dest
      if (copy.missing) {
        const accepted = await ask({
          title: '切换到缺少素材的副本？',
          message: '有 ' + copy.missing + ' 个素材引用缺失。继续后将在下次启动时切换，原资料仍会保留。',
          action: '下次启动切换',
        })
        if (!accepted) return '未切换，保留副本供核对'
      }
      update({ pending: copy.dest, moveTo: undefined })
      return '副本已核验。下次启动切换，原资料保留在 ' + root
    }
    throw Error('不支持该桌面操作，请重启导播台后重试')
  }
  return {
    get root() {
      return root
    },
    prepare,
    activate,
    fallback,
    logDir,
    secrets,
    hasShortcuts: () => bound.size > 0,
    needsShortcutWindow: () => [...bound].some(action => action !== 'emergency'),
    bind,
    command,
    currentAppearance,
    info,
  }
}
