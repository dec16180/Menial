// SPDX-FileCopyrightText: 2026 Christopher De Nicolo
//
// SPDX-License-Identifier: MIT

import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { TodoFiles } from '../server/files'
import { Store, UnknownTodo } from '../server/store'

async function setup(initial?: string) {
  const dir = await mkdtemp(join(tmpdir(), 'store-'))
  const file = join(dir, 'Todos.md')
  if (initial !== undefined) await writeFile(file, initial)
  const records: [string, string | undefined][] = []
  const store = new Store(file, new TodoFiles(file), (change, key) => records.push([change, key]))
  await store.load()
  const last = () => records[records.length - 1]
  const byText = (text: string) => store.items.find(i => i.text === text)!
  return { dir, file, store, records, last, byText, content: () => readFile(file, 'utf8') }
}

const FILE = '# Todos\n\n- [ ] Alpha\n- [ ] Beta !2\n\n## Done\n\n- [x] Gamma\n'

afterEach(() => vi.useRealTimers())

test('a missing file is an empty list; the first add creates it', async () => {
  const { store, content, last } = await setup()
  expect(store.items).toEqual([])
  await store.add('Pay rent !1 @2026-11-02')
  expect(store.items[0]).toMatchObject({ text: 'Pay rent', priority: 1, reminder: '2026-11-02T09:00' })
  expect(last()).toEqual(['Add “Pay rent”', undefined])
  expect(await content()).toBe('# Todos\n\n- [ ] Pay rent !1 @2026-11-02T09:00\n')
})

test('add puts the new todo first and ignores empty text', async () => {
  const { store, records } = await setup(FILE)
  await store.add('  New \n one ')
  expect(store.items[0].text).toBe('New one')
  await store.add('   ')
  expect(records).toHaveLength(1)
})

test('toggle completes and reopens', async () => {
  const { store, last, byText, content } = await setup(FILE)
  await store.toggle(byText('Alpha').id)
  expect(last()[0]).toBe('Complete “Alpha”')
  expect(await content()).toContain('- [x] Alpha')
  await store.toggle(byText('Alpha').id)
  expect(last()[0]).toBe('Reopen “Alpha”')
})

test('setPriority, and no record when unchanged', async () => {
  const { store, last, records, byText } = await setup(FILE)
  await store.setPriority(byText('Alpha').id, 2)
  expect(last()[0]).toBe('Set priority 2 for “Alpha”')
  await store.setPriority(byText('Alpha').id, 2)
  expect(records).toHaveLength(1)
  await store.setPriority(byText('Alpha').id, null)
  expect(last()[0]).toBe('Clear priority of “Alpha”')
})

test('setReminder records with a key so stepping makes one message', async () => {
  const { store, last, byText } = await setup(FILE)
  const id = byText('Alpha').id
  await store.setReminder(id, '2026-11-02T09:00')
  expect(last()).toEqual(['Set reminder @2026-11-02T09:00 for “Alpha”', `reminder:${id}`])
  await store.setReminder(id, null)
  expect(last()).toEqual(['Clear reminder of “Alpha”', `reminder:${id}`])
})

test('rename applies tags and keeps the burst origin for 10 s', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-11-24T10:00:00Z'))
  const { store, last, byText } = await setup(FILE)
  const id = byText('Alpha').id
  await store.rename(id, 'New title !2 @2026-11-03')
  expect(store.items.find(i => i.id === id)).toMatchObject({ text: 'New title', priority: 2, reminder: '2026-11-03T09:00' })
  expect(last()).toEqual(['Rename “Alpha” to “New title”', `rename:${id}`])
  vi.setSystemTime(new Date('2026-11-24T10:00:05Z'))
  await store.rename(id, 'Newer')
  expect(last()).toEqual(['Rename “Alpha” to “Newer”', `rename:${id}`])
  vi.setSystemTime(new Date('2026-11-24T10:00:30Z'))
  await store.rename(id, 'Newest')
  expect(last()).toEqual(['Rename “Newer” to “Newest”', `rename:${id}`])
})

