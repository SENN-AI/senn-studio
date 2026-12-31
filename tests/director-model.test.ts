import { describe, expect, it } from 'vitest'
import {
  createDefaultAudioCueState,
  createDefaultHoldingConfig,
  createDefaultState,
  type AudioCueTrack,
  type HoldingMatch,
  type HoldingVideo,
} from '../src/shared/state'
import { createMediaConfig, type Track } from '../src/media/model'
import { activeEvent, type SeasonBook } from '../src/season/model'
import {
  actionContext,
  addProfiles,
  appendUploads,
  captions,
  differentOutput,
  immediateStop,
  initProfile,
  matchProfile,
  migrate,
  mixerContext,
  outputLabel,
  profile,
  profileFor,
  scene,
  scenes,
  usesSyncedOutput,
  validateScene,
  type Profile,
  type Scene,
} from '../src/director/model'
import { createReadyState } from './fixtures'

function setupStudio() {
  const state = createReadyState()
  const studio = migrate(state)
  const event = activeEvent(studio.book)
  return { state, studio, event }
}

const track = (id: string, url = `/assets/${id}.mp3`): Track => ({ id, name: id, url })

const cue = (id: string): AudioCueTrack => ({
  id,
  name: id,
  url: `/assets/${id}.mp3`,
  mimeType: 'audio/mpeg',
  sizeBytes: 128,
})

const videoClip = (id: string): HoldingVideo => ({
  id,
  name: id,
  url: `/assets/videos/${id}.mp4`,
  mimeType: 'video/mp4',
  sizeBytes: 1024,
})

describe('initProfile 默认与自定义档案', () => {
  it('默认档案克隆中场并生成品牌、媒体和固定放行范围，不改写源草稿', () => {
    const { state } = setupStudio()
    const draft = state.draft
    draft.holding.announcements = ['自定义公告']
    draft.holding.videoAudioEnabled = false
    draft.holding.stageLabel = 'SWISS'
    draft.bp.audio = { tracks: [{ id: 'bp-1', name: 'BP 曲', url: '/assets/bp.mp3' }] }
    const cues = {
      ...createDefaultAudioCueState(),
      pause: [cue('pause-1')],
      victory: [cue('victory-1')],
    }
    const result = initProfile(draft, false, cues)
    expect(result.brand).toEqual({
      custom: false,
      accent: '#ff5a00',
      logo: '',
      background: '',
      opening: '赛事即将开始',
      ending: '感谢观看',
      announcement: '',
      zero: '比赛即将开始',
    })
    expect(result.manual).toBe(false)
    expect(result.actions).toEqual([])
    expect(result.pins).toEqual(['today', 'matchup', 'bp', 'game', 'break'])
    expect(result.holding).toEqual(draft.holding)
    expect(result.holding).not.toBe(draft.holding)
    expect(result.holding.matches[0]).not.toBe(draft.holding.matches[0])
    expect(result.media).toEqual(createMediaConfig(draft, cues))
    expect(result.media.holdingSource).toBe('silent')
    expect(result.media.playlists.pause).toEqual(cues.pause)
    expect(result.media.playlists.pause[0]).not.toBe(cues.pause[0])
    expect(result.media.playlists.bp).toEqual([{ id: 'bp-1', name: 'BP 曲', url: '/assets/bp.mp3' }])
    result.holding.matches[0].teamA.name = '修改档案'
    expect(draft.holding.matches[0].teamA.name).not.toBe('修改档案')
    expect(draft.bp.audio.tracks).toHaveLength(1)
  })

  it('自定义档案锁定公告文案并设置 custom 标记，缺省提示音参数保持为空', () => {
    const { state } = setupStudio()
    const draft = state.draft
    draft.holding.announcements = ['旧公告 1', '旧公告 2']
    const result = initProfile(draft, true)
    expect(result.brand.custom).toBe(true)
    expect(result.brand.accent).toBe('#ff5a00')
    expect(result.holding.announcements).toEqual(['比赛将在倒计时结束后继续'])
    expect(result.holding.matches).toEqual(draft.holding.matches)
    expect(result.holding).not.toBe(draft.holding)
    expect(draft.holding.announcements).toEqual(['旧公告 1', '旧公告 2'])
    expect(result.media.playlists.pause).toEqual([])
    expect(result.media.playlists.victory).toEqual([])
    expect(result.media.playlists.bp).toEqual([])
  })
})

