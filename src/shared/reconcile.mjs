/** @type {(left: unknown, right: unknown) => boolean} */
const same = (left, right) => left === right || JSON.stringify(left) === JSON.stringify(right)

/**
 * HTTP creates a fresh tree on every save. Keep unchanged branches shared across
 * immutable revisions and undo entries, without changing the JSON key order.
 * @template T
 * @param {T} previous
 * @param {T} next
 * @returns {T}
 */
export function shareSnapshot(previous, next) {
  if (previous === next || !previous || !next || typeof previous !== 'object' ||
      typeof next !== 'object' || Array.isArray(previous) !== Array.isArray(next)) return next
  if (Array.isArray(previous) && Array.isArray(next)) {
    const shared = next.map((item, index) => shareSnapshot(previous[index], item))
    if (previous.length === next.length && shared.every((item, index) => item === previous[index])) return previous
    return /** @type {T} */ (shared)
  }
  const old = /** @type {Record<string, unknown>} */ (previous)
  const value = /** @type {Record<string, unknown>} */ (next)
  const before = Object.keys(old)
  const keys = Object.keys(value)
  let equal = before.length === keys.length
  let result = value
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i]
    if (!Object.hasOwn(old, key)) {
      equal = false
      continue
    }
    const child = shareSnapshot(old[key], value[key])
    if (before[i] !== key || child !== old[key]) equal = false
    if (child === value[key]) continue
    if (result === value) result = { ...value }
    result[key] = child
  }
  return equal ? previous : /** @type {T} */ (result)
}

/** @param {unknown} items @returns {boolean} */
export const keyed = (items) =>
  Array.isArray(items) &&
  items.every((i) => typeof i?.id === 'string') &&
  new Set(items.map((i) => i.id)).size === items.length
/**
 * @param {Array<{ id: string }>} items
 * @returns {Record<string, any>}
 */
const map = (items) => Object.fromEntries(items.map((i) => [i.id, i]))
/**
 * @param {string} field
 * @returns {Error & { code: string }}
 */
const conflict = (field) => Object.assign(Error('同一字段已被其他窗口修改 ' + field), { code: 'CONFLICT' })
/**
 * @template T
 * @param {T} base
 * @param {T} edit
 * @param {T} latest
 * @param {string} [field]
 * @param {boolean} [preferEdit]
 * @returns {T}
 */
export function combine(base, edit, latest, field = '', preferEdit = false) {
  if (same(base, edit) || same(edit, latest)) return latest
  if (same(base, latest)) return edit
  // Never combine a stale action name with another window's steps.
  if (/\/profile\/actions\/[^/]+$/.test(field)) {
    if (preferEdit) return edit
    throw conflict(field)
  }
  if ([base, edit, latest].every(keyed)) {
    const b = /** @type {Array<{ id: string }>} */ (base)
    const e = /** @type {Array<{ id: string }>} */ (edit)
    const l = /** @type {Array<{ id: string }>} */ (latest)
    const merged = combine(map(b), map(e), map(l), field, preferEdit)
    /** @param {Array<{ id: string }>} items */
    const ids = (items) => items.map((i) => i.id)
    const sets = [b, e, l].map((items) => new Set(ids(items)))
    const [initial, local, remote] = [b, e, l].map((items) =>
      ids(items).filter((id) => sets.every((set) => set.has(id))),
    )
    const moved = !same(initial, local)
    if (!preferEdit && moved && !same(initial, remote) && !same(local, remote)) throw conflict(field)
    const order = moved ? [...ids(e), ...ids(l)] : [...ids(l), ...ids(e)]
    return /** @type {T} */ (
      [...new Set(order)].filter((id) => Object.hasOwn(merged, id)).map((id) => merged[id])
    )
  }
  if ([base, edit, latest].every((o) => o && typeof o === 'object' && !Array.isArray(o))) {
    const b = /** @type {Record<string, any>} */ (base)
    const e = /** @type {Record<string, any>} */ (edit)
    const l = /** @type {Record<string, any>} */ (latest)
    /** @type {Record<string, any>} */
    const result = {}
    for (const k of new Set([...Object.keys(b), ...Object.keys(e), ...Object.keys(l)])) {
      if (['__proto__', 'constructor', 'prototype'].includes(k)) throw Error('无效字段')
      const value = combine(b[k], e[k], l[k], field + '/' + k, preferEdit)
      if (value !== undefined) result[k] = value
    }
    return /** @type {T} */ (result)
  }
  if (preferEdit) return edit
  throw conflict(field)
}

// An imported BP belongs to one lineup, series format and map pool. Never assemble it field by field.
/**
 * @param {import('../director/model.ts').Studio} base
 * @param {import('../director/model.ts').Studio} edit
 * @param {import('../director/model.ts').Studio} latest
 * @param {boolean} [preferEdit]
 * @returns {import('../director/model.ts').Studio}
 */
export function combineStudio(base, edit, latest, preferEdit = false) {
  const merged = combine(base, edit, latest, '', preferEdit)
  if (merged === latest || merged === edit) return merged
  for (const event of merged.book.events) {
    const candidates = [edit, latest].map((studio) => {
      const source = studio.book.events.find((item) => item.id === event.id)
      if (!source || !same(source.mapIds, event.mapIds))
        return /** @type {Map<string, import('../season/model.ts').SeasonMatch>} */ (new Map())
      return new Map(source.matches.map((item) => [item.id, item]))
    })
    for (const item of event.matches) {
      if (!item.bp) continue
      const compatible = candidates.some((matches) => {
        const source = matches.get(item.id)
        return source?.bp && (/** @type {Array<'teamA' | 'teamB' | 'bestOf' | 'bp' | 'bpFirst'>} */ (
          ['teamA', 'teamB', 'bestOf', 'bp', 'bpFirst']
        )).every((key) => same(source[key], item[key]))
      })
      if (!compatible)
        throw Object.assign(Error('对阵、图池或 BP 已变更，请核对最新草稿后重新导入。'), { code: 'EXPIRED' })
    }
  }
  return merged
}
