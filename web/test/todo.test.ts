// SPDX-FileCopyrightText: 2026 Christopher De Nicolo
//
// SPDX-License-Identifier: MIT

import { emptyTodo } from '../shared/codec'
import { doneItems, isDue, localNow, matches, openItems, reminderPresets, shownPriority } from '../shared/todo'
import type { TodoItem } from '../shared/types'

const todo = (text: string, extra: Partial<TodoItem> = {}): TodoItem => ({ ...emptyTodo(text), ...extra })
const NOW = '2026-11-24T09:00'

describe('isDue / shownPriority', () => {
  test('an open todo whose reminder has come is due and counts as priority 1', () => {
    const t = todo('Pay', { priority: 3, reminder: '2026-11-24T09:00' })
    expect(isDue(t, NOW)).toBe(true)
    expect(shownPriority(t, NOW)).toBe(1)
  })
  test('a future reminder is not due; the stored priority shows', () => {
    const t = todo('Pay', { priority: 3, reminder: '2026-11-24T09:01' })
    expect(isDue(t, NOW)).toBe(false)
    expect(shownPriority(t, NOW)).toBe(3)
  })
  test('a done todo is never due', () => {
    expect(isDue(todo('Pay', { done: true, reminder: '2020-01-01T09:00' }), NOW)).toBe(false)
  })
})

test('openItems sorts by shown priority, doneItems keeps file order', () => {
  const items = [
    todo('a'),
    todo('b', { priority: 2 }),
    todo('c', { priority: 3, reminder: '2026-11-01T09:00' }),
    todo('d', { done: true }),
    todo('e', { priority: 1 }),
    todo('f', { done: true }),
  ]
  expect(openItems(items, NOW).map(i => i.text)).toEqual(['c', 'e', 'b', 'a'])
  expect(doneItems(items).map(i => i.text)).toEqual(['d', 'f'])
})

describe('matches', () => {
  const t = todo('Steuererklärung abgeben', {
    priority: 3,
    reminder: '2026-11-02T09:00',
    notes: 'Belege im Ordner',
    subtasks: [{ id: 's', text: 'Lohnzettel scannen', done: false }],
    attachments: [{ name: 'Bescheid.pdf', path: 'Todos-files/Bescheid.pdf' }],
  })
  test('ignores case and accents', () => expect(matches(t, 'steuererklarung', NOW)).toBe(true))
  test('every word must match somewhere', () => {
    expect(matches(t, 'abgeben ordner', NOW)).toBe(true)
    expect(matches(t, 'abgeben fehlt', NOW)).toBe(false)
  })
  test('searches notes, subtasks and attachment names', () => {
    expect(matches(t, 'BELEGE', NOW)).toBe(true)
    expect(matches(t, 'lohnzettel', NOW)).toBe(true)
    expect(matches(t, 'bescheid.pdf', NOW)).toBe(true)
  })
  test('!N matches the shown priority, @prefix the reminder', () => {
    expect(matches(t, '!1', NOW)).toBe(true) // due → shown as 1
    expect(matches(t, '!3', NOW)).toBe(false)
    expect(matches(t, '!3', '2026-11-01T09:00')).toBe(true)
    expect(matches(t, '@2026-11', NOW)).toBe(true)
    expect(matches(t, '@2026-12', NOW)).toBe(false)
  })
  test('an empty query matches everything', () => expect(matches(t, '   ', NOW)).toBe(true))
})

describe('localNow', () => {
  test('formats wall-clock time in the given zone', () => {
    expect(localNow('Europe/Berlin', new Date('2026-11-24T08:00:00Z'))).toBe('2026-11-24T09:00')
    expect(localNow('Europe/Berlin', new Date('2026-07-01T22:30:59Z'))).toBe('2026-07-02T00:30')
    expect(localNow('America/New_York', new Date('2026-01-01T04:59:00Z'))).toBe('2025-12-31T23:59')
  })
})

describe('reminderPresets', () => {
  test('tomorrow and next week mean 9:00', () => {
    expect(reminderPresets('2026-11-24T22:30')).toEqual({
      inAnHour: '2026-11-24T23:30',
      tomorrow: '2026-11-25T09:00',
      nextWeek: '2026-12-01T09:00',
    })
  })
  test('in an hour crosses midnight and the year', () => {
    expect(reminderPresets('2026-12-31T23:45').inAnHour).toBe('2027-01-01T00:45')
  })
})