test('delete removes the todo and its copied image', async () => {
  const { store, last, byText, dir } = await setup(FILE)
  const id = byText('Alpha').id
  await store.addImages(id, [{ data: Buffer.from('img'), name: 'shot.png' }])
  const [image] = store.items.find(i => i.id === id)!.images
  expect(last()[0]).toBe('Add image to “Alpha”')
  expect(existsSync(join(dir, image))).toBe(true)
  await store.delete(id)
  expect(last()[0]).toBe('Delete “Alpha”')
  expect(existsSync(join(dir, image))).toBe(false)
})

test('clearDone counts todos', async () => {
  const one = await setup(FILE)
  await one.store.clearDone()
  expect(one.last()[0]).toBe('Clear 1 done todo')
  const two = await setup(FILE + '- [x] Delta\n')
  await two.store.clearDone()
  expect(two.last()[0]).toBe('Clear 2 done todos')
  expect(two.store.items.map(i => i.text)).toEqual(['Alpha', 'Beta'])
})

test('notes and subtasks', async () => {
  const { store, last, byText, records } = await setup(FILE)
  const id = byText('Alpha').id
  await store.setNotes(id, 'Some notes')
  expect(last()[0]).toBe('Edit notes of “Alpha”')
  await store.setNotes(id, 'Some notes')
  const count = records.length
  await store.addSubtask(id, 'Step one')
  expect(last()[0]).toBe('Add subtask to “Alpha”')
  expect(records).toHaveLength(count + 1)
  const sid = byText('Alpha').subtasks[0].id
  await store.toggleSubtask(id, sid)
  expect(last()[0]).toBe('Check off subtask of “Alpha”')
  expect(byText('Alpha').subtasks[0].done).toBe(true)
  await store.renameSubtask(id, sid, 'Step 1')
  expect(last()[0]).toBe('Edit subtask of “Alpha”')
  await store.deleteSubtask(id, sid)
  expect(last()[0]).toBe('Delete subtask of “Alpha”')
  await expect(store.toggleSubtask(id, 'nope')).rejects.toBeInstanceOf(UnknownTodo)
})

test('attachments', async () => {
  const { store, last, byText, dir } = await setup(FILE)
  const id = byText('Alpha').id
  await store.addAttachments(id, [{ data: Buffer.from('a'), name: 'a.pdf' }])
  expect(last()[0]).toBe('Attach “a.pdf” to “Alpha”')
  await store.addAttachments(id, [{ data: Buffer.from('b'), name: 'b.pdf' }, { data: Buffer.from('c'), name: 'c.pdf' }])
  expect(last()[0]).toBe('Attach 2 files to “Alpha”')
  const [first] = byText('Alpha').attachments
  await store.removeAttachment(id, first.path)
  expect(last()[0]).toBe('Remove “a.pdf” from “Alpha”')
  expect(existsSync(join(dir, first.path))).toBe(false)
  const image = (await store.addImages(id, [{ data: Buffer.from('i'), name: 'x.jpg' }]), byText('Alpha').images[0])
  await store.removeImage(id, image)
  expect(last()[0]).toBe('Remove image from “Alpha”')
})

test('duplicate titles: each id edits its own todo, ids survive a reload', async () => {
  const { store, byText, content } = await setup('# Todos\n\n- [ ] Call mom\n- [ ] Call mom\n')
  const [first, second] = store.items.map(i => i.id)
  await store.setPriority(second, 3)
  expect(store.items.map(i => i.priority)).toEqual([null, 3])
  await store.load()
  // The file lists the one with priority first; each keeps its own id.
  expect(await content()).toBe('# Todos\n\n- [ ] Call mom !3\n- [ ] Call mom\n')
  expect(store.items.find(i => i.id === second)!.priority).toBe(3)
  expect(store.items.find(i => i.id === first)!.priority).toBeNull()
  expect(byText('Call mom')).toBeDefined()
})

test('a reload keeps todo and subtask ids by title', async () => {
  const { store, file } = await setup('# Todos\n\n- [ ] A\n  - [ ] s\n- [ ] B\n')
  const [a, b] = store.items
  await writeFile(file, '# Todos\n\n- [ ] New\n- [ ] B\n- [ ] A\n  - [ ] s\n')
  await store.load()
  expect(store.items.find(i => i.text === 'A')!.id).toBe(a.id)
  expect(store.items.find(i => i.text === 'A')!.subtasks[0].id).toBe(a.subtasks[0].id)
  expect(store.items.find(i => i.text === 'B')!.id).toBe(b.id)
})