describe('profileFor、profile 与 matchProfile 覆盖规则', () => {
  it('活动赛事缺失时回落到首场赛事，单场自定义媒体与赞助商分别覆盖', () => {
    const { studio, event } = setupStudio()
    expect(profileFor(event)).toBe(event.profile)
    expect(profile(studio)).toBe(event.profile)
    expect(matchProfile(studio)).toBe(event.profile)
    studio.book.activeId = 'missing-event'
    expect(profile(studio)).toBe(profileFor(studio.book.events[0]))

    const current = event.matches.find((item) => item.id === event.currentId)!
    const base = profileFor(event)
    const customMedia = structuredClone(base.media)
    customMedia.playlists.pause = [track('custom-pause')]
    customMedia.fadeInMs = 123
    const sponsors = [{ id: 'custom-sponsor', logo: '/assets/sponsor.png' }]
    current.customMedia = customMedia
    current.customSponsors = sponsors
    const overridden = matchProfile(studio)
    expect(overridden).not.toBe(base)
    expect(overridden.media).toBe(customMedia)
    expect(overridden.holding.sponsors).toBe(sponsors)
    expect(overridden.holding.stageLabel).toBe(base.holding.stageLabel)
    expect(overridden.brand).toBe(base.brand)
    expect(overridden.actions).toBe(base.actions)
    expect(overridden.pins).toBe(base.pins)
    expect(base.media.playlists.pause).toEqual([])
    expect(base.holding.sponsors).not.toBe(sponsors)
  })

  it('只覆盖实际存在的自定义项，非当前场次和缺失当前场次不产生覆盖', () => {
    const onlySponsors = setupStudio()
    const sponsorBase = profileFor(onlySponsors.event)
    const sponsors = [{ id: 's2', logo: '' }]
    onlySponsors.event.matches.find((item) => item.id === onlySponsors.event.currentId)!.customSponsors = sponsors
    const sponsorProfile = matchProfile(onlySponsors.studio)
    expect(sponsorProfile.media).toBe(sponsorBase.media)
    expect(sponsorProfile.holding.sponsors).toBe(sponsors)

    const onlyMedia = setupStudio()
    const mediaBase = profileFor(onlyMedia.event)
    const media = structuredClone(mediaBase.media)
    media.videos = [videoClip('v1')]
    onlyMedia.event.matches.find((item) => item.id === onlyMedia.event.currentId)!.customMedia = media
    const mediaProfile = matchProfile(onlyMedia.studio)
    expect(mediaProfile.media).toBe(media)
    expect(mediaProfile.holding.sponsors).toBe(mediaBase.holding.sponsors)

    const otherMatch = setupStudio()
    const other = otherMatch.event.matches.find((item) => item.id !== otherMatch.event.currentId)!
    other.customMedia = structuredClone(profileFor(otherMatch.event).media)
    other.customSponsors = sponsors
    expect(matchProfile(otherMatch.studio)).toBe(profileFor(otherMatch.event))

    const missing = setupStudio()
    missing.event.currentId = 'missing-match'
    expect(matchProfile(missing.studio)).toBe(profileFor(missing.event))
  })
})

describe('scene 模板映射与画面整理', () => {
  it('动作映射到固定模板并保留卡片标记、赛事、临时场次与品牌引用', () => {
    const { state, studio, event } = setupStudio()
    const current = event.matches.find((item) => item.id === event.currentId)!
    current.temporary = true
    const expected: Record<string, Scene['template']> = {
      today: 'today',
      matchup: 'matchup',
      bp: 'bp',
      break: 'holding',
      opening: 'matchup',
      ending: 'matchup',
      announcement: 'matchup',
    }
    for (const [action, template] of Object.entries(expected)) {
      const result = scene(studio, state.draft, action)
      expect(result.template).toBe(template)
      expect(result.card).toBe(['opening', 'ending', 'announcement'].includes(action) ? action : undefined)
      expect(result.eventId).toBe(event.id)
      expect(result.temporary).toBe(true)
      expect(result.brand).toBe(profileFor(event).brand)
    }
    expect(scenes).toEqual(expected)
    const unknown = scene(studio, state.draft, 'not-an-action')
    expect(unknown.template).toBe('matchup')
    expect(unknown.card).toBeUndefined()
    expect(unknown).toMatchObject({ eventId: event.id, temporary: true })
    current.temporary = false
    expect(scene(studio, state.draft, 'matchup').temporary).toBe(false)
  })

  it('非手动模式跳过已结束、取消或延期的场次，按日期排序并补齐缺失文案', () => {
    const { state, studio, event } = setupStudio()
    for (const item of event.matches) item.date = '2026-05-01'
    event.matches[0].time = '13:00'
    event.matches[1].time = '14:00'
    event.matches[1].status = 'finished'
    event.matches[2].time = '15:00'
    event.matches[2].disposition = 'deferred'
    const last = event.matches[3]
    last.date = '2026-05-02'
    last.time = ''
    last.teamA.name = ''
    last.teamB.name = ''
    const media = matchProfile(studio).media
    media.videos = [videoClip('v1')]
    media.holdingSource = 'video'
    const result = scene(studio, state.draft, 'break')
    expect(result.template).toBe('holding')
    expect(result.holding.matchCount).toBe(2)
    expect(result.holding.matches[0]).toMatchObject({
      id: event.matches[0].id,
      enabled: true,
      timeLabel: '13:00',
      scoreA: 0,
      scoreB: 0,
      status: 'upcoming',
      teamA: { name: 'Alpha 0' },
      teamB: { name: 'Bravo 0' },
    })
    expect(result.holding.matches[1]).toMatchObject({
      id: last.id,
      enabled: true,
      timeLabel: '05-02 待定',
      teamA: { name: '待定 A2' },
      teamB: { name: '待定 B2' },
    })
    expect(result.holding.matches[2]).toMatchObject({
      enabled: false,
      timeLabel: '待定',
      teamA: { name: '待定 A3' },
      teamB: { name: '待定 B3' },
    })
    expect(result.holding.matches[3]).toMatchObject({
      enabled: false,
      timeLabel: '待定',
      teamA: { name: '待定 A4' },
      teamB: { name: '待定 B4' },
    })
    expect(result.holding.videos).toEqual(media.videos)
    expect(result.holding.videoAudioEnabled).toBe(true)
    media.holdingSource = 'music'
    expect(scene(studio, state.draft, 'break').holding.videoAudioEnabled).toBe(false)
    media.holdingSource = 'silent'
    expect(scene(studio, state.draft, 'break').holding.videoAudioEnabled).toBe(false)
  })

  it('手动模式保留自定义中场列表，只同步视频配置并保持克隆隔离', () => {
    const { state, studio, event } = setupStudio()
    const settings = matchProfile(studio)
    settings.manual = true
    settings.holding.stageLabel = 'MANUAL STAGE'
    settings.holding.matchCount = 2
    settings.holding.matches[0].timeLabel = '手动时间'
    settings.holding.matches[0].teamA.name = '手动 A'
    settings.holding.matches[0].teamB.name = '手动 B'
    settings.media.videos = [videoClip('manual-video')]
    settings.media.holdingSource = 'music'
    const result = scene(studio, state.draft, 'break')
    expect(result.holding).toMatchObject({ stageLabel: 'MANUAL STAGE', matchCount: 2 })
    expect(result.holding).not.toBe(settings.holding)
    expect(result.holding.matches).not.toBe(settings.holding.matches)
    expect(result.holding.matches[0]).toMatchObject({
      timeLabel: '手动时间',
      teamA: { name: '手动 A' },
      teamB: { name: '手动 B' },
    })
    expect(result.holding.matches[0].teamA.name).not.toBe(event.matches[0].teamA.name)
    expect(result.holding.videos).toEqual(settings.media.videos)
    expect(result.holding.videoAudioEnabled).toBe(false)
    result.holding.matches[0].teamA.name = '改后'
    expect(settings.holding.matches[0].teamA.name).toBe('手动 A')
  })

  it('BP 首选方为 teamB 时只在 BP 画面交换左右队伍，其余模板还原展示顺序', () => {
    const { state, studio, event } = setupStudio()
    const current = event.matches.find((item) => item.id === event.currentId)!
    current.bpFirst = 'teamB'
    const matchup = scene(studio, state.draft, 'matchup')
    const bp = scene(studio, state.draft, 'bp')
    const opening = scene(studio, state.draft, 'opening')
    expect(matchup.match.teamA.name).toBe(current.teamA.name)
    expect(matchup.match.teamB.name).toBe(current.teamB.name)
    expect(opening.match.teamA.name).toBe(current.teamA.name)
    expect(bp.match.teamA.name).toBe(current.teamB.name)
    expect(bp.match.teamB.name).toBe(current.teamA.name)
    delete current.bp
    const noBp = scene(studio, state.draft, 'bp')
    expect(noBp.match.teamA.name).toBe(current.teamA.name)
    expect(noBp.match.teamB.name).toBe(current.teamB.name)
  })
})

