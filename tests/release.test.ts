import { createHash } from 'node:crypto'
import { execFileSync, spawnSync } from 'node:child_process'
import { linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { checkRelease } from '../scripts/check-release.mjs'
import { checkReceipt } from '../scripts/output-receipt.mjs'
import { readDesktopEvidence, desktopSamples } from '../scripts/desktop-evidence.mjs'
import { PERF_THRESHOLDS } from '../scripts/perf-baseline.mjs'

const { version: current } = JSON.parse(readFileSync('package.json', 'utf8'))
const version = current.split(/[-+]/)[0]
const commit = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
const digest = (value: string) => createHash('sha256').update(value).digest('hex')
const asarSha256 = digest('test asar')
const installer = `CSPL-Director-${version}-x64.exe`
const duration = 8 * 3600000
const guide = readFileSync('docs/v1-execution.md', 'utf8').replaceAll('\r\n', '\n')
const samples = {
  startupMs: Array(9).fill(2200), feedbackMs: [100], receiptMs: [80, 45, 80, 80],
  residentMB: [230, 200, 240], trayMB: [140, 150, 139], idleCpu: [1],
}
const run = { platform: 'win32', arch: 'x64', commit, asarSha256, status: 'pass', kind: 'desktop', samples }
const row = (type: string, data: object, ms = 0) => JSON.stringify({ at: new Date(ms), type, data })
const startup = row('startup', { ms: 2100, package: true })
const receipt = (minute: number, at: number, signal = minute) => ({
  label: 'matchup', minutes: minute, connected: 1, at, delay: 45, error: '', signal, expectedSignal: signal,
  revision: minute, expectedRevision: minute,
})
const scenarios = ['schedule', 'operator', 'recovery', 'synced-output', 'staging', 'reviewed-changes', 'isolation', 'integration', 'holding']
const desktopRows = scenarios.flatMap(source => {
  const rows: Array<{type: string, data: object}> = [{ type: 'startup', data: { ms: 2200, package: true } }]
  if (source === 'schedule') rows.push({ type: 'interaction', data: { feedbackMs: 100, ms: 6102 } })
  if (['schedule', 'recovery', 'integration', 'holding'].includes(source))
    rows.push({ type: 'output', data: { ...receipt(1, 0), delay: source === 'recovery' ? 45 : 80 } })
  if (source === 'operator')
    rows.push({ type: 'settingsSleep', data: { before: { residentMB: 230 }, after: { residentMB: 200 } } })
  if (source === 'isolation')
    rows.push({ type: 'uploadDuringClose', data: { uploading: { residentMB: 420 }, released: { residentMB: 140 } } })
  if (source === 'integration') {
    rows.push({ type: 'desktop', data: { residentMB: 240 } }, { type: 'tray', data: { residentMB: 150, cpu: 1 } })
    rows.push({ type: 'export-sleep', data: { released: { residentMB: 139 } } })
  }
  return rows.map((entry, i) => ({ at: new Date(0), source, folder: 'test-' + source, line: i + 1, ...entry }))
})
function desktopLog(rows = desktopRows, summary: object = run) {
  return [...rows.map(r => JSON.stringify(r)), row('perf-baseline', summary)].join('\n')
}
const soakRows = [
  startup,
  row('endurance-start', { obs: true }),
  ...Array.from({ length: 480 }, (_, i) => [
    row('output', receipt(i + 1, i * 60000), i * 60000),
    row('soak', { fps: 60, residentMB: 238, ...receipt(i + 1, (i + 1) * 60000) }, (i + 1) * 60000),
  ]).flat(),
  row('endurance-complete', { elapsed: duration }, duration),
  row('perf-baseline', { ...run, kind: 'soak', samples: { startupMs: [2100], receiptMs: [45], residentMB: [238] } }, duration),
]
const manual = Object.fromEntries(['windows10', 'windows11', 'obs1080p60', 'rehearsal', 'review'].map(
  key => [key, { passed: true, record: 'review.txt' }]))
const nsis = { kind: 'nsis', status: 'pass', version, commit, installerSha256: digest('test package'), asarSha256 }
const manifest = {
  nsis: 'nsis-evidence.json', desktop: 'desktop.jsonl', soak: 'soak.jsonl', manual,
}
let dir: string
const write = (name: string, content: string) => writeFileSync(join(dir, name), content)

function verify(changes = {}) {
  write('release-evidence.json', JSON.stringify({ ...manifest, ...changes }))
  return checkRelease(dir, { version, commit })
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'senn-release-'))
  write(installer, 'test package')
  write(manifest.nsis, JSON.stringify(nsis))
  write('review.txt', 'isolated test record')
  write('desktop.jsonl', desktopLog())
  write('soak.jsonl', soakRows.join('\n'))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

