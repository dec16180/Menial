// SPDX-FileCopyrightText: 2026 Christopher De Nicolo
//
// SPDX-License-Identifier: MIT

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'

type Handler = (event: Record<string, unknown>) => void

function loadWorker(windows: { url: string; focus: () => Promise<unknown>; navigate: (u: string) => Promise<unknown> }[] = []) {
  const handlers = new Map<string, Handler>()
  const shown: unknown[][] = []
  const opened: string[] = []
  const self = {
    addEventListener: (type: string, fn: Handler) => handlers.set(type, fn),
    registration: { showNotification: async (...args: unknown[]) => void shown.push(args) },
    skipWaiting: async () => {},
    clients: {
      claim: async () => {},
      matchAll: async () => windows,
      openWindow: async (url: string) => void opened.push(url),
    },
    location: { origin: 'https://todo.example' },
  }
  runInNewContext(readFileSync(join(__dirname, '../client/public/sw.js'), 'utf8'), { self, caches: {}, fetch, URL, Response, Promise })
  const fire = async (type: string, event: Record<string, unknown>) => {
    let waited: Promise<unknown> = Promise.resolve()
    handlers.get(type)!({ ...event, waitUntil: (p: Promise<unknown>) => (waited = p) })
    await waited
  }
  return { fire, shown, opened }
}

test('a push shows the todo as notification', async () => {
  const { fire, shown } = loadWorker()
  await fire('push', { data: { json: () => ({ title: 'Pay rent', text: 'Pay rent', url: '/#todo/abc' }) } })
  expect(shown).toEqual([['Pay rent', expect.objectContaining({ data: { url: '/#todo/abc' }, tag: '/#todo/abc' })]])
})

test('clicking the notification opens the todo in a new window', async () => {
  const { fire, opened } = loadWorker()
  let closed = false
  await fire('notificationclick', { notification: { data: { url: '/#todo/abc' }, close: () => (closed = true) } })
  expect(closed).toBe(true)
  expect(opened).toEqual(['/#todo/abc'])
})

test('clicking the notification reuses an open window', async () => {
  const visits: string[] = []
  const win = { url: 'https://todo.example/', focus: async () => win, navigate: async (u: string) => void visits.push(u) }
  const { fire, opened } = loadWorker([win])
  await fire('notificationclick', { notification: { data: { url: '/#todo/abc' }, close: () => {} } })
  expect(opened).toEqual([])
  expect(visits).toEqual(['https://todo.example/#todo/abc'])
})
