// SPDX-FileCopyrightText: 2026 Christopher De Nicolo
//
// SPDX-License-Identifier: MIT

// A port of Menial's MarkdownCodec (Sources/Menial/TodoItem.swift). The output
// must stay byte for byte what Menial writes, so the Mac app and the web app
// can edit the same file.

import type { Attachment, Priority, TodoItem } from './types'

export function newId(): string {
  return globalThis.crypto.randomUUID()
}

export function emptyTodo(text: string): TodoItem {
  return { id: newId(), text, done: false, priority: null, reminder: null, subtasks: [], images: [], attachments: [], notes: '' }
}

const isBlank = (c: string | undefined) => c === ' ' || c === '\t'

/** Trims spaces and tabs only, like Swift's `.whitespaces`. */
function trimWS(s: string): string {
  return s.replace(/^[ \t]+|[ \t]+$/g, '')
}

export function parse(markdown: string): TodoItem[] {
  const items: TodoItem[] = []
  let current: TodoItem | null = null
  // Blank lines seen since the last note line, kept so paragraphs in notes survive.
  let pendingBlanks = 0

  const finish = () => {
    if (current) items.push(current)
    current = null
    pendingBlanks = 0
  }

  const appendNote = (line: string) => {
    if (!current) return
    const content = dedent(line)
    current.notes = current.notes ? current.notes + '\n'.repeat(1 + pendingBlanks) + content : content
    pendingBlanks = 0
  }

  for (const rawLine of markdown.split('\n')) {
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine
    const indented = isBlank(line[0])
    const trimmed = trimWS(line)
    const task = indented ? null : parseTask(line)

    if (task) {
      finish()
      const split = splitTags(task.text)
      current = { ...emptyTodo(split.text), done: task.done, priority: split.priority, reminder: split.reminder }
    } else if (trimmed === '') {
      if (current) pendingBlanks += 1
    } else if (indented && current) {
      // Checked before subtasks: a file named "x" would otherwise read as "- [x]".
      const attachment = parseAttachment(trimmed)
      const sub = attachment ? null : parseTask(trimmed)
      const image = attachment || sub ? null : parseImage(trimmed)
      if (attachment) current.attachments.push(attachment)
      else if (sub) current.subtasks.push({ id: newId(), text: sub.text, done: sub.done })
      else if (image) current.images.push(image)
      else appendNote(line)
    } else {
      // A heading or other top-level text ends the current todo.
      finish()
    }
  }
  finish()
  return items
}

export function serialize(items: TodoItem[]): string {
  const lines = ['# Todos', '']

  const append = (item: TodoItem) => {
    const tag = (item.priority ? ` !${item.priority}` : '') + (item.reminder ? ` ${reminderTag(item.reminder)}` : '')
    lines.push(`- [${item.done ? 'x' : ' '}] ${singleLine(item.text)}${tag}`)
    for (const sub of item.subtasks) lines.push(`  - [${sub.done ? 'x' : ' '}] ${singleLine(sub.text)}`)
    // Images and notes get a blank line first so Markdown doesn't fold
    // them into the paragraph above.
    if (item.images.length) {
      lines.push('')
      for (const image of item.images) lines.push(`  ![](${imageLink(image)})`)
    }
    if (item.attachments.length) {
      if (!item.images.length) lines.push('')
      for (const file of item.attachments) lines.push(`  - [${linkText(file.name)}](${imageLink(file.path)})`)
    }
    const notes = item.notes.replace(/^\s+|\s+$/g, '')
    if (notes) {
      lines.push('')
      for (const line of notes.split('\n')) lines.push(trimWS(line) === '' ? '' : '  ' + line)
    }
  }

  byPriority(items.filter(i => !i.done)).forEach(append)

  const done = items.filter(i => i.done)
  if (done.length) {
    if (lines[lines.length - 1] !== '') lines.push('')
    lines.push('## Done', '')
    done.forEach(append)
  }
  return lines.join('\n') + '\n'
}

/** `- [ ] text`, `* [x] text`, `+ [X] text` → (done, text) */
export function parseTask(line: string): { done: boolean; text: string } | null {
  const bullet = line[0]
  if (bullet !== '-' && bullet !== '*' && bullet !== '+') return null
  let rest = line.slice(1)
  if (!isBlank(rest[0])) return null
  rest = rest.replace(/^[ \t]+/, '')
  if (!(rest.startsWith('[ ]') || rest.startsWith('[x]') || rest.startsWith('[X]'))) return null
  const done = !rest.startsWith('[ ]')
  const text = trimWS(rest.slice(3))
  return text ? { done, text } : null
}