it('发布指南区分四项上限和两项内存优化目标，数值和单位与实际评估一致', () => {
  const limits = [...guide.matchAll(/^\|\s*`(\w+)`\s*\|[^|]+\|\s*(\d+)\s*(ms|MB|%)\s*\|\s*(发布上限|优化目标)\s*\|/gm)]
  expect(limits.map(([, key]) => key).sort()).toEqual(Object.keys(PERF_THRESHOLDS).sort())
  expect(limits.filter(m => m[4] === '优化目标').map(m => m[1])).toEqual(['residentMB', 'trayMB'])
  for (const [, key, value, unit] of limits)
    expect(PERF_THRESHOLDS[key as keyof typeof PERF_THRESHOLDS]).toMatchObject({ warn: Number(value), unit })
})

it('指南清单默认全部待验，填入测试数据后能直接交给检查命令', () => {
  const sample = JSON.parse(guide.match(/```json\n([\s\S]*?)\n```/)?.[1] ?? '{}') as typeof manifest
  expect(Object.keys(sample).sort()).toEqual(Object.keys(manifest).sort())
  expect(Object.keys(sample.manual).sort()).toEqual(Object.keys(manual).sort())
  expect(sample.nsis).toBe(manifest.nsis)
  write('review.md', 'test review')
  for (const item of Object.values(sample.manual)) {
    expect(item.passed).toBe(false)
    item.passed = true
  }
  for (const key of ['desktop', 'soak'] as const) {
    expect(sample[key]).toBe(key + '/evidence.jsonl')
    mkdirSync(join(dir, key))
    write(sample[key], readFileSync(join(dir, manifest[key]), 'utf8'))
  }
  expect(verify(sample)).toBe(nsis.installerSha256)
})

it('只读核对同一构建的安装包、桌面、八小时记录及各项人工验收', () => {
  expect(verify()).toBe(nsis.installerSha256)
  expect(readFileSync(join(dir, installer), 'utf8')).toBe('test package')
  expect(readFileSync(join(dir, 'release-evidence.json'), 'utf8')).toBe(JSON.stringify(manifest))
})

it('命令行使用当前版本和 Git 提交，拒绝缺证或候选版本', () => {
  const runCli = () => spawnSync(process.execPath, ['scripts/check-release.mjs', dir], { encoding: 'utf8', timeout: 10000 })
  expect(runCli().status).toBe(1)
  write('release-evidence.json', JSON.stringify(manifest))
  const result = runCli()
  if (current === version) {
    expect(result.stderr).toBe('')
    expect(result.status).toBe(0)
    expect(result.stdout).toContain(commit)
    expect(result.stdout).toContain(nsis.installerSha256)
  } else {
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('正式版本')
  }
  const candidate = { ...nsis, version: version + '-rc.1' }
  write(manifest.nsis, JSON.stringify(candidate))
  expect(() => checkRelease(dir, candidate)).toThrow(/正式版本/)
})

it('验收记录拒绝硬链接和越界目录联接', () => {
  linkSync(join(dir, 'review.txt'), join(dir, 'other.txt'))
  expect(() => verify()).toThrow(/windows10/)
  rmSync(join(dir, 'other.txt'))
  const other = mkdtempSync(join(tmpdir(), 'senn-outside-'))
  try {
    writeFileSync(join(other, 'review.txt'), 'external')
    symlinkSync(other, join(dir, 'alias'), 'junction')
    const obs1080p60 = { passed: true, record: 'alias/review.txt' }
    expect(() => verify({ manual: { ...manual, obs1080p60 } })).toThrow(/obs1080p60/)
  } finally {
    rmSync(other, { recursive: true, force: true })
  }
})

it.each([
  [{ kind: 'desktop' }, 'NSIS'],
  [{ status: 'fail' }, 'NSIS'],
  [{ version: '0.0.0' }, '版本'],
  [{ commit: 'b'.repeat(40) }, '提交'],
  [{ installerSha256: digest('other') }, '安装包'],
  [{ asarSha256: digest('another build') }, 'app.asar'],
] as const)('复核安装验收输出，手填清单不能覆盖不匹配的记录 %s', (change, reason) => {
  write(manifest.nsis, JSON.stringify({ ...nsis, ...change }))
  expect(() => verify({ ...nsis, manual: { ...manual, nsis: { passed: true, record: 'review.txt' } } })).toThrow(reason)
})

