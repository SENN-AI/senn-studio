import { TextRange, useRange } from '../shared/RangePicker'
import { useState, type ReactNode } from 'react'
import {
  Archive,
  ArchiveRestore,
  Copy,
  FileText,
  FolderOpen,
  FolderSymlink,
  Palette,
  Radio,
  SlidersHorizontal,
} from 'lucide-react'
import { activeEvent, updateEvent } from '../season/model'
import { BroadcastPanel, listActions } from '../broadcast'
import { mergeSettings, sameShortcuts, type Appearance, type LocalSettings } from '../shared/desktop'
import { profile, type Profile, type Snapshot } from './model'
import { outputStatus } from './output-status'
import { desktop, type Machine, type Control } from './control'
import { RemoteSettings } from './RemoteSettings'
import { TicketIndex, type IndexItem } from './TicketIndex'

const appearanceNames: Record<Appearance, string> = {
  dark: '暗黑（默认）',
  light: '浅白',
}
const appearanceOrder: Appearance[] = ['dark', 'light']
const appearanceHint = '仅改本机控制台外观，不影响 OBS 画面与声音。'
const dataCommands = [
  ['folder', '打开资料目录', '打开中…', FolderOpen],
  ['backup', '备份数据', '备份中…', Archive],
  ['diagnostics', '导出脱敏日志', '导出中…', FileText],
  ['migrate', '导入备份', '校验导入中…', ArchiveRestore],
  ['relocate', '迁移资料目录', '准备迁移…', FolderSymlink],
] as const

