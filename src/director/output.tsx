import { createRoot } from 'react-dom/client'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { io } from 'socket.io-client'
import { GraphicRenderer, holdingSource } from '../main'
import storm from './holding-storm.png'
import ink from './holding-ink.png'
import foreground from './holding-foreground.png'
import { MediaPlayer } from '../media/MediaPlayer'
import type { MediaConfig, MediaCommand } from '../media/model'
import type { Live } from './model'
import type { HoldingCountdown } from '../shared/state'
import './output.css'

type Air = { live: Live; config: MediaConfig; clock: HoldingCountdown; signal: number }
const socket = io({ autoConnect: false, transports: ['websocket'], auth: { role: 'output' } })
let fps = 0,
  frames = 0,
  start = performance.now(),
  error = ''
function tick(now: number) {
  ++frames
  if (now - start >= 1000) {
    fps = Math.round((frames * 1000) / (now - start))
    frames = 0
    start = now
  }
  requestAnimationFrame(tick)
}
requestAnimationFrame(tick)
window.addEventListener(
  'error',
  (e) => {
    error = e.target instanceof HTMLImageElement ? '有图片加载失败' : '画面加载异常'
  },
  true,
)
function Program() {
  const [air, setAir] = useState<Air>()
  const [command, send] = useState<MediaCommand | null>(null)
  const [playbackError, setPlaybackError] = useState('')
  const prepared = useRef(false)
  const canPrepare = air?.live.visible && air.live.brand && !air.live.brand.custom && !air.live.brand.s16 &&
    air.live.template !== 'holding' && air.live.template !== 'bp'
  useEffect(() => {
    if (!canPrepare || prepared.current || !window.requestIdleCallback) return
    const idle = window.requestIdleCallback(() => {
      prepared.current = true
      // Only prepare shipped art. Release references after decode so the browser
      // can evict the bitmaps under pressure. A live cut never waits on this task.
      for (const url of [holdingSource, storm, ink, foreground]) {
        const image = new Image()
        if (url !== holdingSource) image.crossOrigin = 'anonymous'
        image.src = url
        void image.decode().catch(() => console.warn('中场背景预解码失败，上屏时重新加载', url))
      }
    })
    return () => window.cancelIdleCallback(idle)
  }, [canPrepare])
  useLayoutEffect(() => {
    let revision = -1
    socket.on('disconnect', () =>
      flushSync(() => {
        setAir(undefined)
        send(null)
        setPlaybackError('')
      }),
    )
    socket.on('air', (next: Air) => {
      if (next.live.revision !== revision) error = ''
      revision = next.live.revision
      flushSync(() => setAir(next))
    })
    socket.on('media:command', (next) => flushSync(() => send(next)))
    socket.connect()
    return () => {
      socket.disconnect()
      socket.removeAllListeners()
    }
  }, [])
  useLayoutEffect(() => {
    if (!air) return
    const confirm = () => {
      if (socket.connected) socket.emit('acknowledged', {
        signal: air.signal, command: command?.id ?? null, fps, error: error || playbackError,
      })
    }
    const frame = requestAnimationFrame(confirm)
    const timer = setInterval(confirm, 750)
    return () => {
      cancelAnimationFrame(frame)
      clearInterval(timer)
    }
  }, [air, command, playbackError])
  // A following media command must not rebuild the same 1080p graphic.
  const graphic = useMemo(() => air && (
    <GraphicRenderer data={{ ...air.live, holdingCountdown: air.clock }} visible={air.live.visible} />
  ), [air])
  if (!air) return null
  const { live, config } = air
  return (
    <>
      {graphic}
      <MediaPlayer
        config={config}
        command={command}
        visible={live.visible}
        template={live.template}
        report={(status) => {
          setPlaybackError(status.playbackError || '')
          if (socket.connected) socket.emit('media:status', status)
        }}
      />
    </>
  )
}
document.body.className = 'program'
createRoot(document.getElementById('root')!).render(<Program />)