describe('outputLabel 文案拼接', () => {
  it('卡片、今日赛程、中场与对阵画面按字段过滤拼接并兜底未知模板', () => {
    const { state, studio } = setupStudio()
    const matchup = scene(studio, state.draft, 'matchup')
    expect(captions).toEqual({
      today: '今日赛程',
      matchup: '本场对阵',
      bp: '地图 BP',
      holding: '中场休息',
      opening: '赛事开场',
      ending: '赛事结束',
      announcement: '临时公告',
    })
    expect(outputLabel({ ...matchup, card: 'opening' })).toBe('赛事开场 · CSPL S15')
    expect(outputLabel({ ...matchup, card: 'opening', season: '' })).toBe('赛事开场')
    expect(outputLabel({ ...matchup, card: 'ending' })).toBe('赛事结束 · CSPL S15')
    expect(outputLabel({ ...matchup, card: 'announcement' })).toBe('临时公告 · CSPL S15')

    const today = scene(studio, state.draft, 'today')
    expect(outputLabel(today)).toBe('今日赛程 · 4 场')
    expect(outputLabel({ ...today, dateLabel: '2026-05-01', todayMatchCount: 2 })).toBe(
      '今日赛程 · 2026-05-01 · 2 场',
    )
    expect(outputLabel({ ...today, dateLabel: '', todayMatchCount: 1 })).toBe('今日赛程 · 1 场')

    const holding = scene(studio, state.draft, 'break')
    const first: HoldingMatch = {
      ...holding.holding.matches[0],
      timeLabel: '14:00',
      teamA: { ...holding.holding.matches[0].teamA, name: 'Alpha' },
      teamB: { ...holding.holding.matches[0].teamB, name: 'Bravo' },
    }
    expect(
      outputLabel({ ...holding, holding: { ...holding.holding, matches: [first], stageLabel: 'SWISS' } }),
    ).toBe('中场休息 · Alpha vs Bravo · 14:00 · SWISS')
    expect(
      outputLabel({ ...holding, holding: { ...holding.holding, matches: [first], stageLabel: '' } }),
    ).toBe('中场休息 · Alpha vs Bravo · 14:00')
    expect(
      outputLabel({ ...holding, holding: { ...holding.holding, matches: [], stageLabel: 'SWISS' } }),
    ).toBe('中场休息 · SWISS')

    const match = {
      ...matchup.match,
      date: '2026-05-01',
      time: '13:00',
      bestOf: 'BO3',
    }
    expect(outputLabel({ ...matchup, match })).toBe(
      '本场对阵 · Alpha 0 vs Bravo 0 · 2026-05-01 · 13:00 · BO3',
    )
    expect(outputLabel({ ...matchup, template: 'bp', match: { ...match, date: '', time: '' } })).toBe(
      '地图 BP · Alpha 0 vs Bravo 0 · BO3',
    )
    expect(
      outputLabel({
        ...matchup,
        template: 'custom' as unknown as Scene['template'],
        match: {
          ...match,
          date: '',
          time: '',
          teamA: { ...match.teamA, name: 'A' },
          teamB: { ...match.teamB, name: 'B' },
        },
      }),
    ).toBe('播出画面 · A vs B · BO3')
  })
})

