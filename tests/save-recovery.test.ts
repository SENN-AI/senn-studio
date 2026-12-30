import { DOMParser } from '@xmldom/xmldom'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { DesktopBridge } from '../src/shared/desktop'
import { createDefaultState } from '../src/shared/state'
import { migrate, profile, scene, type Snapshot } from '../src/director/model'
import { saveSession } from '../src/director/window-session'

// ReactDOM 只在内存中挂载设置页。给 XML DOM 补上事件委托和表单所需的 HTML 接口。
function settingsDocument() {
  const doc = new DOMParser().parseFromString('<html><body><div id="root"/></body></html>', 'text/html')
  const host = doc.getElementById('root')!
  let click!: (event: { type: string; target: Element; button: number }) => void
  Object.assign(host, {
    addEventListener(type: string, listener: typeof click, capture: boolean) {
      if (type === 'click' && !capture) click = listener
    },
  })
  const create = doc.createElement.bind(doc)
  Object.assign(doc.documentElement, { dataset: {} })
  Object.assign(doc, {
    addEventListener() {},
    removeEventListener() {},
    createElement(tag: string) {
      const element = create(tag)
      if (tag === 'select')
        Object.defineProperty(element, 'options', { get: () => element.getElementsByTagName('option') })
      if (tag === 'option')
        Object.defineProperty(element, 'value', { get: () => element.getAttribute('value') })
      return Object.assign(element, { style: { setProperty() {} }, addEventListener() {}, removeEventListener() {} })
    },
  })
  vi.stubGlobal('document', doc)
  return async (label: string) => {
    const target = Array.from(doc.getElementsByTagName('button')).find((b) => b.textContent === label)
    expect(target, label).toBeDefined()
    expect(target!.hasAttribute('disabled')).toBe(false)
    await act(() => click({ type: 'click', target: target!, button: 0 }))
  }
}

const desktop: DesktopBridge = {
  resume: true,
  initialAppearance: 'dark',
  async command(key) {
    if (key === 'resume') return saveSession({ page: '设置', preview: 'matchup', tabs: [], undo: [] })
    if (key === 'info') return { conflicts: [], freeGB: 10, keys: {} }
    if (key !== 'controls-loaded') throw Error(key)
  },
  onAppearance: () => () => {},
  onSettings: () => () => {},
  onRequest: () => () => {},
}

function service() {
  const base = createDefaultState()
  const studio = migrate(base)
  const draft = scene(studio, base.draft, 'matchup')
  let saved: Snapshot = {
    revision: 1, epoch: 1, studio, draft, versions: [], clock: base.holdingCountdown,
    live: { ...draft, revision: 0, visible: false, bpPlayback: base.live.bpPlayback },
  }
  const writes: Pick<Snapshot, 'revision' | 'studio'>[] = []
  let finish!: (success: boolean) => void
  let online = true
  let polls = 0
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    if (url.startsWith('/api/monitor?')) {
      polls++
      if (!online) throw new TypeError('monitor offline')
      const { revision, epoch, clock, live } = saved
      return Response.json({ revision, epoch, clock, live, obs: {}, errors: [], warnings: [] })
    }
    if (url !== '/api/studio') throw Error(url)
    if (init.method === 'PUT') {
      const write = JSON.parse(String(init.body))
      writes.push(write)
      // 每次 PUT 分别等待回执，重试不能沿用首次写入的结果。
      const pending = new Promise<boolean>((resolve) => { finish = resolve })
      if (!(await pending)) throw new TypeError('write interrupted')
      saved = { ...saved, revision: saved.revision + 1, studio: write.studio }
    }
    return Response.json(saved)
  })
  return {
    writes,
    finish: (success: boolean) => act(async () => { finish(success) }),
    async poll(connected: boolean) {
      online = connected
      const before = polls
      await nextTimer()
      expect(polls).toBe(before + 1)
    },
  }
}

// 只推进产品已注册的下一次防抖或轮询，不等待真实时间，也不跑完提示消失定时器。
const nextTimer = () => act(async () => { await vi.advanceTimersToNextTimerAsync() })

