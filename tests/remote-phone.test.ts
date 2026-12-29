import { expect, it } from 'vitest'
import { describeRemoteScreen } from '../src/remote/model'

const fixture = {
  a: 'NorthernLightsTeamChampionship',
  b: '测试长队名三四五六七八九十',
  date: '12/29',
  time: '17:00',
  bo: 'BO3',
}
const current = { online: true, confirmed: true, fixture }

it.each([
  ['matchup', '本场对阵'],
  ['bp', '地图 BP'],
])('手机 %s 已确认时只显示画面类型，队名由场次标题呈现', (scene, caption) => {
  expect(describeRemoteScreen({ ...current, scene })).toMatchObject({
    status: 'confirmed',
    badge: '已确认',
    caption,
    sub: '',
    icon: scene,
  })
})

it('手机换场过程中保留待确认、未确认及此前版本的核对提示', () => {
  const state = { ...current, scene: 'matchup' }
  expect(describeRemoteScreen({ ...state, busy: 'next' })).toMatchObject({
    status: 'pending',
    caption: '正在请求切对阵',
    sub: '尚未收到输出回执 · 请核对 OBS',
  })
  expect(describeRemoteScreen({ ...state, confirmed: false, unknown: true })).toMatchObject({
    status: 'failed',
    caption: '输出状态未知',
    sub: '尚未确认 · 请核对 OBS',
  })
  expect(describeRemoteScreen({ ...current, scene: 'old' })).toMatchObject({
    caption: '此前版本',
    sub: '和授权内容不一致 · 点下方画面更新',
  })
  expect(describeRemoteScreen({ ...current, scene: 'desktop' })).toMatchObject({
    caption: '电脑端画面',
    sub: '电脑正播其他画面 · 请在电脑核对',
  })
})
