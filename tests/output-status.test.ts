import { describe, expect, it } from 'vitest'
import { outputStatus, trialCompleted } from '../src/director/output-status'

const live = { revision: 4, visible: true }
const receipt = { revision: 4, at: 1000, signal: 7, error: '', delay: 56, fps: 60 }
const monitor = { connected: 1, signal: 7, receipt }

describe('直播台输出与试播标记', () => {
  it('服务断开时保留最后版本，不能继续标记在播或已确认', () => {
    expect(outputStatus(false, live, monitor, 1001)).toEqual({
      hasProgram: true, showing: false, title: '最后状态', receipt: undefined,
    })
  })

  it('输出已连接不等于当前信号和版本已收到新回执', () => {
    expect(outputStatus(true, live, { ...monitor, connected: 0 }, 1001).receipt).toBe('未接 OBS')
    expect(outputStatus(true, live, { ...monitor, receipt: null }, 1001).receipt).toBe('待确认')
    expect(outputStatus(true, live, { ...monitor, signal: 8 }, 1001).receipt).toBe('待确认')
    expect(outputStatus(true, { ...live, revision: 5 }, monitor, 1001).receipt).toBe('待确认')
    expect(outputStatus(true, live, monitor, 6000).receipt).toBe('待确认')
    expect(outputStatus(true, live, monitor, 5999)).toEqual({
      hasProgram: true, showing: true, title: '在播', receipt: '已确认',
    })
  })

  it('回执报告错误时不显示成功', () => {
    const failure = { ...monitor, receipt: { ...receipt, error: '素材加载失败' } }
    expect(outputStatus(true, live, failure, 1001).receipt).toBe('画面异常')
  })

  it('空库忽略旧窗口的试播记录，隐藏同步也不会算成首次试播', () => {
    const empty = { revision: 0, visible: false }
    expect(outputStatus(true, empty)).toMatchObject({ hasProgram: false, showing: false, title: '未上屏' })
    expect(trialCompleted(empty, true)).toBe(false)
    expect(trialCompleted({ ...live, visible: false }, false)).toBe(false)
  })

  it('隐藏后仍可查看上一画面和已试播记录，不显示为在播', () => {
    const hidden = { ...live, visible: false }
    expect(trialCompleted(live, false)).toBe(true)
    expect(trialCompleted(hidden, true)).toBe(true)
    expect(outputStatus(true, hidden, monitor, 1010)).toEqual({
      hasProgram: true, showing: false, title: '已隐藏', receipt: '已确认',
    })
  })
})
