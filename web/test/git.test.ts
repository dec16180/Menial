// SPDX-FileCopyrightText: 2026 Christopher De Nicolo
//
// SPDX-License-Identifier: MIT

import { readFileSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { GitSync } from '../server/git'
import { DRIVER_COMMAND, git, makeRepo } from './helpers/repo'

const vector = (f: string) => readFileSync(join(__dirname, 'vectors/merge/toggle-vs-edit-neighbour', f + '.md'), 'utf8')

async function setup(files: Record<string, string> = { 'Todos.md': vector('base') }) {
  const repo = await makeRepo(files)
  const cloneDir = join(repo.root, 'server')
  const make = () =>
    new GitSync({
      cloneDir,
      todoPath: 'Todos.md',
      folders: () => ['Todos-images', 'Todos-files'],
      driverCommand: DRIVER_COMMAND,
      commitDelayMs: 50,
    })
  const sync = make()
  await sync.init(repo.bare)
  const bareLog = () => git(repo.bare, 'log', '--format=%s', 'main')
  const settle = () => new Promise(r => setTimeout(r, 150)).then(() => sync.flush())
  return { repo, cloneDir, sync, make, bareLog, settle }
}

test('init clones and commits .gitattributes for the todo-aware merge', async () => {
  const { cloneDir, bareLog } = await setup()
  expect(await readFile(join(cloneDir, '.gitattributes'), 'utf8')).toBe('Todos.md merge=menial-todos\n')
  expect((await bareLog()).split('\n')[0]).toBe('Add todo-aware merging')
  expect(await git(cloneDir, 'config', 'merge.menial-todos.driver')).toBe(DRIVER_COMMAND)
})

test('init leaves an existing .gitattributes line alone', async () => {
  const { bareLog } = await setup({ 'Todos.md': vector('base'), '.gitattributes': '*.png binary\nTodos.md merge=menial-todos\n' })
  expect((await bareLog()).split('\n')[0]).toBe('Seed')
})

test('changes within the delay make one commit with a list of changes', async () => {
  const { cloneDir, sync, settle, bareLog, repo } = await setup()
  await writeFile(join(cloneDir, 'Todos.md'), vector('other'))
  sync.record('Add “a”')
  sync.record('Add “b”')
  sync.record('Add “c”')
  await settle()
  expect((await bareLog()).split('\n')[0]).toBe('Add “a” and 2 more changes')
  const body = await git(repo.bare, 'log', '-1', '--format=%b', 'main')
  expect(body).toBe('- Add “a”\n- Add “b”\n- Add “c”')
})

test('a keyed record replaces the earlier one; one change has no body', async () => {
  const { cloneDir, sync, settle, bareLog, repo } = await setup()
  await writeFile(join(cloneDir, 'Todos.md'), vector('other'))
  sync.record('Rename “A” to “B”', 'rename:1')
  sync.record('Rename “A” to “Bee”', 'rename:1')
  await settle()
  expect((await bareLog()).split('\n')[0]).toBe('Rename “A” to “Bee”')
  expect(await git(repo.bare, 'log', '-1', '--format=%b', 'main')).toBe('')
})

test('two different changes: “X and 1 more change”', async () => {
  const { cloneDir, sync, settle, bareLog } = await setup()
  await writeFile(join(cloneDir, 'Todos.md'), vector('other'))
  sync.record('Add “a”')
  sync.record('Delete “b”')
  await settle()
  expect((await bareLog()).split('\n')[0]).toBe('Add “a” and 1 more change')
})

test('only the todo file and its folders are committed', async () => {
  const { cloneDir, sync, settle, repo } = await setup()
  await writeFile(join(cloneDir, 'other.txt'), 'mine')
  await git(cloneDir, 'add', 'other.txt')
  await writeFile(join(cloneDir, 'Todos.md'), vector('other'))
  sync.record('Edit notes of “B”')
  await settle()
  expect(await git(repo.bare, 'show', '--name-only', '--format=', 'main')).toBe('Todos.md')
  expect(await git(cloneDir, 'diff', '--cached', '--name-only')).toBe('other.txt')
})

test('a push from the Mac is pulled and reported', async () => {
  const { repo, sync } = await setup()
  const mac = await repo.clone('mac')
  await writeFile(join(mac, 'Todos.md'), vector('current'))
  await git(mac, 'commit', '-q', '-am', 'Complete “A”')
  await git(mac, 'push', '-q')
  const pulled = new Promise(resolve => sync.once('pulled', resolve))
  await sync.pull()
  await pulled
  expect(sync.status.lastError).toBeNull()
})

test('neighbouring edits on both sides merge without a conflict branch', async () => {
  const { repo, cloneDir, sync, settle } = await setup()
  const mac = await repo.clone('mac')
  await writeFile(join(mac, 'Todos.md'), vector('current'))
  await git(mac, 'commit', '-q', '-am', 'Complete “A”')
  await git(mac, 'push', '-q')
  await writeFile(join(cloneDir, 'Todos.md'), vector('other'))
  sync.record('Edit notes of “B”')
  await settle()
  expect(sync.status.conflictBranch).toBeNull()
  expect(await git(repo.bare, 'show', 'main:Todos.md')).toBe(vector('expected').trimEnd())
})

test('a real conflict saves the web change on a branch and resets to upstream', async () => {
  const { repo, cloneDir, sync, settle } = await setup()
  const mac = await repo.clone('mac')
  await writeFile(join(mac, 'Todos.md'), '  - [ ] mangled\n')
  await git(mac, 'commit', '-q', '-am', 'Mangle')
  await git(mac, 'push', '-q')
  await writeFile(join(cloneDir, 'Todos.md'), vector('other'))
  sync.record('Edit notes of “B”')
  await settle()
  const branch = sync.status.conflictBranch
  expect(branch).toMatch(/^menial-web\/conflict-\d{8}-\d{6}$/)
  expect(await git(repo.bare, 'log', '-1', '--format=%s', branch!)).toBe('Edit notes of “B”')
  expect(await git(cloneDir, 'rev-parse', 'HEAD')).toBe(await git(cloneDir, 'rev-parse', '@{upstream}'))
  expect(await readFile(join(cloneDir, 'Todos.md'), 'utf8')).toBe('  - [ ] mangled\n')
  expect(await git(cloneDir, 'status', '--porcelain')).toBe('')
})

test('a restart commits changes left uncommitted', async () => {
  const { cloneDir, make, bareLog } = await setup()
  await writeFile(join(cloneDir, 'Todos.md'), vector('other'))
  const again = make()
  await again.init('unused-because-clone-exists')
  expect((await bareLog()).split('\n')[0]).toBe('Save uncommitted changes')
})

test('the first push publishes a branch without upstream', async () => {
  const { repo, cloneDir, sync, settle } = await setup()
  await git(cloneDir, 'checkout', '-q', '-b', 'side')
  await writeFile(join(cloneDir, 'Todos.md'), vector('other'))
  sync.record('Edit notes of “B”')
  await settle()
  expect(await git(repo.bare, 'log', '-1', '--format=%s', 'side')).toBe('Edit notes of “B”')
})

describe('working with the store (review: pull vs. edits)', () => {
  test('a pull runs inside withFile and reports that the file moved', async () => {
    const repo = await makeRepo({ 'Todos.md': vector('base') })
    const calls: boolean[] = []
    const sync = new GitSync({
      cloneDir: join(repo.root, 'server'), todoPath: 'Todos.md', folders: () => [], driverCommand: DRIVER_COMMAND, commitDelayMs: 50,
      withFile: async work => void calls.push(await work()),
    })
    await sync.init(repo.bare)
    calls.length = 0
    const mac = await repo.clone('mac')
    await writeFile(join(mac, 'Todos.md'), vector('current'))
    await git(mac, 'commit', '-q', '-am', 'Complete “A”')
    await git(mac, 'push', '-q')
    await sync.pull()
    expect(calls).toEqual([true])
  })

  test('an edit made during a pull lands after the reload and keeps the Mac change', async () => {
    const { TodoFiles } = await import('../server/files')
    const { Store } = await import('../server/store')
    const repo = await makeRepo({ 'Todos.md': vector('base') })
    const cloneDir = join(repo.root, 'server')
    let store!: InstanceType<typeof Store>
    let edit: Promise<void> | null = null
    const sync = new GitSync({
      cloneDir, todoPath: 'Todos.md', folders: () => [], driverCommand: DRIVER_COMMAND, commitDelayMs: 50,
      withFile: async work => void (!store ? await work() : await store.exclusive(async () => {
        // The user adds a todo while git is working on the file.
        edit ??= store.add('Added during the pull')
        return work()
      })),
    })
    await sync.init(repo.bare)
    store = new Store(join(cloneDir, 'Todos.md'), new TodoFiles(join(cloneDir, 'Todos.md')), (c, k) => sync.record(c, k))
    await store.load()
    const mac = await repo.clone('mac')
    await writeFile(join(mac, 'Todos.md'), vector('current'))
    await git(mac, 'commit', '-q', '-am', 'Complete “A”')
    await git(mac, 'push', '-q')
    await sync.pull()
    await edit
    expect(store.items.find(i => i.text === 'A')?.done).toBe(true)
    expect(store.items[0].text).toBe('Added during the pull')
    await new Promise(r => setTimeout(r, 150))
    await sync.flush()
    const remote = await git(repo.bare, 'show', 'main:Todos.md')
    expect(remote).toContain('- [ ] Added during the pull')
    expect(remote).toContain('- [x] A')
  })

  test('uncommitted changes go onto the conflict branch, not lost by the reset', async () => {
    const { repo, cloneDir, sync } = await setup()
    const mac = await repo.clone('mac')
    await writeFile(join(mac, 'Todos.md'), '  - [ ] mangled\n')
    await git(mac, 'commit', '-q', '-am', 'Mangle')
    await git(mac, 'push', '-q')
    await writeFile(join(cloneDir, 'Todos.md'), vector('other')) // written, not yet committed
    await sync.pull()
    const branch = sync.status.conflictBranch!
    expect(branch).toMatch(/^menial-web\/conflict-/)
    expect(await git(repo.bare, 'show', `${branch}:Todos.md`)).toBe(vector('other').trimEnd())
  })
})
