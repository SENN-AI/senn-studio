import { spawnSync } from 'node:child_process'
import { existsSync, lstatSync, readFileSync } from 'node:fs'
import path, { join, posix, relative } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { isSennCommand } from '../senn.js'

const REPO_ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)))

const PRIVATE_DIRECTORIES = new Set(['data', 'exports', 'backups', 'logs', 'qa', 'work', 'recordings', '.trash'])
const PRIVATE_FILES = new Set(['machine.json', 'remote-identity.json', 'evidence.jsonl', 'nsis-evidence.json', 'release-evidence.json'])
const PRIVATE_EXTENSIONS = /\.(pem|key|p12|pfx|mp4|mkv)$/i

function normalizeRepoPath(value) {
  return value.replace(/\\/g, '/')
}

/**
 * @typedef {{ ok: boolean, errors: string[] }} AuditResult
 * @typedef {{ path: string, content: string }} MarkdownDocument
 */

/**
 * 契约 1：私有资料、密钥与本机打包产物不得进入 Git。
 * @param {string[]} trackedFiles
 * @returns {AuditResult}
 */
export function auditPrivateTrackedFiles(trackedFiles) {
  const errors = []
  for (const raw of trackedFiles) {
    const file = normalizeRepoPath(String(raw)).replace(/^\.\//, '')
    if (/^releases\//i.test(file) && file !== 'releases/README.md') {
      errors.push(`禁止追踪 ${file}，请将产物留在本机，Git 中仅保留 releases/README.md。`)
      continue
    }
    const reason = matchPrivateReason(file)
    if (!reason) continue
    errors.push(
      `禁止追踪私有资料或密钥：${file}（命中 ${reason}）；请从 Git 移除并仅保留在本地隔离目录。`,
    )
  }
  return { ok: errors.length === 0, errors }
}

/**
 * 契约 2：Markdown 相对链接及其章节必须存在。
 * @param {MarkdownDocument[]} documents
 * @param {(repoPath: string) => boolean} pathExists
 * @returns {AuditResult}
 */
export function auditMarkdownLinks(documents, pathExists) {
  const errors = []
  const pages = new Map(documents.map(({ path, content }) => {
    const lines = stripFencedCode(content.split(/\r?\n/))
    return [normalizeRepoPath(path), { lines, anchors: markdownAnchors(lines) }]
  }))
  for (const document of documents) {
    const source = normalizeRepoPath(document.path)
    const { lines } = pages.get(source)
    lines.forEach((line, index) => {
      const visible = stripInlineCode(line)
      for (const rawTarget of extractLinkTargets(visible)) {
        if (isIgnoredLink(rawTarget)) continue
        const [file, fragment] = rawTarget.split('#', 2)
        const target = decodeLink(file.split('?')[0])
        const resolved = target ? resolveRepoPath(source, target) : source
        if (resolved === null) {
          errors.push(`${document.path}:${index + 1} 相对链接越出仓库：${target}`)
          continue
        }
        if (target && !pathExists(resolved)) {
          errors.push(
            `${document.path}:${index + 1} 相对链接目标不存在：${target}（解析为 ${resolved}）`,
          )
        } else if (fragment && /\.md$/i.test(resolved) && !pages.get(resolved)?.anchors.has(decodeLink(fragment))) {
          errors.push(`${document.path}:${index + 1} Markdown 章节不存在：${rawTarget}（请核对 ${resolved} 的标题）`)
        }
      }
    })
  }
  return { ok: errors.length === 0, errors }
}

/**
 * 契约 3：Markdown 中提及的 `npm run <script>` 必须在 package.json 的 scripts 中存在。
 * @param {MarkdownDocument[]} documents
 * @param {Record<string, string>} scripts
 * @returns {AuditResult}
 */
export function auditMarkdownNpmScripts(documents, scripts) {
  return auditCommands(documents, /\bnpm\s+run\s+([\w.:-]+)/g, name => Object.hasOwn(scripts, name), 'npm 脚本')
}

/** @param {MarkdownDocument[]} documents */
export function auditMarkdownSennCommands(documents) {
  return auditCommands(documents, /\bnode\s+(?:\.\/)?senn(?:\.js)?\s+([\w.:-]+)/g, isSennCommand, 'SENN 命令')
}

function auditCommands(documents, pattern, exists, label) {
  const errors = []
  for (const { path, content } of documents) {
    content.split(/\r?\n/).forEach((line, index) => {
      for (const match of line.matchAll(pattern)) {
        const name = match[1].replace(/[.:-]+$/, '')
        if (name && !exists(name)) errors.push(`${path}:${index + 1} 提及不存在的 ${label}：${match[0]}`)
      }
    })
  }
  return { ok: errors.length === 0, errors }
}

/**
 * 契约 4：README.md 中出现的发布版本号必须与 package.json 的 version 一致。
 * 明确标注为正式版/历史/旧版的链接视为已发布历史版本，不参与当前版本比对。
 * @param {string} readmeContent
 * @param {string} version
 * @returns {AuditResult}
 */
export function auditReadmeVersion(readmeContent, version) {
  const current = String(version ?? '').trim().replace(/^v/i, '')
  if (!current) {
    return { ok: false, errors: ['package.json 缺少 version，无法校验 README.md 版本。'] }
  }
  const content = String(readmeContent ?? '')
  const withoutHistorical = content.replace(
    /\[[^\]\n]*(?:正式版|历史版本?|旧版本?)[^\]\n]*\]\([^)\n]*\)/g,
    ' ',
  )
  const found = new Map()
  const record = (value, source) => {
    if (!value || found.has(value)) return
    found.set(value, source)
  }
  for (const match of withoutHistorical.matchAll(/\bv(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\b/g)) {
    record(match[1], `v${match[1]}`)
  }
  for (const match of withoutHistorical.matchAll(
    /\/releases\/(?:download|tag)\/v?([0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?)/g,
  )) {
    record(match[1], `releases 链接 ${match[0]}`)
  }
  for (const match of withoutHistorical.matchAll(
    /CSPL-Director-([0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?)-x64(?:\.exe)?/gi,
  )) {
    record(match[1], `安装包文件名 ${match[0]}`)
  }

  const errors = []
  for (const [value, source] of found) {
    if (value === current) continue
    errors.push(
      `README.md 发布版本 v${value}（${source}）与 package.json version ${current} 不一致。`,
    )
  }
  if (!found.has(current)) {
    errors.push(`README.md 未标注当前发布版本 v${current}（package.json version 为 ${current}）。`)
  }
  return { ok: errors.length === 0, errors }
}

function matchPrivateReason(file) {
  const segments = file.split('/').filter(Boolean)
  if (segments.length === 0) return null
  const base = segments[segments.length - 1].toLowerCase()
  if (PRIVATE_FILES.has(base)) return base
  if (PRIVATE_EXTENSIONS.test(base)) return base.slice(base.lastIndexOf('.'))
  const directories = segments.slice(0, -1).map((segment) => segment.toLowerCase())
  const privateDir = directories.find((segment) => PRIVATE_DIRECTORIES.has(segment))
  if (privateDir) return `${privateDir}/`
  if (base === '.env.example') return null
  if (base === '.env' || base.startsWith('.env.')) return '.env'
  return null
}

function stripFencedCode(lines) {
  const result = []
  let fence = null
  for (const line of lines) {
    if (fence) {
      const close = line.match(/^\s{0,3}(`{3,}|~{3,})\s*$/)
      if (close && close[1][0] === fence.char && close[1].length >= fence.length) fence = null
      result.push('')
      continue
    }
    const open = line.match(/^\s{0,3}(`{3,}|~{3,})(.*)$/)
    if (open && !(open[1][0] === '`' && open[2].includes('`'))) {
      fence = { char: open[1][0], length: open[1].length }
      result.push('')
      continue
    }
    result.push(line)
  }
  return result
}

function stripInlineCode(line) {
  return line.replace(/(`+)([\s\S]*?)\1/g, '')
}

function extractLinkTargets(line) {
  const targets = []
  const pattern = /!?\[(?:[^\[\]]|\[[^\[\]]*\])*\]\(((?:[^()]|\([^()]*\))*)\)/g
  for (const match of line.matchAll(pattern)) {
    const raw = match[1].trim()
    if (!raw) continue
    if (raw.startsWith('<')) {
      const end = raw.indexOf('>')
      targets.push(end === -1 ? raw.slice(1) : raw.slice(1, end))
    } else {
      targets.push(raw.split(/\s+/)[0])
    }
  }
  return targets
}

function markdownAnchors(lines) {
  const anchors = new Set()
  for (const [i, line] of lines.entries()) {
    const heading = line.match(/^ {0,3}#{1,6}\s+(.+?)\s*$/)?.[1] ??
      (/^ {0,3}(?:=+|-+)\s*$/.test(lines[i + 1]) ? line.trim() : '')
    if (!heading) continue
    const slug = heading.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/<[^>]+>/g, '')
      .replace(/\s+#+$/, '').toLowerCase().replace(/[^\p{L}\p{M}\p{N}_ -]/gu, '').replace(/ /g, '-')
    let id = slug
    for (let suffix = 1; anchors.has(id); suffix++) id = slug + '-' + suffix
    anchors.add(id)
  }
  return anchors
}

function decodeLink(target) {
  try {
    return decodeURIComponent(target)
  } catch {
    return target
  }
}

function isIgnoredLink(target) {
  if (target.startsWith('//')) return true
  return /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(target)
}

function resolveRepoPath(fromFile, target) {
  const normalizedTarget = normalizeRepoPath(target)
  const absolute = normalizedTarget.startsWith('/')
  const base = absolute ? '.' : posix.dirname(normalizeRepoPath(fromFile))
  const joined = posix.normalize(posix.join(base, normalizedTarget.replace(/^\/+/, '')))
  if (joined === '..' || joined.startsWith('../')) return null
  return joined
}

function repoPathExists(repoRoot, file) {
  const absolute = path.resolve(repoRoot, file)
  const local = normalizeRepoPath(relative(repoRoot, absolute))
  if (local === '..' || local.startsWith('../') || path.isAbsolute(local)) return false
  return existsSync(absolute)
}

function gitFiles(repoRoot, args = []) {
  const result = spawnSync('git', ['ls-files', '-z', ...args], { cwd: repoRoot, encoding: 'utf8' })
  if (result.error) throw result.error
  if (result.status !== 0) {
    throw new Error((result.stderr || '').trim() || `git ls-files 退出码 ${result.status}`)
  }
  return result.stdout.split('\0').filter(Boolean)
}

function main() {
  let trackedFiles
  let markdownPaths
  try {
    trackedFiles = gitFiles(REPO_ROOT)
    const untrackedDocs = gitFiles(REPO_ROOT, ['--others', '--exclude-standard', '--', ':(icase)*.md'])
    markdownPaths = [...trackedFiles, ...untrackedDocs].filter(file => /\.md$/i.test(file) && !matchPrivateReason(file))
  } catch (error) {
    console.error(`无法读取 git ls-files：${error.message}`)
    process.exitCode = 1
    return
  }

  const packageJson = JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8'))
  const documents = markdownPaths.map(path => {
    const file = join(REPO_ROOT, path)
    if (!lstatSync(file).isFile()) throw Error(`文档必须是普通文件：${path}`)
    return { path, content: readFileSync(file, 'utf8') }
  })
  const readmeContent = documents.find(doc => doc.path === 'README.md')?.content ?? ''

  const checks = [
    {
      name: '契约 1：私有资料、密钥与本机打包产物不入 Git',
      result: auditPrivateTrackedFiles(trackedFiles),
    },
    {
      name: '契约 2：Markdown 内部相对链接和章节有效',
      result: auditMarkdownLinks(documents, (repoPath) => repoPathExists(REPO_ROOT, repoPath)),
    },
    {
      name: '契约 3：Markdown 中 npm run 脚本存在',
      result: auditMarkdownNpmScripts(documents, packageJson.scripts),
    },
    {
      name: '契约 4：README.md 版本号与 package.json 一致',
      result: auditReadmeVersion(readmeContent, packageJson.version),
    },
    {
      name: '契约 5：Markdown 中 node senn 命令存在',
      result: auditMarkdownSennCommands(documents),
    },
  ]

  let failed = false
  for (const { name, result } of checks) {
    if (result.ok) {
      console.log(`通过  ${name}`)
      continue
    }
    failed = true
    console.error(`失败  ${name}`)
    for (const error of result.errors) console.error(`  - ${error}`)
  }
  if (failed) {
    console.error(`仓库契约检查未通过（共 ${checks.length} 项契约）。`)
    process.exitCode = 1
    return
  }
  console.log(`仓库契约检查全部通过（扫描 ${markdownPaths.length} 个 Markdown 文件）。`)
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) main()
