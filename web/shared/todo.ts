// SPDX-FileCopyrightText: 2026 Christopher De Nicolo
//
// SPDX-License-Identifier: MIT

// Behaviour of a todo that depends on the clock or on a query, as in Menial's TodoItem.
// Reminders are wall-clock strings, so "now" is a wall-clock string in the configured
// time zone too, and comparing the two as strings compares the times.

import { byPriority, reminderTag } from './codec'
import type { Priority, TodoItem } from './types'

/** The current wall-clock time in `tz`, as `YYYY-MM-DDTHH:MM`. */
export function localNow(tz: string, at: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(at)
  const get = (type: string) => parts.find(p => p.type === type)?.value ?? '00'
  return `${get('year')}-${get('month')}-${get('day')}T${get('hour')}:${get('minute')}`
}

/** An open todo whose reminder time has come. */
export function isDue(item: TodoItem, now: string): boolean {
  return !item.done && item.reminder !== null && item.reminder <= now
}

/** A due todo counts as priority 1 without touching the one stored in the file. */
export function shownPriority(item: TodoItem, now: string): Priority | null {
  return isDue(item, now) ? 1 : item.priority
}

export function openItems(items: TodoItem[], now: string): TodoItem[] {
  return byPriority(items.filter(i => !i.done), i => shownPriority(i, now))
}

export function doneItems(items: TodoItem[]): TodoItem[] {
  return items.filter(i => i.done)
}

/** Lower case without accents, so "steuererklarung" finds "Steuererklärung". */
function fold(s: string): string {
  return s.normalize('NFD').replace(/\p{M}/gu, '').toLocaleLowerCase()
}

/**
 * True when every word of `query` appears in the title, notes, a subtask or an
 * attachment name. "!1" matches the shown priority 1, "@2026-11" a reminder that month.
 */
export function matches(item: TodoItem, query: string, now: string): boolean {
  const words = query.split(/\s+/).filter(Boolean).map(fold)
  if (!words.length) return true
  const priority = shownPriority(item, now)
  const fields = [
    item.text, item.notes, ...item.subtasks.map(s => s.text), ...item.attachments.map(a => a.name),
    ...(priority ? [`!${priority}`] : []),
    ...(item.reminder ? [reminderTag(item.reminder)] : []),
  ].map(fold)
  return words.every(word => fields.some(field => field.includes(word)))
}

/** Wall-clock arithmetic on `YYYY-MM-DDTHH:MM` strings. */
function shift(wall: string, minutes: number): string {
  const [y, mo, d, h, mi] = wall.split(/[-T:]/).map(Number)
  return new Date(Date.UTC(y, mo - 1, d, h, mi + minutes)).toISOString().slice(0, 16)
}

/** Quick choices for a reminder; "tomorrow" and "next week" mean 9:00. */
export function reminderPresets(now: string): { inAnHour: string; tomorrow: string; nextWeek: string } {
  const morning = (days: number) => shift(now, days * 24 * 60).slice(0, 10) + 'T09:00'
  return { inAnHour: shift(now, 60), tomorrow: morning(1), nextWeek: morning(7) }
}
