import { useState } from 'react'
import { Download, FolderOpen, ImageDown } from 'lucide-react'
import { type Control, desktop } from './control'

function ExportPngButton({
  c,
  mode,
  draft,
  disabled,
}: {
  c: Control
  mode: 'draft' | 'live'
  draft?: string
  disabled?: boolean
}) {
  const [exporting, setExporting] = useState(false)
  const label = mode === 'draft' ? '导出预览图' : '导在播图'
  return (
    <button
      className={mode === 'draft' ? 'export-draft' : 'export-live'}
      data-keep-awake={exporting || undefined}
      aria-label={label}
      title={exporting ? '导出中…' : label}
      disabled={exporting || disabled}
      aria-busy={exporting}
      onClick={async () => {
        try {
          setExporting(true)
          await c.flush()
          const result = await desktop.command('export', mode === 'draft' ? 'draft-' + draft : 'live')
          c.notify('已导出 PNG：' + result)
        } catch (e) {
          c.notify(e instanceof Error ? e.message : String(e))
        } finally {
          setExporting(false)
        }
      }}
    >
      {mode === 'draft' ? <Download /> : <ImageDown />}
      <span>{exporting ? '导出中…' : label}</span>
    </button>
  )
}

export function ExportControls({ c, draft, disabled }: {
  c: Control; draft?: string; disabled: boolean
}) {
  return (
    <div className="inline exports">
      {draft && <ExportPngButton c={c} mode="draft" draft={draft} disabled={disabled} />}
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

export function LiveExportButton({ c }: { c: Control }) {
  return <ExportPngButton c={c} mode="live" />
}