describe('differentOutput 身份字段比较', () => {
  it('赛事切换总是不同，卡片画面忽略同赛事内容差异，对阵身份忽略顺序与展示字段', () => {
    const { state, studio } = setupStudio()
    const live = scene(studio, state.draft, 'matchup')
    expect(differentOutput(live, structuredClone(live))).toBe(false)
    expect(differentOutput(live, { ...live, eventId: 'event-2' })).toBe(true)

    const card = { ...live, card: 'opening' as const }
    const changedCard = {
      ...card,
      match: { ...card.match, teamA: { ...card.match.teamA, name: '另一队' } },
    }
    expect(differentOutput(card, changedCard)).toBe(false)
    expect(differentOutput(card, { ...changedCard, eventId: 'event-2' })).toBe(true)

    const changed = { ...live, match: { ...live.match, teamA: { ...live.match.teamA, name: '另一队' } } }
    expect(differentOutput(live, changed)).toBe(true)
    const swapped = { ...live, match: { ...live.match, teamA: live.match.teamB, teamB: live.match.teamA } }
    expect(differentOutput(live, swapped)).toBe(false)
    const noisy = {
      ...live,
      match: {
        ...live.match,
        status: 'finished' as const,
        teamA: { ...live.match.teamA, logo: '/assets/changed.png' },
      },
    }
    expect(differentOutput(live, noisy)).toBe(false)
    for (const patch of [{ id: 'other' }, { date: '2026-01-01' }, { time: '23:00' }, { bestOf: 'BO5' }]) {
      expect(differentOutput(live, { ...live, match: { ...live.match, ...patch } })).toBe(true)
    }
  })

  it('中场与今日赛程只比较已显示场次，隐藏位置和非显示字段变化不触发切换', () => {
    const { state, studio } = setupStudio()
    const holdingLive = scene(studio, state.draft, 'break')
    holdingLive.holding.matchCount = 2
    const holdingPrepared = structuredClone(holdingLive)
    holdingPrepared.holding.matches[3].teamA.name = '隐藏变化'
    expect(differentOutput(holdingLive, holdingPrepared)).toBe(false)
    holdingPrepared.holding.matches[1].status = 'finished'
    holdingPrepared.holding.matches[1].scoreA = 99
    expect(differentOutput(holdingLive, holdingPrepared)).toBe(false)
    holdingPrepared.holding.matches[1].timeLabel = '改时间'
    expect(differentOutput(holdingLive, holdingPrepared)).toBe(true)
    const countChanged = structuredClone(holdingLive)
    countChanged.holding.matchCount = 1
    expect(differentOutput(holdingLive, countChanged)).toBe(true)
    const teamChanged = structuredClone(holdingLive)
    teamChanged.holding.matches[0].teamA.name = '另一队'
    expect(differentOutput(holdingLive, teamChanged)).toBe(true)

    const todayLive = scene(studio, state.draft, 'today')
    todayLive.todayMatchCount = 2
    const todayPrepared = structuredClone(todayLive)
    todayPrepared.todayMatches[3].teamA.name = '隐藏'
    expect(differentOutput(todayLive, todayPrepared)).toBe(false)
    todayPrepared.todayMatches[0].teamA = { ...todayPrepared.todayMatches[0].teamA, name: '替换' }
    expect(differentOutput(todayLive, todayPrepared)).toBe(true)
    const swapPrepared = structuredClone(todayLive)
    swapPrepared.todayMatches[0].teamA = structuredClone(todayLive.todayMatches[0].teamB)
    swapPrepared.todayMatches[0].teamB = structuredClone(todayLive.todayMatches[0].teamA)
    expect(differentOutput(todayLive, swapPrepared)).toBe(false)
    const noisyToday = structuredClone(todayLive)
    noisyToday.todayMatches[0].status = 'finished'
    noisyToday.todayMatches[0].teamA.logo = '/assets/changed.png'
    expect(differentOutput(todayLive, noisyToday)).toBe(false)
    const dateChanged = structuredClone(todayLive)
    dateChanged.todayMatches[0].date = '2026-09-09'
    expect(differentOutput(todayLive, dateChanged)).toBe(true)
  })
})

