// SPDX-FileCopyrightText: 2026 Christopher De Nicolo
//
// SPDX-License-Identifier: MIT

import { useEffect, useRef } from 'react'
import { reminderPresets } from '../shared/todo'
import type { Priority, TodoItem } from '../shared/types'
import { PRIORITY_LABELS } from './format'

export interface MenuActions {
  edit: () => void
  priority: (p: Priority | null) => void
  reminder: (r: string | null) => void
  remove: () => void
}

interface Props {
  item: TodoItem
  now: string
  x: number
  y: number
  actions: MenuActions
  onClose: () => void
}

/** The right-click / long-press menu of a row. */
export function TodoMenu({ item, now, x, y, actions, onClose }: Props) {
  const ref = useRef<HTMLDivElement>(null)
  const presets = reminderPresets(now)

  useEffect(() => {
    const outside = (e: Event) => {
      if (!ref.current?.contains(e.target as Node)) onClose()
    }
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('keydown', key)
    return () => {
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('keydown', key)
    }
  }, [onClose])

  const pick = (action: () => void) => () => {
    action()
    onClose()
  }
  // Keep the menu on screen.
  const left = Math.max(8, Math.min(x, window.innerWidth - 228))
  const top = Math.max(8, Math.min(y, window.innerHeight - 380))

  return (
    <div className="menu" role="menu" aria-label={`Actions for “${item.text}”`} ref={ref} style={{ left, top }}>
      <button role="menuitem" onClick={pick(actions.edit)}>Edit</button>
      <hr />
      {([1, 2, 3] as Priority[]).map(p => (
        <button key={p} role="menuitem" className={`p${p}${item.priority === p ? " selected" : ""}`} onClick={pick(() => actions.priority(p))}>
          {p} {PRIORITY_LABELS[p]}
        </button>
      ))}
      <button role="menuitem" onClick={pick(() => actions.priority(null))}>No Priority</button>
      <hr />
      <button role="menuitem" onClick={pick(() => actions.reminder(presets.inAnHour))}>In 1 Hour</button>
      <button role="menuitem" onClick={pick(() => actions.reminder(presets.tomorrow))}>Tomorrow</button>
      <button role="menuitem" onClick={pick(() => actions.reminder(presets.nextWeek))}>Next Week</button>
      {item.reminder && <button role="menuitem" onClick={pick(() => actions.reminder(null))}>Clear Reminder</button>}
      <hr />
      <button role="menuitem" className="destructive" onClick={pick(actions.remove)}>Delete</button>
    </div>
  )
}
