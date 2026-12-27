export type Fixture = { a: string; b: string; date: string; time: string; bo: string }
export const pair = (item: Fixture) => item.a + ' vs ' + item.b
export const detail = (item: Fixture) => [item.date, item.time, item.bo].filter(Boolean).join('　/　')
export const titles = {
  matchup: '对阵',
  bp: '地图 BP',
  game: '进游戏',
  break: '中场',
  pause: '暂停曲',
  victory: '胜局曲',
}
export type Button = keyof typeof titles
export type Slot = { fixture: Fixture; actions: Button[]; cues: Button[]; scope: string; notes: string[] }

export type RemoteScreenIcon = 'matchup' | 'bp' | 'game' | 'break' | 'emergency' | 'other'
export type RemoteScreenInput = {
  online: boolean
  unknown?: boolean
  confirmed: boolean
  scene: string
  busy?: string
  fixture?: Fixture
  timeLabel?: string
}
export type RemoteScreenState = {
  status: 'failed' | 'pending' | 'confirmed'
  key: string
  badge: string
  caption: string
  sub: string
  timer: boolean
  icon: RemoteScreenIcon
}

function sceneIcon(scene: string): RemoteScreenIcon {
  if (scene === 'matchup' || scene === 'bp' || scene === 'game' || scene === 'break' || scene === 'emergency')
    return scene
  return 'other'
}

export function describeRemoteScreen({
  online,
  unknown,
  confirmed,
  scene,
  busy,
  fixture,
  timeLabel,
}: RemoteScreenInput): RemoteScreenState {
  if (!online || unknown) {
    const confirmedHint = timeLabel ? '上次确认 ' + timeLabel : '尚未确认'
    return {
      status: 'failed',
      key: 'lost',
      badge: online ? '未确认' : '已断线',
      caption: online ? '输出状态未知' : '手机已断线',
      sub: confirmedHint + ' · ' + (online ? '请核对 OBS' : '请用电脑操作'),
      timer: false,
      icon: 'other',
    }
  }
  if (busy || !confirmed) {
    if (busy === 'emergency' || (!busy && scene === 'emergency')) {
      return {
        status: 'pending',
        key: 'pending-emergency',
        badge: '等待确认',
        caption: busy === 'emergency' ? '正在请求急停' : '急停等待确认',
        sub: '尚未收到输出回执 · 请同时核对 OBS',
        timer: false,
        icon: 'emergency',
      }
    }
    if (busy === 'game' || (!busy && scene === 'game')) {
      return {
        status: 'pending',
        key: 'pending-game',
        badge: '等待确认',
        caption: busy === 'game' ? '正在请求进游戏' : '进游戏等待确认',
        sub: '尚未收到输出回执 · 请核对 OBS',
        timer: false,
        icon: 'game',
      }
    }
    if (busy === 'matchup' || busy === 'next' || (!busy && scene === 'matchup')) {
      return {
        status: 'pending',
        key: 'pending-matchup',
        badge: '等待确认',
        caption: busy ? '正在请求切对阵' : '对阵等待确认',
        sub: '尚未收到输出回执 · 请核对 OBS',
        timer: false,
        icon: 'matchup',
      }
    }
    if (busy === 'bp' || (!busy && scene === 'bp')) {
      return {
        status: 'pending',
        key: 'pending-bp',
        badge: '等待确认',
        caption: busy ? '正在请求切地图 BP' : '地图 BP 等待确认',
        sub: '尚未收到输出回执 · 请核对 OBS',
        timer: false,
        icon: 'bp',
      }
    }
    if (busy === 'break' || (!busy && scene === 'break')) {
      return {
        status: 'pending',
        key: 'pending-break',
        badge: '等待确认',
        caption: busy ? '正在请求切中场' : '中场等待确认',
        sub: '尚未收到输出回执 · 请核对 OBS',
        timer: false,
        icon: 'break',
      }
    }
    if (busy === 'pause' || busy === 'victory') {
      return {
        status: 'pending',
        key: 'pending-' + busy,
        badge: '等待确认',
        caption: '正在请求播' + titles[busy],
        sub: '尚未收到输出回执 · 请核对 OBS',
        timer: false,
        icon: sceneIcon(scene),
      }
    }
    if (busy === 'stop:pause' || busy === 'stop:victory') {
      const cue = busy.slice(5) as 'pause' | 'victory'
      return {
        status: 'pending',
        key: 'pending-' + busy,
        badge: '等待确认',
        caption: '正在请求停' + titles[cue],
        sub: '尚未收到输出回执 · 请核对 OBS',
        timer: false,
        icon: sceneIcon(scene),
      }
    }
    if (busy === 'volume') {
      return {
        status: 'pending',
        key: 'pending-volume',
        badge: '等待确认',
        caption: '正在调整提示音量',
        sub: '尚未收到输出回执',
        timer: false,
        icon: sceneIcon(scene),
      }
    }
    if (busy === 'plus' || busy === 'minus' || busy === 'toggle') {
      return {
        status: 'pending',
        key: 'pending-timer',
        badge: '等待确认',
        caption: '正在调整中场计时',
        sub: '尚未收到输出回执',
        timer: false,
        icon: 'break',
      }
    }
    return {
      status: 'pending',
      key: 'pending',
      badge: '等待确认',
      caption: busy ? '正在请求操作' : '画面等待确认',
      sub: '尚未收到输出回执 · 请核对 OBS',
      timer: false,
      icon: sceneIcon(scene),
    }
  }
  const caption =
    scene === 'emergency'
      ? '画面已收起'
      : scene === 'game'
        ? '比赛中'
        : scene === 'matchup' && fixture
          ? pair(fixture)
          : scene === 'bp'
            ? '地图 BP'
            : scene === 'old'
              ? '此前版本'
              : scene === 'break'
                ? '中场计时'
                : '电脑画面'
  const sub =
    scene === 'emergency'
      ? '输出页已确认 · 手动选择画面恢复'
      : scene === 'game'
        ? '输出页已确认隐藏本软件画面'
        : scene === 'matchup'
          ? '本场对阵'
          : scene === 'bp' && fixture
            ? pair(fixture)
            : scene === 'old'
              ? '与放行内容不同 · 选画面更新'
              : scene === 'break'
                ? ''
                : '请在电脑核对'
  return {
    status: 'confirmed',
    key: scene,
    badge: '已确认',
    caption,
    sub,
    timer: scene === 'break',
    icon: sceneIcon(scene),
  }
}
