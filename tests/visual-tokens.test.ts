import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { appearances, defaultAppearance } from '../src/shared/desktop'

const read = (path: string) => readFileSync(new URL('../' + path, import.meta.url), 'utf8')
const broadcast = read('src/styles.css')
const desktop = read('src/director/appearance.css')
const spec = read('docs/design/CSPL_VISUAL_SYSTEM.md')

const palette = {
  black: ['赛事黑', '#080808'],
  deep: ['深层黑', '#121212'],
  'tactical-gray': ['战术灰', '#292929'],
  muted: ['金属灰', '#666666'],
  white: ['冷白', '#f2f2f0'],
  'pure-white': ['纯白', '#ffffff'],
  orange: ['警示橙', '#ff5a00'],
}

function declarations(css: string, selector: string) {
  const matches = [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)]
  const rules = matches.filter(([, name]) => name.trim() === selector).map(([, , body]) => body)
  return Object.fromEntries(rules.flatMap(body =>
    [...body.matchAll(/([\w-]+)\s*:\s*([^;]+)/g)].map(([, key, value]) => [key, value.trim()])))
}

function validatePalette(css: string, doc: string) {
  const tokens = declarations(css, ':root')
  const rows = [...doc.matchAll(/^\|\s*([^|]+?)\s*\|\s*`(#[a-f\d]{6})`\s*\|/gim)]
  const errors: string[] = []
  for (const [token, [role, value]] of Object.entries(palette)) {
    const colors = rows.filter(([, name]) => name === role).map(([, , hex]) => hex.toLowerCase())
    if (colors.length !== 1 || colors[0] !== value || tokens['--' + token]?.toLowerCase() !== value)
      errors.push(`CSPL_VISUAL_SYSTEM.md 规范色板「${role}」与 :root --${token} 应为 ${value}`)
  }
  return errors
}

function checkGeometry(css: string) {
  for (const selector of ['.slash-mark', '.bp-intro-slashes', '.holding-ticker-set b']) {
    if (declarations(css, selector).transform !== 'skew(-12deg)')
      throw Error(`CSPL_VISUAL_SYSTEM.md 斜线角度偏移：${selector}`)
  }
  if (!/^[12]px\s+solid\s+/.test(declarations(css, '.graphic::before').border))
    throw Error('CSPL_VISUAL_SYSTEM.md 战术外框须使用 1 或 2 px 细线')
}

function checkDesktop(css: string) {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, '')
  for (const key of Object.keys(palette)) {
    if (new RegExp(`--${key}\\s*:|var\\(\\s*--${key}\\s*[,)]`).test(text))
      throw Error(`桌面外观请使用独立变量，不能覆盖或引用播出色 --${key}`)
  }
  for (const theme of appearances) {
    const selector = theme === defaultAppearance ? '.director' : `.director[data-appearance=${theme}]`
    if (declarations(text, selector)['--ui-scheme'] !== theme) throw Error(`桌面主题缺失：${theme}`)
  }
}

describe('CSPL 广播视觉契约', () => {
  it('七种标准色在规范和播出根样式中一致，允许自定义赛事覆盖局部颜色', () => {
    expect(validatePalette(broadcast, spec)).toEqual([])
    expect(validatePalette(broadcast + '\n.custom-brand { --orange: #00aa88; }', spec)).toEqual([])
  })

  it.each(Object.entries(palette))('规范或样式单独改动 --%s 时能定位错误', (name, [role, value]) => {
    const changedCss = broadcast.replace(new RegExp(`--${name}\\s*:\\s*${value}`, 'i'), `--${name}: #00ff00`)
    const changedDoc = spec.replace(new RegExp(value, 'i'), '#00ff00')
    for (const errors of [validatePalette(changedCss, spec), validatePalette(broadcast, changedDoc)]) {
      expect(errors).toHaveLength(1)
      expect(errors[0]).toContain(`CSPL_VISUAL_SYSTEM.md 规范色板「${role}」与 :root --${name}`)
    }
  })

  it('检查实际斜线和边框声明，注释不算样式', () => {
    checkGeometry(broadcast)
    expect(() => checkGeometry(broadcast.replace('skew(-12deg)', 'skew(-18deg) /* skew(-12deg) */'))).toThrow(/斜线/)
    expect(() => checkGeometry(broadcast.replace(/(\.graphic::before\s*\{[^}]*border:\s*)1px/, '$1 4px'))).toThrow(/外框/)
  })

  it('桌面主题不读写播出颜色，不依赖注释内容', () => {
    expect(appearances).toEqual(['dark', 'light'])
    expect(defaultAppearance).toBe('dark')
    checkDesktop(desktop)
    checkDesktop(desktop.replace(/\/\*[\s\S]*?\*\//g, ''))
    expect(() => checkDesktop(desktop + '\n.director { --white: blue }')).toThrow(/--white/)
    expect(() => checkDesktop(desktop + '\n.director { color: var( --orange, red) }')).toThrow(/--orange/)
    expect(() => checkDesktop(desktop.replace('--ui-scheme: light', '--ui-scheme: dark'))).toThrow(/light/)
  })
})