describe('immediateStop 与 usesSyncedOutput 动作判定', () => {
  it('急停始终立即，未配置动作视为立即，多步、延迟、错配动作或非本地步骤不立即', () => {
    const { studio } = setupStudio()
    const actions = matchProfile(studio).actions
    expect(immediateStop(undefined, 'emergency')).toBe(true)
    expect(immediateStop(studio, 'emergency')).toBe(true)
    expect(immediateStop(undefined, 'hide')).toBe(false)
    expect(immediateStop(studio, 'show')).toBe(false)
    expect(immediateStop(studio, 'hide')).toBe(true)
    expect(immediateStop(studio, 'stop')).toBe(true)
    expect(immediateStop(studio, 'mute')).toBe(true)

    actions.push(
      { id: 'hide', label: '隐藏', steps: [{ kind: 'local', action: 'hide', delayMs: 0 }] },
      { id: 'stop', label: '停止', steps: [{ kind: 'local', action: 'stop', delayMs: 0 }] },
      { id: 'mute', label: '静音', steps: [{ kind: 'local', action: 'mute', delayMs: 10 }] },
    )
    expect(immediateStop(studio, 'hide')).toBe(true)
    expect(immediateStop(studio, 'stop')).toBe(true)
    expect(immediateStop(studio, 'mute')).toBe(false)
    const hide = actions.find((item) => item.id === 'hide')!
    hide.steps = [{ kind: 'scene', scene: 'main', delayMs: 0 }]
    expect(immediateStop(studio, 'hide')).toBe(false)
    hide.steps = [{ kind: 'local', action: 'stop', delayMs: 0 }]
    expect(immediateStop(studio, 'hide')).toBe(false)
    hide.steps = [
      { kind: 'local', action: 'hide', delayMs: 0 },
      { kind: 'local', action: 'hide', delayMs: 0 },
    ]
    expect(immediateStop(studio, 'hide')).toBe(false)
    hide.steps = []
    expect(immediateStop(studio, 'hide')).toBe(false)
    actions.splice(actions.findIndex((item) => item.id === 'stop'), 1)
    expect(immediateStop(studio, 'stop')).toBe(true)
  })

  it('仅当动作步骤包含本地显示或重播时要求同步输出，未配置时按动作名回落', () => {
    const { studio } = setupStudio()
    expect(usesSyncedOutput(studio, 'show')).toBe(true)
    expect(usesSyncedOutput(studio, 'replay')).toBe(true)
    for (const action of ['hide', 'stop', 'mute', 'game', 'next', 'custom:unknown'])
      expect(usesSyncedOutput(studio, action)).toBe(false)
    const actions = matchProfile(studio).actions
    actions.push(
      { id: 'game', label: '进入比赛', steps: [{ kind: 'local', action: 'show', delayMs: 250 }] },
      { id: 'hide', label: '隐藏', steps: [{ kind: 'local', action: 'hide', delayMs: 0 }] },
      { id: 'stop', label: '停止', steps: [{ kind: 'scene', scene: 'main', delayMs: 0 }] },
      { id: 'mute', label: '静音', steps: [] },
      { id: 'replay', label: '重播', steps: [{ kind: 'local', action: 'stop', delayMs: 0 }] },
      { id: 'custom:go', label: '自定义', steps: [{ kind: 'local', action: 'replay', delayMs: 100 }] },
    )
    expect(usesSyncedOutput(studio, 'game')).toBe(true)
    expect(usesSyncedOutput(studio, 'hide')).toBe(false)
    expect(usesSyncedOutput(studio, 'stop')).toBe(false)
    expect(usesSyncedOutput(studio, 'mute')).toBe(false)
    expect(usesSyncedOutput(studio, 'replay')).toBe(false)
    expect(usesSyncedOutput(studio, 'custom:go')).toBe(true)
    expect(usesSyncedOutput(studio, 'unconfigured')).toBe(false)
  })
})

describe('mixerContext 与 actionContext 指纹范围', () => {
  it('mixerContext 绑定当前场次对阵与媒体配置，缺失当前场次时保留空对阵', () => {
    const { studio, event } = setupStudio()
    const current = event.matches.find((item) => item.id === event.currentId)!
    const [fixture, media] = mixerContext(studio)
    expect(fixture).toEqual([
      event.id,
      event.currentId,
      [current.teamA, current.teamB, current.bestOf, current.date, current.time, current.disposition],
    ])
    expect(media).toBe(profileFor(event).media)
    const clone = structuredClone(studio)
    const cloneEvent = activeEvent(clone.book)
    cloneEvent.matches.find((item) => item.id !== cloneEvent.currentId)!.teamA.name = '无关修改'
    expect(JSON.stringify(mixerContext(clone))).toBe(JSON.stringify(mixerContext(studio)))
    cloneEvent.matches.find((item) => item.id === cloneEvent.currentId)!.teamA.name = '当前修改'
    expect(JSON.stringify(mixerContext(clone))).not.toBe(JSON.stringify(mixerContext(studio)))
    const mediaClone = structuredClone(studio)
    matchProfile(mediaClone).media.fadeInMs = 1
    expect(JSON.stringify(mixerContext(mediaClone))).not.toBe(JSON.stringify(mixerContext(studio)))
    const missing = structuredClone(studio)
    activeEvent(missing.book).currentId = 'gone'
    expect(mixerContext(missing)[0]).toEqual([event.id, 'gone', undefined])
  })

  it('actionContext 放行提示音与宏目标，未知动作、非本地步骤或越界本地动作回退整份 studio', () => {
    const { studio, event } = setupStudio()
    const media = profileFor(event).media
    const fixture = mixerContext(studio)[0]
    expect(actionContext(studio, 'pause')).toEqual([
      fixture,
      undefined,
      [[media.playlists.pause, media.channels.pause]],
      media.fadeInMs,
      media.fadeOutMs,
    ])
    expect(actionContext(studio, 'victory')).toEqual([
      fixture,
      undefined,
      [[media.playlists.victory, media.channels.victory]],
      media.fadeInMs,
      media.fadeOutMs,
    ])
    for (const action of ['resume', 'stop', 'mute', 'unmute'])
      expect(actionContext(studio, action)).toEqual([
        fixture,
        undefined,
        [],
        media.fadeInMs,
        media.fadeOutMs,
      ])
    expect(actionContext(studio, 'show')).toBe(studio)
    expect(actionContext(studio, 'custom:go')).toBe(studio)
    expect(actionContext(studio, '')).toBe(studio)

    const actions = matchProfile(studio).actions
    const steps = [
      { kind: 'local' as const, action: 'victory' as const, delayMs: 20 },
      { kind: 'local' as const, action: 'pause' as const, delayMs: 0 },
    ]
    actions.push({ id: 'pause', label: '胜利与暂停', steps })
    const before = JSON.stringify(actionContext(studio, 'pause'))
    expect(actionContext(studio, 'pause')).toEqual([
      fixture,
      steps,
      [
        [media.playlists.victory, media.channels.victory],
        [media.playlists.pause, media.channels.pause],
      ],
      media.fadeInMs,
      media.fadeOutMs,
    ])
    actions.push({ id: 'stop', label: '非本地宏', steps: [{ kind: 'scene', scene: 'main', delayMs: 0 }] })
    actions.push({ id: 'mute', label: '越界宏', steps: [{ kind: 'local', action: 'show', delayMs: 0 }] })
    expect(actionContext(studio, 'stop')).toBe(studio)
    expect(actionContext(studio, 'mute')).toBe(studio)
    media.channels.pause.volume = 5
    expect(JSON.stringify(actionContext(studio, 'pause'))).not.toBe(before)
    const beforePlaylist = JSON.stringify(actionContext(studio, 'pause'))
    media.playlists.pause.push(track('new-pause'))
    expect(JSON.stringify(actionContext(studio, 'pause'))).not.toBe(beforePlaylist)
    const beforeFade = JSON.stringify(actionContext(studio, 'pause'))
    media.fadeInMs = 77
    expect(JSON.stringify(actionContext(studio, 'pause'))).not.toBe(beforeFade)
  })
})

