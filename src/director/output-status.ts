import type { Monitor } from './control'
import type { Live } from './model'

type Output = Pick<Live, 'revision' | 'visible'>
type Feedback = Pick<Monitor, 'connected' | 'signal' | 'receipt'>

/** The last known version stays useful after a disconnect, but is no longer a live confirmation. */
export function outputStatus(online: boolean, live: Output, feedback?: Feedback, now = Date.now()) {
  const hasProgram = live.revision > 0
  const showing = online && hasProgram && live.visible
  const title = !online ? '最后状态' : !hasProgram ? '未上屏' : showing ? '在播' : '已隐藏'
  const ack = feedback?.receipt
  const current = ack && ack.signal === feedback.signal && ack.revision === live.revision && now - ack.at < 5000
  const receipt = !online ? undefined : !feedback?.connected ? '未接 OBS'
    : ack?.error ? '画面异常' : current ? '已确认' : '待确认'
  return { hasProgram, showing, title, receipt }
}

// A new library starts at revision zero even if this window remembers an earlier rehearsal.
export function trialCompleted(live: Output, airedOnce: boolean) {
  return live.revision > 0 && (live.visible || airedOnce)
}
