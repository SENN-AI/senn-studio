import { usePanelHeight, useRange } from '../shared/RangePicker'
import { useState, useRef, useLayoutEffect } from 'react'
import { combine } from '../shared/reconcile.mjs'
import { AudioLines, Map as MapIcon, Search, Upload, Trash2, Users } from 'lucide-react'
import { activeEvent, updateEvent, setMatch } from '../season/model'
import { MediaPanel, type MediaPanelProps } from '../media'
import type { Channel } from '../media/model'
import { type LibraryTeam, type LibraryMap } from '../shared/state'
import { type Snapshot, matchProfile, type Profile } from './model'
import { upload, type Control } from './control'
import { ThemeColor } from './Dialogs'
import { TicketIndex, type IndexItem } from './TicketIndex'
import { printArt } from '../s16/art'

type Props = { s: Snapshot; c: Control; patch: (p: Partial<Profile>) => void }
function ImageField({
  hidden,
  label,
  value,
  onChange,
  c,
}: {
  hidden?: boolean
  label: string
  value: string
  onChange: (url: string) => void
  c: Control
}) {
  const [busy, setBusy] = useState(false)
  const current = useRef<typeof onChange | null>(onChange)
  const latestValue = useRef(value)
  useLayoutEffect(() => {
    latestValue.current = value
    current.current = onChange
    return () => {
      current.current = null
    }
  }, [onChange, value])
  return (
    <label className="asset-pick" hidden={hidden}>
      {value ? <img alt="" src={value} /> : <Upload />}
      {busy ? '上传' + label + '中…' : label}
      <input
        disabled={busy}
        type="file"
        accept="image/jpeg,image/png,image/webp"
        onChange={async (e) => {
          const file = e.target.files?.[0]
          if (!file) return
          e.currentTarget.value = ''
          setBusy(true)
          try {
            const url = await upload(file)
            if (!current.current || value !== latestValue.current) {
              c.notify(label + '已上传，目标已变，未替换')
              return
            }
            current.current(url)
          } catch (error) {
            c.notify(error instanceof Error ? error.message : String(error))
          } finally {
            setBusy(false)
          }
        }}
      />
    </label>
  )
}
type Asset = (LibraryTeam | LibraryMap) & {
  aliases?: string[]
  shortName?: string
  displayName?: string
  alternate?: string
}
export type LibraryView = 'teams' | 'maps' | Channel
const categories: IndexItem<'teams' | 'maps' | 'tracks'>[] = [
  ['战队', 'teams', Users],
  ['地图', 'maps', MapIcon],
  ['音视频', 'tracks', AudioLines],
]
export function Library({
  s,
  c,
  mixer,
  view,
  select,
}: Props & {
  mixer: MediaPanelProps
  view: LibraryView
  select: (view: LibraryView) => void
}) {
  const media = view !== 'teams' && view !== 'maps'
  const type = media ? 'tracks' : view
  const [q, filter] = useState('')
  const [draft, edit] = useState<Asset>()
  const [creating, setCreating] = useState(false)
  const opened = useRef<Asset | undefined>(undefined)
  const unsaved = !!draft && JSON.stringify(draft) !== JSON.stringify(opened.current)
  const { studio } = s
  const event = activeEvent(studio.book)
  const list: Asset[] = type === 'tracks' ? [] : studio.library[type]
  const query = q.trim().toLocaleLowerCase()
  const matches = list.filter((item) =>
    [item.name, ...(item.aliases ?? []), item.shortName, item.displayName].some((v) =>
      v?.toLocaleLowerCase().includes(query),
    ),
  )
  const height = usePanelHeight()
  const assets = useRange(
    matches.length,
    2 * Math.max(2, Math.floor((height - 248) / 64)),
    type === 'teams' ? '战队' : '地图',
    (index) => matches[index].name,
  )
  const save = async (item: Asset, remove = false) => {
    if (remove && draft) return c.notify('请先保存或取消当前编辑')
    if (document.querySelector('.editor input[type=file]:disabled')) return c.notify('图片上传中，请稍候保存')
    const original = opened.current
    if (!remove && !creating && original?.id === item.id) {
      const latest = list.find((t) => t.id === item.id)
      if (!latest) return c.notify('该项已移除，请重选')
      try {
        item = combine(original, item, latest)
      } catch {
        return c.notify('该项已在别处修改，请核对后重试')
      }
    }
    const name = item.name.trim()
    if (!name) return c.notify('请填写名称')
    const normalize = (v: string) => v.trim().toLocaleLowerCase()
    const names = (t: Asset) => [t.name, ...(t.aliases ?? [])].map(normalize)
    if (!remove && list.some((a) => a.id !== item.id && names(a).some((n) => names(item).includes(n))))
      return c.notify('名称或别名重复')
    if (remove && studio.book.events.some((e) => e.mapIds.includes(item.id) || e.teamIds.includes(item.id)))
      return c.notify('「' + name + '」仍在赛事参赛队或七图池中使用，请先到「赛程 → 赛事设置」取消勾选后再移出')
    if (
      remove &&
      !(await c.confirmEdit({
        title: '移出素材列表？',
        message: '将从素材列表移出「' + name + '」，本地已上传文件与当前在播画面不变，可撤销恢复。',
        action: '移出素材',
        danger: true,
      }))
    )
      return
    const next = list.filter((t) => t.id !== item.id)
    if (!remove) next.push({ ...item, name })
    c.change({ ...studio, library: { ...studio.library, [type]: next } })
    if (!remove) assets.change(next.length - 1)
    edit(undefined)
    c.notify(remove ? '已从草稿移出「' + name + '」，可撤销恢复' : '素材已更新到草稿，当前在播画面不变')
  }
  return (
    <section className="subpage library ticket-page" data-library={type} data-keep-awake={!!q}>
      <TicketIndex
        title="素材"
        filter
        items={categories}
        active={type}
        onSelect={async (next) => {
          if (type === next || !(await c.leaveEditor())) return
          select(next === 'tracks' ? 'pause' : next)
          edit(undefined)
          assets.change(0)
          filter('')
        }}
      />
      <div className="page-content" key={type}>
        <header className="page-title">
          <h2>{categories.find(([, key]) => key === type)?.[0]}</h2>
          <span className="page-caption">
            {media
              ? [event.name, event.season].filter(Boolean).join(' ')
              : (query ? matches.length + ' / ' : '') + list.length + (type === 'teams' ? ' 支' : ' 张')}
          </span>
        </header>
        {!media && !draft && (
          <div className="inline asset-tools">
            <label>
              <Search aria-hidden="true" />
              <input
                type="search"
                aria-label="搜索名称或别名"
                value={q}
                onChange={(e) => {
                  assets.change(0)
                  filter(e.target.value)
                }}
                placeholder="搜索名称或别名"
              />
            </label>
            {assets.picker}
            <button
              className="primary"
              onClick={async () => {
                if (!(await c.leaveEditor())) return
                const fresh = {
                  id: crypto.randomUUID(),
                  name: '',
                  ...(type === 'teams' ? { logo: '' } : { image: '' }),
                }
                setCreating(true)
                opened.current = fresh
                edit(fresh)
              }}
            >
              {type === 'teams' ? '+ 战队' : '+ 地图'}
            </button>
          </div>
        )}
        {media ? (
          <MediaPanel {...mixer} selection={{ kind: view, setKind: select }} />
        ) : (
          <>
            {draft && (
              <div key={draft.id} className="fields editor" data-unsaved={unsaved}>
                <label>
                  名称
                  <input autoFocus value={draft.name} onChange={(e) => edit({ ...draft, name: e.target.value })} />
                </label>
                <label>
                  别名（逗号分隔）
                  <input
                    value={draft.aliases?.join(',') || ''}
                    onChange={(e) => edit({ ...draft, aliases: e.target.value.split(/[,，]/) })}
                  />
                </label>
                {'logo' in draft && (
                  <>
                    <label>
                      播出名
                      <input
                        placeholder="留空则使用队名"
                        value={draft.displayName || ''}
                        onChange={(e) => edit({ ...draft, displayName: e.target.value })}
                      />
                    </label>
                    <label>
                      简称
                      <input
                        placeholder="窄位缩略显示，选填"
                        value={draft.shortName || ''}
                        onChange={(e) => edit({ ...draft, shortName: e.target.value })}
                      />
                    </label>
                    <ImageField
                      c={c}
                      label="备用队标"
                      value={draft.alternate || ''}
                      onChange={(alternate) => edit({ ...draft, alternate })}
                    />
                  </>
                )}
                <ImageField
                  c={c}
                  label={type === 'teams' ? '队标' : '地图图片'}
                  value={'logo' in draft ? draft.logo : draft.image}
                  onChange={(url) => edit({ ...draft, [type === 'teams' ? 'logo' : 'image']: url })}
                />
                <div className="inline">
                  <button
                    className="primary"
                    onClick={() =>
                      save({ ...draft, aliases: draft.aliases?.map((a) => a.trim()).filter(Boolean) })
                    }
                  >
                    应用到草稿
                  </button>
                  <button onClick={() => edit(undefined)}>取消</button>
                </div>
              </div>
            )}
            {!draft && (
              <div className="asset-list">
                {matches.slice(assets.start, assets.end).map((item) => {
                  const src = 'logo' in item ? item.logo : item.image
                  return (
                    <div key={item.id}>
                      <button
                        onClick={async () => {
                          if (!(await c.leaveEditor())) return
                          setCreating(false)
                          opened.current = item
                          edit(item)
                        }}
                      >
                        <span className="asset-thumb">
                          {src ? <img src={src} loading="lazy" alt="" /> : <Upload />}
                        </span>
                        <b>{item.name}</b>
                        <small>{item.aliases?.join(' / ')}</small>
                      </button>
                      <button aria-label={'移出' + item.name} onClick={() => save(item, true)}>
                        <Trash2 />
                      </button>
                    </div>
                  )
                })}
              </div>
            )}
            {!draft && !list.length && (
              <p className="library-empty">
                {type === 'teams'
                  ? '暂无战队。直接导赛程时会先按临时队排赛，也可在此提前录入队名和队标。'
                  : '暂无地图，添加后请到「赛程 → 赛事设置」勾选七图池。'}
              </p>
            )}
            {!draft && !!list.length && !matches.length && (
              <p role="status">
                无匹配{type === 'teams' ? '战队' : '地图'}。<button onClick={() => filter('')}>清空搜索</button>
              </p>
            )}
          </>
        )}
      </div>
    </section>
  )
}
export function BrandPanel({ s, c, patch }: Props) {
  const event = activeEvent(s.studio.book)
  const current = event.matches.find((m) => m.id === event.currentId)
  const { brand, holding, manual, media } = matchProfile(s.studio)
  const [tab, showSection] = useState('赛事包装')
  const section = !brand.s16 && (tab === '中场海报' || tab === '开场底图') ? '赛事包装' : tab
  const sponsors = useRange(holding.sponsors.length, 2, '赞助商')
  const storm = !brand.custom && !brand.s16
  const print = brand.print ?? {}
  const setPrint = (change: typeof print) => patch({ brand: { ...brand, print: { ...print, ...change } } })
  const override = async (key: 'customMedia' | 'customSponsors', enabled: boolean) => {
    if (!current) return
    if (
      !enabled &&
      !(await c.confirmEdit({
        title: '恢复赛事默认？',
        message: '本场将改用赛事' + (key === 'customMedia' ? '音视频列表' : '赞助商') + '，可撤销。',
        action: '恢复默认',
      }))
    )
      return
    const value = key === 'customMedia' ? media : holding.sponsors
    const updated = setMatch(event, { ...current, [key]: enabled ? structuredClone(value) : undefined })
    c.change({ ...s.studio, book: updateEvent(s.studio.book, updated) })
  }
  const set = (update: Partial<typeof holding>) => patch({ holding: { ...holding, ...update } })
  return (
    <div className="subpage brand-settings">
      <select
        value={section}
        aria-label="赛事包装（当前草稿 · Logo / 配色 / 背景）"
        onChange={(event) => showSection(event.currentTarget.value)}
      >
        {[
          '赛事包装',
          ...(brand.s16 ? ['中场海报', '开场底图'] : []),
          '开场文案',
          '中场休息',
          '赞助商',
          '手动指定中场场次',
        ].map((title) => (
          <option key={title}>{title}</option>
        ))}
      </select>
      <small>改的是当前赛事草稿（自动保存），点「输出」后才在 OBS 生效。</small>
      <div className="inline" hidden={section !== '赛事包装'}>
        <button
          aria-pressed={!!brand.s16}
          className={brand.s16 ? 'selected' : ''}
          onClick={() => !brand.s16 && patch({ brand: { ...brand, custom: false, s16: true } })}
        >
          CSPL S16 · 白橙丝印
        </button>
        <button
          aria-pressed={storm}
          className={storm ? 'selected' : ''}
          onClick={() => !storm && patch({ brand: { ...brand, custom: false, s16: false } })}
        >
          CSPL S15 · 归档
        </button>
        <button
          aria-pressed={brand.custom}
          className={brand.custom ? 'selected' : ''}
          onClick={() => {
            if (brand.custom) return
            patch({
              brand: { ...brand, custom: true, s16: false },
            })
          }}
        >
          通用赛事
        </button>
        {brand.custom && (
          <>
            <ThemeColor
              key={brand.accent}
              value={brand.accent}
              apply={(accent) => patch({ brand: { ...brand, accent } })}
              stop={() => c.act('emergency')}
            />
            <ImageField
              value={brand.logo}
              label="赛事 Logo"
              c={c}
              onChange={(logo) => patch({ brand: { ...brand, logo } })}
            />
            <ImageField
              value={brand.background}
              label="赛事背景"
              c={c}
              onChange={(background) => patch({ brand: { ...brand, background } })}
            />
          </>
        )}
      </div>
      {brand.s16 && (
        <>
          <div hidden={section !== '中场海报'}>
            <small>开场用「破界」，结束用「远行」。中场可选三张海报，播放中场视频时优先显示视频。</small>
            <div className="inline">
              <ImageField
                label="赛事标志"
                c={c}
                value={print.mark || printArt.wide || ''}
                onChange={(mark) => setPrint({ mark })}
              />
              {print.mark && <button onClick={() => setPrint({ mark: '' })}>恢复默认赛事标志</button>}
              <label>
                中场海报
                <select
                  disabled={!!print.breakArt}
                  value={print.poster ?? '回望'}
                  onChange={(e) => setPrint({ poster: e.target.value as typeof print.poster })}
                >
                  <option>回望</option>
                  <option>仰望</option>
                  <option>集结</option>
                </select>
              </label>
              <label>
                挂机赞助商
                <select
                  value={print.sponsors ?? 'event'}
                  onChange={(e) => setPrint({ sponsors: e.target.value as typeof print.sponsors })}
                >
                  <option value="event">使用下方赞助商</option>
                  {printArt.sponsor && <option value="season">S16 联合标志</option>}
                  <option value="none">不显示</option>
                </select>
              </label>
            </div>
          </div>
          <div className="inline print-art" hidden={section !== '开场底图'}>
            {(
              [
                ['openingArt', '开场', '破界'],
                ['breakArt', '中场', print.poster ?? '回望'],
                ['endingArt', '结束', '远行'],
              ] as const
            ).map(([field, label, poster]) => (
              <div key={field}>
                <ImageField
                  label={label + '底图'}
                  c={c}
                  value={print[field] || printArt.poster(poster) || ''}
                  onChange={(url) => setPrint({ [field]: url })}
                />
                {print[field] && <button onClick={() => setPrint({ [field]: '' })}>恢复{label}底图</button>}
              </div>
            ))}
          </div>
          <label hidden={section !== '中场海报'}>
            <input
              type="checkbox"
              checked={!!print.scores}
              onChange={(e) => setPrint({ scores: e.target.checked })}
            />
            在开场、中场和结束画面公开本赛事已结束场次的内部比分（仅数字比分）
          </label>
        </>
      )}
      <div className="fields" hidden={section !== '开场文案'}>
        {(['opening', 'ending', 'announcement', 'zero'] as const).map((key, i) =>
          brand.s16 && key === 'announcement' ? null : (
            <label key={key}>
              {['开场文案', '结束文案', '临时公告', '归零提示'][i]}
              <input
                maxLength={key === 'zero' ? 14 : 60}
                value={brand[key]}
                onChange={(e) => patch({ brand: { ...brand, [key]: e.target.value } })}
              />
            </label>
          ),
        )}
      </div>
      {current && (
        <details key={current.id} open hidden={section !== '赞助商'}>
          <summary>
            本场独立设置 · {current.teamA.name} vs {current.teamB.name}
          </summary>
          <div className="inline">
            <label>
              <input
                type="checkbox"
                checked={!!current.customSponsors}
                onChange={(e) => override('customSponsors', e.target.checked)}
              />
              仅本场用下方赞助商
            </label>
            <label>
              <input
                type="checkbox"
                checked={!!current.customMedia}
                onChange={(e) => override('customMedia', e.target.checked)}
              />
              仅本场用独立音视频
            </label>
          </div>
        </details>
      )}
      <div className="fields" hidden={section !== '中场休息'}>
        <label>
          标题
          <input value={holding.headline} onChange={(e) => set({ headline: e.target.value })} />
        </label>
        <label>
          计时说明
          <input value={holding.countdownLabel} onChange={(e) => set({ countdownLabel: e.target.value })} />
        </label>
        <label>
          {brand.s16 ? '开场、中场、结束共用滚动公告（每行一条，留空隐藏）' : '滚动公告（每行一条）'}
          <textarea
            value={holding.announcements.join('\n')}
            onChange={(e) => set({ announcements: e.target.value.split('\n').slice(0, 5) })}
          />
        </label>
      </div>
      <div className="fields brand-sponsors" hidden={section !== '赞助商'}>
        <label>
          赞助商标题
          <input value={holding.sponsorTitle} onChange={(e) => set({ sponsorTitle: e.target.value })} />
        </label>
        {sponsors.picker}
        {holding.sponsors.map((s, i) => (
          <ImageField
            key={(current?.id ?? '') + ':' + s.id}
            hidden={i < sponsors.start || i >= sponsors.end}
            label={'赞助商 ' + (i + 1)}
            c={c}
            value={s.logo}
            onChange={(logo) =>
              set({ sponsors: holding.sponsors.map((x) => (x.id === s.id ? { ...x, logo } : x)) })
            }
          />
        ))}
      </div>
      <div hidden={section !== '手动指定中场场次'}>
        <label>
          <input
            type="checkbox"
            checked={manual}
            onChange={(e) =>
              patch({
                manual: e.target.checked,
                holding: e.target.checked
                  ? { ...holding, matches: s.draft.holding.matches, matchCount: s.draft.holding.matchCount }
                  : holding,
              })
            }
          />
          手动指定中场场次
        </label>
        {manual && (
          <div className="fields">
            <label>
              显示场数
              <select
                value={holding.matchCount}
                onChange={(e) => set({ matchCount: Number(e.target.value) as 1 | 2 | 3 | 4 })}
              >
                {[1, 2, 3, 4].map((i) => (
                  <option key={i}>{i}</option>
                ))}
              </select>
            </label>
            {holding.matches.slice(0, holding.matchCount).map((m, i) => (
              <div key={i} className="inline">
                <select
                  aria-label={'中场第 ' + (i + 1) + ' 场'}
                  value={m.id}
                  onChange={(e) => {
                    const match = activeEvent(s.studio.book).matches.find((x) => x.id === e.target.value)
                    if (match)
                      set({
                        matches: holding.matches.map((old, n) =>
                          n === i
                            ? {
                                ...m,
                                id: match.id,
                                teamA: match.teamA,
                                teamB: match.teamB,
                                timeLabel: match.time || '待定',
                              }
                            : old,
                        ),
                      })
                  }}
                >
                  {activeEvent(s.studio.book).matches.map((x) => (
                    <option key={x.id} value={x.id}>
                      {x.time} {x.teamA.name} vs {x.teamB.name}
                    </option>
                  ))}
                </select>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
export function History({ s, c }: Props) {
  const e = activeEvent(s.studio.book)
  const [picked, pick] = useState<number>()
  if (!s.versions.length) return null
  const v = s.versions.find((version) => version.at === picked) ?? s.versions[0]
  return (
    <details className="subpage match-history">
      <summary>本场历史版本 · {s.versions.length}</summary>
      <div className="inline">
        <select
          aria-label="本场历史版本"
          value={v.at}
          onChange={(event) => pick(Number(event.currentTarget.value))}
        >
          {s.versions.map((version) => (
            <option key={version.at} value={version.at}>
              {new Date(version.at).toLocaleString()}　{version.match.teamA.name} vs {version.match.teamB.name}　
              {version.match.bestOf}
            </option>
          ))}
        </select>
        <button
          onClick={async () => {
            if (
              await c.confirmEdit({
                title: '恢复此草稿？',
                message: '恢复至 ' + new Date(v.at).toLocaleString() + ' 的草稿，在播画面不变。',
                action: '恢复草稿',
              })
            ) {
              const updated = setMatch(e, v.match)
              if (updated === e) return c.notify('每天最多4场')
              c.change({ ...s.studio, book: updateEvent(s.studio.book, updated) })
            }
          }}
        >
          恢复草稿
        </button>
      </div>
    </details>
  )
}
