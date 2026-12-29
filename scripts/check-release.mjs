import { execFileSync } from 'node:child_process'
import { lstatSync, readFileSync, realpathSync } from 'node:fs'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { isDeepStrictEqual } from 'node:util'
import {
  PERF_THRESHOLDS, SOAK_DURATION_MS, SOAK_INTERVAL_MS, evaluatePerfMetrics, extractPerfSamples, parseEvidenceRows,
} from './perf-baseline.mjs'
import { isStableVersion, sha256 } from './verify-installer.mjs'
import { checkReceipt } from './output-receipt.mjs'
import { desktopSamples } from './desktop-evidence.mjs'

function requireEvidence(condition, reason) {
  if (!condition) throw Error(reason)
}

function evidenceFile(root, name, label) {
  requireEvidence(typeof name === 'string' && name && !isAbsolute(name), `${label} 需要验收目录内的相对路径`)
  const file = resolve(root, name)
  const local = relative(root, file)
  requireEvidence(local !== '..' && !local.startsWith('..' + sep) && !isAbsolute(local), `${label} 越出验收目录`)
  const info = lstatSync(file, { throwIfNoEntry: false })
  requireEvidence(info?.isFile() && info.nlink === 1 && info.size > 0 && relative(file, realpathSync.native(file)) === '',
    `${label} 缺少有效的本地文件`)
  return file
}

function parseJson(text, label) {
  try {
    return JSON.parse(text)
  } catch {
    throw Error(`${label} JSON 格式错误`)
  }
}

function checkEndurance(rows) {
  const start = rows.findIndex(row => row.type === 'endurance-start')
  const end = rows.findIndex(row => row.type === 'endurance-complete')
  requireEvidence(start >= 0, '缺少 endurance-start 记录')
  const first = Date.parse(rows[start].at)
  const last = Date.parse(rows[end]?.at)
  requireEvidence(end > start && Number.isFinite(rows[end].data.elapsed) && rows[end].data.elapsed >= SOAK_DURATION_MS
    && last - first >= SOAK_DURATION_MS - 1000,
    '未完成连续 8 小时验收')
  let previous = first
  let count = 0
  let received
  for (const row of rows.slice(start + 1, end)) {
    const { type, at, data } = row
    const time = Date.parse(at)
    if (type === 'output') {
      requireEvidence(!received && time >= previous, `第 ${count + 1} 次稳定性采样输出回执重复或乱序`)
      checkReceipt(row, count + 1)
      received = row
    }
    if (type !== 'soak') continue
    checkReceipt(row, count + 1, received)
    received = undefined
    requireEvidence(data.minutes === ++count && Number.isFinite(data.residentMB) && data.residentMB >= 0
      && time > previous && time - previous < 2 * SOAK_INTERVAL_MS, `第 ${count} 次稳定性采样缺失或次序错误`)
    previous = time
  }
  requireEvidence(!received && last >= previous && last - previous < 2 * SOAK_INTERVAL_MS, '稳定性采样未覆盖整个验收期')
}

function checkRun(file, build, kind) {
  const rows = parseEvidenceRows(readFileSync(file, 'utf8'), kind)
  const last = rows.at(-1)
  const data = last?.data
  requireEvidence(last?.type === 'perf-baseline' && data?.kind === kind, `${kind} 不是完整的验收记录`)
  requireEvidence(data.platform === 'win32' && data.arch === 'x64', `${kind} 须在 Windows x64 验收`)
  const startups = rows.filter(row => row.type === 'startup')
  requireEvidence(startups.length && startups.every(row => row.data.package === true), `${kind} 缺少打包版启动记录`)
  requireEvidence(data.commit === build.commit, `${kind} 的验收提交不一致`)
  requireEvidence(data.asarSha256 === build.asarSha256, `${kind} 的 app.asar 与安装验收不一致`)

  if (kind === 'soak') checkEndurance(rows)
  const samples = kind === 'soak' ? extractPerfSamples(rows) : desktopSamples(rows.slice(0, -1))
  const required = kind === 'desktop' ? Object.keys(PERF_THRESHOLDS) : ['startupMs', 'receiptMs', 'residentMB']
  for (const key of required) {
    const values = samples?.[key]
    requireEvidence(Array.isArray(values) && values.length && values.every(value => Number.isFinite(value) && value >= 0),
      `${kind} 缺少有效性能样本 ${key}`)
  }
  const report = evaluatePerfMetrics(samples)
  const blocking = []
  for (const metric of report.warnings) {
    const detail = `${metric.label} ${metric.measured} ${metric.unit} > ${metric.target} ${metric.unit}`
    if (PERF_THRESHOLDS[metric.key].optimizationOnly) {
      console.warn(`[WARN] ${kind} 超过内存优化目标，${detail}`)
    } else {
      blocking.push(detail)
    }
  }
  requireEvidence(!blocking.length, `${kind} 未达到发布目标，${blocking.join('，')}`)
  if (kind === 'desktop') {
    for (const key of required) requireEvidence(isDeepStrictEqual(samples[key], data.samples?.[key]),
      `${kind} ${PERF_THRESHOLDS[key].label} ${key} 汇总与原始样本不一致`)
  }
  // The saved status must reflect the recomputed result, including memory warnings.
  requireEvidence(data.status === report.status,
    `${kind} 原始验收状态与复算不一致，实测 ${report.status} ${report.warnings.map(m => m.label).join('、')}`)
}

export function checkRelease(directory, { version, commit }) {
  const root = realpathSync.native(directory)
  const file = evidenceFile(root, 'release-evidence.json', '验收清单')
  const evidence = parseJson(readFileSync(file, 'utf8'), '验收清单')
  const nsis = evidenceFile(root, evidence?.nsis, 'NSIS 安装验收')
  const build = parseJson(readFileSync(nsis, 'utf8'), 'NSIS 安装验收')
  requireEvidence(build?.kind === 'nsis' && build.status === 'pass', 'NSIS 安装验收未通过')
  requireEvidence(build.version === version && isStableVersion(version), '须与 package.json 正式版本一致')
  requireEvidence(build.commit === commit, '安装验收与当前提交不符')
  const installer = evidenceFile(root, `CSPL-Director-${version}-x64.exe`, 'Windows 安装包')
  requireEvidence(sha256(installer) === build.installerSha256, '安装包与安装验收的 SHA-256 不一致')
  requireEvidence(/^[0-9a-f]{64}$/.test(build.asarSha256), '缺少安装验收的 app.asar SHA-256')

  const desktop = evidenceFile(root, evidence.desktop, 'desktop')
  const soak = evidenceFile(root, evidence.soak, 'soak')
  for (const key of ['windows10', 'windows11', 'obs1080p60', 'rehearsal', 'review']) {
    const item = evidence.manual?.[key]
    requireEvidence(item?.passed === true, `${key} 缺少人工通过结论`)
    const record = evidenceFile(root, item.record, key)
    requireEvidence(![file, installer, nsis, desktop, soak].some(path => relative(path, record) === ''),
      `${key} 需要独立的验收记录`)
  }
  checkRun(desktop, build, 'desktop')
  checkRun(soak, build, 'soak')
  return build.installerSha256
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    requireEvidence(process.argv.length === 3, '用法：npm run check:release -- <独立验收目录>')
    const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
    const commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: import.meta.dirname, encoding: 'utf8' }).trim()
    const hash = checkRelease(process.argv[2], { version, commit })
    console.log(`v${version} ${commit} 发布材料检查通过。安装包 SHA-256 ${hash}`)
  } catch (error) {
    console.error('发布材料检查未通过：' + error.message)
    process.exitCode = 1
  }
}
