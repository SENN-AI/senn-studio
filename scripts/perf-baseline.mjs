export const SOAK_INTERVAL_MS = 60_000
export const SOAK_DURATION_MS = 8 * 3_600_000

/** A corrupt row could hide a slow sample. Fail with the location, without echoing local data. */
export function parseEvidenceRows(text, label) {
  return text.trimEnd().split(/\r?\n/).map((line, i) => {
    let row
    try {
      row = JSON.parse(line)
    } catch {
      throw Error(`${label}:${i + 1} JSON 格式错误`)
    }
    if (typeof row?.type !== 'string' || !row.data || typeof row.data !== 'object')
      throw Error(`${label}:${i + 1} 缺少验收事件或数据`)
    return row
  })
}

/**
 * 两级性能阈值：
 * - warn：日常检查超过目标时告警。发布复核仅对 optimizationOnly 标记的内存指标保留告警放行。
 * - fail：明显异常/卡死级劣化硬上限，超过直接抛错拦截。
 */
export const PERF_THRESHOLDS = Object.freeze({
  startupMs: Object.freeze({
    label: '启动至可操作（冷启动）',
    unit: 'ms',
    warn: 3000,
    fail: 15000,
    source: 'docs/v1-execution.md：启动至可操作 3 秒',
  }),
  feedbackMs: Object.freeze({
    label: '操作反馈',
    unit: 'ms',
    warn: 100,
    fail: 15000,
    source: 'docs/v1-execution.md：操作反馈 100 ms',
  }),
  receiptMs: Object.freeze({
    label: '输出确认（动作回执延迟）',
    unit: 'ms',
    warn: 200,
    fail: 3000,
    source: 'docs/v1-execution.md：输出确认 200 ms',
  }),
  residentMB: Object.freeze({
    label: '常驻内存（进程组）',
    unit: 'MB',
    warn: 250,
    optimizationOnly: true,
    fail: 1024,
    source: 'docs/v1-execution.md：进程组常驻优化目标 250 MB',
  }),
  trayMB: Object.freeze({
    label: '托盘常驻内存',
    unit: 'MB',
    warn: 150,
    optimizationOnly: true,
    fail: 1024,
    source: 'docs/v1-execution.md：托盘优化目标 150 MB',
  }),
  idleCpu: Object.freeze({
    label: '空闲 CPU',
    unit: '%',
    warn: 1,
    fail: 80,
    source: 'docs/v1-execution.md：空闲 CPU 1%',
  }),
})

function isPerfSampleValue(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
}

function validPerfNumbers(value) {
  const list = Array.isArray(value) ? value : [value]
  return list.filter(isPerfSampleValue)
}

function formatPerfNumber(value) {
  if (!Number.isFinite(value)) return '-'
  return Number.isInteger(value) ? String(value) : String(Math.round(value * 100) / 100)
}

function thresholdNumber(...values) {
  for (const value of values) if (isPerfSampleValue(value)) return value
  return undefined
}

function formatPerfMetricLine(metric) {
  const target = formatPerfNumber(metric.target)
  const hardLimit = formatPerfNumber(metric.hardLimit)
  if (metric.status === 'skipped') {
    return (
      '[SKIP] ' +
      metric.label +
      '：未采集到有效样本｜目标 ≤ ' +
      target +
      ' ' +
      metric.unit +
      '｜硬上限 ≤ ' +
      hardLimit +
      ' ' +
      metric.unit
    )
  }
  return (
    '[' +
    metric.status.toUpperCase() +
    '] ' +
    metric.label +
    '：实测最大 ' +
    formatPerfNumber(metric.measured) +
    ' ' +
    metric.unit +
    '（' +
    metric.samples +
    ' 个样本，平均 ' +
    formatPerfNumber(metric.average) +
    ' ' +
    metric.unit +
    '）｜目标 ≤ ' +
    target +
    ' ' +
    metric.unit +
    '｜硬上限 ≤ ' +
    hardLimit +
    ' ' +
    metric.unit
  )
}

