import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { rangeFor, RangePicker, TextRange } from '../src/shared/RangePicker'

it('素材、预检与参赛队每个范围衔接，缩放和移出尾项后仍能定位有效记录', () => {
  for (const count of [0, 1, 4, 7, 15, 24, 35, 200]) {
    for (const size of [1, 2, 4, 6, 12, 20]) {
      const covered: number[] = []
      for (let index = 0; index < count; index += size) {
        const { start, end } = rangeFor(count, size, index)
        for (let row = start; row < end; row++) covered.push(row)
      }
      expect(covered).toEqual(Array.from({ length: count }, (_, i) => i))
      const { start, end } = rangeFor(count, size, 204)
      expect(end).toBe(count)
      expect(start).toBe(count ? Math.floor((count - 1) / size) * size : 0)
    }
  }
  expect(rangeFor(35, 6, 28)).toEqual({ start: 24, end: 30 })
  expect(rangeFor(35, 1, 28)).toEqual({ start: 28, end: 29 })
})

it('只在整组装不下时显示范围，长备注按原字符分段', () => {
  const picker = (size: number) =>
    renderToStaticMarkup(<RangePicker label="导入赛程" count={35} size={size} anchor={34} change={() => {}} />)
  expect(picker(35)).toBe('')
  expect(picker(4)).toContain('33–35 / 35')
  expect(picker(1)).toContain('35 / 35')
  const text = '对阵🎥'.repeat(18)
  const html = renderToStaticMarkup(<TextRange label="内部信息" text={text + '尾项'} />)
  expect(html).toContain(text)
  expect(html).toContain('2 / 2')
})