type Props = {
  s: Snapshot
  c: Control
  patch: (p: Partial<Profile>) => void
  appearance?: Appearance
  onAppearance?: (next: Appearance) => void
  checksFirst?: boolean
  eventPanel?: ReactNode
  onboarding?: ReactNode
  brandPanel?: ReactNode
}
export function Settings({
  s,
  c,
  patch,
  info,
  reload,
  appearance,
  onAppearance,
  eventPanel,
  checksFirst,
  onboarding,
  brandPanel,
}: Props & { info: Machine; reload: (saved?: Machine) => void }) {
  const [activeNav, setActiveNav] = useState('setting-0')
  const [connection, setConnection] = useState(checksFirst ? '开播检查' : '赛事与赛季')
  const [data, setData] = useState('资料与备份')
  const [shortcut, setShortcut] = useState('')
  const [draft, setDraft] = useState<{ base: LocalSettings; edit: LocalSettings }>()
  const { value: local, conflict } = draft
    ? mergeSettings(draft.base, draft.edit, info)
    : { value: info, conflict: false }
  function set(edit: LocalSettings) {
    const base = conflict && draft ? { ...info, enabled: draft.base.enabled, keys: draft.base.keys } : info
    setDraft({ base, edit })
  }
  const [update, setUpdate] = useState<{ tag: string; notes: string }>()
  const [pending, lock] = useState('')
  const busy = !!pending
  const modified =
    !sameShortcuts(info, local) || local.external !== info.external || local.startAtLogin !== info.startAtLogin
  if (draft && !modified) setDraft(undefined)
  const p = profile(s.studio)
  const config = { ...s.studio.obs, actions: p.actions }
  const actions = listActions(config)
  const m = c.monitor
  const output = outputStatus(c.online, m?.live ?? s.live, m)
  async function command(key: string, value?: unknown) {
    if (busy) return
    lock(key)
    if (key === 'update') setUpdate(undefined)
    try {
      if (['relocate', 'backup', 'migrate'].includes(key)) await c.flush()
      const result = await desktop.command(key, value)
      if (key === 'update') setUpdate(result as typeof update)
      else if (key === 'showKey') {
        await navigator.clipboard.writeText(String(result))
        c.notify('已复制本机控制密钥，请勿分享给他人或转发到公网')
      } else if (typeof result === 'string' && result) c.notify(result)
      if (key === 'settings') {
        setDraft(undefined)
        c.notify('本机设置已保存，可在上方「开播检查」核对快捷键是否冲突')
      }
      reload(key === 'settings' ? (result as Machine) : undefined)
    } catch (e) {
      if (key === 'settings') reload()
      c.notify(
        key === 'update' ? '检查更新失败，请确认网络畅通后重试。' : e instanceof Error ? e.message : String(e),
      )
    } finally {
      lock('')
    }
  }
  const showLook = Boolean(brandPanel) || Boolean(appearance && onAppearance)
  // The linked source inspector already lists the browser source parameters.
  const sourceDetailsVisible = config.enabled && m?.obs?.connected && !!m.obs.overview
  const lowSpace = info.freeGB < 2
  const warnings = [
    ...new Set(
      [
        m?.storageError,
        m?.restoreError,
        info.warning,
        m?.media?.warning,
        m?.receipt?.error,
        m?.obs?.obsError && '上次联动 · ' + m.obs.obsError,
        ...(m?.errors ?? []),
        ...(m?.warnings ?? []),
        info.conflicts.length ? '快捷键冲突：' + info.conflicts.join('、') + '，请换用未占用组合键' : '',
        lowSpace ? '资料所在磁盘剩余空间不足 2 GB，请及时清理或迁移资料目录，避免保存失败。' : '',
      ].filter(Boolean),
    ),
  ]
  const sections: IndexItem[] = [['开播连接', 'setting-0', Radio]]
  if (showLook) sections.push(['外观与包装', 'setting-1', Palette])
  sections.push(['高级', 'setting-3', SlidersHorizontal], ['资料与版本', 'setting-2', Archive])

  const check = useRange(warnings.length, 1, '开播检查')
  const selected = actions.find((action) => action.id === shortcut) ?? actions[0]
  const setup = activeNav === 'setting-0'
  const look = activeNav === 'setting-1'
  const files = activeNav === 'setting-2'

  return (
    <div className="subpage settings ticket-page" data-keep-awake={busy || !!update}>
      <TicketIndex title="设置" items={sections} active={activeNav} onSelect={setActiveNav} />
      <div className="page-content">
        <header className="page-title" id="setting-0" tabIndex={-1} hidden={!setup}>
          <div className="inline panel-choices">
            {['赛事与赛季', '开播检查', 'OBS 连接与来源', '手机遥控'].map((name) => (
              <button key={name} aria-pressed={connection === name} onClick={() => setConnection(name)}>
                {name}
              </button>
            ))}
          </div>
        </header>
        <div hidden={!setup || connection !== '赛事与赛季'}>
          <div className="inline output-address">
            <span>{m?.outputUrl}</span>
            <button className="primary" disabled={!m?.outputUrl} onClick={c.copyOutput}>
              <Copy />
              复制源地址
            </button>
            {!sourceDetailsVisible && (
              <small>
                OBS 浏览器来源建议：1920×1080、60 FPS，勾选「通过 OBS 控制音频」，关闭「不可见时关闭来源」
              </small>
            )}
          </div>
          {eventPanel}
        </div>
        <div className="settings-checks" hidden={!setup || connection !== '开播检查'}>
          <details open>
            <summary>开播检查</summary>
            <div className="checks">
              <span data-ok={c.online}>{c.online ? '服务正常' : '服务断开'}</span>
              <span data-ok={!!m?.connected}>
                {m?.connected ? '输出页已接入（' + m.connected + ' 页）' : '未连输出页'}
              </span>
              <span data-ok={output.receipt === '已确认'}>
                {m?.receipt
                  ? '输出回执：版本 ' +
                    m.receipt.revision +
                    ' · ' +
                    m.receipt.fps +
                    ' FPS · ' +
                    (m.receipt.delay ?? '—') +
                    ' ms' +
                    (output.receipt ? ' · ' + output.receipt : '')
                  : '尚无输出页回执'}
              </span>
              <span data-ok={!lowSpace}>可用空间 {info.freeGB} GB</span>
            </div>
            <small>普通浏览器预览也会回执；开播前请在 OBS 核对实际画面与录制音轨。</small>
            <div className="inline">
              {check.picker}
              {warnings.map((item, i) => (
                <p key={item} hidden={i !== check.start}>
                  {item}
                </p>
              ))}
            </div>
          </details>
          {onboarding}
        </div>
        <section id="setting-obs" hidden={!setup || connection !== 'OBS 连接与来源'}>
          <BroadcastPanel
            eventId={s.studio.book.activeId}
            config={config}
            status={m?.obs ?? null}
            onChange={({ actions, ...obs }) => {
              const e = activeEvent(s.studio.book)
              c.change({
                ...s.studio,
                obs: { ...obs, actions: [] },
                book: updateEvent(s.studio.book, { ...e, profile: { ...p, actions } }),
              })
            }}
            savePassword={async (value) => {
              await desktop.command('password', value)
              reload()
            }}
            run={c.run}
            outputUrl={m?.outputUrl || ''}
            notify={c.notify}
            saveState={{ online: c.online, blocked: Boolean(c.error), conflict: Boolean(c.conflict) }}
          />
        </section>
        <RemoteSettings c={c} active={setup && connection === '手机遥控'} />
        {showLook && (
          <>
            <section id="setting-1" hidden={!look} tabIndex={-1}>
              {appearance && onAppearance && (
                <div className="inline">
                  <span title={appearanceHint}>界面外观</span>
                  <div
                    className="appearance-switch"
                    role="group"
                    aria-label="界面外观"
                    aria-description={appearanceHint}
                  >
                    {appearanceOrder.map((id) => (
                      <button
                        key={id}
                        type="button"
                        data-option={id}
                        title={appearanceNames[id]}
                        aria-label={appearanceNames[id]}
                        aria-pressed={appearance === id}
                        onClick={() => {
                          if (id !== appearance) onAppearance(id)
                        }}
                      >
                        {appearanceNames[id]}
                      </button>
                    ))}
                  </div>
                </div>
              )}
              {brandPanel}
            </section>
          </>
        )}
        <details
          id="setting-3"
          open
          hidden={activeNav !== 'setting-3'}
          data-entry="settings"
          data-unsaved={modified}
        >
          <summary>快捷键 / Stream Deck</summary>
          <h3>快捷键与外部控制（本机设置，需手动保存）</h3>
          <div className="inline">
            {(['enabled', 'startAtLogin', 'external'] as const).map((key, i) => (
              <label key={key}>
                <input
                  type="checkbox"
                  disabled={pending === 'settings'}
                  checked={local[key]}
                  onChange={(e) => set({ ...local, [key]: e.target.checked })}
                />
                {['全局快捷键', '开机启动', 'Stream Deck / Companion'][i]}
              </label>
            ))}
          </div>
          {local.enabled && selected && (
            <div className="fields">
              <label>
                选择动作
                <select value={selected.id} onChange={(event) => setShortcut(event.currentTarget.value)}>
                  {actions.map((action) => (
                    <option key={action.id} value={action.id}>
                      {action.label}
                    </option>
                  ))}
                </select>
              </label>
              <label key={selected.id}>
                {selected.label}
                <input
                  disabled={pending === 'settings'}
                  value={local.keys[selected.id] ?? ''}
                  placeholder="例如 Ctrl+Alt+1"
                  onChange={(e) => set({ ...local, keys: { ...local.keys, [selected.id]: e.target.value } })}
                />
              </label>
            </div>
          )}
          {conflict && (
            <div role="alert">
              另一窗口已改快捷键（当前急停键：
              {info.enabled && info.keys.emergency ? info.keys.emergency : '未启用'}）。
              载入会放弃本窗快捷键修改，保留其他设置。
              <button
                disabled={busy}
                onClick={() =>
                  setDraft({
                    base: info,
                    edit: { ...local, enabled: info.enabled, keys: info.keys },
                  })
                }
              >
                载入最新快捷键
              </button>
            </div>
          )}
          <button
            onClick={() => command('settings', { base: info, edit: local })}
            disabled={busy || !modified || conflict}
            aria-busy={pending === 'settings'}
          >
            {pending === 'settings' ? '保存中…' : '保存本机设置'}
          </button>
          {modified && (
            <button disabled={busy} onClick={() => setDraft(undefined)}>
              放弃
            </button>
          )}
          <p>
            <small>只存本机，改完要手动点「保存本机设置」，不在「备份数据」里。</small>
          </p>
          {info.external && (
            <div className="inline">
              <code>本机触发接口：POST /api/trigger（Header 携带 Authorization: Bearer 密钥）</code>
              <button disabled={busy} onClick={() => command('showKey')}>
                复制密钥
              </button>
              <button
                disabled={busy}
                onClick={async () => {
                  if (
                    await c.ask({
                      title: '更换本机控制密钥？',
                      message: '更换后旧密钥会立即失效，Stream Deck / Companion 等外部设备需重新填入新密钥。',
                      action: '更换密钥',
                      danger: true,
                    })
                  )
                    void command('rotateKey')
                }}
              >
                更换密钥
              </button>
            </div>
          )}
        </details>
        <div id="setting-2" tabIndex={-1} className="inline panel-choices" hidden={!files}>
          {['资料与备份', '版本 ' + info.version].map((name) => (
            <button key={name} aria-pressed={data === name} onClick={() => setData(name)}>
              {name}
            </button>
          ))}
        </div>
        <section id="setting-4" hidden={!files || data !== '资料与备份'}>
          <p>{info.root}</p>
          <small>备份含草稿、素材和导出图，不含快捷键、OBS 密码等本机设置。</small>
          <fieldset className="inline" disabled={busy}>
            {dataCommands.map(([id, label, working, Icon]) => (
              <button key={id} aria-busy={pending === id} onClick={() => command(id)}>
                <Icon aria-hidden="true" />
                {pending === id ? working : label}
              </button>
            ))}
          </fieldset>
          {info.nextRoot && info.root !== info.nextRoot && <p>重启后生效：{info.nextRoot}</p>}
        </section>
        <section id="setting-5" hidden={!files || data === '资料与备份'}>
          <button
            disabled={busy && pending !== 'update'}
            aria-disabled={pending === 'update'}
            aria-busy={pending === 'update'}
            onClick={() => command('update')}
          >
            {pending === 'update' ? '检查中…' : '检查更新'}
          </button>
          {update && (
            <>
              <h3 role="status">最新正式版 {update.tag}</h3>
              <p>
                {info.version.includes('-')
                  ? '当前为候选版，仅检查正式版；其他候选版见 GitHub。'
                  : update.tag === 'v' + info.version
                    ? '已是最新正式版。'
                    : '更新前请结束直播、备份数据并退出。'}
              </p>
              {update.notes && (
                <details>
                  <summary>更新说明</summary>
                  <pre>
                    <TextRange label="更新说明" text={update.notes} />
                  </pre>
                </details>
              )}
              <button disabled={busy} onClick={() => command('releases')}>
                前往 GitHub 下载页
              </button>
            </>
          )}
        </section>
        <p hidden={!files || data !== '资料与备份'}>
          空闲时关闭最后一个窗口会自动退出；正在播出、中场计时、输出页或 OBS
          已接入、开启手机遥控或全局快捷键时，关窗后会留在托盘。
        </p>
        <div className="inline" hidden={!files || data !== '资料与备份'}>
          {!new URLSearchParams(location.search).has('editor') && (
            <button onClick={() => desktop.command('background')}>收进托盘</button>
          )}
          <button onClick={() => desktop.command('quit')}>退出</button>
        </div>
      </div>
    </div>
  )
}
