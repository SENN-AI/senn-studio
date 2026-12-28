import { useState, type ReactNode } from 'react'
import { Download, FolderOpen, ImageDown, RotateCcw, Check } from 'lucide-react'
import { identity } from '../season/match-editor'
import type { SeasonMatch } from '../season/model'
import { type Control, desktop } from './control'
import { FixtureTeams } from './FixtureTeams'
import type { Snapshot } from './model'

export function ExportControls({ c, draft, live, disabled }: {
  c: Control; draft?: string; live: boolean; disabled: boolean
}) {
  const [exporting, setExporting] = useState('')
  return (
    <div className="inline exports" data-keep-awake={!!exporting}>
      {[...(draft ? ['draft'] : []), ...(live ? ['live'] : [])].map((mode) => (
        <button
          key={mode}
          className={mode === 'draft' ? 'export-draft' : undefined}
          aria-label={mode === 'draft' ? '导预览图' : '导在播图'}
          title={exporting === mode ? '导出中…' : mode === 'draft' ? '导预览图' : '导在播图'}
          disabled={!!exporting || (mode === 'draft' && disabled)}
          aria-busy={exporting === mode}
          onClick={async () => {
            try {
              setExporting(mode)
              await c.flush()
              const result = await desktop.command(
                'export',
                mode === 'draft' ? 'draft-' + draft : mode,
              )
              c.notify('已导出 PNG：' + result)
            } catch (e) {
              c.notify(e instanceof Error ? e.message : String(e))
            } finally {
              setExporting('')
            }
          }}
        >
          {mode === 'draft' ? <Download /> : <ImageDown />}
          <span>{exporting === mode ? '导出中…' : mode === 'draft' ? '导预览图' : '导在播图'}</span>
        </button>
      ))}
      <button
        aria-label="打开导出目录"
        title="打开导出目录"
        onClick={async () => {
          try {
            const error = await desktop.command('exports')
            if (error) c.notify('导出目录尚未生成，请先导出一张 PNG 图片')
          } catch {
            c.notify('无法打开导出目录，请检查本机资料目录权限')
          }
        }}
      >
        <FolderOpen />
      </button>
    </div>
  )
}

export function RestoreOutput({ c, s }: { c: Control; s: Snapshot }) {
  const onair = c.monitor?.live ?? s.live
  if (c.monitor?.previous == null) return null
  return (
    <button
      aria-label="回退上版"
      title="回退上版"
      onClick={async () => {
        const expected = c.monitor?.previous
        if (
          await c.ask({
            title: '回退到上一版画面？',
            message: [
              '目标版本：' + (c.monitor?.previousLabel || '版本 ' + expected),
              onair.visible
                ? '当前正在播出，回退后会立即切回上一版画面；中场计时保持不变。'
                : '当前画面已隐藏，回退后仍保持隐藏，不会立即上屏；中场计时保持不变。',
            ],
            action: '回退到上一版',
          })
        )
          c.act('restore', {
            expected,
            liveVisible: onair.visible,
            liveRevision: onair.revision,
            epoch: c.monitor?.epoch ?? s.epoch,
          })
      }}
    >
      <RotateCcw />
      <span>回退上版</span>
    </button>
  )
}

export function FixtureList({ fixtures, current, prepare, children }: {
  fixtures: SeasonMatch[]
  current?: string
  prepare: (id: string) => void
  children: ReactNode
}) {
  return (
    <>
      <div className="ticket-order">
        {fixtures.map((match) => (
          <button
            key={match.id}
            aria-pressed={match.id === current}
            disabled={!!match.disposition}
            title={identity(match)}
            onClick={() => prepare(match.id)}
          >
            <time>{[match.date?.slice(5), match.time].filter(Boolean).join(' ') || '待定'}</time>
            <span className="fixture-heading"><FixtureTeams match={match} variant="target" /></span>
            <span>{match.disposition ? '延期/取消' : match.status === 'finished' ? '已结束' : match.bestOf}</span>
            {match.id === current && <Check />}
          </button>
        ))}
      </div>
      <footer className="inline">{children}</footer>
    </>
  )
}