it.each([
  [{ nsis: 'review.txt' }, 'NSIS'],
  [{ manual: {} }, 'windows10'],
  [{ manual: { ...manual, windows10: { passed: false, record: 'review.txt' } } }, 'windows10'],
  [{ manual: { ...manual, obs1080p60: { passed: true, record: 'missing.txt' } } }, 'obs1080p60'],
  [{ manual: { ...manual, review: { passed: true, record: 'release-evidence.json' } } }, 'review'],
  [{ manual: { ...manual, review: { passed: true, record: 'desktop.jsonl' } } }, 'review'],
  [{ desktop: '../other.jsonl' }, '目录'],
] as const)('拒绝缺证、越界和版本不匹配的发布材料 %s', (change, reason) => {
  expect(() => verify(change)).toThrow(reason)
})

it.each([
  [{ samples: {} }, 'startupMs'],
  [{ samples: { ...samples, idleCpu: [] } }, 'idleCpu'],
  [{ samples: { ...samples, startupMs: [1, null] } }, 'startupMs'],
  [{ samples: { ...samples, residentMB: [200, 251] } }, '常驻内存'],
  [{ samples: { ...samples, feedbackMs: [15001] } }, '操作反馈'],
  [{ kind: 'integration' }, 'desktop'],
  [{ commit: 'c'.repeat(40) }, '提交'],
  [{ platform: 'darwin' }, 'Windows x64'],
  [{ status: 'fail' }, 'desktop'],
  [{ status: 'warn' }, '原始验收'],
] as const)('按原始样本复算，拒绝非完整桌面验收 %s', (change, reason) => {
  write('desktop.jsonl', desktopLog(desktopRows, { ...run, ...change }))
  expect(() => verify()).toThrow(reason)
})

const soakLog = soakRows.join('\n')
function desktopMemory(residentMB: number, trayMB: number, status = 'warn') {
  const rows = structuredClone(desktopRows)
  Object.assign(rows.find(r => r.type === 'desktop')!.data, { residentMB })
  Object.assign(rows.find(r => r.type === 'tray')!.data, { residentMB: trayMB })
  const measured = desktopSamples(rows)
  write('desktop.jsonl', desktopLog(rows, { ...run, status, samples: measured }))
}

it('桌面和长稳仅内存超优化目标时保留 WARN，命令行列出峰值并允许发布', () => {
  desktopMemory(703, 321)
  const rows = soakRows.slice(0, -1)
  rows[3] = rows[3].replace('"residentMB":238', '"residentMB":260')
  rows.push(row('perf-baseline', {
    ...run, kind: 'soak', status: 'warn',
    samples: { startupMs: [2100], receiptMs: Array(480).fill(45), residentMB: [260, ...Array(479).fill(238)] },
  }, duration))
  write('soak.jsonl', rows.join('\n'))
  write('release-evidence.json', JSON.stringify(manifest))
  const result = spawnSync(process.execPath, ['scripts/check-release.mjs', dir], { encoding: 'utf8', timeout: 10000 })
  expect(result.status).toBe(0)
  expect(result.stderr).toMatch(/WARN.*desktop.*703.*250 MB/)
  expect(result.stderr).toMatch(/WARN.*desktop.*321.*150 MB/)
  expect(result.stderr).toMatch(/WARN.*soak.*260.*250 MB/)
  expect(result.stdout).toContain(nsis.installerSha256)
})

it.each([[251, 150], [250, 151], [1024, 1024]])('仅内存告警可以放行，常驻 %d MB、托盘 %d MB', (resident, tray) => {
  desktopMemory(resident, tray)
  expect(verify()).toBe(nsis.installerSha256)
})

it.each([[1025, 150], [250, 1025]])('内存超过硬上限依然拦截，常驻 %d MB、托盘 %d MB', (resident, tray) => {
  desktopMemory(resident, tray)
  expect(() => verify()).toThrow(/硬上限/)
})

it.each(['fail', 'pass', 'skipped'])('不能把内存告警与原始状态 %s 的冲突放行', status => {
  desktopMemory(703, 321, status)
  expect(() => verify()).toThrow(/原始验收/)
})

it.each([
  ['startup', { ms: 3001 }, '启动至可操作'],
  ['interaction', { feedbackMs: 101 }, '操作反馈'],
  ['output', { delay: 201 }, '输出确认'],
  ['tray', { cpu: 1.01 }, '空闲 CPU'],
] as const)('内存告警不能掩盖其他发布上限 %s', (type, change, reason) => {
  const rows = structuredClone(desktopRows)
  Object.assign(rows.find(r => r.type === 'desktop')!.data, { residentMB: 703 })
  Object.assign(rows.find(r => r.type === type)!.data, change)
  write('desktop.jsonl', desktopLog(rows, { ...run, status: 'warn', samples: desktopSamples(rows) }))
  expect(() => verify()).toThrow(reason)
})

