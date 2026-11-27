// SPDX-FileCopyrightText: 2026 Christopher De Nicolo
//
// SPDX-License-Identifier: MIT

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** `2026-12-02T14:30` → `2 Dec, 14:30`; the year is added when it isn't `now`'s. */
export function formatReminder(reminder: string, now: string): string {
  const [date, time] = reminder.split('T')
  const [y, m, d] = date.split('-').map(Number)
  const year = date.slice(0, 4) === now.slice(0, 4) ? '' : ` ${y}`
  return `${d} ${MONTHS[m - 1]}${year}, ${time}`
}

export const PRIORITY_LABELS = { 1: 'High', 2: 'Medium', 3: 'Low' } as const
