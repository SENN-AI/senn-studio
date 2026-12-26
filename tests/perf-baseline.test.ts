import { describe, expect, it } from 'vitest'
import { PERF_THRESHOLDS, evaluatePerfMetrics, extractPerfSamples } from '../scripts/verify-desktop.mjs'

type PerfStatus = 'pass' | 'warn' | 'fail' | 'skipped'

it('同一信号的心跳不重复计时，轮末已经推进的信号单独计入', () => {
  const rows = [
    { type: 'output', data: { signal: 1, delay: 15 } },
    { type: 'soak', data: { signal: 1, delay: 15 } },
    { type: 'output', data: { signal: 2, delay: 22 } },
    { type: 'soak', data: { signal: 3, delay: 31 } },
  ]
  expect(extractPerfSamples(rows).receiptMs).toEqual([15, 22, 31])
})

type PerfMetricResult = {
  key: string
  label: string
  unit: string
  status: PerfStatus
  measured: number | null
  average: number | null
  min: number | null
  samples: number
  target: number | null
  hardLimit: number | null
  source: string
}

type PerfReport = {
  status: PerfStatus
  metrics: PerfMetricResult[]
  warnings: PerfMetricResult[]
  failures: PerfMetricResult[]
  skipped: PerfMetricResult[]
  summary: string
}

type PerfBaselineError = Error & {
  name: string
  status: string
  report: PerfReport
}

type ThresholdOverride = Record<
  string,
  { warn?: number; fail?: number; target?: number; hardLimit?: number; max?: number; label?: string; unit?: string }
>

const evaluate = evaluatePerfMetrics as unknown as (
  samples?: Record<string, unknown> | null,
  thresholds?: ThresholdOverride,
) => PerfReport

const extract = extractPerfSamples as unknown as (rows: unknown[]) => Record<string, number[]>

function metric(report: PerfReport, key: string) {
  const found = report.metrics.find((item) => item.key === key)
  if (!found) throw Error('基线报告缺少指标 ' + key)
  return found
}

function captureFailure(run: () => unknown) {
  try {
    run()
  } catch (error) {
    return error as PerfBaselineError
  }
  throw Error('预期超过硬上限时抛出错误')
}

describe('性能基线默认阈值', () => {
  it('与 docs/v1-execution.md 发布目标及严重劣化硬上限一致', () => {
    expect(PERF_THRESHOLDS.startupMs).toMatchObject({ warn: 3000, fail: 15000 })
    expect(PERF_THRESHOLDS.feedbackMs).toMatchObject({ warn: 100, fail: 15000 })
    expect(PERF_THRESHOLDS.receiptMs).toMatchObject({ warn: 200, fail: 3000 })
    expect(PERF_THRESHOLDS.residentMB).toMatchObject({ warn: 250, fail: 1024 })
    expect(PERF_THRESHOLDS.trayMB).toMatchObject({ warn: 150, fail: 1024 })
    expect(PERF_THRESHOLDS.idleCpu).toMatchObject({ warn: 1, fail: 80 })
  })
})

