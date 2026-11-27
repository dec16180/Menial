// SPDX-FileCopyrightText: 2026 Christopher De Nicolo
//
// SPDX-License-Identifier: MIT

// The todo list and every change to it, as in Menial's TodoStore. Each change
// rewrites the whole file and records a commit message in Menial's wording.

import { EventEmitter } from 'node:events'
import { readFile, rename, writeFile } from 'node:fs/promises'
import { basename, dirname, extname, join } from 'node:path'
import { emptyTodo, newId, parse, reminderTag, serialize, singleLine, splitTags } from '../shared/codec'
import type { Attachment, Priority, Subtask, TodoItem } from '../shared/types'
import type { TodoFiles } from './files'
import { pair, sameSubtask, sameTodo } from '../shared/merge'

/** A todo or subtask id that isn't in the list (any more). */
export class UnknownTodo extends Error {
  constructor(id: string) {
    super(`No todo with id ${id}`)
  }
}

export type Record = (change: string, key?: string) => void
export interface Upload {
  data: Buffer
  name: string
}

const RENAME_BURST_MS = 10_000

export class Store extends EventEmitter {
  items: TodoItem[] = []
  loadFailed = false
  loadError: string | null = null
  readonly fileName: string

  private queue: Promise<unknown> = Promise.resolve()
  private renameBursts = new Map<string, { origin: string; last: number }>()
  /** Copies that may have become unused; removed after the next sync (see exclusive). */
  private unused = new Set<string>()

  constructor(
    readonly todoFile: string,
    readonly files: TodoFiles,
    private readonly record: Record,
    private readonly options: { deferCleanup?: boolean } = {},
  ) {
    super()
    this.fileName = basename(todoFile)
  }

  /** Reads the file again, keeping ids of todos that are still there. */
  load(): Promise<void> {
    return this.serial(() => this.read())
  }

  /**
   * Runs `work` (a git pull, say) while no change writes the file. When it answers
   * that the file changed, the list is read again before the next change applies.
   * Then copies that no todo uses any more are removed.
   */
  exclusive(work: () => Promise<boolean>): Promise<void> {
    return this.serial(async () => {
      if (await work()) await this.read()
      if (!this.unused.size || this.loadFailed) return
      const paths = [...this.unused]
      this.unused.clear()
      if (await this.files.deleteUnused(paths, this.items)) this.record('Remove unused files')
    })
  }