function buildPerfReport(samples, thresholds) {
  const source = samples && typeof samples === 'object' && !Array.isArray(samples) ? samples : {}
  const overrides = thresholds && typeof thresholds === 'object' && !Array.isArray(thresholds) ? thresholds : {}
  const keys = [...new Set([...Object.keys(PERF_THRESHOLDS), ...Object.keys(overrides)])]
  const metrics = keys.map((key) => {
    const base = PERF_THRESHOLDS[key] ?? {}
    const override = overrides[key] && typeof overrides[key] === 'object' ? overrides[key] : {}
    const label = typeof override.label === 'string' ? override.label : base.label ?? key
    const unit = typeof override.unit === 'string' ? override.unit : base.unit ?? ''
    const target = thresholdNumber(override.warn, override.target, base.warn, base.target)
    const hardLimit = thresholdNumber(override.fail, override.hardLimit, override.max, base.fail, base.hardLimit)
    const metricSource = typeof override.source === 'string' ? override.source : base.source ?? '自定义阈值'
    const values = validPerfNumbers(source[key])
    if (!values.length) {
      return {
        key,
        label,
        unit,
        status: 'skipped',
        measured: null,
        average: null,
        min: null,
        samples: 0,
        target: target ?? null,
        hardLimit: hardLimit ?? null,
        source: metricSource,
      }
    }
    const measured = Math.max(...values)
    const average = Math.round((values.reduce((sum, value) => sum + value, 0) / values.length) * 100) / 100
    const min = Math.min(...values)
    const status =
      typeof hardLimit === 'number' && measured > hardLimit
        ? 'fail'
        : typeof target === 'number' && measured > target
          ? 'warn'
          : 'pass'
    return {
      key,
      label,
      unit,
      status,
      measured,
      average,
      min,
      samples: values.length,
      target: target ?? null,
      hardLimit: hardLimit ?? null,
      source: metricSource,
    }
  })
  const warnings = metrics.filter((metric) => metric.status === 'warn')
  const failures = metrics.filter((metric) => metric.status === 'fail')
  const skipped = metrics.filter((metric) => metric.status === 'skipped')
  const evaluated = metrics.filter((metric) => metric.status !== 'skipped')
  const status = failures.length ? 'fail' : warnings.length ? 'warn' : evaluated.length ? 'pass' : 'skipped'
  const conclusion = failures.length
    ? '结论：FAIL（' +
      failures.length +
      ' 项超过硬上限，' +
      warnings.length +
      ' 项超过性能目标，' +
      skipped.length +
      ' 项未采集）'
    : warnings.length
      ? '结论：WARN（' +
        warnings.length +
        ' 项超过性能目标但未超过硬上限，仅告警不拦截）'
      : evaluated.length
        ? '结论：PASS（' + evaluated.length + ' 项全部达标，' + skipped.length + ' 项未采集）'
        : '结论：SKIP（无可用性能样本，' + skipped.length + ' 项未采集）'
  const summary = [
    '性能基线评估（目标来源：docs/v1-execution.md 性能目标；每项取最大实测样本）',
    ...metrics.map(formatPerfMetricLine),
    conclusion,
  ].join('\n')
  return { status, metrics, warnings, failures, skipped, summary }
}

/**
 * 评估性能样本并生成中文结构化基线摘要。
 * 样本可按指标传入单值或数组；空值/缺失字段标记为 skipped，不计入失败。
 * 任一指标超过硬上限时抛错。日常检查允许缺项，发布时另行核对必需样本和发布上限。
 */
export function evaluatePerfMetrics(samples = {}, thresholds = PERF_THRESHOLDS) {
  const report = buildPerfReport(samples, thresholds)
  if (report.status === 'fail') {
    const error = new Error('性能基线严重劣化，超过硬上限（已拦截）：\n' + report.summary)
    error.name = 'PerfBaselineError'
    error.status = 'fail'
    error.report = report
    throw error
  }
  return report
}

/**
 * 从现有 E2E evidence.jsonl 行中提取性能样本：
 * startup→启动耗时，interaction→操作反馈，output.delay→回执延迟，
 * desktop/soak→常驻内存，tray→托盘内存与空闲 CPU。
 */
export function extractPerfSamples(rows, { strict = false } = {}) {
  const samples = { startupMs: [], feedbackMs: [], receiptMs: [], residentMB: [], trayMB: [], idleCpu: [] }
  let actionSignal
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!row || typeof row !== 'object') continue
    const data = row.data && typeof row.data === 'object' ? row.data : {}
    const add = (key, value) => {
      if (isPerfSampleValue(value)) samples[key].push(value)
      else if (strict) throw Error(`${row.source}:${row.line} ${PERF_THRESHOLDS[key].label}样本无效`)
    }
    if (row.type === 'startup') add('startupMs', data.ms)
    else if (row.type === 'interaction') add('feedbackMs', strict || 'feedbackMs' in data ? data.feedbackMs : data.ms)
    else if (row.type === 'output') {
      actionSignal = data.signal
      if (data.label !== 'connected' || data.delay !== null) add('receiptMs', data.delay)
    } else if (row.type === 'desktop' || row.type === 'soak') {
      add('residentMB', data.residentMB)
      // Heartbeats repeat the first delay for a signal. Count a new signal during BP only once.
      if (row.type === 'soak' && data.signal !== actionSignal) add('receiptMs', data.delay)
    } else if (row.type === 'tray') {
      add('trayMB', data.residentMB)
      add('idleCpu', data.cpu)
    } else if (row.type === 'settingsSleep') {
      add('residentMB', data.before?.residentMB)
      add('residentMB', data.after?.residentMB)
    } else if (row.type === 'uploadDuringClose' || row.type === 'export-sleep') {
      add('trayMB', data.released?.residentMB)
    }
  }
  return samples
}

export { formatPerfNumber }
