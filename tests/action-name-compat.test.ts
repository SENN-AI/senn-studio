import { describe, expect, it, onTestFinished } from 'vitest'
import { createBroadcast } from '../server/broadcast/index.mjs'
import { plan } from '../server/broadcast/plan.mjs'
import { readState } from '../server/state-format.mjs'
import { listActions, type Program } from '../src/broadcast/model'
import { matchProfile, migrate, type Studio } from '../src/director/model'
import { MediaSession } from '../src/media/session'
import { createReadyState } from './fixtures'

const names = [
  { id: 'game', reserved: '游戏', custom: '进游戏' },
  { id: 'pause', reserved: '暂停', custom: '暂停曲' },
  { id: 'victory', reserved: '胜利', custom: '胜局曲' },
  { id: 'stop', reserved: '停止播放', custom: '停提示音' },
  { id: 'mute', reserved: '静音', custom: '全静音' },
  { id: 'unmute', reserved: '取消静音', custom: '取消全静音' },
]

function loadActions() {
  const state = createReadyState()
  const studio = migrate(state)
  const programs: Program[] = names.map(({ id, custom }) => ({
    id: 'custom:' + id,
    label: custom,
    steps: [{ kind: 'local', action: 'mute', delayMs: 0 }],
  }))
  matchProfile(studio).actions = programs
  const saved = JSON.stringify({ ...state, schema: 1, studioRevision: 1, history: {}, studio })
  const loaded: Studio = readState(saved).studio
  const { actions, media } = matchProfile(loaded)
  expect(actions).toEqual(programs)
  return { config: { ...loaded.obs, actions }, media }
}

describe.each(names)('动作名称兼容 · $id', ({ id, reserved, custom }) => {
  const customId = 'custom:' + id

  it('旧库的「' + custom + '」可原样载入并执行自定义步骤', async () => {
    const { config, media } = loadActions()
    const session = new MediaSession(media)
    const broadcast = createBroadcast({
      getConfig: () => config,
      getPassword: () => '',
      notify() {},
      local: async action => session.dispatch({ id: customId, action }),
    })
    onTestFinished(() => broadcast.close())

    await broadcast.run(customId)
    expect(session.status()).toMatchObject({ muted: true, cold: false })
    expect(broadcast.status().receipt).toEqual({
      action: customId, label: custom, steps: [{ label: '静音', state: 'success' }],
    })
  })

  it('快捷键列表能按名称唯一识别内置与自定义动作', () => {
    const options = listActions(loadActions().config)
    expect(options.filter(a => a.label === custom)).toEqual([{ id: customId, label: custom }])
    expect(options.filter(a => a.label === reserved)).toEqual([{ id, label: reserved }])
  })

  it('自定义动作仍不能使用「' + reserved + '」作为名称', () => {
    const { config } = loadActions()
    const entry = config.actions.find(a => a.id === customId)!
    entry.label = ' ' + reserved + ' '
    expect(() => plan(customId, {}, config)).toThrow('动作名称重复')
  })
})
