import type { Monitor } from './control'
import type { Live } from './model'
import { isLocalMedia } from '../media/model'

type Output = Pick<Live, 'revision' | 'visible'>
type Feedback = Pick<Monitor, 'connected' | 'signal' | 'receipt'>

/** The last known version stays useful after a disconnect, but is no longer a live confirmation. */
export function outputStatus(online: boolean, live: Output, feedback?: Feedback, now = Date.now()) {
  const hasProgram = live.revision > 0
  const ack = feedback?.receipt
  const current = ack && ack.signal === feedback.signal && ack.revision === live.revision &&
    Number.isSafeInteger(ack.at) && ack.at <= now && now - ack.at < 5000
  const receipt = !online ? undefined : !feedback?.connected ? '未连输出页'
    : !current ? '待确认' : ack.error === '' ? '已确认' : '输出异常'
  // The local visibility flag still drives controls. Only the current output can confirm playback.
  const showing = hasProgram && live.visible && receipt === '已确认'
  const title = !online || receipt === '输出异常' ? '输出异常' : !hasProgram ? '未输出'
    : !live.visible ? '已隐藏' : showing ? '在播' : '待确认'
  return { hasProgram, showing, title, receipt }
}

// A new library starts at revision zero even if this window remembers an earlier rehearsal.
export function trialCompleted(live: Output, airedOnce: boolean) {
  return live.revision > 0 && (live.visible || airedOnce)
}

// The server clears each BP drop after 650 ms. Observe it several times without
// accelerating idle, hidden, offline or mini windows or predicting the next card.
export function monitorInterval(live?: Pick<Live, 'visible' | 'template' | 'bpPlayback'>, videoUrl?: string) {
  if (live?.visible && live.template === 'bp' && live.bpPlayback?.playing) return 200
  if (live?.visible && live.template === 'holding' && videoUrl) return 300
  return 1200
}

export function monitorVideo(online: boolean, monitor?: Pick<Monitor, 'connected' | 'live' | 'media' | 'videoUrl'>) {
  if (!online || !monitor?.connected) return
  const { live, media, videoUrl } = monitor
  const video = media?.channels.video
  if (!live.visible || live.revision <= 0 || live.card || live.template !== 'holding' || !media?.inBreak ||
    !video || video.state === 'paused' || !videoUrl || !isLocalMedia(videoUrl) ||
    !Number.isFinite(video.position) || video.position < 0) return
  return { url: videoUrl, position: video.position, id: video.id, loading: video.state === 'loading' }
}

// While the output is buffering, even a small lead shows the wrong frame.
// Seeking an ended local video does not restart it when the same track repeats.
export function videoCorrection(
  local: Pick<HTMLVideoElement, 'currentTime' | 'duration' | 'paused' | 'ended'>,
  position: number, loading: boolean, previous?: number,
) {
  const correction: { seek?: number; action?: 'pause' | 'play' } = {}
  // A late sample from the old cycle must not replay the tail of the clip.
  if (local.ended && !loading && previous !== undefined && position >= previous) return correction
  const tolerance = loading || local.paused ? 0 : 0.45
  if (Math.abs(local.currentTime - position) > tolerance) correction.seek = position
  if (loading && !local.paused) correction.action = 'pause'
  if (!loading && local.paused && position < local.duration) correction.action = 'play'
  return correction
}
