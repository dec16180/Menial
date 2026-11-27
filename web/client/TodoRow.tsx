// SPDX-FileCopyrightText: 2026 Christopher De Nicolo
//
// SPDX-License-Identifier: MIT

import { useEffect, useRef, useState, type MouseEvent, type PointerEvent } from 'react'
import { isDue, shownPriority } from '../shared/todo'
import type { AppState, TodoItem } from '../shared/types'
import { api } from './api'
import { formatReminder } from './format'

interface Props {
  item: TodoItem
  now: string
  editing: boolean
  run: (request: Promise<AppState>) => Promise<void>
  onMenu: (item: TodoItem, x: number, y: number) => void
  onEditDone: () => void
}

const LONG_PRESS_MS = 500

export function TodoRow({ item, now, editing, run, onMenu, onEditDone }: Props) {
  const priority = shownPriority(item, now)
  const due = isDue(item, now)
  const press = useRef<{ timer: ReturnType<typeof setTimeout>; fired: boolean } | null>(null)

  const open = () => {
    location.hash = `#todo/${encodeURIComponent(item.id)}`
  }

  const pointerDown = (e: PointerEvent) => {
    if (e.pointerType === 'mouse') return
    const { clientX, clientY } = e
    const state = { fired: false, timer: setTimeout(() => {
      state.fired = true
      onMenu(item, clientX, clientY)
    }, LONG_PRESS_MS) }
    press.current = state
  }
  const pointerEnd = () => {
    if (press.current) clearTimeout(press.current.timer)
  }
  const click = (e: MouseEvent) => {
    // A long press opened the menu; the click that follows isn't an "open".
    if (press.current?.fired) {
      press.current = null
      e.preventDefault()
      return
    }
    open()
  }

  const done = item.subtasks.filter(s => s.done).length
  const classes = ['todo', priority ? `p${priority}` : '', due ? 'due' : '', item.done ? 'done' : ''].filter(Boolean).join(' ')

  return (
    <li
      className={classes} data-title={item.text}
      onContextMenu={e => {
        e.preventDefault()
        onMenu(item, e.clientX, e.clientY)
      }}
      onPointerDown={pointerDown} onPointerUp={pointerEnd} onPointerCancel={pointerEnd} onPointerMove={pointerEnd}
    >
      <button
        type="button" role="checkbox" aria-checked={item.done} className="circle"
        aria-label={`${item.done ? 'Reopen' : 'Complete'} “${item.text}”`}
        onClick={() => void run(api.patch(item.id, { done: !item.done }))}
      />
      {editing ? (
        <TitleEditor item={item} run={run} onDone={onEditDone} />
      ) : (
        <button type="button" className="row-main" onClick={click}>
          <span className="title">{item.text}</span>
          <span className="badges">
            {item.reminder && <span className={due ? 'reminder due' : 'reminder'}>⏰ {formatReminder(item.reminder, now)}</span>}
            {item.subtasks.length > 0 && <span>☑ {done}/{item.subtasks.length}</span>}
            {item.images.length > 0 && <span>🖼 {item.images.length}</span>}
            {item.attachments.length > 0 && <span>📎 {item.attachments.length}</span>}
            {item.notes && <span aria-label="Has notes">✎</span>}
          </span>
        </button>
      )}
    </li>
  )
}

/** Renames in place; saves while typing, like Menial. */
function TitleEditor({ item, run, onDone }: { item: TodoItem; run: Props['run']; onDone: () => void }) {
  const [value, setValue] = useState(item.text)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const pending = useRef<string | null>(null)

  const flush = () => {
    if (timer.current) clearTimeout(timer.current)
    timer.current = null
    if (pending.current !== null && pending.current.trim()) void run(api.patch(item.id, { text: pending.current }))
    pending.current = null
  }
  useEffect(() => flush, [])

  return (
    <input
      className="title-editor" value={value} autoFocus aria-label="Title"
      onChange={e => {
        setValue(e.target.value)
        pending.current = e.target.value
        if (timer.current) clearTimeout(timer.current)
        timer.current = setTimeout(flush, 400)
      }}
      onKeyDown={e => {
        if (e.key === 'Enter' || e.key === 'Escape') {
          e.preventDefault()
          flush()
          onDone()
        }
      }}
      onBlur={() => {
        flush()
        onDone()
      }}
    />
  )
}
