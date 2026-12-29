import { readFileSync } from 'node:fs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { actionLabels } from '../server/broadcast/catalog.mjs'
import { MediaSession } from '../src/media/session'
import { createMediaConfig } from '../src/media/model'
import { OnboardingBar } from '../src/director/OnboardingBar'
import { ALL_CANCELLED_TODAY_ERROR, matchProfile, migrate, scene, todayScheduleErrors, validateScene, type Snapshot } from '../src/director/model'
import { emptyMatch } from '../src/season/model'
import { outputStatus } from '../src/director/output-status'
import type { Control } from '../src/director/control'
import { EventSettings } from '../src/season/event-settings'
import { MatchEditor } from '../src/season/match-editor'
import { SeasonPanel } from '../src/season/season-panel'
import { activeEvent } from '../src/season/model'
import { Actions } from '../src/broadcast/actions'
import { createBroadcastConfig } from '../src/broadcast/model'
import { describeRemoteScreen } from '../src/remote/model'
import { draftSaveFeedback, isDraftSaveNotice, resolveDraftSaveNotice } from '../src/shared/save-feedback'
import { createDefaultState } from '../src/shared/state'
import { createReadyState } from './fixtures'

const read = (rel: string) => readFileSync(new URL('../' + rel, import.meta.url), 'utf8')

function stubControl(overrides: Partial<Control> = {}): Control {
  return {
    online: true,
    monitor: {
      epoch: 1,
      revision: 1,
      signal: 1,
      connected: 0,
      outputUrl: 'http://127.0.0.1:4190/render/live',
      liveMediaMatches: true,
      media: null,
      receipt: null,
      obs: { connected: false, busy: '', obsError: '', canRetry: false, canLocal: false },
      errors: [],
      warnings: [],
      storageError: '',
      clock: createDefaultState().holdingCountdown,
      live: {
        ...createDefaultState().live,
        brand: {
          custom: false,
          accent: '#ff5a00',
          logo: '',
          background: '',
          opening: '赛事即将开始',
          ending: '感谢观看',
          announcement: '',
          zero: '比赛即将开始',
        },
        eventId: 'event-1',
      },
    },
    notify() {},
    act() {},
    change() {},
    ask: async () => false,
    confirmEdit: async () => false,
    ...overrides,
  } as unknown as Control
}

