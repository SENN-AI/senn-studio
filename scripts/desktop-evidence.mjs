import { readFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { checkReceipt } from './output-receipt.mjs'
import { extractPerfSamples, parseEvidenceRows } from './perf-baseline.mjs'

// Every usable launch counts, including libraries that exercise a failure after startup.
const required = {
  schedule: ['interaction', 'output'],
  operator: ['settingsSleep'],
  recovery: ['output'],
  'synced-output': [],
  staging: [],
  'reviewed-changes': [],
  isolation: ['uploadDuringClose'],
  integration: ['output', 'desktop', 'tray', 'export-sleep'],
  holding: ['output'],
}
const measurements = new Set(['startup', ...Object.values(required).flat()])
const diagnostics = {
  'late-image-fault': '故意加载缺失图片，验证迟到的错误回执',
  serviceFailure: '主动中断本机服务，验证重连和退出',
  uploadDuringClose: 'uploading 为首个上传请求暂缓期间的快照，仅 released 计入托盘内存',
}

// Preserve source row numbers, never copy the absolute paths or unrelated application logs.
export async function readDesktopEvidence(folders) {
  const records = []
  for (const [source, folder] of folders) {
    const file = join(folder, 'evidence.jsonl')
    const rows = parseEvidenceRows(await readFile(file, 'utf8'), file)
    rows.forEach(({ at, type, data }, index) => {
      if (!measurements.has(type) && !Object.hasOwn(diagnostics, type)) return
      records.push({ source, folder: basename(folder), line: index + 1, at, type, data, diagnostic: diagnostics[type] })
    })
  }
  return records
}

// Reuse the collection rules for the portable release evidence, without trusting a saved summary.
export function desktopSamples(rows, kind = 'desktop') {
  const seen = new Map()
  const folders = new Set()
  for (const row of rows) {
    const { source, folder, line, type, data } = row
    if (!Object.hasOwn(required, source) || (!measurements.has(type) && !Object.hasOwn(diagnostics, type)))
      throw Error('桌面性能记录来源或类型不明')
    if (typeof folder !== 'string' || !folder || /[/\\]/.test(folder)) throw Error(source + ' 工作库标识无效')
    if (!seen.has(source)) {
      if (folders.has(folder)) throw Error(source + ' 工作库重复')
      folders.add(folder)
      seen.set(source, { folder, line: 0, types: new Set() })
    }
    const group = seen.get(source)
    if (folder !== group.folder || !Number.isSafeInteger(line) || line <= group.line ||
        (type === 'startup' && group.types.has(type)))
      throw Error(source + ' 工作库记录重复、冲突或乱序')
    if (group.line === 0 && type !== 'startup') throw Error(source + ' 缺少启动记录')
    group.line = line
    if (type === 'output') {
      checkReceipt(row)
      if (data.delay === null) continue
    }
    group.types.add(type)
  }
  for (const [source, types] of Object.entries(required)) {
    if (kind === 'integration' && source === 'schedule') continue
    for (const type of ['startup', ...types]) {
      if (!seen.get(source)?.types.has(type)) throw Error(`缺少 ${source} 工作库的 ${type} 记录`)
    }
  }
  return extractPerfSamples(rows, { strict: true })
}
