import { SOAK_INTERVAL_MS } from './perf-baseline.mjs'

const MAX_AGE_MS = 5000

// Pair each receipt with the target seen in the same monitor response. BP can advance between reads.
export function observeOutput(label, { receipt, connected, signal, live }) {
  return { ...receipt, label, connected, expectedSignal: signal, expectedRevision: live.revision, visible: live.visible }
}

function current(data, time) {
  return Number.isSafeInteger(data.signal) && data.signal >= 0 && data.signal === data.expectedSignal &&
    Number.isSafeInteger(data.revision) && data.revision >= 0 && data.revision === data.expectedRevision &&
    Number.isSafeInteger(data.at) && data.at >= 0 && time >= data.at && time - data.at < MAX_AGE_MS
}

export function readyForReceipt(data) {
  return data.connected > 0 && current(data, Date.now())
}

export function checkReceipt({ type, at, data }, minute, first) {
  const phase = type === 'output' ? '动作后' : '分钟末'
  const label = typeof data.label === 'string' && data.label.trim()
  const prefix = minute ? `第 ${minute} 次稳定性采样${phase}` : '桌面'
  function fail(reason) {
    throw Error(`${prefix}输出回执异常（${label || '未知画面'}）：${reason}`)
  }
  if (!label) fail('缺少画面名称')
  if (minute && data.minutes !== minute) fail('采样轮次不符')
  if (!Number.isSafeInteger(data.connected) || data.connected < 1 || (minute && data.connected !== 1))
    fail('输出连接数不符')
  if (!current(data, Date.parse(at))) fail('过期或与当前信号、版本不符')
  if (data.error !== '') fail('画面报错或缺少错误记录')
  // A newly connected output may not have received any action yet.
  if (!minute && label === 'connected' && data.delay === null) return
  if (!Number.isFinite(data.delay) || data.delay < 0) fail('缺少有效时延')
  if (type !== 'soak') return
  const elapsed = Date.parse(at) - Date.parse(first?.at)
  if (first?.type !== 'output' || first.data.minutes !== minute || first.data.label !== label ||
      !Number.isFinite(elapsed) || elapsed < SOAK_INTERVAL_MS - 1000 || elapsed >= SOAK_INTERVAL_MS * 2)
    fail('缺少配对的动作回执或采样间隔异常')
  // A heartbeat on the same connection keeps the original delay. A new connection can reset it.
  if (data.signal === first.data.signal && data.delay !== first.data.delay)
    fail('同一信号的输出确认时延不一致')
}