/** "Pay rent !1" → ("Pay rent", 1). Text without a tag comes back unchanged. */
export function splitPriority(text: string): { text: string; priority: Priority | null } {
  const parts = text.split(' ')
  const last = parts[parts.length - 1]
  if (parts.length > 1 && last.length === 2 && last[0] === '!' && ['1', '2', '3'].includes(last[1])) {
    const rest = trimWS(parts.slice(0, -1).join(' '))
    if (rest) return { text: rest, priority: Number(last[1]) as Priority }
  }
  return { text, priority: null }
}

/** "Pay rent @2026-11-02T09:00" → ("Pay rent", that time). Text without a tag comes back unchanged. */
export function splitReminder(text: string): { text: string; reminder: string | null } {
  const parts = text.split(' ')
  const reminder = parts.length > 1 ? parseReminder(parts[parts.length - 1]) : null
  if (reminder) {
    const rest = trimWS(parts.slice(0, -1).join(' '))
    if (rest) return { text: rest, reminder }
  }
  return { text, reminder: null }
}

/** Takes the trailing priority and reminder tags off a todo line, in either order. */
export function splitTags(text: string): { text: string; priority: Priority | null; reminder: string | null } {
  let rest = text
  let priority: Priority | null = null
  let reminder: string | null = null
  for (;;) {
    const p: { text: string; priority: Priority | null } | null = priority === null ? splitPriority(rest) : null
    if (p?.priority) {
      rest = p.text
      priority = p.priority
      continue
    }
    const r: { text: string; reminder: string | null } | null = reminder === null ? splitReminder(rest) : null
    if (r?.reminder) {
      rest = r.text
      reminder = r.reminder
      continue
    }
    return { text: rest, priority, reminder }
  }
}

export function reminderTag(reminder: string): string {
  return '@' + reminder
}

/** `@2026-11-02T09:00`, or `@2026-11-02` for 9:00 that day → `2026-11-02T09:00` */
export function parseReminder(tag: string): string | null {
  if (tag[0] !== '@') return null
  const value = tag.length === 11 ? tag.slice(1) + 'T09:00' : tag.slice(1)
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(value)
  if (!m) return null
  const [y, mo, d, h, mi] = m.slice(1).map(Number)
  // Comparing the way back rejects dates that would bend, like February 30.
  const date = new Date(Date.UTC(y, mo - 1, d, h, mi))
  const ok =
    date.getUTCFullYear() === y && date.getUTCMonth() === mo - 1 && date.getUTCDate() === d &&
    date.getUTCHours() === h && date.getUTCMinutes() === mi
  return ok ? value : null
}

/** Priority 1, 2, 3, then todos without one; the existing order is kept within each group. */
export function byPriority<T>(items: T[], priority: (item: T) => Priority | null = item => (item as TodoItem).priority): T[] {
  return items
    .map((item, offset) => ({ item, offset, rank: priority(item) ?? 4 }))
    .sort((a, b) => (a.rank !== b.rank ? a.rank - b.rank : a.offset - b.offset))
    .map(x => x.item)
}

/** `![alt](path)` or `![alt](<path with spaces>)` → path */
export function parseImage(line: string): string | null {
  if (!line.startsWith('![') || !line.endsWith(')')) return null
  const mid = line.indexOf('](')
  if (mid < 0) return null
  let path = trimWS(line.slice(mid + 2, -1))
  if (path.startsWith('<') && path.endsWith('>')) path = path.slice(1, -1)
  return path || null
}

/** `- [name](path)` → attachment. Web links stay part of the notes. */
export function parseAttachment(line: string): Attachment | null {
  if (!line.startsWith('- [') || !line.endsWith(')')) return null
  const close = line.indexOf('](')
  if (close < 3) return null
  const name = line.slice(3, close)
  if (name.includes(']')) return null
  let path = trimWS(line.slice(close + 2, -1))
  if (path.startsWith('<') && path.endsWith('>')) path = path.slice(1, -1)
  if (!name || !path || path.includes('://') || path.startsWith('mailto:')) return null
  return { name, path }
}

export function linkText(name: string): string {
  return singleLine(name).replaceAll('[', '(').replaceAll(']', ')')
}

export function imageLink(path: string): string {
  return /[ ()]/.test(path) ? `<${path}>` : path
}

/** Strips the indentation that marks a line as belonging to a todo. */
export function dedent(line: string): string {
  if (line.startsWith('\t')) return line.slice(1)
  if (line.startsWith('  ')) return line.slice(2)
  return line.startsWith(' ') ? line.slice(1) : line
}

/** Swift's `.newlines` character set. */
const NEWLINES = new RegExp('\\r\\n|[\\n\\r\\v\\f\\x85\\u2028\\u2029]')

export function singleLine(text: string): string {
  return text
    .split(NEWLINES)
    .map(trimWS)
    .filter(s => s !== '')
    .join(' ')
}
