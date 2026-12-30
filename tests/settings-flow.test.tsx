import { DOMParser } from '@xmldom/xmldom'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import type { Control, Machine } from '../src/director/control'
import { migrate, scene } from '../src/director/model'
import { createDefaultState } from '../src/shared/state'

const url = 'http://127.0.0.1:4190/render/live'
let Settings: typeof import('../src/director/Settings').Settings

beforeAll(async () => {
  // Only the renderer environment is needed. No desktop bridge or command handlers.
  vi.stubGlobal('window', globalThis)
  Settings = (await import('../src/director/Settings')).Settings
})
afterAll(() => vi.unstubAllGlobals())

function render({
  editor = false,
  linked = false,
  overview = false,
  issue = '',
  connected = 1,
  signal = 5,
  receiptSignal = 5,
  receiptAt = Date.now(),
} = {}) {
  vi.stubGlobal('location', new URL(editor ? 'http://localhost/?editor' : 'http://localhost/'))
  const base = createDefaultState()
  const studio = migrate(base)
  studio.obs.enabled = linked
  const draft = scene(studio, base.draft, 'matchup')
  const live = { ...draft, revision: 0, visible: false, bpPlayback: base.live.bpPlayback }
  const s = { studio, draft, live, clock: base.holdingCountdown, versions: [], epoch: 1, revision: 1 }
  const info: Machine = {
    appearance: 'dark', version: '1.0.1', root: '/Library', enabled: false, external: false,
    keys: {}, startAtLogin: false, passwordSet: false, freeGB: issue ? 1 : 20,
    conflicts: issue ? ['Ctrl+Alt+2'] : [], warning: issue,
  }
  const c = {
    online: true,
    monitor: {
      outputUrl: url,
      connected,
      signal,
      live,
      errors: [issue],
      warnings: [issue, '独立提醒'],
      receipt: { revision: 0, signal: receiptSignal, at: receiptAt, delay: 11, fps: 60, error: issue },
      obs: {
        connected: linked,
        overview: overview ? {
          inputs: [], scenes: [], activeFps: 60, fps: 60, checkedAt: 1000,
          width: 1920, height: 1080, outputWidth: 1920, outputHeight: 1080,
        } : undefined,
      },
    },
  } as Control
  const unexpected = () => { throw Error('Unexpected action during render') }
  const html = renderToStaticMarkup(
    <Settings s={s} c={c} info={info} patch={unexpected} reload={unexpected}
      appearance="dark" onAppearance={unexpected} />,
  )
  return new DOMParser().parseFromString(html, 'text/html')
}

it.each([false, true])('设置分区与内容同序，先配置再备份和退出，editor=%s', (editor) => {
  const doc = render({ editor })
  const nav = doc.getElementsByTagName('nav')[0]
  expect(Array.from(nav.getElementsByTagName('button'), b => b.textContent))
    .toEqual(['开播连接', '外观与包装', '高级', '资料与版本'])
  const pane = doc.getElementsByClassName('page-content')[0]
  const ids = Array.from(pane.childNodes, node => node.nodeType === 1 ? (node as Element).getAttribute('id') : null).filter(Boolean)
  expect(ids).toEqual(['setting-0', 'setting-obs', 'setting-6', 'setting-1', 'setting-3', 'setting-2', 'setting-4', 'setting-5'])
  for (const id of ['setting-0', 'setting-1', 'setting-2']) {
    expect(doc.getElementById(id)?.getAttribute('tabindex')).toBe('-1')
  }
  const advanced = doc.getElementById('setting-3')!
  expect(advanced.getAttribute('data-unsaved')).toBe('false')
  expect(advanced.getElementsByTagName('summary')[0].textContent).toContain('快捷键')
  expect(advanced.textContent).not.toContain('直接切画排序')
  expect(advanced.textContent).toContain('本机设置，需手动保存')
  expect(advanced.textContent).toContain('不在「备份数据」里')
  const buttons = Array.from(pane.getElementsByTagName('button'), b => b.textContent)
  expect(buttons.filter(text => text === '复制源地址')).toHaveLength(1)
  expect(buttons).toContain('保存本机设置')
  expect(buttons).toContain('导入备份')
  const data = doc.getElementById('setting-4')!
  expect(data.textContent).toContain('不含快捷键、OBS 密码等本机设置')
  expect(Array.from(data.getElementsByTagName('button'), b => b.textContent))
    .toEqual(['打开资料目录', '备份数据', '导出脱敏日志', '导入备份', '迁移资料目录'])
  const appearance = doc.getElementsByClassName('appearance-switch')[0]
  expect(appearance.getAttribute('aria-description')).toContain('仅改本机控制台外观')
  expect(appearance.getAttribute('aria-description')).toContain('不影响 OBS 画面与声音')
  expect(pane.textContent).not.toContain('仅改本机控制台外观')
  expect(buttons.includes('收进托盘')).toBe(!editor)
  expect(buttons.at(-1)).toBe('退出')
})

it('联动来源已有参数时只给一次建议，缺少检查结果时保留手动接入提示', () => {
  for (const [linked, overview] of [[false, false], [true, false], [true, true]]) {
    const doc = render({ linked, overview })
    const text = doc.getElementsByClassName('page-content')[0].textContent!
    expect(doc.getElementsByClassName('output-address')[0].textContent).toContain(url)
    expect(text).toContain(url)
    expect(text).toContain('通过 OBS 控制音频')
    expect(text.includes('OBS 浏览器来源建议')).toBe(!overview)
    expect(text).toContain('开播前请在 OBS 核对实际画面与录制音轨')
  }
})

it('开播检查去除跨来源的同一告警，保留其他告警并按同信号同版本区分输出回执状态', () => {
  const checks = render({ issue: '输出画面异常', connected: 2 }).getElementsByClassName('checks')[0].parentNode!
  const text = checks.textContent!
  expect(text.match(/输出画面异常/g)).toHaveLength(1)
  expect(text).toContain('独立提醒')
  expect(text).toContain('快捷键冲突：Ctrl+Alt+2')
  expect(text).toContain('资料所在磁盘剩余空间不足')
  expect(text).toContain('输出页已接入（2 页）')
  expect(text).toContain('输出回执：版本 0 · 60 FPS · 11 ms · 输出异常')

  const stale = render({ signal: 5, receiptSignal: 4 }).getElementsByClassName('checks')[0]
  const staleSpans = Array.from(stale.getElementsByTagName('span'))
  expect(staleSpans[2].textContent).toContain('待确认')
  expect(staleSpans[2].getAttribute('data-ok')).toBe('false')

  const fresh = render({ signal: 5, receiptSignal: 5, receiptAt: Date.now() }).getElementsByClassName('checks')[0]
  const freshSpans = Array.from(fresh.getElementsByTagName('span'))
  expect(freshSpans[2].textContent).toContain('已确认')
  expect(freshSpans[2].getAttribute('data-ok')).toBe('true')
})
