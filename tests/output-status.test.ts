import { describe, expect, it } from 'vitest'
import { monitorInterval, monitorVideo, videoCorrection, outputStatus, trialCompleted } from '../src/director/output-status'
import { migrate, scene } from '../src/director/model'
import { createDefaultBpPlayback } from '../src/shared/state'
import { createReadyState } from './fixtures'

const live = { revision: 4, visible: true }
const receipt = { revision: 4, at: 1000, signal: 7, error: '', delay: 56, fps: 60 }
const monitor = { connected: 1, signal: 7, receipt }

describe('直播台输出与试播标记', () => {
  it('服务断开时保留最后版本，不能继续标记在播或已确认', () => {
    expect(outputStatus(false, live, monitor, 1001)).toEqual({
      hasProgram: true, showing: false, title: '输出异常', receipt: undefined,
    })
  })

  it('输出已连接不等于当前信号和版本已收到新回执', () => {
    expect(outputStatus(true, live, { ...monitor, connected: 0 }, 1001).receipt).toBe('未连输出页')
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
    expect(outputStatus(true, live, failure, 1001)).toMatchObject({ title: '输出异常', showing: false })
    expect(outputStatus(true, live, { ...failure, signal: 8 }, 1001).title).toBe('待确认')
  })

  it('仅有效回执可标在播，缺失、错配、时钟倒退和断连均等待确认', () => {
    for (const feedback of [undefined, { ...monitor, connected: 0 }, { ...monitor, signal: 6 },
      { ...monitor, receipt: null }, { ...monitor, receipt: { ...receipt, revision: 3 } }]) {
      expect(outputStatus(true, live, feedback, 1001)).toMatchObject({ title: '待确认', showing: false })
    }
    for (const now of [999, 6000]) expect(outputStatus(true, live, monitor, now).title).toBe('待确认')
    expect(outputStatus(true, { ...live, visible: false }, undefined, 1001).title).toBe('已隐藏')
  })

  it('空库忽略旧窗口的试播记录，隐藏同步也不会算成首次试播', () => {
    const empty = { revision: 0, visible: false }
    expect(outputStatus(true, empty)).toMatchObject({ hasProgram: false, showing: false, title: '未输出' })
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


describe('直播台监看时序', () => {
  it('在每一个 650ms 落牌窗口内采集真实标记，结束和隐藏后回到常规频率', () => {
    const bp = { template: 'bp' as const, visible: true, bpPlayback: { ...createDefaultBpPlayback(), playing: true } }
    const period = monitorInterval(bp)
    for (let reveal = 0; reveal < 1200; reveal++) {
      const sample = Math.ceil(reveal / period) * period
      expect(sample).toBeLessThan(reveal + 650)
    }
    expect(monitorInterval({ ...bp, visible: false })).toBe(1200)
    expect(monitorInterval({ ...bp, bpPlayback: createDefaultBpPlayback() })).toBe(1200)
    expect(monitorInterval()).toBe(1200)
  })

  it('只监看正在输出的本机视频，不用草稿文件或音量决定画面', () => {
    const state = createReadyState()
    const holding = { ...state.live, ...scene(migrate(state, true), state.draft, 'break'), revision: 2, visible: true }
    const video = { id: 'playing', name: 'clip', gain: 0, duration: 60, position: 12, state: 'playing' as const }
    const media = { channels: { video }, inBreak: true, muted: true, cold: false, ducked: false, warning: '', warningId: 0 }
    const input = { live: holding, connected: 1, videoUrl: '/assets/videos/red.webm', media }
    const playing = { url: input.videoUrl, id: 'playing', position: 12, loading: false }
    expect(monitorVideo(true, input)).toEqual(playing)
    const report = (state: 'loading' | 'fading') => monitorVideo(true, {
      ...input, media: { ...media, channels: { video: { ...video, state } } },
    })
    expect(report('loading')).toEqual({ ...playing, loading: true })
    expect(report('fading')).toEqual(playing)
    expect(monitorInterval(holding, input.videoUrl)).toBeLessThan(500)
    expect(monitorVideo(false, input)).toBeUndefined()
    expect(monitorVideo(true, { ...input, media: null })).toBeUndefined()
    expect(monitorVideo(true, { ...input, connected: 0 })).toBeUndefined()
    expect(monitorVideo(true, { ...input, live: { ...holding, revision: 0 } })).toBeUndefined()
    expect(monitorVideo(true, { ...input, media: { ...media, inBreak: false } })).toBeUndefined()
    expect(monitorVideo(true, { ...input, live: { ...holding, visible: false } })).toBeUndefined()
    expect(monitorVideo(true, { ...input, live: { ...holding, template: 'bp' } })).toBeUndefined()
    expect(monitorVideo(true, { ...input, media: { ...media, channels: {} } })).toBeUndefined()
    expect(monitorVideo(true, { ...input, media: { ...media, channels: { video: { ...video, state: 'paused' } } } })).toBeUndefined()
    expect(monitorVideo(true, { ...input, videoUrl: 'https://example.invalid/file.webm' })).toBeUndefined()
  })

  it('中场缓冲按回报位置定帧，恢复时即使位置没变也要继续播放', () => {
    const running = { currentTime: 4.1, paused: false, ended: false, duration: 6 }
    expect(videoCorrection(running, 4, true)).toEqual({ seek: 4, action: 'pause' })
    const held = { ...running, currentTime: 4, paused: true }
    expect(videoCorrection(held, 4, true)).toEqual({})
    expect(videoCorrection(held, 4, false)).toEqual({ action: 'play' })
    expect(videoCorrection(running, 4, false)).toEqual({})
    expect(videoCorrection(running, 3, false)).toEqual({ seek: 3 })
  })

  it('同素材自然结束后等待下一轮位置再重播，不在结尾自行循环', () => {
    const end = { currentTime: 6, paused: true, ended: true, duration: 6 }
    expect(videoCorrection(end, 6, false)).toEqual({})
    expect(videoCorrection(end, 5.97, false, 5.7)).toEqual({})
    expect(videoCorrection(end, 0, false, 5.97)).toEqual({ seek: 0, action: 'play' })
    expect(videoCorrection(end, 0, true)).toEqual({ seek: 0 })
    expect(videoCorrection({ ...end, ended: false, currentTime: 0 }, 0.12, false)).toEqual({ seek: 0.12, action: 'play' })
  })
})
