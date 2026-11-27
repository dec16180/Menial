// SPDX-FileCopyrightText: 2026 Christopher De Nicolo
//
// SPDX-License-Identifier: MIT

// git merge driver for todo files: `node merge-driver.js %O %A %B`.
// Writes the todo-aware merge into %A and exits 0, or exits 1 so git falls back
// to a normal conflict when a file doesn't look like a todo file.

import { readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { mergeTodos } from '../shared/merge'

export function runDriver(argv: string[]): number {
  if (argv.length !== 3) {
    console.error('usage: merge-driver <base> <current> <other>')
    return 2
  }
  const [base, current, other] = argv
  try {
    const merged = mergeTodos(readFileSync(base, 'utf8'), readFileSync(current, 'utf8'), readFileSync(other, 'utf8'))
    if (merged === null) return 1
    writeFileSync(current, merged)
    return 0
  } catch (error) {
    console.error(`merge-driver: ${(error as Error).message}`)
    return 1
  }
}

const entry = process.argv[1]
if (entry && import.meta.url === pathToFileURL(realpathSync(entry)).href) {
  process.exit(runDriver(process.argv.slice(2)))
}