let root: Root | undefined
afterEach(async () => {
  await act(() => root?.unmount())
  root = undefined
  vi.doUnmock('react-dom/client')
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

async function startWrite() {
  vi.resetModules()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  // 入口自行挂载，保留真实 React 根节点供每例结束时卸载。
  vi.doMock('react-dom/client', () => ({
    createRoot(host: Element) {
      root = createRoot(host)
      return root
    },
  }))
  const click = settingsDocument()
  vi.stubGlobal('location', { search: '' })
  vi.stubGlobal('window', {
    director: desktop, document, HTMLIFrameElement: class {},
    setTimeout, clearTimeout, setInterval, clearInterval,
  })
  const api = service()
  await act(async () => { await import('../src/director/entry') })
  await click('+ 步骤')
  await click('应用步骤')
  await nextTimer()
  expect(api.writes).toHaveLength(1)
  expect(api.writes[0].revision).toBe(1)
  expect(profile(api.writes[0].studio).actions).toMatchObject([
    { id: 'today', steps: [{ action: 'today' }, { action: 'show' }] },
  ])
  expect(document.getElementsByClassName('inline-message')[0]?.textContent).toMatch(/动作编排.*草稿/)
  return { ...api, click }
}

type Status = '保存中' | '重试中' | '已保存' | '未保存'

function check(phase: string, status: Status, online: boolean) {
  const first = (name: string) => document.getElementsByClassName(name)[0]
  const notice = first('inline-message')?.textContent ?? ''
  const controls = Array.from(document.getElementsByTagName('aside'))
    .flatMap((bar) => Array.from(bar.getElementsByTagName('button')))
  const buttons = controls
    .filter((button) => !button.hasAttribute('disabled'))
    .map((button) => button.textContent)
  // The step picker retains both actions, while the form edits just the selected step.
  const step = first('bcast-step')
  const [picker, kind, action] = Array.from(step.getElementsByTagName('select'))
  const options = Array.from(picker.getElementsByTagName('option'))
  expect(options.map(item => item.textContent), phase).toEqual(['1 / 2 · 今日赛程', '2 / 2 · 显示画面'])
  expect(options[1].selected, phase).toBe(true)
  for (const [field, expected] of [[kind, 'local'], [action, 'show']] as const) {
    expect(Array.from(field.getElementsByTagName('option')).find(item => item.selected)?.value, phase).toBe(expected)
  }
  // 空闲时标签还包含由 CSS 切换的未应用表单提示，先确认步骤确实已应用。
  const editor = Array.from(document.getElementsByClassName('bcast-section')).find(
    (section) => section.getAttribute('data-entry') === 'action',
  )
  expect(editor?.getAttribute('data-unsaved'), phase).toBe('false')
  const label = (first('saved') ?? first('save-label')).textContent
  if (status === '重试中') {
    expect(label, phase).not.toBe('已保存')
    expect(controls.map((button) => button.textContent), phase).toEqual(['保存中…', '载入最新'])
  } else {
    expect(label, phase).toBe(status)
  }
  expect(buttons, phase).toEqual(!online ? ['重连'] : status === '未保存' ? ['重试保存', '载入最新'] : [])

  const invalid = ['重连', '重试保存', '保留本窗修改', '载入最新']
    .filter((action) => !buttons.includes(action))
    // 重试期间允许清空提示或描述进度（如“正在重试保存”），只核对引用的操作。
    .map((action) => status === '重试中' ? `「${action}」` : action)
  if (online) invalid.push('已断开', '断线')
  if (status === '已保存') invalid.push('未保存', '失败', '暂停', '冲突')
  else invalid.push('已保存', '已自动保存', '保存成功')
  if (status !== '保存中' && status !== '重试中') invalid.push('正在自动保存')
  // 提示可以更新或清除。同一用例继续核对下一次轮询，保留所有矛盾发生的阶段。
  const context = `${phase} · ${status} · 可用按钮[${buttons.join('、')}] · ${notice}`
  expect.soft(invalid.filter((text) => notice.includes(text)), context).toEqual([])
}

describe('监看自动恢复与动作草稿写入交错', () => {
  const results = [
    { result: '成功', success: true, status: '已保存' },
    { result: '失败', success: false, status: '未保存' },
  ] as const

  it.each(results)('监看断开 → PUT $result → 监看自动恢复', async ({ success, status }) => {
    const api = await startWrite()
    check('等待写入', '保存中', true)
    await api.poll(false)
    check('监看断开', '保存中', false)
    await api.finish(success)
    check('收到写入结果', status, false)
    await api.poll(true)
    check('自动恢复', status, true)
    await api.poll(true)
    check('下一轮正常监看', status, true)
    expect(api.writes).toHaveLength(1)
  })

  it.each(results)('监看断开 → 监看自动恢复 → PUT $result', async ({ success, status }) => {
    const api = await startWrite()
    await api.poll(false)
    check('监看断开', '保存中', false)
    await api.poll(true)
    check('已恢复，仍等待写入', '保存中', true)
    await api.finish(success)
    check('收到写入结果', status, true)
    await api.poll(true)
    check('下一轮正常监看', status, true)
    expect(api.writes).toHaveLength(1)
  })

  it('PUT 失败 → 监看断开时只能重连 → 自动恢复后仍等待手动重试', async () => {
    const api = await startWrite()
    await api.finish(false)
    check('写入失败', '未保存', true)
    await api.poll(false)
    check('监看断开', '未保存', false)
    await api.poll(true)
    check('自动恢复', '未保存', true)
    await api.poll(true)
    check('下一轮正常监看', '未保存', true)
    expect(api.writes).toHaveLength(1)
  })

  it.each(results)('首次 PUT 失败 → 手动重试等待期间正常轮询 → 重试 $result', async ({ success, status }) => {
    const api = await startWrite()
    await api.finish(false)
    check('首次写入失败', '未保存', true)
    expect(api.writes).toHaveLength(1)

    await api.click('重试保存')
    expect(api.writes).toHaveLength(2)
    expect(api.writes[1]).toEqual(api.writes[0])
    check('等待重试回执', '重试中', true)
    await api.poll(true)
    check('等待中再轮询', '重试中', true)
    expect(api.writes).toHaveLength(2)

    const checkResult = (phase: string) => {
      check(phase, status, true)
      // 成功后提示栏应消失，不能只留下两个禁用按钮。
      expect(document.getElementsByClassName('conflict'), phase).toHaveLength(success ? 0 : 1)
      expect(api.writes, phase).toHaveLength(2)
    }
    await api.finish(success)
    checkResult('收到重试回执')
    await api.poll(true)
    checkResult('重试后正常轮询')
  })
})
