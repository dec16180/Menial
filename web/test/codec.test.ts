// SPDX-FileCopyrightText: 2026 Christopher De Nicolo
//
// SPDX-License-Identifier: MIT

import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { parse, serialize, splitTags, parseReminder, parseAttachment, parseImage, byPriority, singleLine } from '../shared/codec'

const dir = join(__dirname, 'vectors/codec')
const read = (name: string) => readFileSync(join(dir, name), 'utf8')
const vectors = readdirSync(dir).filter(f => f.endsWith('.md') && !f.endsWith('.swift.md'))

/** Fields that matter for the file, without ids. */
const plain = (md: string) =>
  parse(md).map(({ id, subtasks, ...rest }) => ({ ...rest, subtasks: subtasks.map(({ id, ...s }) => s) }))

describe('parse', () => {
  test('basic.md', () => {
    expect(plain(read('basic.md'))).toEqual([
      { text: 'Book a dental cleaning for next week', done: false, priority: 1, reminder: null, images: [], attachments: [], notes: '', subtasks: [] },
      {
        text: 'Draft the Q4 budget proposal', done: false, priority: 2, reminder: '2026-11-02T09:00',
        subtasks: [{ text: "Export last year's numbers", done: true }, { text: 'List what changed', done: false }],
        images: ['Todos-images/1a2b3c4d.png'],
        attachments: [{ name: 'Budget 2025.xlsx', path: 'Todos-files/Budget 2025.xlsx' }],
        notes: 'Notes from the details window, as many lines\nand paragraphs as you like.',
      },
      { text: 'Renew passport', done: true, priority: null, reminder: null, images: [], attachments: [], notes: '', subtasks: [] },
    ])
  })

  test('tags.md', () => {
    expect(plain(read('tags.md')).map(i => [i.text, i.priority, i.reminder])).toEqual([
      ['Plain todo', null, null],
      ['Pay rent', 1, '2026-11-02T09:00'],
      ['Call bank', 3, '2026-12-24T14:30'],
      ['Impossible date @2026-02-30', null, null],
      ['Not a priority !4', null, null],
      ['!1', null, null],
      ['Leap day', null, '2028-02-29T08:15'],
    ])
  })

  test('notes.md keeps paragraphs, web links and tab-indented lines as notes', () => {
    const [trip, next] = plain(read('notes.md'))
    expect(trip.notes).toBe(
      'First paragraph line one\nline two\n\n\nSecond paragraph after two blanks\n- [site](https://example.com)\nTab indented note\n- [mail](mailto:a@example.com)',
    )
    expect(trip.attachments).toEqual([])
    expect(next.text).toBe('Next')
  })

  test('media.md (CRLF): images, an attachment named x, a subtask', () => {
    const [item] = plain(read('media.md'))
    expect(item.images).toEqual(['Todos-images/a b.png', 'Todos-images/c.jpg'])
    expect(item.attachments).toEqual([
      { name: 'x', path: 'Todos-files/x' },
      { name: 'Report (final).pdf', path: 'Todos-files/Report (final).pdf' },
    ])
    expect(item.subtasks).toEqual([{ text: 'real subtask', done: false }])
    expect(item.notes).toBe('')
  })

  test('messy.md', () => {
    expect(plain(read('messy.md')).map(i => [i.text, i.done, i.priority])).toEqual([
      ['Done with star', true, null],
      ['Open with plus', false, 2],
      ['Open dash', false, null],
      ['Open item under done heading', false, null],
      ['Really done', true, 1],
      ['two spaces after dash', false, null],
    ])
  })

  test('every item gets a distinct id', () => {
    const ids = parse(read('basic.md')).map(i => i.id)
    expect(new Set(ids).size).toBe(3)
    expect(ids.every(id => id.length > 0)).toBe(true)
  })
})

