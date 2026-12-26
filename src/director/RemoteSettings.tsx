import { useEffect, useRef, useState } from 'react'
import { QRCodeSVG } from 'qrcode.react'
import { api, type Control } from './control'
import { pair, detail, titles, type Slot } from '../remote/model'

type Status = {
  version: number
  revision: number
  enabled: boolean
  starting: boolean
  notice?: string
  ready: boolean
  canRotate: boolean
  origin: string
  qr?: string
  seconds: number
  phone?: { id: string; code?: string; online: boolean; approved: boolean }
  approved: boolean
  allowed: boolean
  current: Slot
  next?: Slot
  last: string
}
function Scope({ label, slot }: { label: string; slot: Slot }) {
  return (
    <div className="remote-scope">
      <b>
        {label}　{pair(slot.fixture)}
      </b>
      　{detail(slot.fixture)}
      <p>{[...slot.actions, ...slot.cues].map((k) => titles[k]).join(' · ')} · 进游戏 · 急停</p>
      {!!slot.notes.length && (
        <details>
          <summary>素材与画面提醒（{slot.notes.length}）</summary>
          {slot.notes.map((note, i) => (
            <p key={i}>{note}</p>
          ))}
        </details>
      )}
    </div>
  )
}

export function RemoteSettings({ c }: { c: Control }) {
  const [open, setOpen] = useState(false)
  const [state, set] = useState<Status>()
  const [busy, lock] = useState(false)
  const [error, warn] = useState('')
  const order = useRef(0)
  const panel = useRef<HTMLDivElement>(null)
  const visible = useRef(false)
  useEffect(() => {
    if (!open || !panel.current) return
    const observer = new IntersectionObserver(([entry]) => {
      visible.current = entry.isIntersecting
    })
    observer.observe(panel.current)
    return () => {
      observer.disconnect()
      visible.current = false
    }
  }, [open, state?.enabled])
  useEffect(() => {
    if (!open || busy) return
    const id = ++order.current
    let timer: number
    async function read() {
      try {
        let fresh = await api<Status>('remote')
        if (order.current !== id) return
        if (fresh.canRotate && !document.hidden && visible.current && panel.current?.closest('details[open]')) {
          fresh = await api<Status>('remote', { action: 'rotate', version: fresh.version })
        }
        if (order.current === id) set(fresh)
      } catch {
        if (order.current === id) set(undefined)
      }
      if (order.current === id) timer = window.setTimeout(read, 750)
    }
    void read()
    return () => {
      order.current++
      clearTimeout(timer)
    }
  }, [open, busy])
  async function act(action: string, slot?: Slot) {
    if (busy) return
    ++order.current
    lock(true)
    warn('')
    try {
      if (slot) await c.flush()
      set(
        await api<Status>('remote', {
          action,
          version: state?.version,
          id: state?.phone?.id,
          revision: state?.revision,
          scope: slot?.scope,
        }),
      )
    } catch (e) {
      warn(e instanceof Error ? e.message : '请检查本机服务')
    } finally {
      lock(false)
    }
  }
  const phone = state?.phone
  return (
    <details
      id="setting-6"
      data-keep-awake={open || busy}
      onToggle={(e) => {
        if (e.target !== e.currentTarget) return
        setOpen(e.currentTarget.open)
        if (!e.currentTarget.open) set(undefined)
      }}
    >
      <summary>手机遥控</summary>
      <p>仅限同一可信局域网 1 台手机；退出应用或关闭遥控即撤权，不控 OBS 场景、推流或录制。</p>
      {!state?.enabled && !state?.starting && (
        <p>自动模式会联网签发证书，公开随机域名和局域网地址；比赛资料与控制仅在本地传输。</p>
      )}
      {error && <p role="alert">{error}</p>}
      {state?.notice && <p role="status">{state.notice}</p>}
      {!state ? (
        <p>连接本机服务中…</p>
      ) : !state.enabled && state.starting ? (
        <button disabled={busy} onClick={() => act('disable')}>
          取消开启
        </button>
      ) : !state.enabled ? (
        <button disabled={busy || state.starting} onClick={() => act('enable')}>
          {busy || state.starting ? '检查网络与证书…' : '开启遥控'}
        </button>
      ) : (
        <>
          <div className="inline">
            <b>
              {phone?.approved
                ? phone.online
                  ? '已授权 1 台手机'
                  : '已授权 · 离线'
                : phone
                  ? '核对配对码'
                  : state.qr
                    ? '等待扫码'
                    : state.canRotate
                      ? '更新二维码中…'
                      : state.ready
                        ? '待刷新二维码'
                        : '暂不可配对'}
            </b>
            {phone?.approved && (
              <button onClick={() => act('revoke')} disabled={busy}>
                撤权
              </button>
            )}
            <button onClick={() => act('disable')} disabled={busy}>
              关闭遥控
            </button>
          </div>
          <div className="remote-access" ref={panel}>
            {state.qr && (
              <QRCodeSVG value={state.qr} size={192} marginSize={4} title="手机遥控一次性二维码" />
            )}
            <div>
              {!phone?.approved && (
                <>
                  {phone ? (
                    <>
                      <p>核对手机数字，一致后点「允许控本场」。</p>
                      <strong>
                        {phone.code?.slice(0, 3)} {phone.code?.slice(3)}
                      </strong>
                    </>
                  ) : (
                    state.ready && !state.canRotate && (
                      <p>
                        {state.qr
                          ? '用系统相机扫码；遇证书警告请停止并改用电脑。'
                          : '二维码已失效，请刷新后重扫。'}
                      </p>
                    )
                  )}
                  <div className="inline">
                    {(phone || state.qr) && <span>剩余 {state.seconds} 秒</span>}
                    {phone ? (
                      <button disabled={busy} onClick={() => act('revoke')}>
                        拒绝配对
                      </button>
                    ) : (
                      state.ready && (
                        <button disabled={busy} onClick={() => act('refresh')}>
                          刷新二维码
                        </button>
                      )
                    )}
                  </div>
                </>
              )}
              <small>{state.origin}　·　打不开时请核对同网、证书信任与网络隔离。</small>
            </div>
          </div>
          {phone?.approved && !state.approved ? (
            <p role="alert">资料已变，仅留急停。请撤权后重新配对。</p>
          ) : (
            <>
              <Scope label={state.approved ? '本场范围' : '允许范围'} slot={state.current} />
              {phone && !phone.approved && (
                <button
                  className="primary"
                  disabled={busy || !phone.online || !state.current.actions.includes('matchup')}
                  onClick={() => act('approve', state.current)}
                >
                  允许控本场
                </button>
              )}
              {state.next && (
                <>
                  <Scope label="下一场" slot={state.next} />
                  <button
                    disabled={busy || (!state.allowed && !state.next.actions.includes('matchup'))}
                    onClick={() => (state.allowed ? act('withdraw') : act('next', state.next))}
                  >
                    {state.allowed ? '撤下场权' : '允许切下场'}
                  </button>
                </>
              )}
            </>
          )}
          {state.last && <p>手机最近操作　{state.last}　·　请在 OBS 核实画面与声音</p>}
        </>
      )}
    </details>
  )
}