describe('性能基线评估 evaluatePerfMetrics', () => {
  it('全部达标时返回 pass，并生成中文结构化摘要', () => {
    const report = evaluate({
      startupMs: [1800, 2200],
      feedbackMs: [60],
      receiptMs: [120, 180],
      residentMB: [210],
      trayMB: [120],
      idleCpu: [0.5, 0.8],
    })
    expect(report.status).toBe('pass')
    expect(report.warnings).toEqual([])
    expect(report.failures).toEqual([])
    expect(report.skipped).toEqual([])
    expect(report.metrics.map((item) => item.status)).toEqual(['pass', 'pass', 'pass', 'pass', 'pass', 'pass'])
    expect(metric(report, 'startupMs')).toMatchObject({
      label: '启动至可操作（冷启动）',
      unit: 'ms',
      status: 'pass',
      measured: 2200,
      average: 2000,
      min: 1800,
      samples: 2,
      target: 3000,
      hardLimit: 15000,
    })
    expect(metric(report, 'idleCpu')).toMatchObject({ measured: 0.8, average: 0.65, status: 'pass', target: 1, hardLimit: 80 })
    expect(report.summary).toContain('性能基线评估（目标来源：docs/v1-execution.md 发布目标；每项取最大实测样本）')
    expect(report.summary).toContain('[PASS] 启动至可操作（冷启动）：实测最大 2200 ms（2 个样本，平均 2000 ms）')
    expect(report.summary).toContain('目标 ≤ 3000 ms')
    expect(report.summary).toContain('硬上限 ≤ 15000 ms')
    expect(report.summary).toContain('结论：PASS（6 项全部达标，0 项未采集）')
  })

  it('实测值等于目标线时按“超过才告警”判为 pass', () => {
    const report = evaluate({ startupMs: [3000], receiptMs: [200], residentMB: [250], trayMB: [150], idleCpu: [1] })
    expect(report.status).toBe('pass')
    expect(report.warnings).toEqual([])
  })

  it('超过目标线但未超过硬上限时返回 warn，并带具体指标名与实测值', () => {
    const report = evaluate({
      startupMs: [1200, 3400],
      feedbackMs: [90],
      receiptMs: [150],
      residentMB: [230],
      trayMB: [120],
      idleCpu: [0.6],
    })
    expect(report.status).toBe('warn')
    expect(report.failures).toEqual([])
    expect(report.warnings.map((item) => item.key)).toEqual(['startupMs'])
    expect(metric(report, 'startupMs')).toMatchObject({
      status: 'warn',
      measured: 3400,
      average: 2300,
      samples: 2,
      target: 3000,
      hardLimit: 15000,
    })
    expect(report.summary).toContain('[WARN] 启动至可操作（冷启动）：实测最大 3400 ms（2 个样本，平均 2300 ms）')
    expect(report.summary).toContain('目标 ≤ 3000 ms｜硬上限 ≤ 15000 ms')
    expect(report.summary).toContain('结论：WARN（1 项超过发布目标但未超过硬上限，仅告警不拦截）')
  })

  it.each([101, 6089, 15000])('操作反馈 %d ms 超过目标但仍在硬上限内时仅告警', (value) => {
    const report = evaluate({ feedbackMs: [value] })
    expect(report.status).toBe('warn')
    expect(report.summary).toContain(`[WARN] 操作反馈：实测最大 ${value} ms`)
    expect(report.summary).toContain('目标 ≤ 100 ms｜硬上限 ≤ 15000 ms')
  })

  it('多个指标超目标线时全部列出 warn，仍不抛错拦截', () => {
    const report = evaluate({ receiptMs: [250], residentMB: [260], trayMB: [160], idleCpu: [1.5] })
    expect(report.status).toBe('warn')
    expect(report.warnings.map((item) => item.key)).toEqual(['receiptMs', 'residentMB', 'trayMB', 'idleCpu'])
    for (const item of report.warnings) {
      expect(report.summary).toContain('[WARN] ' + item.label)
      expect(report.summary).toContain('实测最大 ' + item.measured + ' ' + item.unit)
    }
  })

  it('超过硬上限时返回 fail 状态并抛出可读错误', () => {
    const failure = captureFailure(() =>
      evaluate({
        startupMs: [15001],
        feedbackMs: [100],
        receiptMs: [5000],
        residentMB: [2048],
        trayMB: [128],
        idleCpu: [0.5],
      }),
    )
    expect(failure).toBeInstanceOf(Error)
    expect(failure.name).toBe('PerfBaselineError')
    expect(failure.status).toBe('fail')
    expect(failure.report.status).toBe('fail')
    expect(failure.report.warnings).toEqual([])
    expect(failure.report.failures.map((item) => item.key)).toEqual(['startupMs', 'receiptMs', 'residentMB'])
    expect(metric(failure.report, 'startupMs')).toMatchObject({ status: 'fail', measured: 15001, hardLimit: 15000 })
    expect(metric(failure.report, 'receiptMs')).toMatchObject({ status: 'fail', measured: 5000, hardLimit: 3000 })
    expect(metric(failure.report, 'residentMB')).toMatchObject({ status: 'fail', measured: 2048, hardLimit: 1024 })
    expect(metric(failure.report, 'feedbackMs').status).toBe('pass')
    expect(metric(failure.report, 'trayMB').status).toBe('pass')
    expect(metric(failure.report, 'idleCpu').status).toBe('pass')
    expect(failure.message).toContain('性能基线严重劣化，超过硬上限（已拦截）')
    expect(failure.message).toContain('启动至可操作（冷启动）')
    expect(failure.message).toContain('实测最大 15001 ms')
    expect(failure.message).toContain('硬上限 ≤ 15000 ms')
    expect(failure.message).toContain('输出确认（动作回执延迟）')
    expect(failure.message).toContain('实测最大 5000 ms')
    expect(failure.message).toContain('常驻内存（进程组）')
    expect(failure.message).toContain('实测最大 2048 MB')
    expect(failure.message).toContain('结论：FAIL（3 项超过硬上限，0 项超过发布目标，0 项未采集）')
  })

  it.each([
    ['startupMs', 15001],
    ['feedbackMs', 15001],
    ['receiptMs', 3001],
    ['residentMB', 1025],
    ['trayMB', 1025],
    ['idleCpu', 81],
  ] as const)('单项 %s 超过硬上限 %d 时同样抛错拦截', (key, value) => {
    const failure = captureFailure(() => evaluate({ [key]: [value] }))
    expect(failure.name).toBe('PerfBaselineError')
    expect(failure.report.status).toBe('fail')
    expect(metric(failure.report, key)).toMatchObject({ status: 'fail', measured: value, hardLimit: value - 1 })
  })

  it('全空时明确报告未采集，不输出通过结论', () => {
    const report = evaluate({})
    expect(report.status).toBe('skipped')
    expect(report.metrics).toHaveLength(6)
    for (const item of report.metrics) {
      expect(item.status).toBe('skipped')
      expect(item.measured).toBeNull()
      expect(item.average).toBeNull()
      expect(item.samples).toBe(0)
    }
    expect(report.skipped).toHaveLength(6)
    expect(report.summary).toContain('[SKIP] 启动至可操作（冷启动）：未采集到有效样本｜目标 ≤ 3000 ms｜硬上限 ≤ 15000 ms')
    expect(report.summary).toContain('结论：SKIP（无可用性能样本，6 项未采集）')
    expect(report.summary).not.toContain('PASS')
  })

  it('缺失字段、空数组与非法样本被稳健忽略，不影响有效指标', () => {
    expect(evaluate().status).toBe('skipped')
    expect(evaluate(null).status).toBe('skipped')
    const report = evaluate({
      startupMs: [1800, Number.NaN, Number.POSITIVE_INFINITY, null, '2000', -5],
      receiptMs: null,
      residentMB: [],
      trayMB: undefined,
      idleCpu: undefined,
    })
    expect(report.status).toBe('pass')
    expect(metric(report, 'startupMs')).toMatchObject({
      status: 'pass',
      measured: 1800,
      average: 1800,
      samples: 1,
    })
    expect(metric(report, 'feedbackMs').status).toBe('skipped')
    expect(metric(report, 'receiptMs').status).toBe('skipped')
    expect(metric(report, 'residentMB').status).toBe('skipped')
    expect(metric(report, 'trayMB').status).toBe('skipped')
    expect(metric(report, 'idleCpu').status).toBe('skipped')
    expect(report.skipped).toHaveLength(5)
    expect(report.summary).toContain('结论：PASS（1 项全部达标，5 项未采集）')
  })

  it('支持自定义阈值覆盖并保留默认指标名', () => {
    const report = evaluate({ startupMs: 150 }, { startupMs: { warn: 100, fail: 200 } })
    expect(metric(report, 'startupMs')).toMatchObject({
      label: '启动至可操作（冷启动）',
      unit: 'ms',
      measured: 150,
      target: 100,
      hardLimit: 200,
      status: 'warn',
    })
    expect(metric(report, 'receiptMs').status).toBe('skipped')
    const failure = captureFailure(() => evaluate({ startupMs: 250 }, { startupMs: { warn: 100, fail: 200 } }))
    expect(failure.message).toContain('启动至可操作（冷启动）')
    expect(failure.message).toContain('实测最大 250 ms')
    expect(failure.message).toContain('硬上限 ≤ 200 ms')
  })
})

