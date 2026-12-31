import type { LucideIcon } from 'lucide-react'

export type IndexItem<Key extends string = string> = [string, Key, LucideIcon]

type Props<Key extends string> = {
  title: string
  items: IndexItem<Key>[]
  active: Key
  onSelect: (key: Key) => void
  filter?: boolean
}

/** Categories change the displayed collection. Section links select a settings panel without discarding other drafts. */
export function TicketIndex<Key extends string>({ title, items, active, onSelect, filter }: Props<Key>) {
  return (
    <nav className="page-index" aria-label={title + (filter ? '分类' : '分区')}>
      <h2>{title}</h2>
      {items.map(([label, key, Icon]) => (
        <button
          key={key}
          type="button"
          aria-current={!filter && active === key ? 'true' : undefined}
          aria-pressed={filter ? active === key : undefined}
          onClick={() => onSelect(key)}
        >
          <Icon aria-hidden="true" />
          {label}
        </button>
      ))}
    </nav>
  )
}
