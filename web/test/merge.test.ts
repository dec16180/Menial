// SPDX-FileCopyrightText: 2026 Christopher De Nicolo
//
// SPDX-License-Identifier: MIT

import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { parse, serialize } from '../shared/codec'
import { mergeTodos } from '../shared/merge'

const mergeDir = join(__dirname, 'vectors/merge')
const codecDir = join(__dirname, 'vectors/codec')
const read = (...p: string[]) => readFileSync(join(...p), 'utf8')

describe('merge vectors', () => {
  for (const name of readdirSync(mergeDir)) {
    test(name, () => {
      const r = (f: string) => read(mergeDir, name, f + '.md')
      expect(mergeTodos(r('base'), r('current'), r('other'))).toBe(r('expected'))
    })
  }
})

test('merging a file with itself equals serialize(parse(x))', () => {
  for (const f of readdirSync(codecDir).filter(f => f.endsWith('.md') && !f.endsWith('.swift.md'))) {
    const x = read(codecDir, f)
    expect(mergeTodos(x, x, x), f).toBe(serialize(parse(x)))
  }
})

test('swapping sides only changes who wins a real collision', () => {
  const r = (f: string) => read(mergeDir, 'toggle-vs-edit-neighbour', f + '.md')
  expect(mergeTodos(r('base'), r('other'), r('current'))).toBe(r('expected'))
})

describe('inputs that do not parse sanely', () => {
  const garbage = 'Not a todo file\n  - [ ] indented task without a parent\n'
  test('returns null so git falls back to a normal conflict', () => {
    expect(mergeTodos('# Todos\n\n- [ ] a\n', '# Todos\n\n- [ ] a\n', garbage)).toBeNull()
    expect(mergeTodos(garbage, '# Todos\n\n- [ ] a\n', '# Todos\n\n- [ ] a\n')).toBeNull()
  })
  test('empty files and files without task lines are fine', () => {
    expect(mergeTodos('', '# Todos\n\n- [ ] a\n', '')).toBe('# Todos\n\n- [ ] a\n')
    expect(mergeTodos('# Todos\n', 'just prose\n', '# Todos\n\n- [ ] b\n')).toBe('# Todos\n\n- [ ] b\n')
  })
})
