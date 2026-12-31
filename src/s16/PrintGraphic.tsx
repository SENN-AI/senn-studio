import { useLayoutEffect, useRef, type ReactNode } from 'react'
import type { Brand } from '../director/model'
import type { RenderData } from '../main'
import { teamLabel } from '../season/model'
import { deriveBpCards } from '../shared/state'
import { printArt } from './art'
import stroke from './stroke.webp'
import './print.css'

// Measure at design resolution, independent of the director's scaled preview.
// Elements in a pair share the smaller font size, including after font loading.
export function useFit(key: string) {
  const root = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const node = root.current
    if (!node) return
    const fit = () => {
      const pairs = new Map<string, number>()
      const items = node.querySelectorAll<HTMLElement>('[data-fit]')
      for (const el of items) el.style.fontSize = ''
      const sizes = new Map<HTMLElement, number>()
      for (const el of items) {
        const style = getComputedStyle(el)
        const size = parseFloat(style.fontSize)
        const padding = parseFloat(style.paddingLeft) + parseFloat(style.paddingRight)
        const max = Math.floor(size * (el.clientWidth - padding) / Math.max(el.scrollWidth - padding, 1))
        const pair = el.dataset.fit!
        if (pair) pairs.set(pair, Math.min(max, pairs.get(pair) ?? size))
        else if (max < size) sizes.set(el, max)
      }
      for (const el of items) {
        const size = el.dataset.fit ? pairs.get(el.dataset.fit) : sizes.get(el)
        if (size) el.style.fontSize = `${size}px`
      }
    }
    fit()
    let active = true
    void document.fonts.ready.then(() => { if (active) fit() })
    return () => { active = false }
  }, [key])
  return root
}

export function Mark({ art }: { art: NonNullable<Brand['print']> }) {
  const src = art.mark || printArt.wide
  return src ? <img className="ink-mark" src={src} alt="" /> : <b className="ink-mark">CSPL S16</b>
}

function Stroke() {
  return <img src={stroke} alt="" className="ink-stroke" />
}

export function PrintVeto({ data, brand, finale }: { data: RenderData; brand: Brand; finale: ReactNode }) {
  const { bp, match, bpPlayback } = data
  const art = brand.print ?? {}
  const phase = bpPlayback?.phase ?? 'complete'
  const cards = deriveBpCards(bp)
  const names = { teamA: teamLabel(match.teamA, match.teamB), teamB: teamLabel(match.teamB, match.teamA) }
  const fit = useFit(JSON.stringify([match, bp, data.season]))
  return <div className="graphic bp-screen">
    {phase === 'intro' && <div className="ink-intro bp-intro-lockup">
      <Mark art={art} /><h2>地图 BP</h2><b>{bp.mode}　/　MAP VETO</b><Stroke />
    </div>}
    <div ref={fit} className={`ink-veto bp-stage-main phase-${phase} ${phase === 'intro' ? 'is-hidden' : ''}`}>
      <Mark art={art} />
      <h2>地图 BP</h2>
      <div className="ink-fixture">
        <span data-fit="fixture">{names.teamA}</span><b>{bp.mode}</b><span data-fit="fixture">{names.teamB}</span>
      </div>
      <div className="ink-maps">
        {cards.map(({ map, kind, actor, sideChooser, side }, index) => {
          const shown = index < (bpPlayback?.revealedCount ?? 7)
          const pick = cards.slice(0, index + 1).filter(card => card.kind !== 'ban').length
          return <article key={map.id} className={`ink-map ink-${kind} ${shown ? 'shown' : ''} ${bpPlayback?.animateIndex === index ? 'drop' : ''}`}>
            <div className="ink-photo">
              {map.image && <img src={map.image} alt="" />}
              {kind === 'ban' && <i />}
            </div>
            <b className="ink-number">{String(index + 1).padStart(2, '0')}</b>
            <strong data-fit="">{map.name}</strong>
            <div className="ink-role">
              {kind !== 'ban' && <Stroke />}
              {kind === 'ban' ? '禁用' : kind === 'left' ? '决胜图' : `选图 ${String(pick).padStart(2, '0')}`}
            </div>
            {actor && <div className="ink-actor">
              {match[actor].logo && <img src={match[actor].logo} alt="" />}
              <span data-fit="">{names[actor]}</span>
            </div>}
            {sideChooser && <div className="ink-side" data-fit="">{names[sideChooser]} 选 {side}</div>}
          </article>
        })}
      </div>
      <div className="ink-caption" data-fit="">{data.season}　 /　 MAP VETO</div>
    </div>
    {phase === 'matchup' && <div className="bp-finale">{finale}</div>}
  </div>
}