describe('appendUploads 写回与上限', () => {
  it('无自定义媒体时写入赛事档案并合并目录，拒绝超过上限但保留目录', () => {
    const { studio } = setupStudio()
    const latest = structuredClone(studio)
    const added = [track('new', '/assets/new.mp3')]
    const result = appendUploads(studio, latest, 'pause', added)
    expect(profileFor(activeEvent(result.book)).media.playlists.pause).toEqual(added)
    expect(matchProfile(result).media.playlists.pause).toEqual(added)
    expect(result.catalog).toEqual(added)
    expect(profileFor(activeEvent(latest.book)).media.playlists.pause).toEqual([])
    expect(latest.catalog).toEqual([])
    expect(studio.catalog).toEqual([])

    const withOld = structuredClone(studio)
    withOld.catalog = [{ id: 'old', name: '旧', url: '/assets/same.mp3' }, track('keep', '/assets/keep.mp3')]
    const replaced = { id: 'newer', name: '新', url: '/assets/same.mp3' }
    const merged = appendUploads(studio, withOld, 'pause', [replaced])
    expect(merged.catalog).toHaveLength(2)
    expect(merged.catalog.find((item) => item.url === '/assets/same.mp3')).toEqual(replaced)
    expect(merged.catalog.find((item) => item.url === '/assets/keep.mp3')?.id).toBe('keep')

    const full = setupStudio()
    const fullMedia = profileFor(full.event).media
    fullMedia.playlists.pause = Array.from({ length: 99 }, (_, index) =>
      track('p' + index, `/assets/p${index}.mp3`),
    )
    full.studio.catalog = [...fullMedia.playlists.pause]
    const fullLatest = structuredClone(full.studio)
    const rejected = appendUploads(full.studio, fullLatest, 'pause', [
      track('p99', '/assets/p99.mp3'),
      track('p100', '/assets/p100.mp3'),
    ])
    expect(profileFor(activeEvent(rejected.book)).media.playlists.pause).toHaveLength(99)
    expect(rejected.catalog).toHaveLength(101)
    const accepted = appendUploads(full.studio, fullLatest, 'pause', [track('p99', '/assets/p99.mp3')])
    expect(profileFor(activeEvent(accepted.book)).media.playlists.pause).toHaveLength(100)
    expect(profileFor(activeEvent(accepted.book)).media.playlists.pause.at(-1)?.id).toBe('p99')

    const videoBase = setupStudio()
    const videoLatest = structuredClone(videoBase.studio)
    const clips = Array.from({ length: 20 }, (_, index) => ({
      id: 'v' + index,
      name: 'clip' + index,
      url: `/assets/videos/v${index}.mp4`,
      mimeType: 'video/mp4' as const,
      sizeBytes: 10,
    }))
    const acceptedVideos = appendUploads(videoBase.studio, videoLatest, 'video', clips)
    expect(profileFor(activeEvent(acceptedVideos.book)).media.videos).toHaveLength(20)
    const overVideos = appendUploads(videoBase.studio, videoLatest, 'video', [
      ...clips,
      { id: 'v20', name: 'clip20', url: '/assets/videos/v20.mp4', mimeType: 'video/mp4' as const, sizeBytes: 10 },
    ])
    expect(profileFor(activeEvent(overVideos.book)).media.videos).toEqual([])
    expect(overVideos.catalog).toHaveLength(21)
  })

  it('自定义媒体只写回目标场次，场次或赛事缺失时仍复用目录', () => {
    const { studio, event } = setupStudio()
    const current = event.matches.find((item) => item.id === event.currentId)!
    current.customMedia = structuredClone(profileFor(event).media)
    const latest = structuredClone(studio)
    const target = activeEvent(latest.book)
    target.matches[0].stage = '另一窗口修改'
    const added = [track('custom-add', '/assets/custom.mp3')]
    const result = appendUploads(studio, latest, 'pause', added)
    const dest = activeEvent(result.book)
    const destCurrent = dest.matches.find((item) => item.id === dest.currentId)!
    expect(destCurrent.customMedia?.playlists.pause).toEqual(added)
    expect(destCurrent.stage).toBe('另一窗口修改')
    expect(profileFor(dest).media.playlists.pause).toEqual([])

    const removed = structuredClone(studio)
    activeEvent(removed.book).matches = []
    const orphan = appendUploads(studio, removed, 'pause', added)
    expect(orphan.catalog).toContainEqual(added[0])
    expect(activeEvent(orphan.book).matches).toEqual([])
    expect(orphan.book).toBe(removed.book)

    const missingCustom = structuredClone(studio)
    const missingEvent = activeEvent(missingCustom.book)
    delete missingEvent.matches.find((item) => item.id === missingEvent.currentId)!.customMedia
    const noWrite = appendUploads(studio, missingCustom, 'pause', added)
    expect(noWrite.catalog).toContainEqual(added[0])
    expect(noWrite.book).toBe(missingCustom.book)
  })
})

