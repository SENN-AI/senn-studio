import { readFileSync } from 'node:fs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { deskMenus, holdingSourceLabels } from '../scripts/verify-desktop.mjs'
import { SeasonPanel } from '../src/season/season-panel'
import { migrate, profile, scene, type Snapshot } from '../src/director/model'
import type { Control } from '../src/director/control'
import { MediaPanel, type MediaPanelProps } from '../src/media'
import { createDefaultState } from '../src/shared/state'
import { createReadyState } from './fixtures'

const read = (rel: string) => readFileSync(new URL('../' + rel, import.meta.url), 'utf8')

function makeSnapshot(ready = true, freshLibrary = false): Snapshot {
  const base = ready ? createReadyState() : createDefaultState()
  const studio = migrate(base, freshLibrary)
  const draft = scene(studio, base.draft, ready ? 'matchup' : 'opening')
  const liveBase = scene(studio, base.draft, 'today')
  const live = { ...liveBase, revision: ready ? 2 : 0, visible: ready, bpPlayback: base.live.bpPlayback }
  return {
    revision: 1,
    studio,
    draft,
    live,
    clock: base.holdingCountdown,
    epoch: 1,
    versions: [],
  }
}

function makeControl(s: Snapshot, connected = 1): Control {
  return {
    state: s,
    online: true,
    saving: false,
    monitor: {
      epoch: 1,
      revision: 1,
      signal: 5,
      connected,
      outputUrl: 'http://127.0.0.1:4190/render/live',
      liveMediaMatches: true,
      live: s.live,
      previous: s.live.revision > 0 ? 1 : undefined,
      previousLabel: s.live.revision > 0 ? '赛事开场' : undefined,
      clock: s.clock,
      media: {
        muted: false,
        cold: false,
        ducked: false,
        inBreak: false,
        channels: {},
        warning: '',
        warningId: 0,
      },
      receipt: connected
        ? { revision: s.live.revision, signal: 5, at: Date.now(), delay: 10, fps: 60, error: '' }
        : null,
      obs: { connected: false, busy: '', obsError: '', canRetry: false, canLocal: false },
      errors: [],
      warnings: [],
      storageError: '',
    },
    notify() {},
    act() {},
    change() {},
    flush: async () => {},
    setClock: async () => {},
    ask: async () => false,
    confirmEdit: async () => false,
  } as unknown as Control
}

function makeMixer(s: Snapshot): MediaPanelProps {
  const event = s.studio.book.events[0]
  return {
    config: (event.profile as { media: MediaPanelProps['config'] }).media,
    catalog: s.studio.catalog,
    status: {
      muted: false,
      cold: false,
      ducked: false,
      inBreak: false,
      channels: {},
      warning: '',
      warningId: 0,
    },
    upload: async () => '/assets/x.wav',
    append() {},
    notify() {},
    onChange() {},
    send() {},
  }
}


