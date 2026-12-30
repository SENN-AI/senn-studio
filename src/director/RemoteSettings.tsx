import { useRange } from '../shared/RangePicker'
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
  const notes = useRange(slot.notes.length, 1, '素材与画面提醒')
  return (
    <div className="remote-scope">
      <b>
        {label}　{pair(slot.fixture)}
      </b>
      <div>{detail(slot.fixture)}</div>
      <p>{[...slot.actions, ...slot.cues].map((k) => titles[k]).join(' · ')} · 进游戏 · 急停</p>
      {!!slot.notes.length && (
        <div className="remote-notes">
          <strong>素材与画面提醒</strong>
          {notes.picker}
          <p>{slot.notes[notes.start]}</p>
        </div>
      )}
    </div>
  )
}

export function RemoteSettings({ c, active }: { c: Control; active: boolean }) {
  const [state, set] = useState<Status>()
  const [busy, lock] = useState(false)
  const [error, warn] = useState('')
  const order = useRef(0)
  const panel = useRef<HTMLDivElement>(null)
  const visible = useRef(false)
  useEffect(() => {
    if (!active || !panel.current) return
    const observer = new IntersectionObserver(([entry]) => {
      visible.current = entry.isIntersecting
    })
    observer.observe(panel.current)
    return () => {
      observer.disconnect()
      visible.current = false
    }
  }, [active, state?.enabled])
  useEffect(() => {
    if (!active) set(undefined)
    if (!active || busy) return
    const id = ++order.current
    let timer: number
    async function read() {
      try {
        let fresh = await api<Status>('remote')
        if (order.current !== id) return
        if (
          fresh.canRotate &&
          !document.hidden &&
          visible.current &&
          panel.current?.closest('#setting-6:not([hidden])')
        ) {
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
  }, [active, busy])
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
    <section id="setting-6" hidden={!active} data-keep-awake={active || busy}>
      <p>仅允许同一可信局域网内 1 台手机控制；退出软件或关闭遥控会立即收回控制权，不控制 OBS 场景、推流或录制。</p>
      {!state?.enabled && !state?.starting && (
        <p>自动模式会联网签发 HTTPS 证书并公开随机域名与局域网地址；比赛资料和控制指令仅在现场局域网传输。</p>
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
                收回控制权
              </button>
            )}
            <button onClick={() => act('disable')} disabled={busy}>
              关闭遥控
            </button>
          </div>
          <div className="remote-grid" data-approved={!!phone?.approved}>
            <div className="remote-access" ref={panel}>
              {state.qr && <QRCodeSVG value={state.qr} size={192} marginSize={4} title="手机遥控一次性二维码" />}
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
                      state.ready &&
                      !state.canRotate && (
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
                <small>{state.origin}　·　手机打不开时，请检查是否同局域网、证书已信任且未开启客户端隔离。</small>
              </div>
            </div>
            {phone?.approved && !state.approved ? (
              <p role="alert">本场资料已修改，手机端仅保留急停。请点击「收回控制权」后重新扫码配对。</p>
            ) : (
              <>
                <div>
                  <Scope label={state.approved ? '本场授权范围' : '待授权范围'} slot={state.current} />
                  {phone && !phone.approved && (
                    <button
                      className="primary"
                      disabled={busy || !phone.online || !state.current.actions.includes('matchup')}
                      onClick={() => act('approve', state.current)}
                    >
                      允许控本场
                    </button>
                  )}
                </div>
                {state.next && (
                  <div>
                    <Scope label="下一场授权范围" slot={state.next} />
                    <button
                      disabled={busy || (!state.allowed && !state.next.actions.includes('matchup'))}
                      onClick={() => (state.allowed ? act('withdraw') : act('next', state.next))}
                    >
                      {state.allowed ? '取消下场授权' : '允许切下场'}
                    </button>
                  </div>
                )}
              </>
            )}
          </div>
          {state.last && <p>手机最近操作　{state.last}　·　请在 OBS 核实画面与声音</p>}
        </>
      )}
    </section>
  )
}
