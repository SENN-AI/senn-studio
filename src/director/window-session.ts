import type { TabSession } from '../season/match-tabs'
import type { LibraryView } from './Panels'
import type { UndoEntry } from './control'

export type DeskView = { tool: '现场' | '计时' | '混音' | '改本场'; compare: boolean }

export type WindowSession = {
  page: string
  preview: string
  desk?: DeskView
  library?: LibraryView
  tabs: [string, TabSession][]
  undo: UndoEntry[]
}

const sessionLimit = 2_000_000

// A single edit records both sides of the entire event book. Keep one copy of
// unchanged JSON subtrees, including copies returned by separate save requests.
// Nodes are written children first. An array in a child slot is always a reference
// because ordinary arrays, including one-element arrays, get their own node.
export function saveSession({ undo, ...navigation }: WindowSession): string | false {
  const header = JSON.stringify(navigation).slice(0, -1) + ',"history":['
  const nodes = new Map<string, number>()
  const seen = new WeakMap<object, number>()
  let size = header.length + 2
  function encode(value: unknown): unknown {
    if (value === null || typeof value !== 'object' || size > sessionLimit) return value
    const previous = seen.get(value)
    if (previous !== undefined) return [previous]
    const record = Array.isArray(value)
      ? value.map(encode)
      : Object.fromEntries(Object.entries(value).map(([key, child]) => [key, encode(child)]))
    if (size > sessionLimit) return
    const text = JSON.stringify(record)
    let index = nodes.get(text)
    if (index === undefined) {
      index = nodes.size
      size += text.length + (index ? 1 : 0)
      nodes.set(text, index)
    }
    seen.set(value, index)
    return [index]
  }
  encode(undo)
  if (size > sessionLimit) return false
  return header + [...nodes.keys()].join(',') + ']}'
}

export function restoreSession(text: string): WindowSession {
  const saved = JSON.parse(text)
  if (!saved.history) return saved
  const { history, ...navigation } = saved
  for (const node of history) {
    for (const key of Object.keys(node)) {
      const child = node[key]
      if (Array.isArray(child)) node[key] = history[child[0]]
    }
  }
  return { ...navigation, undo: history.at(-1) }
}