describe('单工作台与播出控制', () => {
  it.each(['s16', 's15'] as const)('%s 预览入口、双画面、常驻六路与唯一输出', async style => {
    vi.stubGlobal('window', globalThis)
    vi.stubGlobal('document', { hidden: false, addEventListener() {}, removeEventListener() {} })
    try {
      const { LiveDesk } = await import('../src/director/LiveDesk')
      const s = makeSnapshot(true, style === 's16')
      const c = makeControl(s)
      const schedule = createElement(SeasonPanel, {
        book: s.studio.book, library: s.studio.library, onChange: async () => true, notify() {},
        desk: { editing: false, importing: false, edit() {}, stop() {}, import() {}, feedback: null },
      })
      const render = (selected: string) => renderToStaticMarkup(createElement(LiveDesk, {
        s, c, schedule, mixer: makeMixer(s), warning: null, selected, select() {},
      }))
      const menu = deskMenus[style]
      const bp = render('bp')
      expect([...bp.matchAll(/aria-label="预览([^"]+)"/g)].map(m => m[1])).toEqual(menu.main)
      expect(bp).toContain('aria-pressed="true" aria-label="预览' + menu.bp + '"')
      expect(bp).not.toMatch(/切画 · |迷你台|独立窗口|直接切画|进游戏|排序|新建赛事|赛事设置|开播引导|导出预览图|备下一场|下一页|后台同步|显示原场|重播 BP/)
      expect(bp.match(/data-monitor="/g)).toHaveLength(2)
      expect(bp.match(/class="cspl-media-strip"/g)).toHaveLength(6)
      expect(bp.match(/type="range"/g)).toHaveLength(6)
      expect(bp).toContain('aria-label="编辑场次"')
      expect(bp).toContain('aria-label="删除场次"')
      expect(bp).toContain('4/4 已满')
      for (const name of ['增加场次', '导入赛程', '导入BP', '输出', '隐藏画面', '急停', '软件静音']) {
        expect(bp.split(name + '</button>')).toHaveLength(2)
      }
      expect(bp).toMatch(/disabled=""[^>]*>增加场次</)
      expect(bp).toMatch(/>输出<\/button><button[^>]*>[\s\S]*隐藏画面<\/button>/)
      const middle = render('break')
      if (style === 's16') {
        for (const label of Object.keys(deskMenus.s16.posters)) expect(middle).toContain('aria-label="预览' + label + '"')
        expect(render('upward')).toContain('aria-pressed="true" aria-label="预览仰望"')
      } else expect(middle).not.toContain('预览仰望')
      s.live.visible = false
      expect(render('matchup')).toContain('画面已隐藏')
      s.live.revision = 0
      expect(render('today')).toContain('尚未输出')
      s.studio.book.events[0].currentId = ''
      expect(render('matchup')).toMatch(/disabled=""[^>]*>输出</)
      expect(render('matchup')).toContain('请先选本场')
      expect(profile(s.studio).pins).toEqual(profile(makeSnapshot(true, style === 's16').studio).pins)
      const tools = renderToStaticMarkup(createElement(SeasonPanel, {
        book: s.studio.book, library: s.studio.library, management: true, onChange: async () => true, notify() {},
      }))
      expect(tools).toMatch(/赛事设置.*复制配置.*新建赛事/)
      expect(tools).not.toContain('编辑场次')
    } finally { vi.unstubAllGlobals() }
  })
  it.each([1, 2, 3])('素材库同页有 %i 首暂停曲时，仅多行提供拖动排序', count => {
    const panel = makeMixer(makeSnapshot())
    panel.config.playlists.pause = Array.from({ length: count }, (_, i) => ({
      id: String(i), name: '暂停 ' + i, url: '/assets/' + i + '.wav',
    }))
    const html = renderToStaticMarkup(createElement(MediaPanel, panel))
    const handles = [...html.matchAll(/class="cspl-media-handle"[^>]*draggable="(true|false)"/g)]
    expect(handles.map(handle => handle[1])).toEqual(Array(count).fill(String(count > 1)))
  })

  it.each(['holding', 'video'] as const)('素材库 %s 的中场声源与桌面验收同序且单选', kind => {
    const panel = makeMixer(makeSnapshot(false, true))
    for (const [index, holdingSource] of (['music', 'video', 'silent'] as const).entries()) {
      const html = renderToStaticMarkup(createElement(MediaPanel, {
        ...panel, config: { ...panel.config, holdingSource }, selection: { kind, setKind() {} },
      }))
      const group = html.match(/role="group" aria-label="中场声源">(.*?)<\/div>/s)?.[1] ?? ''
      const buttons = [...group.matchAll(/<button[^>]*aria-pressed="(true|false)"[^>]*>([^<]+)<\/button>/g)]
      expect(buttons.map(m => m[2])).toEqual(holdingSourceLabels)
      expect(buttons.filter(m => m[1] === 'true').map(m => m[2])).toEqual([holdingSourceLabels[index]])
    }
  })

  it('最小内容区尺寸与原生单窗约束', () => {
    const main = read('desktop/main.ts')
    expect(main).toMatch(/useContentSize: true,\s+minWidth: 894,\s+minHeight: 442/)
    expect(main).not.toMatch(/打开迷你台|\?editor=1|\?mini=1|setAlwaysOnTop/)
  })
})