describe('从现有 E2E 证据日志提取性能样本', () => {
  it('首个确认框开启延迟与包含二次确认的完整上屏耗时分开采集', () => {
    const samples = extract([{ type: 'interaction', data: { ms: 5100, clicks: 2, feedbackMs: 67 } }])
    expect(samples.feedbackMs).toEqual([67])
    expect(extract([{ type: 'interaction', data: { ms: 5100, feedbackMs: null } }]).feedbackMs).toEqual([])
  })

  it('映射启动、操作反馈、输出回执、常驻/托盘内存与空闲 CPU 样本', () => {
    const samples = extract([
      { type: 'startup', data: { ms: 2100, package: false, port: 1 } },
      { type: 'interaction', data: { ms: 420, clicks: 2, withMaterialConfirmation: true } },
      { type: 'output', data: { label: 'matchup', delay: 180, fps: 60, error: '' } },
      { type: 'output', data: { label: 'connected', delay: null } },
      { type: 'desktop', data: { cpu: 12.5, residentMB: 230, privateMB: 120, processes: 4 } },
      { type: 'tray', data: { cpu: 0.8, residentMB: 140, privateMB: 80, processes: 3, windows: 0 } },
      { type: 'soak', data: { minutes: 1, fps: 60, cpu: 9, residentMB: 260, privateMB: 150, processes: 5 } },
      { type: 'windows', data: { fieldMerge: true } },
      { bad: true },
      null,
    ])
    expect(samples.startupMs).toEqual([2100])
    expect(samples.feedbackMs).toEqual([420])
    expect(samples.receiptMs).toEqual([180])
    expect(samples.residentMB).toEqual([230, 260])
    expect(samples.trayMB).toEqual([140])
    expect(samples.idleCpu).toEqual([0.8])
  })

  it('证据行缺少 data 或字段类型异常时返回空样本', () => {
    expect(extract([])).toEqual({
      startupMs: [],
      feedbackMs: [],
      receiptMs: [],
      residentMB: [],
      trayMB: [],
      idleCpu: [],
    })
    const samples = extract([
      { type: 'startup' },
      { type: 'output', data: { delay: '180' } },
      { type: 'tray', data: { residentMB: -1, cpu: null } },
    ])
    expect(samples).toEqual({
      startupMs: [],
      feedbackMs: [],
      receiptMs: [],
      residentMB: [],
      trayMB: [],
      idleCpu: [],
    })
  })
})
