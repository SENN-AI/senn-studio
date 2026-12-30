import { readFileSync } from 'node:fs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { Decision, StudioDialog } from '../src/director/Dialogs'

function dialog(actionConfirmation?: boolean) {
  const question = { title: '核对当前场次', message: ['战队 Logo 尚未上传'], action: '仍然输出', actionConfirmation }
  return renderToStaticMarkup(createElement(Decision, { question, answer() {}, stop() {} }))
}

it('仅动作确认使用立即呈现的原生模态框，仍提供取消、确认与急停', () => {
  const html = dialog(true)
  expect(html).toMatch(/<dialog[^>]*data-action-confirmation="true"/)
  expect(html).toContain('role="alertdialog"')
  expect(html).toContain('战队 Logo 尚未上传')
  expect(html).toMatch(/class="dismiss">取消<\/button>.*class="primary">仍然输出<\/button>/)
  expect(html).toContain('急停')
  expect(dialog()).not.toContain('data-action-confirmation')
})

it('打开动作确认时不从透明渐显，也不平移按钮，退出时沿用原规则', () => {
  const css = readFileSync(new URL('../src/motion.css', import.meta.url), 'utf8')
  expect(css).toMatch(/\.shade\[open\]\[data-action-confirmation\]\s*\{\s*transition:\s*none;/)
  expect(css).toMatch(/\.shade\[open\]\[data-action-confirmation\] \.dialog\s*\{\s*animation:\s*none;/)
})

it('场次编辑和确认层都在弹窗主体之外提供单一急停，关闭仍在标题栏', () => {
  const editor = renderToStaticMarkup(createElement(StudioDialog, {
    mode: 'desk', title: '编辑场次', cancel() {}, stop() {}, children: '场次资料',
  }))
  for (const layer of [editor, dialog()]) {
    expect(layer.match(/class="panic safety"/g)).toHaveLength(1)
    expect(layer).toMatch(/aria-label="关闭".*<\/header>.*<\/div><button type="button" class="panic safety"/)
  }
})