it.each([
  ['"ms":2100', '"ms":3001', '启动至可操作'],
  ['"delay":45', '"delay":201', '输出确认'],
])('长稳中的内存告警不能掩盖 %s 超限', (before, after, reason) => {
  const log = soakLog.replace('"residentMB":238', '"residentMB":260').replace('"status":"pass"', '"status":"warn"')
  write('soak.jsonl', log.replaceAll(before, after))
  expect(() => verify()).toThrow(reason)
})

it.each([
  ['未打包', soakLog.replace('"package":true', '"package":false'), '打包'],
  ['无起点', soakRows.filter(line => !line.includes('endurance-start')).join('\n'), 'endurance-start'],
  ['时长不足', soakLog.replace('"elapsed":28800000', '"elapsed":10000'), '8 小时'],
  ['仅一条采样', [...soakRows.slice(0, 4), ...soakRows.slice(-2)].join('\n'), '采样'],
  ['采样间隔过长', soakLog.replace('00:02:00', '00:03:20'), '采样'],
  ['顺序错误', soakLog.replace('"minutes":2,', '"minutes":3,'), '采样'],
  ['原始内存告警与汇总状态不符', soakLog.replace('"residentMB":238', '"residentMB":260'), '常驻内存'],
  ['轮末内存超过硬上限', soakLog.replace('"residentMB":238', '"residentMB":1025'), '硬上限'],
  ['轮末内存无效', soakLog.replace('"residentMB":238', '"residentMB":null'), '采样'],
  ['原始回执超标', soakLog.replace('"delay":45', '"delay":210'), '输出确认'],
  ['损坏的 JSON', '{\n' + soakLog, 'JSON'],
])('拒绝稳定性记录中的%s', (_, log, reason) => {
  write('soak.jsonl', log)
  expect(() => verify()).toThrow(reason)
})

it.each([
  ['遗漏一条回执', soakRows.filter((_, i) => i !== 2).join('\n')],
  ['回执报错', soakLog.replace('"error":""', '"error":"stopped"')],
  ['回执无时延', soakLog.replace('"delay":45', '"delay":null')],
])('连续运行中%s时不能借其他分钟的有效数据放行', (_, log) => {
  write('soak.jsonl', log)
  expect(() => verify()).toThrow(/回执/)
})

it.each([
  ['holding', 'startup', { ms: 5000 }, '启动至可操作'],
  ['operator', 'startup', { ms: 3500 }, '启动至可操作'],
  ['recovery', 'output', { delay: 250 }, '输出确认'],
  ['recovery', 'output', { error: '有图片加载失败' }, '回执'],
  ['staging', 'startup', { ms: null }, '启动'],
  ['operator', 'settingsSleep', { after: { residentMB: 251 } }, '常驻内存'],
  ['isolation', 'uploadDuringClose', { released: { residentMB: 151 } }, '托盘'],
  ['integration', 'export-sleep', { released: { residentMB: 151 } }, '托盘'],
] as const)('完整桌面汇总不能掩盖 %s 中的异常原始样本 %s', (source, type, change, reason) => {
  const rows = structuredClone(desktopRows)
  const target = rows.find(r => r.source === source && r.type === type)!
  Object.assign(target.data, change)
  write('desktop.jsonl', desktopLog(rows))
  expect(() => verify()).toThrow(reason)
})

it.each(scenarios)('缺少工作库 %s 的原始记录时拒绝发布', source => {
  write('desktop.jsonl', desktopLog(desktopRows.filter(r => r.source !== source)))
  expect(() => verify()).toThrow(source)
})

it('从独立工作库收集原始行，保留故障原因和行号，不把工作库路径或其他日志带入汇总', async () => {
  const folders = new Map<string, string>()
  for (const source of scenarios) {
    const folder = join(dir, 'test-' + source)
    mkdirSync(folder)
    folders.set(source, folder)
    const entries = desktopRows.filter(r => r.source === source).map(r => row(r.type, r.data))
    entries.splice(1, 0, row('local-only', { path: dir }))
    if (source === 'integration') entries.push(row('late-image-fault', { delay: 7000, error: '有图片加载失败' }))
    writeFileSync(join(folder, 'evidence.jsonl'), entries.join('\n'))
  }
  const records = await readDesktopEvidence(folders)
  expect(JSON.stringify(records)).not.toContain(JSON.stringify(dir).slice(1, -1))
  expect(records.find(r => r.type === 'late-image-fault')).toMatchObject({ source: 'integration', diagnostic: expect.stringContaining('缺失图片') })
  expect(records.find(r => r.type === 'settingsSleep')?.line).toBe(3)
  expect(desktopSamples(records)).toEqual(samples)
  expect(desktopSamples(records.filter(r => r.source !== 'schedule'), 'integration').startupMs).toHaveLength(8)
})