describe('serialize', () => {
  test('basic.md round-trips byte for byte', () => {
    expect(serialize(parse(read('basic.md')))).toBe(read('basic.md'))
  })

  test('serialize(parse(x)) is idempotent for every vector', () => {
    for (const f of vectors) {
      const once = serialize(parse(read(f)))
      expect(serialize(parse(once)), f).toBe(once)
    }
  })

  test('open items by priority, done ones under ## Done', () => {
    expect(serialize(parse(read('messy.md')))).toBe(
      [
        '# Todos', '',
        '- [ ] Open with plus !2',
        '- [ ] Open dash',
        '- [ ] Open item under done heading',
        '- [ ] two spaces after dash',
        '', '## Done', '',
        '- [x] Done with star',
        '- [x] Really done !1',
        '',
      ].join('\n'),
    )
  })

  test('tags are written priority first, then the full reminder', () => {
    expect(serialize(parse(read('tags.md')))).toBe(
      [
        '# Todos', '',
        '- [ ] Pay rent !1 @2026-11-02T09:00',
        '- [ ] Call bank !3 @2026-12-24T14:30',
        '- [ ] Plain todo',
        '- [ ] Impossible date @2026-02-30',
        '- [ ] Not a priority !4',
        '- [ ] !1',
        '- [ ] Leap day @2028-02-29T08:15',
        '',
      ].join('\n'),
    )
  })

  test('media.md is written with LF, angle brackets for spaces and parentheses, alt text dropped', () => {
    expect(serialize(parse(read('media.md')))).toBe(
      [
        '# Todos', '',
        '- [ ] Media todo',
        '  - [ ] real subtask',
        '',
        '  ![](<Todos-images/a b.png>)',
        '  ![](Todos-images/c.jpg)',
        '  - [x](Todos-files/x)',
        '  - [Report (final).pdf](<Todos-files/Report (final).pdf>)',
        '',
      ].join('\n'),
    )
  })

  test('an empty list is just the heading', () => {
    expect(serialize([])).toBe('# Todos\n\n')
  })

  test('multi-line titles and brackets in attachment names are flattened', () => {
    const [item] = parse('- [ ] x\n')
    item.text = 'two\n  lines '
    item.attachments = [{ name: 'a [b].pdf', path: 'Todos-files/a [b].pdf' }]
    expect(serialize([item])).toBe('# Todos\n\n- [ ] two lines\n\n  - [a (b).pdf](<Todos-files/a [b].pdf>)\n')
  })
})

describe('helpers', () => {
  test('splitTags in either order', () => {
    expect(splitTags('Pay rent @2026-11-02 !1')).toEqual({ text: 'Pay rent', priority: 1, reminder: '2026-11-02T09:00' })
    expect(splitTags('Pay rent !1 @2026-11-02T10:05')).toEqual({ text: 'Pay rent', priority: 1, reminder: '2026-11-02T10:05' })
    expect(splitTags('Pay rent')).toEqual({ text: 'Pay rent', priority: null, reminder: null })
    expect(splitTags('!2')).toEqual({ text: '!2', priority: null, reminder: null })
  })

  test('parseReminder rejects bent dates and wrong shapes', () => {
    expect(parseReminder('@2026-11-02')).toBe('2026-11-02T09:00')
    expect(parseReminder('@2026-02-30')).toBeNull()
    expect(parseReminder('@2026-13-01')).toBeNull()
    expect(parseReminder('@2026-11-02T24:00')).toBeNull()
    expect(parseReminder('@2026-11-02T9:00')).toBeNull()
    expect(parseReminder('2026-11-02')).toBeNull()
    expect(parseReminder('@2027-02-29')).toBeNull()
  })

  test('parseAttachment ignores web links', () => {
    expect(parseAttachment('- [site](https://x.org)')).toBeNull()
    expect(parseAttachment('- [m](mailto:a@b)')).toBeNull()
    expect(parseAttachment('- [a]b](c)')).toBeNull()
    expect(parseAttachment('- [a](<b c>)')).toEqual({ name: 'a', path: 'b c' })
  })

  test('parseImage', () => {
    expect(parseImage('![](a.png)')).toBe('a.png')
    expect(parseImage('![](  )')).toBeNull()
  })

  test('byPriority is stable', () => {
    const xs = [{ p: null }, { p: 2 }, { p: 1 }, { p: 2 }, { p: null }].map((x, i) => ({ ...x, i }))
    expect(byPriority(xs, x => x.p as 1 | 2 | 3 | null).map(x => x.i)).toEqual([2, 1, 3, 0, 4])
  })

  test('singleLine', () => {
    expect(singleLine(' a \n\n b\r\nc ')).toBe('a b c')
  })
})
