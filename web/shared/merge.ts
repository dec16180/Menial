// SPDX-FileCopyrightText: 2026 Christopher De Nicolo
//
// SPDX-License-Identifier: MIT

// A three-way merge of todo files that works todo by todo instead of line by line.
// Menial has the same merge in Sources/Menial/TodoMerge.swift; both must give the
// same result for the vectors in web/test/vectors/merge.
//
// git calls it with base (%O), current (%A) and other (%B). During `pull --rebase`,
// current is the upstream and other is the local commit being replayed, so other is
// the newer edit and wins when both sides changed the same field.

import { parse, serialize } from './codec'
import type { Attachment, Subtask, TodoItem } from './types'

/** Returns the merged file, or null when an input doesn't look like a todo file. */
export function mergeTodos(base: string, current: string, other: string): string | null {
  if (![base, current, other].every(parsesSanely)) return null
  const O = parse(base)
  const A = parse(current)
  const B = parse(other)

  const oa = pair(O, A, t => t.text, sameTodo)
  const ob = pair(O, B, t => t.text, sameTodo)
  const aBase = invert(oa)
  const bBase = invert(ob)

  // Todos added on both sides with the same title are one todo.
  const aNew = A.map((_, i) => i).filter(i => !aBase.has(i))
  const bNew = B.map((_, i) => i).filter(i => !bBase.has(i))
  const newPairs = pair(aNew.map(i => A[i]), bNew.map(i => B[i]), t => t.text, sameTodo)
  const bNewToA = new Map([...newPairs].map(([ai, bi]) => [bNew[bi], aNew[ai]]))
  const aNewPaired = new Set([...newPairs.keys()].map(ai => aNew[ai]))

  const result: TodoItem[] = []
  B.forEach((b, j) => {
    const oi = bBase.get(j)
    if (oi !== undefined) {
      const o = O[oi]
      const ai = oa.get(oi)
      if (ai !== undefined) result.push(mergeTodo(o, A[ai], b))
      else if (!sameTodo(o, b)) result.push(b) // deleted in current, but changed in other: keep
    } else {
      const ai = bNewToA.get(j)
      result.push(ai !== undefined ? mergeTodo(blank(b.text), A[ai], b) : b)
    }
  })

  const top: TodoItem[] = []
  A.forEach((a, i) => {
    const oi = aBase.get(i)
    if (oi !== undefined) {
      // Deleted in other, but changed in current: keep.
      if (!ob.has(oi) && !sameTodo(O[oi], a)) result.push(a)
    } else if (!aNewPaired.has(i)) {
      top.push(a) // new todos go to the top, as Menial adds them
    }
  })

  return serialize([...top, ...result])
}

/** False for text with task lines that parse to no todos at all, e.g. a mangled file. */
function parsesSanely(text: string): boolean {
  if (!text.trim()) return true
  return parse(text).length > 0 || !/^\s*[-*+]\s+\[[ xX]\]/m.test(text)
}

function blank(text: string): TodoItem {
  return { id: '', text, done: false, priority: null, reminder: null, subtasks: [], images: [], attachments: [], notes: '' }
}

function mergeTodo(o: TodoItem, a: TodoItem, b: TodoItem): TodoItem {
  const pick = <T>(x: T, y: T, z: T) => (z !== x ? z : y)
  return {
    id: b.id,
    text: b.text,
    done: pick(o.done, a.done, b.done),
    priority: pick(o.priority, a.priority, b.priority),
    reminder: pick(o.reminder, a.reminder, b.reminder),
    notes: a.notes === o.notes ? b.notes : b.notes === o.notes || a.notes === b.notes ? a.notes : `${b.notes}\n\n${a.notes}`,
    subtasks: mergeList(o.subtasks, a.subtasks, b.subtasks, s => s.text, sameSubtask,
      (x, y, z) => ({ ...z, done: pick(x.done, y.done, z.done) })),
    images: mergeList(o.images, a.images, b.images, s => s, (x, y) => x === y, (_x, _y, z) => z),
    attachments: mergeList(o.attachments, a.attachments, b.attachments, f => f.path, sameAttachment,
      (x, y, z) => ({ ...z, name: pick(x.name, y.name, z.name) })),
  }
}

/**
 * Three-way merge of a list such as subtasks: additions from both sides are kept,
 * removals apply unless the other side changed the entry. Order follows `b`, with
 * `a`'s additions appended.
 */
function mergeList<T>(
  o: T[], a: T[], b: T[], key: (t: T) => string, same: (x: T, y: T) => boolean, merge: (o: T, a: T, b: T) => T,
): T[] {
  const oa = pair(o, a, key, same)
  const ob = pair(o, b, key, same)
  const aBase = invert(oa)
  const bBase = invert(ob)
  const aNew = a.map((_, i) => i).filter(i => !aBase.has(i))
  const bNew = b.map((_, i) => i).filter(i => !bBase.has(i))
  const newPairs = pair(aNew.map(i => a[i]), bNew.map(i => b[i]), key, same)
  const aNewPaired = new Set([...newPairs.keys()].map(ai => aNew[ai]))

  const out: T[] = []
  b.forEach((y, j) => {
    const oi = bBase.get(j)
    if (oi === undefined) return void out.push(y)
    const ai = oa.get(oi)
    if (ai !== undefined) out.push(merge(o[oi], a[ai], y))
    else if (!same(o[oi], y)) out.push(y)
  })
  a.forEach((x, i) => {
    const oi = aBase.get(i)
    if (oi !== undefined) {
      if (!ob.has(oi) && !same(o[oi], x)) out.push(x)
    } else if (!aNewPaired.has(i)) {
      out.push(x)
    }
  })
  return out
}

/**
 * Matches entries of `xs` to entries of `ys` with the same key: equal entries first,
 * then the rest in order. Returns index in xs → index in ys.
 */
export function pair<T>(xs: T[], ys: T[], key: (t: T) => string, same: (x: T, y: T) => boolean): Map<number, number> {
  const result = new Map<number, number>()
  const used = new Set<number>()
  const groups = new Map<string, number[]>()
  ys.forEach((y, j) => {
    const k = key(y)
    groups.set(k, [...(groups.get(k) ?? []), j])
  })
  for (const exact of [true, false]) {
    xs.forEach((x, i) => {
      if (result.has(i)) return
      const j = (groups.get(key(x)) ?? []).find(j => !used.has(j) && (!exact || same(x, ys[j])))
      if (j === undefined) return
      result.set(i, j)
      used.add(j)
    })
  }
  return result
}

function invert(m: Map<number, number>): Map<number, number> {
  return new Map([...m].map(([k, v]) => [v, k]))
}

export function sameSubtask(x: Subtask, y: Subtask): boolean {
  return x.text === y.text && x.done === y.done
}

function sameAttachment(x: Attachment, y: Attachment): boolean {
  return x.path === y.path && x.name === y.name
}

/** Equal in everything that is written to the file. */
export function sameTodo(x: TodoItem, y: TodoItem): boolean {
  const list = <T>(p: T[], q: T[], eq: (a: T, b: T) => boolean) => p.length === q.length && p.every((v, i) => eq(v, q[i]))
  return x.text === y.text && x.done === y.done && x.priority === y.priority && x.reminder === y.reminder &&
    x.notes === y.notes && list(x.subtasks, y.subtasks, sameSubtask) &&
    list(x.images, y.images, (p, q) => p === q) && list(x.attachments, y.attachments, sameAttachment)
}