it('拒绝相同来源重复计数、同一工作库冒充不同来源、漏掉回执以及汇总与原始记录不符', () => {
  write('desktop.jsonl', desktopLog([...desktopRows, desktopRows[0]]))
  expect(() => verify()).toThrow(/重复/)
  write('desktop.jsonl', desktopLog(desktopRows.map(r => r.source === 'operator' ? { ...r, folder: 'test-schedule' } : r)))
  expect(() => verify()).toThrow(/重复/)
  write('desktop.jsonl', desktopLog(desktopRows.filter(r => r.source !== 'recovery' || r.type !== 'output')))
  expect(() => verify()).toThrow(/recovery/)
  write('desktop.jsonl', desktopLog(desktopRows, { ...run, samples: { ...samples, receiptMs: [80] } }))
  expect(() => verify()).toThrow(/receiptMs/)
})

function changeReceipt(type: 'output' | 'soak', patch: object) {
  const rows = [...soakRows]
  const index = 2 + (123 - 1) * 2 + Number(type === 'soak')
  const observation = JSON.parse(rows[index])
  expect(observation.type).toBe(type)
  Object.assign(observation.data, patch)
  rows[index] = JSON.stringify(observation)
  write('soak.jsonl', rows.join('\n'))
}

for (const type of ['output', 'soak'] as const) {
  it.each([
    ['图片报错', { error: '有图片加载失败' }],
    ['无错误字段', { error: undefined }],
    ['输出断开', { connected: 0 }],
    ['信号不符', { signal: 1 }],
    ['版本不符', { revision: 1 }],
    ['未记录目标', { expectedSignal: undefined }],
    ['超时', { at: (type === 'soak' ? 123 : 122) * 60000 - 5000 }],
    ['未来时间', { at: duration }],
    ['回执时延无效', { delay: -1 }],
  ] as const)(`第 123 轮 ${type} %s，后续正常也拒绝放行`, (_, patch) => {
    changeReceipt(type, patch)
    expect(() => verify()).toThrow(/123.*回执/)
  })
}

it('轮末允许 BP 推进到新的信号，每次回执分别对齐当时的输出', () => {
  changeReceipt('soak', { signal: 124, expectedSignal: 124 })
  expect(verify()).toBe(nsis.installerSha256)
})

it('在线和离线都拒绝同一信号中途改变首次确认时延', () => {
  const start = JSON.parse(row('output', { ...receipt(54, 0, 182), delay: 1517 }))
  const end = JSON.parse(row('soak', { ...receipt(54, 60000, 182), delay: 6920 }, 60000))
  expect(() => checkReceipt(end, 54, start)).toThrow(/54.*同一信号.*时延/)
  changeReceipt('soak', { delay: 46 })
  expect(() => verify()).toThrow(/123.*同一信号.*时延/)
})

it('在线分钟末检查要求同一轮的动作回执，拒绝缺失、画面错配和过早复用', () => {
  const start = JSON.parse(row('output', receipt(1, 0)))
  const end = JSON.parse(row('soak', receipt(1, 60000), 60000))
  expect(() => checkReceipt(end, 1, start)).not.toThrow()
  expect(() => checkReceipt(end, 1)).toThrow(/配对/)
  for (const patch of [{ label: 'ending' }, { minutes: 2 }])
    expect(() => checkReceipt(end, 1, { ...start, data: { ...start.data, ...patch } })).toThrow(/配对/)
  expect(() => checkReceipt(end, 1, end)).toThrow(/配对/)
  expect(() => checkReceipt(end, 1, { ...start, at: end.at })).toThrow(/配对/)
})

it('轮末新信号的慢回执不能被动作后的快回执掩盖', () => {
  changeReceipt('soak', { signal: 124, expectedSignal: 124, delay: 250 })
  expect(() => verify()).toThrow(/输出确认/)
})

it('拒绝把另一画面的回执或同一帧重复当作一分钟后的检查', () => {
  changeReceipt('soak', { label: 'ending' })
  expect(() => verify()).toThrow(/123.*回执/)
  changeReceipt('soak', { at: 122 * 60000 })
  expect(() => verify()).toThrow(/123.*回执/)
})