  private async read(): Promise<void> {
    {
      try {
        const text = await readFile(this.todoFile, 'utf8')
        this.items = this.carryOverIds(parse(text))
        this.loadFailed = false
        this.loadError = null
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
          this.items = []
          this.loadFailed = false
          this.loadError = null
        } else {
          // Never overwrite a file we couldn't read.
          this.loadFailed = true
          this.loadError = `Couldn't read ${this.fileName}: ${(error as Error).message}`
        }
      }
      this.emit('change')
    }
  }

  // MARK: - Editing

  add(raw: string): Promise<void> {
    return this.edit(async () => {
      // Typing "Pay rent !1 @2026-11-02" sets the priority and the reminder.
      const { text, priority, reminder } = splitTags(singleLine(raw))
      if (!text) return
      this.items.unshift({ ...emptyTodo(text), priority, reminder })
      await this.save(`Add “${text}”`)
    })
  }

  toggle(id: string): Promise<void> {
    return this.mutate(id, item => (item.done ? 'Reopen' : 'Complete'), item => {
      item.done = !item.done
    })
  }

  rename(id: string, raw: string): Promise<void> {
    return this.edit(async () => {
      const { text, priority, reminder } = splitTags(singleLine(raw))
      const item = this.find(id)
      if (!text) return
      // Titles save while typing; remember the title from before this burst of typing
      // so the commit says “Rename “old” to “new”” once.
      const now = Date.now()
      const burst = this.renameBursts.get(id) ?? { origin: item.text, last: now }
      if (now - burst.last > RENAME_BURST_MS) burst.origin = item.text
      burst.last = now
      this.renameBursts.set(id, burst)

      item.text = text
      if (priority) item.priority = priority
      if (reminder) item.reminder = reminder
      await this.save(`Rename “${burst.origin}” to “${text}”`, `rename:${id}`)
    })
  }

  setPriority(id: string, priority: Priority | null): Promise<void> {
    return this.edit(async () => {
      const item = this.find(id)
      if (item.priority === priority) return
      const change = priority ? `Set priority ${priority} for` : 'Clear priority of'
      item.priority = priority
      await this.save(`${change} “${item.text}”`)
    })
  }

  setReminder(id: string, reminder: string | null): Promise<void> {
    return this.edit(async () => {
      const item = this.find(id)
      if (item.reminder === reminder) return
      item.reminder = reminder
      // Stepping through a date picker makes one commit message, not one per click.
      const change = reminder ? `Set reminder ${reminderTag(reminder)} for` : 'Clear reminder of'
      await this.save(`${change} “${item.text}”`, `reminder:${id}`)
    })
  }

  delete(id: string): Promise<void> {
    return this.edit(async () => {
      const item = this.find(id)
      this.items = this.items.filter(i => i.id !== id)
      await this.save(`Delete “${item.text}”`)
      await this.removeUnused(mediaPaths([item]))
    })
  }

  clearDone(): Promise<void> {
    return this.edit(async () => {
      const done = this.items.filter(i => i.done)
      if (!done.length) return
      this.items = this.items.filter(i => !i.done)
      await this.save(`Clear ${done.length} done todo${done.length === 1 ? '' : 's'}`)
      await this.removeUnused(mediaPaths(done))
    })
  }

  // MARK: - Details

  setNotes(id: string, notes: string): Promise<void> {
    return this.edit(async () => {
      const item = this.find(id)
      if (item.notes === notes) return
      const before = item.text
      item.notes = notes
      await this.save(`Edit notes of “${before}”`)
    })
  }

  addSubtask(id: string, raw: string): Promise<void> {
    const text = singleLine(raw)
    if (!text) return this.edit(async () => void this.find(id))
    return this.mutate(id, 'Add subtask to', item => {
      item.subtasks.push({ id: newId(), text, done: false })
    })
  }

  toggleSubtask(id: string, subId: string): Promise<void> {
    return this.mutateSubtask(id, subId, 'Check off subtask of', sub => {
      sub.done = !sub.done
    })
  }

  renameSubtask(id: string, subId: string, raw: string): Promise<void> {
    const text = singleLine(raw)
    return this.mutateSubtask(id, subId, 'Edit subtask of', sub => {
      if (text) sub.text = text
    })
  }

  deleteSubtask(id: string, subId: string): Promise<void> {
    return this.mutate(id, 'Delete subtask of', item => {
      if (!item.subtasks.some(s => s.id === subId)) throw new UnknownTodo(subId)
      item.subtasks = item.subtasks.filter(s => s.id !== subId)
    })
  }

  // MARK: - Images and attachments

  addImages(id: string, uploads: Upload[]): Promise<void> {
    return this.edit(async () => {
      this.find(id)
      const paths: string[] = []
      for (const upload of uploads) paths.push(await this.files.storeImage(upload.data, extname(upload.name).slice(1)))
      if (!paths.length) return
      const item = this.find(id)
      const before = item.text
      item.images.push(...paths)
      await this.save(`Add image to “${before}”`)
    })
  }

  removeImage(id: string, path: string): Promise<void> {
    return this.edit(async () => {
      const item = this.find(id)
      if (!item.images.includes(path)) return
      item.images = item.images.filter(p => p !== path)
      await this.save(`Remove image from “${item.text}”`)
      await this.removeUnused([path])
    })
  }

  addAttachments(id: string, uploads: Upload[]): Promise<void> {
    return this.edit(async () => {
      this.find(id)
      const added: Attachment[] = []
      for (const upload of uploads) added.push(await this.files.storeAttachment(upload.data, upload.name))
      if (!added.length) return
      const item = this.find(id)
      const label = added.length === 1 ? `“${added[0].name}”` : `${added.length} files`
      item.attachments.push(...added)
      await this.save(`Attach ${label} to “${item.text}”`)
    })
  }

  removeAttachment(id: string, path: string): Promise<void> {
    return this.edit(async () => {
      const item = this.find(id)
      const attachment = item.attachments.find(a => a.path === path)
      if (!attachment) return
      item.attachments = item.attachments.filter(a => a !== attachment)
      await this.save(`Remove “${attachment.name}” from “${item.text}”`)
      await this.removeUnused([path])
    })
  }

  // MARK: - Internals

  private find(id: string): TodoItem {
    const item = this.items.find(i => i.id === id)
    if (!item) throw new UnknownTodo(id)
    return item
  }

  /** Runs `work` after every change queued before it, so writes never interleave. */
  private serial<T>(work: () => Promise<T>): Promise<T> {
    const next = this.queue.then(work, work)
    this.queue = next.catch(() => {})
    return next
  }

  /** A change to the list; refused up front when the file couldn't be read. */
  private edit<T>(work: () => Promise<T>): Promise<T> {
    return this.serial(async () => {
      if (this.loadFailed) throw new Error(`Not saving, because ${this.fileName} couldn't be read.`)
      return work()
    })
  }

  /** Applies `edit` to one todo and saves; `change` becomes “<change> “<todo>”” in the commit message. */
  private mutate(id: string, change: string | ((item: TodoItem) => string), edit: (item: TodoItem) => void): Promise<void> {
    return this.edit(async () => {
      const item = this.find(id)
      const before = item.text
      const verb = typeof change === 'string' ? change : change(item)
      edit(item)
      await this.save(`${verb} “${before}”`)
    })
  }

  private mutateSubtask(id: string, subId: string, change: string, edit: (sub: Subtask) => void): Promise<void> {
    return this.mutate(id, change, item => {
      const sub = item.subtasks.find(s => s.id === subId)
      if (!sub) throw new UnknownTodo(subId)
      edit(sub)
    })
  }

  /**
   * Removes copied images and files that no todo uses any more. With a git repository
   * this waits for the next sync: a merge may keep the todo that used them.
   */
  private async removeUnused(paths: string[]): Promise<void> {
    if (this.options.deferCleanup) paths.forEach(p => this.unused.add(p))
    else await this.files.deleteUnused(paths, this.items)
  }

  /** Writes the file atomically and records the change for git. */
  private async save(change: string, key?: string): Promise<void> {
    if (this.loadFailed) {
      throw new Error(`Not saving, because ${this.fileName} couldn't be read.`)
    }
    const tmp = join(dirname(this.todoFile), `.${this.fileName}.${process.pid}.tmp`)
    await writeFile(tmp, serialize(this.items))
    await rename(tmp, this.todoFile)
    this.record(change, key)
    this.emit('change')
  }

  /**
   * Keeps ids stable across reloads, so open details stay attached. Todos with the
   * same title are matched to an unchanged one first, so duplicates don't swap ids
   * when one of them moves (e.g. to Done).
   */
  private carryOverIds(parsed: TodoItem[]): TodoItem[] {
    const oldFor = invert(pair(this.items, parsed, t => t.text, sameTodo))
    return parsed.map((item, i) => {
      const oi = oldFor.get(i)
      if (oi === undefined) return item
      const old = this.items[oi]
      const subFor = invert(pair(old.subtasks, item.subtasks, s => s.text, sameSubtask))
      const subtasks = item.subtasks.map((sub, si) => {
        const os = subFor.get(si)
        return os === undefined ? sub : { ...sub, id: old.subtasks[os].id }
      })
      return { ...item, id: old.id, subtasks }
    })
  }

}

function invert(m: Map<number, number>): Map<number, number> {
  return new Map([...m].map(([k, v]) => [v, k]))
}

function mediaPaths(items: TodoItem[]): string[] {
  return items.flatMap(i => [...i.images, ...i.attachments.map(a => a.path)])
}