describe('addProfiles 与 migrate 迁移边界', () => {
  it('为缺少档案的赛事补默认档案，保留已有档案且各赛事相互独立', () => {
    const { state, studio } = setupStudio()
    const base = state.draft
    base.holding.stageLabel = 'BASE ONLY'
    base.bp.audio = { tracks: [{ id: 'bp', name: 'BP', url: '/assets/bp.mp3' }] }
    const book = studio.book
    const extra = (id: string) => {
      const event = structuredClone(activeEvent(book))
      delete (event as { profile?: unknown }).profile
      event.id = id
      return event
    }
    const input: SeasonBook = { ...book, events: [...book.events, extra('event-2'), extra('event-3')] }
    const result = addProfiles(input, base)
    expect(result).not.toBe(input)
    expect((input.events[1] as { profile?: unknown }).profile).toBeUndefined()
    expect(result.events[0].profile).toBe(book.events[0].profile)
    const first: Profile = profileFor(result.events[1])
    const second: Profile = profileFor(result.events[2])
    expect(first).toBeDefined()
    expect(second).toBeDefined()
    expect(first).not.toBe(second)
    expect(first.brand).toMatchObject({
      custom: false,
      s16: true,
      print: { sponsors: 'season' },
      accent: '#ff5a00',
      opening: '赛事即将开始',
      ending: '感谢观看',
      zero: '比赛即将开始',
    })
    expect(first.brand).not.toBe(second.brand)
    expect(first.pins).toEqual(['today', 'matchup', 'bp', 'game', 'break'])
    expect(first.manual).toBe(false)
    expect(first.actions).toEqual([])
    expect(first.holding).toEqual({
      ...createDefaultHoldingConfig(),
      countdownLabel: '距比赛继续',
      announcements: [],
    })
    expect(first.holding.stageLabel).toBe('SWISS STAGE')
    expect(first.holding.matches).not.toBe(second.holding.matches)
    expect(first.media.holdingSource).toBe('video')
    expect(first.media.playlists.bp).toEqual([])
    expect(first.media.playlists.pause).toEqual([])
    expect(base.holding.stageLabel).toBe('BASE ONLY')
    expect(base.bp.audio.tracks).toHaveLength(1)
  })

  it('构建单赛事档案并收集提示音、BP 音频、视频到素材目录，不改写原状态', () => {
    const state = createReadyState()
    const pause = cue('pause-1')
    const victory = cue('victory-1')
    state.audioCues = { ...state.audioCues, pause: [pause], victory: [victory] }
    state.draft.bp.audio = { tracks: [{ id: 'bp-1', name: 'BP 曲', url: '/assets/bp.mp3' }] }
    state.draft.holding.videos = [videoClip('v1')]
    state.draft.holding.videoAudioEnabled = true
    const snapshot = structuredClone(state)
    const studio = migrate(state)
    expect(studio.book.events).toHaveLength(1)
    const event = activeEvent(studio.book)
    const migrated = profileFor(event)
    expect(event.profile).toBeDefined()
    expect(migrated.brand.custom).toBe(false)
    expect(migrated.holding.announcements).toEqual(createDefaultHoldingConfig().announcements)
    expect(migrated.media.playlists.pause).toEqual([pause])
    expect(migrated.media.playlists.pause[0]).not.toBe(pause)
    expect(migrated.media.playlists.victory).toEqual([victory])
    expect(migrated.media.playlists.bp).toEqual([{ id: 'bp-1', name: 'BP 曲', url: '/assets/bp.mp3' }])
    expect(migrated.media.videos).toEqual(state.draft.holding.videos)
    expect(migrated.media.holdingSource).toBe('video')
    expect(studio.catalog).toEqual([
      pause,
      victory,
      { id: 'bp-1', name: 'BP 曲', url: '/assets/bp.mp3' },
      { id: 'v1', name: 'v1', url: '/assets/videos/v1.mp4', mimeType: 'video/mp4', sizeBytes: 1024 },
    ])
    expect(studio.obs).toBeDefined()
    expect(state).toEqual(snapshot)

    const empty = createDefaultState()
    const emptyStudio = migrate(empty)
    const emptyEvent = activeEvent(emptyStudio.book)
    expect(emptyEvent.matches).toEqual([])
    expect(emptyEvent.currentId).toBe('')
    expect(profileFor(emptyEvent).brand.custom).toBe(false)
    expect(emptyStudio.catalog).toEqual([])
  })
})

