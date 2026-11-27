// SPDX-FileCopyrightText: 2026 Christopher De Nicolo
//
// SPDX-License-Identifier: MIT

import { readFileSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { DRIVER_COMMAND, git, gitStatus, makeRepo } from './helpers/repo'
import { runDriver } from '../server/merge-driver'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'

const vector = (f: string) => readFileSync(join(__dirname, 'vectors/merge/toggle-vs-edit-neighbour', f + '.md'), 'utf8')

async function scenario() {
  const repo = await makeRepo({ 'Todos.md': vector('base'), '.gitattributes': 'Todos.md merge=menial-todos\n' })
  const x = await repo.clone('x')
  const y = await repo.clone('y')
  await writeFile(join(x, 'Todos.md'), vector('current'))
  await git(x, 'commit', '-q', '-am', 'Complete “A”')
  await git(x, 'push', '-q')
  await writeFile(join(y, 'Todos.md'), vector('other'))
  await git(y, 'commit', '-q', '-am', 'Edit notes of “B”')
  return y
}

test('a rebase pull with the driver merges neighbouring edits', async () => {
  const y = await scenario()
  const code = await gitStatus(y, '-c', `merge.menial-todos.driver=${DRIVER_COMMAND}`, 'pull', '-q', '--rebase')
  expect(code).toBe(0)
  expect(await readFile(join(y, 'Todos.md'), 'utf8')).toBe(vector('expected'))
})

test('without the driver the same pull conflicts', async () => {
  const y = await scenario()
  expect(await gitStatus(y, 'pull', '-q', '--rebase')).not.toBe(0)
})

test('runDriver writes the merge into %A, or exits 1 for a mangled file', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'driver-'))
  const [o, a, b] = ['o', 'a', 'b'].map(n => join(dir, n))
  await writeFile(o, vector('base'))
  await writeFile(a, vector('current'))
  await writeFile(b, vector('other'))
  expect(runDriver([o, a, b])).toBe(0)
  expect(await readFile(a, 'utf8')).toBe(vector('expected'))
  await writeFile(b, '  - [ ] orphan\n')
  await writeFile(a, vector('current'))
  expect(runDriver([o, a, b])).toBe(1)
  expect(await readFile(a, 'utf8')).toBe(vector('current'))
  expect(runDriver([o, a])).toBe(2)
})
