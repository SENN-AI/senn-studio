import { useEffect, useState } from 'react'
import { flushSync } from 'react-dom'
import type { HoldingCountdown } from '../shared/state'
import type { Fixture, Button } from './model'

type State = {
  type: 'state'
  pulse: string
  generation: number
  confirmed: boolean
  confirmedAt: number
  now: number
  locked: boolean
  reason: string
  scene: string
  playing?: Button
  clock: HoldingCountdown
  volume?: number
  levels?: number[]
  waiting: boolean
  muted: boolean
  mediaPending: boolean
  fixture?: Fixture
  next?: Fixture
  confirm?: string
  actions: Button[]
  cues: Button[]
}
type View = {
  online: boolean
  code?: string
  ended?: string
  state?: State
  notice: string
  busy?: string
  unknown?: boolean
}
type Packet =
  | State
  | { type: 'joined'; key: string; code?: string }
  | { type: 'pong' }
  | { type: 'received' | 'reject'; seq: number; generation?: number; review?: boolean }

export function useLink() {
  const [view, set] = useState<View>({ online: false, notice: '连接电脑中…' })
  const [link] = useState(() => createLink(set))
  useEffect(() => link.start(), [link])
  return { ...view, send: link.send }
}

function createLink(set: (view: View) => void) {
  let claim = location.hash.slice(1),
    key = '',
    socket: WebSocket | undefined,
    active = true
  let view: View = { online: false, notice: '连接电脑中…' }
  let sequence = 0,
    received = 0,
    seen = 0,
    sent = 0,
    outage = 0
  let retry: number, heartbeat: number, deadline: number
  // A release must never adopt permissions received while the finger was down.
  type Press = { state?: State; socket?: WebSocket; target: Element }
  const pointers = new Map<number, Press>()
  const keys = new Map<string, Press>()
  const released = new WeakMap<Element, Press>()
  const activation = new WeakMap<Element, Press>()
  function control(event: Event) {
    const el = event.target instanceof Element && event.target.closest('button,input')
    return el && !el.closest('footer') ? el : null
  }
  function arm(event: PointerEvent | KeyboardEvent) {
    const target = control(event)
    if (!target) return
    const press = { state: view.state, socket, target }
    if ('pointerId' in event) pointers.set(event.pointerId, press)
    else if (!event.repeat && (['Enter', ' '].includes(event.key) || target.matches('input'))) {
      keys.set(event.key, press)
      if (event.key === 'Enter') activation.set(target, press)
    }
  }
  function blockIfStale(event: Event, press?: Press) {
    const state = view.state
    if (
      press &&
      press.target === control(event) &&
      press.socket === socket &&
      press.state?.generation === state?.generation &&
      press.state?.confirm === state?.confirm &&
      press.state?.clock.revision === state?.clock.revision &&
      press.state?.playing === state?.playing
    )
      return
    event.preventDefault()
    event.stopImmediatePropagation()
    patch({ notice: '状态已变 · 请重新操作' })
  }
  function release(event: PointerEvent | KeyboardEvent) {
    const target = control(event)
    let press
    if ('pointerId' in event) {
      press = pointers.get(event.pointerId)
      pointers.delete(event.pointerId)
      if (event.type === 'pointercancel' || !target) return
      if (press) released.set(target, press)
      else released.delete(target)
    } else {
      press = keys.get(event.key)
      keys.delete(event.key)
      if (!target || !press) return
      if (event.key === ' ') activation.set(target, press)
    }
    if (target.matches('input')) blockIfStale(event, press)
  }
  function click(event: MouseEvent) {
    const target = control(event)
    if (!target || target.matches('input')) return
    const map = event.detail ? released : activation
    const press = map.get(target)
    map.delete(target)
    if (event.detail || press) blockIfStale(event, press)
  }
  function patch(data: Partial<View>) {
    view = { ...view, ...data }
    set(view)
  }
  function drop() {
    clearTimeout(retry)
    clearTimeout(deadline)
    clearInterval(heartbeat)
    const old = socket
    socket = undefined
    old?.close()
    received = outage = 0
    patch({ online: false, busy: undefined, notice: '手机断线 · 请用电脑' })
  }
  function end(ended: string) {
    active = false
    drop()
    claim = key = ''
    patch({ ended, code: undefined, state: undefined })
  }
  function connect() {
    if (!active || document.hidden || socket) return
    if (!key && !claim) return end('请重新扫码')
    const ws = new WebSocket('wss://' + location.host + '/control')
    socket = ws
    seen = performance.now()
    ws.onopen = () => {
      if (socket === ws) ws.send(JSON.stringify(key ? { resume: key } : { claim }))
    }
    ws.onmessage = (event) => {
      if (socket !== ws || document.hidden) return
      const msg = JSON.parse(event.data) as Packet
      seen = performance.now()
      if (msg.type === 'joined') {
        key = msg.key
        claim = ''
        patch({ code: msg.code, online: !!msg.code, notice: '等待电脑授权' })
      } else if (msg.type === 'state') {
        let { busy, notice } = view
        if (!view.online || view.code) notice = '已同步 · 未补发'
        if (busy && received) {
          if (received !== msg.generation) {
            busy = undefined
            notice = '状态已变 · 请重新核对'
          } else if (msg.confirmed) {
            busy = undefined
            notice = '输出已确认'
          }
        }
        if (!msg.confirmed && !outage) outage = busy ? sent : seen
        if (msg.confirmed) {
          outage = 0
          if (view.unknown && !busy) notice = '已恢复当前输出状态'
        }
        if (view.state?.confirm && !msg.confirm && !busy) notice = '核对已失效 · 请重新核对'
        patch({
          state: msg,
          online: true,
          code: undefined,
          busy,
          notice,
          unknown: !msg.confirmed && (view.unknown || !msg.waiting || seen - outage >= 2000),
        })
      } else if (msg.type !== 'pong' && msg.seq === sequence) {
        if (msg.type === 'reject') patch({ busy: undefined, notice: '操作已取消 · 请核对场次与电脑' })
        else if (msg.review) patch({ busy: undefined, notice: '当前画面不变' })
        else {
          received = msg.generation!
          flushSync(() => patch({ notice: '电脑已接收 · 待输出确认' }))
        }
      }
    }
    ws.onclose = (e) => {
      if (socket !== ws) return
      if (e.code === 4001 || e.code === 4003) return end(key ? '电脑已收回控制权' : '二维码已失效')
      lost()
    }
    function lost() {
      drop()
      retry = window.setTimeout(connect, 800)
    }
    heartbeat = window.setInterval(() => {
      const now = performance.now()
      if (now - seen > 1800) return lost()
      if (ws.readyState === 1) ws.send(JSON.stringify({ type: 'ping' }))
    }, 300)
  }
  function visible() {
    if (document.hidden) drop()
    else connect()
  }
  function send(action: string, value?: number) {
    if (
      !view.online ||
      !socket ||
      socket.readyState !== 1 ||
      document.hidden ||
      performance.now() - seen > 1600
    )
      return
    if (action === 'cancelPair') {
      socket.send(JSON.stringify({ type: 'cancel' }))
      return end('配对已取消')
    }
    const { state, busy } = view
    if (!state || (action === 'emergency' ? busy === action : busy || !state.confirmed || state.locked))
      return
    received = 0
    sent = performance.now()
    clearTimeout(deadline)
    deadline = window.setTimeout(() => {
      if (view.busy) patch({ busy: undefined, unknown: true, notice: '结果未知 · 请在 OBS 核实' })
    }, 2000)
    patch({ busy: action, notice: '发送中' })
    socket.send(
      JSON.stringify({
        action,
        value,
        seq: ++sequence,
        pulse: state.pulse,
        generation: state.generation,
        confirm: state.confirm,
      }),
    )
  }
  return {
    send,
    start() {
      history.replaceState(null, '', '/')
      connect()
      document.addEventListener('pointerdown', arm, true)
      document.addEventListener('keydown', arm, true)
      document.addEventListener('keyup', release, true)
      document.addEventListener('pointercancel', release, true)
      document.addEventListener('pointerup', release, true)
      document.addEventListener('click', click, true)
      document.addEventListener('visibilitychange', visible)
      window.addEventListener('pagehide', drop)
      window.addEventListener('pageshow', visible)
      return () => {
        active = false
        drop()
        document.removeEventListener('pointerdown', arm, true)
        document.removeEventListener('keydown', arm, true)
        document.removeEventListener('keyup', release, true)
        document.removeEventListener('pointercancel', release, true)
        document.removeEventListener('pointerup', release, true)
        document.removeEventListener('click', click, true)
        document.removeEventListener('visibilitychange', visible)
        window.removeEventListener('pagehide', drop)
        window.removeEventListener('pageshow', visible)
      }
    },
  }
}
