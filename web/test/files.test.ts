// SPDX-FileCopyrightText: 2026 Christopher De Nicolo
//
// SPDX-License-Identifier: MIT

import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { emptyTodo } from '../shared/codec'
import { TodoFiles } from '../server/files'

async function setup(name = 'Todos.md') {
  const dir = await mkdtemp(join(tmpdir(), 'files-'))
  return { dir, files: new TodoFiles(join(dir, name)) }
}

test('folder names follow the todo file, spaces become dashes', async () => {
  expect((await setup()).files.imagesFolder).toBe('Todos-images')
  const { files } = await setup('My Todos.md')
  expect(files.imagesFolder).toBe('My-Todos-images')
  expect(files.filesFolder).toBe('My-Todos-files')
})

test('storeImage writes <8 hex>.<ext> into the images folder', async () => {
  const { dir, files } = await setup()
  const path = await files.storeImage(Buffer.from('png'), 'PNG')
  expect(path).toMatch(/^Todos-images\/[0-9a-f]{8}\.png$/)
  expect(await readFile(join(dir, path), 'utf8')).toBe('png')
  expect(await files.storeImage(Buffer.from('x'), '../../sh')).toMatch(/^Todos-images\/[0-9a-f]{8}\.png$/)
})

test('storeAttachment keeps the name and numbers duplicates', async () => {
  const { files } = await setup()
  expect(await files.storeAttachment(Buffer.from('1'), 'Report.pdf')).toEqual({ name: 'Report.pdf', path: 'Todos-files/Report.pdf' })
  expect(await files.storeAttachment(Buffer.from('2'), 'Report.pdf')).toEqual({ name: 'Report.pdf', path: 'Todos-files/Report 2.pdf' })
  expect(await files.storeAttachment(Buffer.from('3'), 'Report.pdf')).toEqual({ name: 'Report.pdf', path: 'Todos-files/Report 3.pdf' })
  expect((await files.storeAttachment(Buffer.from('4'), 'Makefile')).path).toBe('Todos-files/Makefile')
  expect((await files.storeAttachment(Buffer.from('5'), 'Makefile')).path).toBe('Todos-files/Makefile 2')
})

test('storeAttachment never writes outside the files folder', async () => {
  const { dir, files } = await setup()
  for (const evil of ['../../evil', '/etc/passwd', 'a/../../b', '..\\..\\win', '%2e%2e%2fenc']) {
    const stored = await files.storeAttachment(Buffer.from('x'), evil)
    expect(stored.path.startsWith('Todos-files/'), evil).toBe(true)
    expect(stored.path.slice('Todos-files/'.length)).not.toMatch(/[/\\]/)
    expect(files.resolve(stored.path)).toBe(join(dir, stored.path))
  }
  for (const bad of ['', '.', '..', '../..']) {
    await expect(files.storeAttachment(Buffer.from('x'), bad)).rejects.toThrow()
  }
})

test('resolve refuses paths outside the todo folder and inside .git', async () => {
  const { dir, files } = await setup()
  expect(files.resolve('Todos-images/a.png')).toBe(join(dir, 'Todos-images/a.png'))
  expect(files.resolve('Todos-images/a%20b.png')).toBe(join(dir, 'Todos-images/a b.png'))
  for (const bad of ['../x', '/etc/passwd', '%2e%2e/x', 'Todos-images/../../x', '~/x', '.git/config', 'sub/.git/HEAD', '']) {
    expect(files.resolve(bad), bad).toBeNull()
  }
})

test('deleteUnused removes only unreferenced copies inside its own folders', async () => {
  const { dir, files } = await setup()
  const kept = await files.storeImage(Buffer.from('a'), 'png')
  const gone = await files.storeImage(Buffer.from('b'), 'png')
  const doc = await files.storeAttachment(Buffer.from('c'), 'doc.pdf')
  await mkdir(join(dir, 'elsewhere'))
  await writeFile(join(dir, 'elsewhere/hand.png'), 'x')
  const user = { ...emptyTodo('other'), images: [kept] }
  await files.deleteUnused([kept, gone, doc.path, 'elsewhere/hand.png', '../outside.png'], [user])
  expect(existsSync(join(dir, kept))).toBe(true)
  expect(existsSync(join(dir, gone))).toBe(false)
  expect(existsSync(join(dir, doc.path))).toBe(false)
  expect(existsSync(join(dir, 'elsewhere/hand.png'))).toBe(true)
})
