// SPDX-FileCopyrightText: 2026 Christopher De Nicolo
//
// SPDX-License-Identifier: MIT

// Images and attachments copied next to the todo file, as Menial does:
// `<File>-images/<8 hex>.<ext>` and `<File>-files/<original name>`.

import { randomBytes } from 'node:crypto'
import { constants } from 'node:fs'
import { mkdir, unlink, writeFile } from 'node:fs/promises'
import { basename, dirname, extname, join, resolve, sep } from 'node:path'
import type { Attachment, TodoItem } from '../shared/types'

export class TodoFiles {
  readonly dir: string
  readonly imagesFolder: string
  readonly filesFolder: string

  constructor(todoFile: string) {
    this.dir = dirname(resolve(todoFile))
    const stem = basename(todoFile, extname(todoFile)).replaceAll(' ', '-')
    this.imagesFolder = `${stem}-images`
    this.filesFolder = `${stem}-files`
  }

  /** Stores image data under a random name and returns its path relative to the todo file. */
  async storeImage(data: Buffer, ext: string): Promise<string> {
    const clean = ext.toLowerCase().replace(/^\./, '')
    const name = `${randomBytes(4).toString('hex')}.${/^[a-z0-9]{1,8}$/.test(clean) ? clean : 'png'}`
    await mkdir(join(this.dir, this.imagesFolder), { recursive: true })
    await writeFile(join(this.dir, this.imagesFolder, name), data)
    return `${this.imagesFolder}/${name}`
  }

  /** Stores a file under its own name ("Report 2.pdf" if the name is taken). */
  async storeAttachment(data: Buffer, originalName: string): Promise<Attachment> {
    const name = safeName(originalName)
    const folder = join(this.dir, this.filesFolder)
    await mkdir(folder, { recursive: true })
    const ext = extname(name)
    const stem = ext ? name.slice(0, -ext.length) : name
    for (let n = 1; ; n++) {
      const candidate = n === 1 ? name : `${stem} ${n}${ext}`
      try {
        // 'wx' fails if the file exists, so two uploads can't take the same name.
        await writeFile(join(folder, candidate), data, { flag: constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY })
        return { name, path: `${this.filesFolder}/${candidate}` }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      }
    }
  }

  /**
   * The absolute path for a path from the Markdown file, or null when it would
   * leave the todo file's folder or point into git's own files.
   */
  resolve(relPath: string): string | null {
    let decoded: string
    try {
      decoded = decodeURIComponent(relPath)
    } catch {
      decoded = relPath
    }
    if (!decoded || decoded.startsWith('/') || decoded.startsWith('~') || decoded.includes('\0')) return null
    const absolute = resolve(this.dir, decoded)
    if (!absolute.startsWith(this.dir + sep)) return null
    const parts = absolute.slice(this.dir.length + 1).split(sep)
    if (parts.some(p => p === '.git' || p.startsWith('.git'))) return null
    return absolute
  }

  /**
   * Removes images and files that were copied in, once no todo refers to them any
   * more. Anything outside the two folders (files linked by hand) is never touched.
   * Returns how many files were removed.
   */
  async deleteUnused(paths: string[], items: TodoItem[]): Promise<number> {
    const folders = new Set([this.imagesFolder, this.filesFolder].map(f => join(this.dir, f)))
    const stillUsed = new Set(
      items.flatMap(i => [...i.images, ...i.attachments.map(a => a.path)]).map(p => this.resolve(p)),
    )
    let removed = 0
    for (const path of paths) {
      const absolute = this.resolve(path)
      if (!absolute || !folders.has(dirname(absolute)) || stillUsed.has(absolute)) continue
      if (await unlink(absolute).then(() => true, () => false)) removed++
    }
    return removed
  }
}

/** The last path component of an uploaded file's name; refuses names that aren't one. */
function safeName(original: string): string {
  let name = original
  try {
    name = decodeURIComponent(original)
  } catch {}
  name = basename(name.replaceAll('\\', '/')).replace(/[\0\r\n]/g, '').trim()
  if (!name || name === '.' || name === '..') throw new Error(`Not a usable file name: “${original}”`)
  return name
}
