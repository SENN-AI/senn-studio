import { useState, useSyncExternalStore } from 'react'

function watch(resize: () => void) {
  window.addEventListener('resize', resize)
  return () => window.removeEventListener('resize', resize)
}

export function usePanelHeight() {
  return useSyncExternalStore(
    watch,
    () => window.innerHeight,
    () => 788,
  )
}

// Anchor to an item, so resizing does not jump to an unrelated part of a list.
export function rangeFor(count: number, size: number, anchor: number) {
  const index = Math.max(0, Math.min(anchor, count - 1))
  const start = Math.floor(index / size) * size
  return { start, end: Math.min(count, start + size) }
}

type RangeProps = {
  label: string
  count: number
  size: number
  anchor: number
  change: (index: number) => void
  describe?: (index: number) => string
}

export function RangePicker({ label, count, size, anchor, change, describe }: RangeProps) {
  if (count <= size) return null
  const { start } = rangeFor(count, size, anchor)
  return (
    <select
      className="range-picker"
      aria-label={label}
      value={start}
      onChange={(event) => change(Number(event.currentTarget.value))}
    >
      {Array.from({ length: Math.ceil(count / size) }, (_, i) => {
        const first = i * size
        const range = size === 1 ? first + 1 : first + 1 + '–' + Math.min(count, first + size)
        return (
          <option key={first} value={first}>
            {range} / {count}
            {describe && ' · ' + describe(first)}
          </option>
        )
      })}
    </select>
  )
}

export function useRange(count: number, size: number, label: string, describe?: RangeProps['describe']) {
  const [anchor, change] = useState(0)
  return {
    ...rangeFor(count, size, anchor),
    change,
    picker: <RangePicker {...{ label, count, size, anchor, change, describe }} />,
  }
}

// Keep long read-only notes directly addressable without changing the underlying document.
export function TextRange({ label, text }: { label: string; text: string }) {
  const parts = text.match(/[^\n]{1,54}\n?|\n/gu) ?? []
  const range = useRange(parts.length, 1, label)
  if (parts.length < 2) return <>{text}</>
  return (
    <span className="text-range">
      {range.picker}
      <span>{parts[range.start]}</span>
    </span>
  )
}
