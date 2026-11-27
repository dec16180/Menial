// SPDX-FileCopyrightText: 2026 Christopher De Nicolo
//
// SPDX-License-Identifier: MIT

// Menial (Swift) and the web server (TypeScript) edit the same file and merge it
// with the same rules. These tests run Menial's own code against the shared vectors.
// Build it first: `swift build` in the repository root (macOS only).

import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdtempSync, readFileSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parse, serialize } from '../shared/codec'

const menial = join(__dirname, '../../.build/debug/Menial')
const available = process.platform === 'darwin' && existsSync(menial)
const mergeDir = join(__dirname, 'vectors/merge')
const codecDir = join(__dirname, 'vectors/codec')

describe.skipIf(!available)('Menial (Swift) parity', () => {
  for (const name of readdirSync(mergeDir)) {
    test(`merge: ${name}`, () => {
      const dir = mkdtempSync(join(tmpdir(), 'parity-'))
      const current = join(dir, 'current')
      copyFileSync(join(mergeDir, name, 'current.md'), current)
      execFileSync('perl', ['-e', 'alarm 10; exec @ARGV', menial, '--merge-todos',
        join(mergeDir, name, 'base.md'), current, join(mergeDir, name, 'other.md')])
      expect(readFileSync(current, 'utf8')).toBe(readFileSync(join(mergeDir, name, 'expected.md'), 'utf8'))
    })
  }

  test('Menial refuses a mangled file with exit code 1', () => {
    const dir = mkdtempSync(join(tmpdir(), 'parity-'))
    const current = join(dir, 'current')
    copyFileSync(join(codecDir, 'basic.md'), current)
    copyFileSync(join(codecDir, 'basic.md'), join(dir, 'base'))
    require('node:fs').writeFileSync(join(dir, 'other'), '  - [ ] orphan\n')
    let code = 0
    try {
      execFileSync('perl', ['-e', 'alarm 10; exec @ARGV', menial, '--merge-todos', join(dir, 'base'), current, join(dir, 'other')])
    } catch (e) {
      code = (e as { status: number }).status
    }
    expect(code).toBe(1)
  })
})

describe('codec parity with Menial-generated files', () => {
  for (const f of readdirSync(codecDir).filter(f => f.endsWith('.md') && !f.endsWith('.swift.md'))) {
    const generated = join(codecDir, f.replace(/\.md$/, '.swift.md'))
    test.skipIf(!existsSync(generated))(f, () => {
      expect(serialize(parse(readFileSync(join(codecDir, f), 'utf8')))).toBe(readFileSync(generated, 'utf8'))
    })
  }
  test('every codec vector has a Menial-generated twin', () => {
    const inputs = readdirSync(codecDir).filter(f => f.endsWith('.md') && !f.endsWith('.swift.md'))
    expect(inputs.filter(f => !existsSync(join(codecDir, f.replace(/\.md$/, '.swift.md'))))).toEqual([])
  })
})