function makeSnapshot(ready = false): Snapshot {
  const base = ready ? createReadyState() : createDefaultState()
  const studio = migrate(base)
  const draft = scene(studio, base.draft, 'matchup')
  const live = { ...draft, revision: ready ? 2 : 0, visible: ready, bpPlayback: base.live.bpPlayback }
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

describe('全软件简体中文用户文案契约', () => {
  it('动作目录保留既有内置动作名，服务端与遥控端统一使用胜局曲', () => {
    expect(actionLabels.victory).toBe('胜利')
    expect(actionLabels.pause).toBe('暂停')
    expect(actionLabels.game).toBe('游戏')
    expect(actionLabels.stop).toBe('停止播放')
    expect(actionLabels.mute).toBe('静音')
    expect(actionLabels.unmute).toBe('取消静音')
    for (const file of ['server/director/index.mjs', 'server/remote/desk.mjs']) {
      expect(read(file)).not.toContain('胜利曲')
    }
  })

  it('在用媒体与中场校验不再残留旧版「挂机音乐」「挂机图」用词', () => {
    const state = createReadyState()
    const media = createMediaConfig(state.draft, state.audioCues)
    media.holdingSource = 'silent'
    const session = new MediaSession(media)
    session.dispatch({ id: 'cmd-1', action: 'play:holding' })
    expect(session.status().warning).toBe('请先将中场声源切换为「中场音乐」')
    expect(session.status().warning).not.toContain('挂机')

    const studio = migrate(state)
    const invalidHolding = scene(studio, state.draft, 'break')
    invalidHolding.holding.stageLabel = '超'.repeat(25)
    const checked = validateScene(invalidHolding, () => true)
    expect(checked.valid).toBe(false)
    expect(checked.errors.some((line) => line.includes('中场画面'))).toBe(true)
    expect(checked.errors.some((line) => line.includes('挂机图'))).toBe(false)
  })

  it('输出状态与开播引导准确表述输出页接入，不暗示 OBS 已录制', () => {
    const live = { revision: 2, visible: true }
    const receipt = { revision: 2, at: 1000, signal: 3, error: '', delay: 40, fps: 60 }
    expect(outputStatus(true, live, { connected: 0, signal: 3, receipt }, 1001).receipt).toBe('未连输出页')

    const s = makeSnapshot(false)
    const disconnectedHtml = renderToStaticMarkup(
      createElement(OnboardingBar, { s, c: stubControl(), onAddMatch() {}, onImportSchedule() {} }),
    )
    expect(disconnectedHtml).toContain('接入 OBS 来源')
    expect(disconnectedHtml).toContain('通过 OBS 控制音频')
    expect(disconnectedHtml).not.toContain('1080p 勾控音')

    const connectedHtml = renderToStaticMarkup(
      createElement(OnboardingBar, {
        s,
        c: stubControl({ monitor: { ...stubControl().monitor!, connected: 1 } }),
        onAddMatch() {},
        onImportSchedule() {},
      }),
    )
    expect(connectedHtml).toContain('输出页已接入')
    expect(connectedHtml).not.toContain('OBS 源已连')
  })

  it('赛事包装、赛程编辑与赛事设置使用准确按钮与从 1 开始的无障碍名称', () => {
    const panelsSource = read('src/director/Panels.tsx')
    expect(panelsSource).toContain("aria-label={'中场第 ' + (i + 1) + ' 场'}")
    expect(panelsSource).not.toContain("'中场场次' + i")

    const s = makeSnapshot(true)
    const event = activeEvent(s.studio.book)
    const settingsHtml = renderToStaticMarkup(
      createElement(EventSettings, {
        action: 'settings',
        event,
        library: s.studio.library,
        accept() {},
        cancel() {},
      }),
    )
    expect(settingsHtml).toContain('应用赛事设置')
    expect(settingsHtml).not.toContain('保存赛事设置')

    const editorHtml = renderToStaticMarkup(
      createElement(MatchEditor, {
        event,
        match: event.matches[0],
        library: s.studio.library,
        save() {},
        openBp() {},
        bpEntry: null,
      }),
    )
    expect(editorHtml).toContain('清除已导入的 BP 后才可更换左右队伍')
  })

  it('手机遥控端与桌面端消除旧页面名与生造缩略词，并统一授权与停音范围文案', () => {
    expect(read('desktop/main.ts')).toContain('回到「赛程」继续核对')
    expect(read('desktop/main.ts')).not.toContain('赛事管理')
    const phoneSource = read('src/remote/Phone.tsx')
    expect(phoneSource).toContain('隐藏画面 · 停音乐')
    expect(phoneSource).toContain('隐藏画面 · 全部停音')
    expect(phoneSource).toContain('电脑已授权')
    expect(phoneSource).toContain('未授权')
    expect(phoneSource).not.toContain('藏包装')
    expect(phoneSource).not.toContain('>隐藏画面 · 停音<')
    expect(phoneSource).not.toContain('停播音')
    expect(phoneSource).not.toContain('全停音')
    expect(phoneSource).not.toContain('电脑已放行')
    expect(phoneSource).not.toContain('未放行')
    expect(read('src/remote/link.ts')).toContain('核对已失效 · 请重新核对')
    expect(read('src/remote/link.ts')).not.toContain('请重确')
    expect(read('src/remote/link.ts')).not.toContain('已重核')
  })

  it('急停、进游戏、异步草稿应用与取消场次预告页提示不作超出实际行为的承诺', () => {
    const controlSource = read('src/director/control.ts')
    expect(controlSource).toContain(
      "if (action === 'emergency') notify('已急停（本软件画面已隐藏、声音已停），请立刻看 OBS 确认画面和声音')",
    )
    expect(controlSource).not.toContain('画面已隐藏、声音已停止')
    expect(controlSource).toContain('同步并隐藏当前画面？')
    expect(controlSource).toContain('后台同步（保持隐藏）？')
    expect(controlSource).toContain('输出前确认')
    expect(controlSource).toContain('同步并隐藏')
    expect(controlSource).toContain('继续后台同步')
    expect(controlSource).toContain('仍然输出')
    expect(controlSource).not.toContain('预载预览')
    expect(controlSource).not.toContain('仍预载不上屏')

    const liveDeskSource = read('src/director/LiveDesk.tsx')
    expect(liveDeskSource).toContain(
      '隐藏本软件画面，停掉提示音、中场和 BP 音乐（不切 OBS，不动游戏声和麦）',
    )
    expect(liveDeskSource).toContain("onair.visible ? '同步并隐藏' : '后台同步'")
    expect(liveDeskSource).toContain("aired ? '已输出' : '输出 · ' + sceneName")
    expect(liveDeskSource).not.toContain('更新不上屏')
    expect(liveDeskSource).not.toContain('预载不上屏')
    expect(liveDeskSource).not.toContain('预载预览')
    expect(liveDeskSource).not.toContain('停软件全音')
    expect(liveDeskSource).not.toContain('切回游戏画面')
    expect(liveDeskSource).toContain('软件静音')
    expect(liveDeskSource).toContain('取消软件静音')
    expect(liveDeskSource).toContain('本软件已静音')
    expect(liveDeskSource).not.toContain('全静音')
    expect(liveDeskSource).toContain("air.revision === 0 ? '未输出'")

    const actionsSource = read('src/broadcast/actions.tsx')
    expect(actionsSource).toContain('应用步骤')
    expect(actionsSource).toContain("draftSaveFeedback('已应用动作编排到草稿', saveState)")
    expect(actionsSource).not.toContain('动作编排已保存')
    expect(actionsSource).not.toContain('>保存动作<')

    const actionsHtml = renderToStaticMarkup(
      createElement(Actions, {
        eventId: 'event-1',
        config: createBroadcastConfig(),
        status: null,
        onChange() {},
        execute() {},
        notify() {},
      }),
    )
    expect(actionsHtml).toContain('动作编排')

    const seasonSource = read('src/season/season-panel.tsx')
    expect(seasonSource).toContain("draftSaveFeedback(view === 'settings' ? '赛事设置已应用到草稿' : '已新建并切换准备赛事', saveState)")
    expect(seasonSource).not.toContain("'赛事设置已保存'")
    expect(seasonSource).toContain('自动跳过延期/取消场次')
    expect(seasonSource).toContain('该日场次均已延期或取消')
    expect(seasonSource).toContain('当前赛事全部场次均已延期或取消')
    expect(seasonSource).not.toContain('将改用其他有正常场次的日期')

    const s = makeSnapshot(true)
    const event = activeEvent(s.studio.book)
    event.matches[0].disposition = 'cancelled'
    const seasonHtml = renderToStaticMarkup(
      createElement(SeasonPanel, {
        book: s.studio.book,
        library: s.studio.library,
        onChange: async () => true,
        notify() {},
      }),
    )
    expect(seasonHtml).toContain('取消')

    const dialogsSource = read('src/director/Dialogs.tsx')
    expect(dialogsSource).toContain('应用主题色')
    expect(dialogsSource).not.toContain('保存主题色')
  })

  it('手机遥控端在未回执前两秒区分请求中、失败与已确认，不提前声称画面已收起或已隐藏', () => {
    const fixture = { a: 'Alpha', b: 'Beta', date: '2026-06-01', time: '19:00', bo: 'BO3' }

    const pendingEmergency = describeRemoteScreen({
      online: true,
      unknown: false,
      confirmed: false,
      scene: 'emergency',
      busy: 'emergency',
      fixture,
    })
    expect(pendingEmergency.status).toBe('pending')
    expect(pendingEmergency.badge).toBe('等待确认')
    expect(pendingEmergency.caption).toBe('正在请求急停')
    expect(pendingEmergency.sub).toContain('尚未收到输出回执')
    expect(pendingEmergency.caption).not.toContain('已收起')

    const desktopEmergencyUnconfirmed = describeRemoteScreen({
      online: true,
      unknown: false,
      confirmed: false,
      scene: 'emergency',
      fixture,
    })
    expect(desktopEmergencyUnconfirmed.status).toBe('pending')
    expect(desktopEmergencyUnconfirmed.caption).toBe('急停等待确认')
    expect(desktopEmergencyUnconfirmed.caption).not.toContain('已收起')

    const pendingGame = describeRemoteScreen({
      online: true,
      unknown: false,
      confirmed: false,
      scene: 'game',
      busy: 'game',
      fixture,
    })
    expect(pendingGame.status).toBe('pending')
    expect(pendingGame.caption).toBe('正在请求进游戏')
    expect(pendingGame.sub).not.toContain('已隐藏')

    const timeoutFailed = describeRemoteScreen({
      online: true,
      unknown: true,
      confirmed: false,
      scene: 'emergency',
      timeLabel: '19:00:05',
    })
    expect(timeoutFailed.status).toBe('failed')
    expect(timeoutFailed.badge).toBe('未确认')
    expect(timeoutFailed.caption).toBe('输出状态未知')
    expect(timeoutFailed.sub).toBe('上次确认 19:00:05 · 请核对 OBS')

    const offlineFailed = describeRemoteScreen({
      online: false,
      unknown: false,
      confirmed: true,
      scene: 'emergency',
      timeLabel: '19:00:05',
    })
    expect(offlineFailed.status).toBe('failed')
    expect(offlineFailed.badge).toBe('已断线')
    expect(offlineFailed.caption).toBe('手机已断线')
    expect(offlineFailed.sub).toBe('上次确认 19:00:05 · 请用电脑操作')

    const confirmedEmergency = describeRemoteScreen({
      online: true,
      unknown: false,
      confirmed: true,
      scene: 'emergency',
      fixture,
    })
    expect(confirmedEmergency.status).toBe('confirmed')
    expect(confirmedEmergency.badge).toBe('已确认')
    expect(confirmedEmergency.caption).toBe('画面已收起')
    expect(confirmedEmergency.sub).toBe('输出页已确认 · 手动选择画面恢复')

    const confirmedGame = describeRemoteScreen({
      online: true,
      unknown: false,
      confirmed: true,
      scene: 'game',
      fixture,
    })
    expect(confirmedGame.status).toBe('confirmed')
    expect(confirmedGame.caption).toBe('比赛中')
    expect(confirmedGame.sub).toBe('输出页已确认隐藏本软件画面')

    const phoneSource = read('src/remote/Phone.tsx')
    expect(phoneSource).toContain('describeRemoteScreen(')
    expect(phoneSource).not.toContain('播出画面已隐藏')
  })

  it('保存反馈与当前在线/阻塞/保存状态保持同一来源，自动恢复、迟到成功、再断线均无过时指引且保留其他通知', () => {
    const normal = draftSaveFeedback('已应用动作编排到草稿', { online: true, blocked: false, conflict: false })
    expect(normal).toBe('已应用动作编排到草稿，正在自动保存')

    const blockedWrite = draftSaveFeedback('已应用动作编排到草稿', {
      online: true,
      blocked: true,
      conflict: false,
    })
    expect(blockedWrite).toBe('已应用动作编排到草稿，但因上次保存失败已暂停自动保存；请点提示栏「重试保存」或「载入最新」')
    expect(blockedWrite).not.toContain('正在自动保存')
    expect(blockedWrite).not.toContain('底部')

    const blockedConflict = draftSaveFeedback('赛事设置已应用到草稿', {
      online: true,
      blocked: true,
      conflict: true,
    })
    expect(blockedConflict).toBe('赛事设置已应用到草稿，但因草稿冲突已暂停自动保存；请点提示栏「保留本窗修改」或「载入最新」')
    expect(blockedConflict).not.toContain('正在自动保存')
    expect(blockedConflict).not.toContain('底部')

    const offlineAction = draftSaveFeedback('已应用动作编排到草稿', {
      online: false,
      blocked: true,
      conflict: false,
    })
    const offlineEvent = draftSaveFeedback('赛事设置已应用到草稿', {
      online: false,
      blocked: true,
      conflict: false,
    })
    expect(offlineEvent).toBe('赛事设置已应用到草稿，但本机服务已断开暂未保存；请先点提示栏「重连」恢复后再试')
    expect(offlineEvent).not.toContain('正在自动保存')
    expect(offlineEvent).not.toContain('底部')

    // 顺序 A：写入中监看断开 -> 写入迟到成功 -> 监看自动恢复与后续轮询
    const droppedDuringWrite = resolveDraftSaveNotice(normal, { online: false, blocked: false, saving: true })
    expect(droppedDuringWrite).toBe(offlineAction)
    const lateSavedWhileOffline = resolveDraftSaveNotice(droppedDuringWrite, {
      online: false,
      blocked: false,
      saving: false,
    })
    expect(lateSavedWhileOffline).toBe('已应用动作编排到草稿，已保存')
    expect(lateSavedWhileOffline).not.toContain('暂未保存')
    expect(lateSavedWhileOffline).not.toContain('重连')
    expect(
      resolveDraftSaveNotice(lateSavedWhileOffline, { online: true, blocked: false, saving: false }),
    ).toBe('已应用动作编排到草稿，已保存')

    // 顺序 B：先断线后写失败，监看自动恢复后指引切回「重试保存」「载入最新」
    const recoveredBlocked = resolveDraftSaveNotice(offlineEvent, {
      online: true,
      blocked: true,
      conflict: false,
      saving: true,
    })
    expect(recoveredBlocked).toBe('赛事设置已应用到草稿，但因上次保存失败已暂停自动保存；请点提示栏「重试保存」或「载入最新」')
    expect(recoveredBlocked).not.toContain('重连')

    // 反序 C：先写失败（在线）后监看断线，指引切换为「重连」，不再指向已消失的「重试保存」
    const disconnectedAfterFail = resolveDraftSaveNotice(blockedWrite, {
      online: false,
      blocked: true,
      conflict: false,
      saving: true,
    })
    expect(disconnectedAfterFail).toBe(offlineAction)
    expect(disconnectedAfterFail).not.toContain('重试保存')

    // 冲突阻塞在断线与恢复之间同样按真实按钮切换
    expect(
      resolveDraftSaveNotice(blockedConflict, { online: false, blocked: true, conflict: true, saving: true }),
    ).toBe(offlineEvent)
    expect(
      resolveDraftSaveNotice(offlineEvent, { online: true, blocked: true, conflict: true, saving: true }),
    ).toBe(blockedConflict)

    // 区分待确认、读取最新草稿与真正写入阶段：等待期间不提示已禁用按钮，非写入阶段不声称保存或合并
    for (const isConflict of [false, true]) {
      const blockedNotice = isConflict ? blockedConflict : blockedWrite
      const appliedPrefix = isConflict ? '赛事设置已应用到草稿' : '已应用动作编排到草稿'
      const offlineNotice = isConflict ? offlineEvent : offlineAction

      const confirming = resolveDraftSaveNotice(blockedNotice, {
        online: true,
        blocked: true,
        conflict: isConflict,
        saving: true,
        resolving: 'confirm',
      })
      expect(confirming).toBe(`${appliedPrefix}，等待弹窗确认`)
      expect(confirming).not.toMatch(/重试保存|载入最新|保留本窗修改|重连|保存|合并|写入|暂停|失败|冲突/)
      expect(isDraftSaveNotice(confirming)).toBe(true)

      // 取消确认后回到当前可用按钮指引
      expect(
        resolveDraftSaveNotice(confirming, {
          online: true,
          blocked: true,
          conflict: isConflict,
          saving: true,
          resolving: undefined,
        }),
      ).toBe(blockedNotice)

      // 已确认载入、GET 挂起期间仅提示读取，不声称保存/合并且不引用已禁用按钮
      const loadingLatest = resolveDraftSaveNotice(confirming, {
        online: true,
        blocked: true,
        conflict: isConflict,
        saving: true,
        resolving: 'loading',
      })
      expect(loadingLatest).toBe(`${appliedPrefix}，正在读取最新草稿…`)
      expect(loadingLatest).not.toMatch(/重试保存|载入最新|保留本窗修改|重连|保存|合并|写入|暂停|失败|冲突/)
      expect(isDraftSaveNotice(loadingLatest)).toBe(true)

      // 确认或读取期间若断线，切回当前唯一可用按钮「重连」，恢复后回到原阶段
      expect(
        resolveDraftSaveNotice(confirming, {
          online: false,
          blocked: true,
          conflict: isConflict,
          saving: true,
          resolving: 'confirm',
        }),
      ).toBe(offlineNotice)
      expect(
        resolveDraftSaveNotice(loadingLatest, {
          online: false,
          blocked: true,
          conflict: isConflict,
          saving: true,
          resolving: 'loading',
        }),
      ).toBe(offlineNotice)
      expect(
        resolveDraftSaveNotice(offlineNotice, {
          online: true,
          blocked: true,
          conflict: isConflict,
          saving: true,
          resolving: 'loading',
        }),
      ).toBe(loadingLatest)
    }

    // 真正写入阶段（重试保存或确认后的合并保存）提示实际写入进度；断线、成功或再失败时仅指引可用按钮
    const retryingSave = resolveDraftSaveNotice(blockedWrite, {
      online: true,
      blocked: true,
      conflict: false,
      saving: true,
      resolving: 'writing',
    })
    expect(retryingSave).toBe('已应用动作编排到草稿，正在保存…')
    expect(retryingSave).not.toMatch(/重试保存|载入最新|保留本窗修改|重连|正在自动保存|已保存|暂停|失败/)
    expect(
      resolveDraftSaveNotice(retryingSave, {
        online: false,
        blocked: true,
        conflict: false,
        saving: true,
        resolving: 'writing',
      }),
    ).toBe(offlineAction)
    expect(
      resolveDraftSaveNotice(offlineAction, {
        online: true,
        blocked: true,
        conflict: false,
        saving: true,
        resolving: 'writing',
      }),
    ).toBe(retryingSave)
    expect(
      resolveDraftSaveNotice(retryingSave, {
        online: true,
        blocked: false,
        conflict: false,
        saving: false,
        resolving: undefined,
      }),
    ).toBe('已应用动作编排到草稿，已保存')
    expect(
      resolveDraftSaveNotice(retryingSave, {
        online: true,
        blocked: true,
        conflict: false,
        saving: true,
        resolving: undefined,
      }),
    ).toBe(blockedWrite)
    expect(
      resolveDraftSaveNotice(retryingSave, {
        online: false,
        blocked: true,
        conflict: false,
        saving: true,
        resolving: undefined,
      }),
    ).toBe(offlineAction)

    const mergingConflict = resolveDraftSaveNotice(blockedConflict, {
      online: true,
      blocked: true,
      conflict: true,
      saving: true,
      resolving: 'writing',
    })
    expect(mergingConflict).toBe('赛事设置已应用到草稿，正在合并保存…')
    expect(mergingConflict).not.toMatch(/重试保存|载入最新|保留本窗修改|重连|正在自动保存|已保存|暂停|冲突/)
    expect(
      resolveDraftSaveNotice(mergingConflict, {
        online: true,
        blocked: true,
        conflict: true,
        saving: true,
        resolving: undefined,
      }),
    ).toBe(blockedConflict)

    expect(isDraftSaveNotice(normal)).toBe(true)
    expect(isDraftSaveNotice(retryingSave)).toBe(true)
    expect(isDraftSaveNotice(mergingConflict)).toBe(true)
    expect(isDraftSaveNotice(lateSavedWhileOffline)).toBe(true)
    expect(isDraftSaveNotice(offlineAction)).toBe(true)

    // 不覆盖其他操作通知或空提示
    for (const other of [
      '',
      '已发送急停指令，请立即在 OBS 核对画面与声音',
      '已保存',
      '已载入最新草稿，在播不变',
      '已复制本机控制密钥，请勿分享给他人或转发到公网',
    ]) {
      expect(isDraftSaveNotice(other)).toBe(false)
      expect(
        resolveDraftSaveNotice(other, { online: true, blocked: true, conflict: false, saving: true, resolving: 'loading' }),
      ).toBe(other)
      expect(
        resolveDraftSaveNotice(other, { online: true, blocked: true, conflict: false, saving: true, resolving: 'writing' }),
      ).toBe(other)
      expect(
        resolveDraftSaveNotice(other, { online: false, blocked: false, conflict: false, saving: false, resolving: undefined }),
      ).toBe(other)
    }

    const controlSource = read('src/director/control.ts')
    expect(controlSource).toContain('自动保存已暂停，草稿尚未保存')
    expect(controlSource).toContain('提示栏「重试保存」「保留本窗修改」或「载入最新」')
    expect(controlSource).not.toContain('底部提示栏')
    expect(controlSource).not.toContain("Error('草稿未保存，请先处理保存提示')")
    expect(controlSource).toContain('resolveDraftSaveNotice(notice.message,')
    expect(controlSource).toMatch(/resolveDraftSaveNotice\(notice\.message,\s*\{[\s\S]*?resolving:\s*resolvePhase,[\s\S]*?\}\)/)
    expect(controlSource).toContain("setResolvePhase('loading')")
    expect(controlSource).toContain("setResolvePhase('writing')")
    expect(controlSource).toContain('clearDraftSaveNotice()')

    const entrySource = read('src/director/entry.tsx')
    expect(entrySource).toContain('重试保存')
    expect(entrySource).toContain('保留本窗修改')
    expect(entrySource).toContain('载入最新')
    expect(entrySource).toContain('重连')
    expect(entrySource).toContain(
      'saveState={{ online: c.online, blocked: Boolean(c.error), conflict: Boolean(c.conflict) }}',
    )
    expect(read('src/director/Settings.tsx')).toContain(
      'saveState={{ online: c.online, blocked: Boolean(c.error), conflict: Boolean(c.conflict) }}',
    )
  })

  it('全部场次取消无可展示赛程时今日赛程准确提示并引导核实，保留真缺字段与其他情况提示', () => {
    const base = createReadyState()
    const onlyCancelled = migrate(base)
    const cancelledEvent = activeEvent(onlyCancelled.book)
    cancelledEvent.matches = [{ ...cancelledEvent.matches[0], disposition: 'cancelled' }]
    cancelledEvent.currentId = ''
    const cancelledDraft = scene(onlyCancelled, base.draft, 'today')
    const cancelledErrors = todayScheduleErrors(cancelledEvent, validateScene(cancelledDraft, () => true))
    expect(cancelledErrors).toEqual([ALL_CANCELLED_TODAY_ERROR])
    expect(cancelledErrors[0]).toContain('已取消')
    expect(cancelledErrors[0]).toContain('没有可播赛程')
    expect(cancelledErrors[0]).toContain('赛程')
    expect(cancelledErrors[0]).not.toMatch(/第\s*1\s*场|队名|比赛时间|HH:MM/)

    // 赛季名称真正缺失时保留该校验，仅替换占位行误报
    cancelledEvent.name = ''
    cancelledEvent.season = ''
    const missingSeasonDraft = scene(onlyCancelled, base.draft, 'today')
    expect(todayScheduleErrors(cancelledEvent, validateScene(missingSeasonDraft, () => true))).toEqual([
      '赛季名称不能为空',
      ALL_CANCELLED_TODAY_ERROR,
    ])

    // 正常场次真正缺队名和时间时保留原有字段校验
    const missingFieldsStudio = migrate(base)
    const missingFieldsEvent = activeEvent(missingFieldsStudio.book)
    missingFieldsEvent.matches = [emptyMatch('m-missing', '2026-12-28', 'BO3', 'TEST')]
    missingFieldsEvent.currentId = ''
    const missingFieldsErrors = todayScheduleErrors(
      missingFieldsEvent,
      validateScene(scene(missingFieldsStudio, base.draft, 'today'), () => true),
    )
    expect(missingFieldsErrors).toEqual(
      expect.arrayContaining([
        '赛程第 1 场：左方战队名称不能为空',
        '赛程第 1 场：右方战队名称不能为空',
        '赛程第 1 场：比赛时间必须使用 00:00–23:59（HH:MM）',
      ]),
    )

    // 空赛程、仅延期以及取消与正常缺字段混排均保留原有校验
    const emptyStudio = migrate(base)
    const emptyEvent = activeEvent(emptyStudio.book)
    emptyEvent.matches = []
    emptyEvent.currentId = ''
    expect(
      todayScheduleErrors(emptyEvent, validateScene(scene(emptyStudio, base.draft, 'today'), () => true)),
    ).toContain('赛程第 1 场：左方战队名称不能为空')

    const deferredStudio = migrate(base)
    const deferredEvent = activeEvent(deferredStudio.book)
    deferredEvent.matches = [{ ...deferredEvent.matches[0], disposition: 'deferred' }]
    deferredEvent.currentId = ''
    expect(
      todayScheduleErrors(deferredEvent, validateScene(scene(deferredStudio, base.draft, 'today'), () => true)),
    ).toContain('赛程第 1 场：左方战队名称不能为空')

    const mixedStudio = migrate(base)
    const mixedEvent = activeEvent(mixedStudio.book)
    mixedEvent.matches = [
      { ...mixedEvent.matches[0], disposition: 'cancelled' },
      emptyMatch('m-normal-incomplete', '2026-12-28', 'BO3', 'TEST'),
    ]
    mixedEvent.currentId = ''
    expect(
      todayScheduleErrors(mixedEvent, validateScene(scene(mixedStudio, base.draft, 'today'), () => true)),
    ).toContain('赛程第 1 场：左方战队名称不能为空')

    expect(read('server/director/index.mjs')).toContain("action === 'today' ? todayScheduleErrors(event, result)")
    expect(read('src/director/LiveDesk.tsx')).toContain("selected === 'today' ? todayScheduleErrors(event, validation)[0]")
  })

  it('导播文档与界面按钮和状态命名保持一致', () => {
    const quickStart = read('docs/operator/QUICK_START.md')
    expect(quickStart).toContain('画面对比')
    expect(quickStart).toContain('回退到上一版')
    expect(quickStart).toContain('核对隐藏动作…')
    expect(quickStart).toContain('显示原场画面…')
    expect(quickStart).toContain('已同步 · 隐藏')
    expect(quickStart).not.toContain('PGM 对比')
    expect(quickStart).not.toContain('确认回退')
    expect(quickStart).not.toContain('显示原场已同步版…')

    const remoteDoc = read('docs/operator/REMOTE.md')
    expect(remoteDoc).toContain('收回控制权')
    expect(remoteDoc).toContain('取消下场授权')
    expect(remoteDoc).not.toContain('撤下场权')
  })

  it('事项 243：区分草稿与本机设置、输出与输出回执、软件静音与停音范围', () => {
    const entrySource = read('src/director/entry.tsx')
    expect(entrySource).toContain("m?.connected ? '输出页已接入' : '未连输出页'")
    expect(entrySource).not.toContain(": '接入 OBS'")
    expect(entrySource).toContain('快捷键等本机设置在「设置」里单独保存')

    const panelsSource = read('src/director/Panels.tsx')
    expect(panelsSource).toContain('应用到草稿')
    expect(panelsSource).toContain('改的是当前赛事草稿（自动保存），点「输出」后才在 OBS 生效。')

    const settingsSource = read('src/director/Settings.tsx')
    expect(settingsSource).toContain('赛事包装（当前草稿 · Logo / 配色 / 背景）')
    expect(settingsSource).toContain('直接切画排序（草稿自动保存）')
    expect(settingsSource).toContain('快捷键与外部控制（本机设置，需手动保存）')
    expect(settingsSource).toContain('普通浏览器预览也会回执；开播前请在 OBS 核对实际画面与录制音轨。')

    const connectionSource = read('src/broadcast/connection.tsx')
    expect(connectionSource).toContain('OBS 密码已加密存至本机，请检查连接')
    expect(connectionSource).toContain(
      '密码尚未保存，仅保留在本窗口；重开联动并保存后才会加密存到本机，不随草稿备份。',
    )
    expect(connectionSource).not.toContain('仅保留在本窗口（本机加密存储')
    expect(connectionSource).toContain('默认仅在本软件内执行（不联动 OBS）。开启后可连本机 OBS WebSocket 5.x。')

    const mixerSource = read('src/media/Mixer.tsx')
    expect(mixerSource).toContain('软件静音')
    expect(mixerSource).toContain('取消软件静音')
    expect(mixerSource).toContain('本软件已静音')
    expect(mixerSource).not.toContain('全静音')
    expect(mixerSource).not.toContain('停软件全音')
    expect(read('src/media/MediaPanel.tsx')).toContain('本软件已静音')
    expect(read('src/media/MediaPanel.tsx')).not.toContain('已全静音')

    const s = makeSnapshot(true)
    const pendingReceiptHtml = renderToStaticMarkup(
      createElement(OnboardingBar, {
        s,
        c: stubControl({
          monitor: { ...stubControl().monitor!, connected: 0, live: s.live, receipt: null },
        }),
        onAddMatch() {},
        onImportSchedule() {},
      }),
    )
    expect(pendingReceiptHtml).toContain('试一次输出')
    expect(pendingReceiptHtml).toContain('已触发输出，等待输出页回执并核对 OBS')

    const confirmedReceiptHtml = renderToStaticMarkup(
      createElement(OnboardingBar, {
        s: makeSnapshot(false),
        c: stubControl({
          monitor: {
            ...stubControl().monitor!,
            connected: 1,
            signal: 3,
            live: s.live,
            receipt: { revision: s.live.revision, signal: 3, at: Date.now(), delay: 12, fps: 60, error: '' },
          },
        }),
        onAddMatch() {},
        onImportSchedule() {},
      }),
    )
    expect(confirmedReceiptHtml).toContain('已确认输出，请在 OBS 核对画面和音轨')
  })

  it('事项 243 复修：恢复比赛、暂停和胜局悬停提示随实际编排切换，不误承诺默认播曲或切场行为', async () => {
    vi.stubGlobal('window', globalThis)
    try {
      const { Mini } = await import('../src/director/LiveDesk')
      const base = makeSnapshot(true)
      const profile = matchProfile(base.studio)
      profile.media.playlists.pause = [{ id: 'p1', name: 'Pause', url: '/assets/p.wav' }]
      profile.media.playlists.victory = [{ id: 'v1', name: 'Victory', url: '/assets/v.wav' }]

      const defaultIdleHtml = renderToStaticMarkup(createElement(Mini, { s: base, c: stubControl() }))
      expect(defaultIdleHtml).toContain('title="播暂停曲（走 OBS 音频，背景压低到 20%）"')
      expect(defaultIdleHtml).toContain('title="播胜局曲（走 OBS 音频，背景压低到 20%）"')

      const pausedControl = stubControl({
        monitor: {
          ...stubControl().monitor!,
          media: {
            muted: false,
            cold: false,
            ducked: true,
            inBreak: false,
            channels: { pause: { id: 'p1', name: 'Pause', state: 'playing', position: 1, duration: 10, gain: 100 } },
            warning: '',
            warningId: 0,
          },
        },
      })
      const defaultPausedHtml = renderToStaticMarkup(createElement(Mini, { s: base, c: pausedControl }))
      expect(defaultPausedHtml).toContain(
        'title="停掉提示音、中场和 BP 音乐，当前画面不变（不切 OBS 场景）"',
      )

      // 暂停重排为 OBS 切场（无播曲）、胜局重排为本地切今日赛程（无播曲）、恢复比赛重排为 OBS 切场（无停音）
      profile.actions = [
        { id: 'pause', label: '暂停', steps: [{ kind: 'scene', scene: '暂停场景', delayMs: 0 }] },
        { id: 'victory', label: '胜利', steps: [{ kind: 'local', action: 'today', delayMs: 0 }] },
        { id: 'resume', label: '恢复比赛', steps: [{ kind: 'scene', scene: '游戏画面', delayMs: 0 }] },
      ]
      const remappedIdleHtml = renderToStaticMarkup(createElement(Mini, { s: base, c: stubControl() }))
      expect(remappedIdleHtml).toContain('title="暂停动作已自定义（可能切场或不再播曲），点后会先核对步骤"')
      expect(remappedIdleHtml).toContain('title="胜局动作已自定义（可能切场或不再播曲），点后会先核对步骤"')
      expect(remappedIdleHtml).not.toContain('走 OBS 音频')

      const remappedPausedHtml = renderToStaticMarkup(createElement(Mini, { s: base, c: pausedControl }))
      expect(remappedPausedHtml).toContain(
        'title="恢复比赛已自定义（可能切场或改了停音），点后会先核对步骤"',
      )
      expect(remappedPausedHtml).not.toContain('当前画面不变（不切 OBS 场景）')

      // 仅加延时（仍指向 pause）也属于重新编排，点击后会弹出步骤确认框
      profile.actions = [
        { id: 'pause', label: '暂停', steps: [{ kind: 'local', action: 'pause', delayMs: 500 }] },
      ]
      const delayedPauseHtml = renderToStaticMarkup(createElement(Mini, { s: base, c: stubControl() }))
      expect(delayedPauseHtml).toContain('title="暂停动作已自定义（可能切场或不再播曲），点后会先核对步骤"')
      expect(delayedPauseHtml).not.toContain('播暂停曲（走 OBS 音频')
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