describe('validateScene 卡片与场次校验边界', () => {
  function validScene(action: string) {
    const { state, studio, event } = setupStudio()
    const current = event.matches.find((item) => item.id === event.currentId)!
    current.teamA.logo = '/assets/logo-a.png'
    current.teamB.logo = '/assets/logo-b.png'
    return { scene: scene(studio, state.draft, action), studio, event }
  }

  it('卡片只校验赛事名称与对应文案，忽略素材与模板状态', () => {
    const opening = validScene('opening').scene
    expect(validateScene(opening, () => false)).toEqual({ valid: true, errors: [], warnings: [] })
    const missingSeason = validateScene({ ...opening, season: '   ' }, () => false)
    expect(missingSeason).toEqual({
      valid: false,
      errors: ['请补全赛事名称与画面文案'],
      warnings: [],
    })
    const missingText = validateScene(
      { ...opening, brand: { ...opening.brand, opening: '' } },
      () => true,
    )
    expect(missingText.valid).toBe(false)
    expect(missingText.errors).toEqual(['请补全赛事名称与画面文案'])
    const ending = validScene('ending').scene
    expect(validateScene(ending, () => true)).toEqual({ valid: true, errors: [], warnings: [] })
    const announcement = validScene('announcement').scene
    expect(validateScene(announcement, () => true).valid).toBe(false)
    expect(
      validateScene(
        { ...announcement, brand: { ...announcement.brand, announcement: '临时公告文案' } },
        () => false,
      ),
    ).toEqual({ valid: true, errors: [], warnings: [] })
  })

  it('临时场次仅跳过空时间，其余字段与 BP 七图仍然严格校验', () => {
    const { scene: matchup } = validScene('matchup')
    const noTime = { ...matchup, match: { ...matchup.match, time: '' } }
    const strict = validateScene(noTime, () => true)
    expect(strict.valid).toBe(false)
    expect(strict.errors).toContain('本场比赛：比赛时间必须使用 00:00–23:59（HH:MM）')
    expect(strict.warnings).toEqual([])
    const temporary = validateScene({ ...noTime, temporary: true }, () => true)
    expect(temporary.valid).toBe(true)
    expect(temporary.errors).toEqual([])
    const badTime = validateScene(
      { ...matchup, temporary: true, match: { ...matchup.match, time: '9:00' } },
      () => true,
    )
    expect(badTime.valid).toBe(false)
    expect(badTime.errors).toContain('本场比赛：比赛时间必须使用 00:00–23:59（HH:MM）')
    const dangling = validateScene(
      {
        ...matchup,
        match: {
          ...matchup.match,
          teamA: { ...matchup.match.teamA, name: '   ' },
          bestOf: 'BO2',
        },
      },
      () => true,
    )
    expect(dangling.valid).toBe(false)
    expect(dangling.errors).toEqual(
      expect.arrayContaining([
        '本场比赛：左方战队名称不能为空',
        '本场比赛：赛制必须为 BO1、BO3 或 BO5',
      ]),
    )

    const missingLogo = validateScene(matchup, (url: string) => url !== '/assets/logo-a.png')
    expect(missingLogo.valid).toBe(true)
    expect(missingLogo.warnings).toContainEqual({
      severity: 'warning',
      path: 'match.teamA',
      message: '本场 Alpha 0 Logo：引用文件缺失',
      section: 'matchup-teams',
    })
    const noLogo = validateScene(
      { ...matchup, match: { ...matchup.match, teamA: { ...matchup.match.teamA, logo: '' } } },
      () => true,
    )
    expect(noLogo.warnings).toContainEqual({
      severity: 'warning',
      path: 'match.teamA',
      message: '本场 Alpha 0 Logo：尚未上传',
      section: 'matchup-teams',
    })

    const { scene: bp } = validScene('bp')
    expect(validateScene(bp, () => true)).toMatchObject({ valid: true, errors: [] })
    expect(validateScene(bp, () => true).warnings).toContainEqual({
      severity: 'warning',
      path: 'bp.maps.0',
      message: 'Province 地图背景：尚未上传',
      section: 'bp-maps',
    })
    const noFirstMap = validateScene(
      {
        ...bp,
        bp: { ...bp.bp, maps: [{ ...bp.bp.maps[0], name: '' }, ...bp.bp.maps.slice(1)] },
      },
      () => true,
    )
    expect(noFirstMap.valid).toBe(false)
    expect(noFirstMap.errors).toEqual(['请先为本场导入完整 BP，并核对赛事七图池'])
    const noMaps = validateScene({ ...bp, bp: { ...bp.bp, maps: [] } }, () => true)
    expect(noMaps.errors).toEqual(['请先为本场导入完整 BP，并核对赛事七图池'])
    const secondMapEmpty = validateScene(
      {
        ...bp,
        bp: { ...bp.bp, maps: [bp.bp.maps[0], { ...bp.bp.maps[1], name: '' }, ...bp.bp.maps.slice(2)] },
      },
      () => true,
    )
    expect(secondMapEmpty.valid).toBe(false)
    expect(secondMapEmpty.errors).toContain('BP 第 2 张地图：地图不能为空或重复')
    expect(secondMapEmpty.errors).not.toContain('请先为本场导入完整 BP，并核对赛事七图池')
  })
})