test('unknown ids throw UnknownTodo', async () => {
  const { store } = await setup(FILE)
  await expect(store.toggle('missing')).rejects.toBeInstanceOf(UnknownTodo)
  await expect(store.delete('missing')).rejects.toBeInstanceOf(UnknownTodo)
})

test('an unreadable file is never overwritten', async () => {
  const { store, file } = await setup()
  await mkdir(file)
  await store.load()
  expect(store.loadFailed).toBe(true)
  await expect(store.add('x')).rejects.toThrow(/couldn't be read/)
})

test('changes emit a change event', async () => {
  const { store } = await setup(FILE)
  const seen: number[] = []
  store.on('change', () => seen.push(store.items.length))
  await store.add('x')
  await store.load()
  expect(seen).toEqual([4, 4])
})

test('concurrent mutations are applied one after another', async () => {
  const { store, content } = await setup(FILE)
  await Promise.all(['one', 'two', 'three'].map(t => store.add(t)))
  expect(store.items.slice(0, 3).map(i => i.text).sort()).toEqual(['one', 'three', 'two'])
  expect((await content()).match(/- \[ \]/g)).toHaveLength(5)
})

test('duplicate titles keep their ids when one moves to Done (review: id swap)', async () => {
  const { store } = await setup('# Todos\n\n- [ ] Call mom\n- [ ] Call mom\n')
  const [a, b] = store.items.map(i => i.id)
  await store.toggle(a) // file now lists the open one (b) first, the done one (a) under ## Done
  await store.load()
  expect(store.items.find(i => i.id === a)!.done).toBe(true)
  expect(store.items.find(i => i.id === b)!.done).toBe(false)
})

test('duplicate subtasks keep their ids by state first', async () => {
  const { store, file } = await setup('# Todos\n\n- [ ] A\n  - [ ] s\n  - [x] s\n')
  const [open, done] = store.items[0].subtasks.map(s => s.id)
  await writeFile(file, '# Todos\n\n- [ ] A\n  - [x] s\n  - [ ] s\n')
  await store.load()
  const subs = store.items[0].subtasks
  expect(subs.find(s => s.id === done)!.done).toBe(true)
  expect(subs.find(s => s.id === open)!.done).toBe(false)
})

describe('deferred cleanup (review: deleted todo kept by a merge)', () => {
  async function deferred() {
    const dir = await mkdtemp(join(tmpdir(), 'store-'))
    const file = join(dir, 'Todos.md')
    await writeFile(file, FILE)
    const records: string[] = []
    const store = new Store(file, new TodoFiles(file), c => records.push(c), { deferCleanup: true })
    await store.load()
    return { dir, file, store, records }
  }

  test('copies are removed after the next sync, not right away', async () => {
    const { dir, store, records } = await deferred()
    const id = store.items[0].id
    await store.addImages(id, [{ data: Buffer.from('i'), name: 'x.png' }])
    const [image] = store.items[0].images
    await store.delete(id)
    expect(existsSync(join(dir, image))).toBe(true)
    await store.exclusive(async () => false)
    expect(existsSync(join(dir, image))).toBe(false)
    expect(records.at(-1)).toBe('Remove unused files')
  })

  test('a copy the merged file still uses is kept', async () => {
    const { dir, file, store, records } = await deferred()
    const id = store.items[0].id
    await store.addImages(id, [{ data: Buffer.from('i'), name: 'x.png' }])
    const [image] = store.items[0].images
    await store.delete(id)
    const count = records.length
    // The pull brought the todo back (changed on the Mac), still with its image.
    await store.exclusive(async () => {
      await writeFile(file, `# Todos\n\n- [ ] Alpha\n\n  ![](${image})\n  notes from the Mac\n`)
      return true
    })
    expect(existsSync(join(dir, image))).toBe(true)
    expect(store.items[0].images).toEqual([image])
    expect(records).toHaveLength(count)
  })
})
