import { readFileSync } from 'node:fs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { Mixer } from '../src/media/Mixer'
import { migrate, scene, type Snapshot } from '../src/director/model'
import type { Control } from '../src/director/control'
import type { MediaPanelProps } from '../src/media/model'
import { createDefaultState } from '../src/shared/state'
import { createReadyState } from './fixtures'

const read = (rel: string) => readFileSync(new URL('../' + rel, import.meta.url), 'utf8')

function makeSnapshot(ready = true): Snapshot {
  const base = ready ? createReadyState() : createDefaultState()
  const studio = migrate(base)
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

describe('事项 267：直播工作台结构排版与单一入口契约', () => {
  it('工作台消除选场、导赛程、软件静音、画面检视与收工重复入口', async () => {
    vi.stubGlobal('window', globalThis)
    vi.stubGlobal('document', { hidden: false, addEventListener() {}, removeEventListener() {} })
    try {
      const { LiveDesk } = await import('../src/director/LiveDesk')
      const s = makeSnapshot(true)
      const c = makeControl(s, 1)
      const html = renderToStaticMarkup(
        createElement(LiveDesk, {
          s,
          c,
          view: { tool: '现场', compare: false },
          setView() {},
          manage() {},
          mixer: makeMixer(s),
          warning: null,
          selected: 'matchup',
          select() {},
          patch() {},
        }),
      )

      // 单一场次选择与导赛程入口，移除重复的「查看赛程」弹窗及末场「收工」
      expect(html).not.toContain('查看赛程')
      expect(html).not.toContain('并排监看')
      expect(html).not.toContain('收工并退出导播台')
      expect(html.match(/aria-label="导赛程"/g)).toHaveLength(1)
      expect(html.match(/aria-label="准备场次"/g)).toHaveLength(1)
      expect(html).toContain('第 1/4 场')

      // 直播台只保留一处软件静音入口（现场 Tab），嵌入混音台不再重复渲染
      expect(html.match(/软件静音<\/button>/g)).toHaveLength(1)
      expect(html.match(/aria-label="软件静音"/g)).toHaveLength(1)

      // 导出按对象归位：预览底栏仅含导预览图与目录；导在播图归位右侧在播栏
      const ticketInfo = html.match(/<div class="ticket-info">[\s\S]*?<\/div><div class="pinned"/)?.[0] ?? ''
      expect(ticketInfo).toContain('aria-label="导预览图"')
      expect(ticketInfo).toContain('aria-label="打开导出目录"')
      expect(ticketInfo).not.toContain('aria-label="导在播图"')
      expect(ticketInfo).not.toContain('aria-label="导赛程"')
      expect(ticketInfo).not.toContain('aria-label="放大预览"')

      const ticketNow = html.match(/<div class="ticket-now">[\s\S]*?<\/div><\/div>/)?.[0] ?? ''
      expect(ticketNow).toContain('aria-label="导在播图"')
      expect(ticketNow).toContain('aria-label="回退上版"')

      // 备下一场归位场次头，放大预览归位预览栏，画面对比支持一键切换
      const ticketHead = html.match(/<header class="ticket-head">[\s\S]*?<\/header>/)?.[0] ?? ''
      expect(ticketHead).toContain('备下一场')
      expect(ticketHead).toContain('aria-label="导赛程"')

      const sceneLine = html.match(/<div class="scene-line">[\s\S]*?<\/div><div class="screens"/)?.[0] ?? ''
      expect(sceneLine).toContain('aria-label="放大预览"')
      expect(sceneLine).not.toContain('备下一场')

      const ticketAir = html.match(/<div class="ticket-air"[\s\S]*?<\/div>/)?.[0] ?? ''
      expect(ticketAir).toContain('aria-pressed="false"')
      expect(ticketAir).toContain('画面对比')

      // 直接切画仅标在播，当前已在预览区且由右侧主输出按钮处理的槽位不再重复可点，其余槽位保持直接切画
      expect(html).not.toContain('>切入<')
      expect(html).toContain('>在播<')
      expect(html).toContain('>已预览<')
      expect(html).toMatch(/<button[^>]*disabled=""[^>]*aria-label="切画 · 本场对阵"[^>]*data-preview-managed="true"/)
      expect(html).not.toMatch(/<button[^>]*disabled=""[^>]*aria-label="切画 · 地图 BP"/)
      expect(html).not.toMatch(/<button[^>]*disabled=""[^>]*aria-label="进游戏"/)
      expect(html).not.toMatch(/<button[^>]*disabled=""[^>]*aria-label="切画 · 中场"/)
      expect(html).toContain('输出 · 对阵')
      expect(html).toContain('同步并隐藏')
      expect(html).toContain('急停')

      // 切换预览至其他场景后，底部「本场对阵」恢复为可用直接切画
      const openingHtml = renderToStaticMarkup(
        createElement(LiveDesk, {
          s,
          c,
          view: { tool: '现场', compare: false },
          setView() {},
          manage() {},
          mixer: makeMixer(s),
          warning: null,
          selected: 'opening',
          select() {},
          patch() {},
        }),
      )
      expect(openingHtml).not.toMatch(/<button[^>]*disabled=""[^>]*aria-label="切画 · 本场对阵"/)
      expect(openingHtml).not.toContain('data-preview-managed="true"')
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('空赛程已有输出时允许主区画面对比与放大预览双屏切换，且主窗口最小内容视口锁定为 894×442', async () => {
    vi.stubGlobal('window', globalThis)
    vi.stubGlobal('document', { hidden: false, addEventListener() {}, removeEventListener() {} })
    try {
      const { LiveDesk } = await import('../src/director/LiveDesk')
      const base = createDefaultState()
      const studio = migrate(base)
      const draft = scene(studio, base.draft, 'opening')
      const live = { ...draft, revision: 2, visible: true, bpPlayback: base.live.bpPlayback }
      const emptyWithLive: Snapshot = {
        revision: 1,
        studio,
        draft,
        live,
        clock: base.holdingCountdown,
        epoch: 1,
        versions: [],
      }
      const compareHtml = renderToStaticMarkup(
        createElement(LiveDesk, {
          s: emptyWithLive,
          c: makeControl(emptyWithLive, 1),
          view: { tool: '现场', compare: true },
          setView() {},
          manage() {},
          mixer: makeMixer(emptyWithLive),
          warning: null,
          selected: 'opening',
          select() {},
          patch() {},
        }),
      )
      expect(compareHtml).toContain('class="screens compare"')
      expect(compareHtml.match(/class="screen"/g)).toHaveLength(2)
      expect(compareHtml).toContain('aria-pressed="true"')
      expect(compareHtml).toContain('>单屏<')

      const liveDeskSource = read('src/director/LiveDesk.tsx')
      expect(liveDeskSource).toContain('const comparing = compare && hasProgram')
      expect(liveDeskSource).not.toContain('hasProgram && !empty')

      // 主窗口最小尺寸仅作用于直播工作台主窗口（内容视口 894×442），迷你台与独立编辑窗不变
      const desktopMain = read('desktop/main.ts')
      expect(desktopMain).toContain('const mainDesk = !small && !editing')
      expect(desktopMain).toContain('useContentSize: mainDesk')
      expect(desktopMain).toContain('minWidth: small ? 305 : editing ? 690 : 894')
      expect(desktopMain).toContain('minHeight: small ? 300 : editing ? 480 : 442')
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('空赛程态仅在开播引导保留一处导赛程入口，独立混音台保留软件静音', async () => {
    vi.stubGlobal('window', globalThis)
    vi.stubGlobal('document', { hidden: false, addEventListener() {}, removeEventListener() {} })
    try {
      const { LiveDesk } = await import('../src/director/LiveDesk')
      const emptySnap = makeSnapshot(false)
      const html = renderToStaticMarkup(
        createElement(LiveDesk, {
          s: emptySnap,
          c: makeControl(emptySnap, 0),
          view: { tool: '现场', compare: false },
          setView() {},
          manage() {},
          mixer: makeMixer(emptySnap),
          warning: null,
          selected: 'opening',
          select() {},
          patch() {},
        }),
      )
      expect(html.match(/>导赛程</g)).toHaveLength(1)
      expect(html.match(/>\+ 临时场</g)).toHaveLength(1)
      expect(html).toContain('aria-label="放大预览"')

      // 独立混音台（素材 → 音视频）保持软件静音和急停；嵌入工作台时不重复渲染
      const standaloneMixer = renderToStaticMarkup(createElement(Mixer, makeMixer(emptySnap)))
      expect(standaloneMixer).toContain('软件静音')
      expect(standaloneMixer).toContain('急停')
      const embeddedMixer = renderToStaticMarkup(createElement(Mixer, { ...makeMixer(emptySnap), embedded: true }))
      expect(embeddedMixer).not.toContain('软件静音')
      expect(embeddedMixer).not.toContain('急停')

      const liveDeskSource = read('src/director/LiveDesk.tsx')
      expect(liveDeskSource).toContain("onair.visible ? '同步并隐藏' : '后台同步'")
      expect(liveDeskSource).toContain("aired ? '已输出' : '输出 · ' + sceneName")
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
