import { expect, it } from 'vitest'
import { withPublishWindow } from '../scripts/desktop-harness.mjs'
import { snapshotStep } from '../scripts/verify-desktop.mjs'

// Exercise the real acceptance scope across the native window boundary without
// ever showing an OS window or taking over the developer's foreground session.
function desk(visible = false, focused = false, minimized = false) {
  const events: string[] = []
  const original = { x: 8, y: 8, width: 1690, height: 890 }
  let bounds = original
  let throttling = visible
  const win = {
    isVisible: () => visible, isFocused: () => focused, isMinimized: () => minimized,
    restore() { events.push('restore'); minimized = false },
    minimize() { events.push('minimize'); minimized = true },
    getBounds: () => bounds, getSize: () => [bounds.width, bounds.height],
    setBounds: (next: typeof bounds) => { bounds = next },
    setSize: (width: number, height: number) => { bounds = { ...bounds, width, height } },
    center() {},
    show() { events.push('show'); visible = true },
    focus() { events.push('focus'); focused = true },
    hide() { events.push('hide'); visible = focused = false },
    webContents: {
      getBackgroundThrottling: () => throttling,
      setBackgroundThrottling: (value: boolean) => { throttling = value },
    },
  }
  const handle = {
    evaluate: (fn: (window: typeof win, arg: unknown) => unknown, arg: unknown) => fn(win, arg),
    dispose: () => events.push('dispose'),
  }
  const app = {
    browserWindow: () => handle,
    evaluate: () => ({ width: 1280, height: 720 }),
  }
  const w = {
    evaluate: win.getSize,
    waitForFunction: (_check: unknown, size: number[]) => expect(win.getSize()).toEqual(size),
  }
  return { app, w, win, original, events }
}

it('上屏后仍显示主台，在原尺寸下完成所有截图，随后恢复隐藏和节流', async () => {
  const a = desk()
  await withPublishWindow(a, async () => {
    expect(a.win.getSize()).toEqual([1280, 720])
    expect(a.win.isFocused()).toBe(true)
    a.events.push('interaction')
  }, async () => {
    for (const name of ['dark-timer', 'light-timer', 'season', 'settings']) {
      expect(a.win.isVisible()).toBe(true)
      expect(a.win.webContents.getBackgroundThrottling()).toBe(true)
      expect(a.win.getBounds()).toEqual(a.original)
      await Promise.resolve()
      a.events.push(name)
    }
  })
  expect(a.events).toEqual(['show', 'focus', 'interaction', 'dark-timer', 'light-timer', 'season', 'settings', 'hide', 'dispose'])
  expect(a.win.getBounds()).toEqual(a.original)
  expect(a.win.webContents.getBackgroundThrottling()).toBe(false)
  expect(a.win.isVisible()).toBe(false)
})

it.each([true, false])('原本可见的窗口在截图报错后保留焦点状态 %s', async focused => {
  const a = desk(true, focused)
  const error = new Error('renderer crashed')
  await expect(withPublishWindow(a, async () => {}, async () => { throw error })).rejects.toBe(error)
  expect(a.events).toEqual(['dispose'])
  expect(a.win.isFocused()).toBe(focused)
  expect(a.win.isVisible()).toBe(true)
  expect(a.win.webContents.getBackgroundThrottling()).toBe(true)
})

it('未要求后续截图的对照仍在测量结束时立即还原最小化状态', async () => {
  const a = desk(true, false, true)
  await withPublishWindow(a, async () => expect(a.win.isMinimized()).toBe(false))
  expect(a.events).toEqual(['restore', 'minimize', 'dispose'])
  expect(a.win.isMinimized()).toBe(true)
})

it('原生截图无返回时标明具体名称和步骤，验收失败并恢复窗口', async () => {
  const a = desk()
  await expect(withPublishWindow(a, async () => {}, () =>
    snapshotStep('dark-timer', 'capturePage', () => new Promise(() => {}), 15),
  )).rejects.toThrow(/dark-timer.*capturePage.*超时/)
  expect(a.events).toEqual(['show', 'focus', 'hide', 'dispose'])
  expect(a.win.webContents.getBackgroundThrottling()).toBe(false)
  expect(a.win.getBounds()).toEqual(a.original)
})

it('主台在初次读取状态时已销毁会保留错误并释放句柄', async () => {
  const a = desk()
  const error = new Error('window destroyed')
  a.win.getBounds = () => { throw error }
  await expect(withPublishWindow(a, async () => {})).rejects.toBe(error)
  expect(a.events).toEqual(['dispose'])
})

it('上屏失败时不执行后续截图并恢复原有窗口状态', async () => {
  const a = desk()
  await expect(withPublishWindow(a, async () => { throw Error('未收到回执') },
    async () => { a.events.push('capture') })).rejects.toThrow('未收到回执')
  expect(a.events).toEqual(['show', 'focus', 'hide', 'dispose'])
  expect(a.win.isVisible()).toBe(false)
  expect(a.win.webContents.getBackgroundThrottling()).toBe(false)
  expect(a.win.getBounds()).toEqual(a.original)
})
