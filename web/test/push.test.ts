// SPDX-FileCopyrightText: 2026 Christopher De Nicolo
//
// SPDX-License-Identifier: MIT

import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { TodoFiles } from '../server/files'
import { PushSubscriptions, ReminderScheduler } from '../server/push'
import { Store } from '../server/store'

const SUB = { endpoint: 'https://push.example/1', keys: { p256dh: 'a', auth: 'b' } }

async function setup(md: string, startUtc: string) {
  const dir = await mkdtemp(join(tmpdir(), 'push-'))
  const file = join(dir, 'Todos.md')
  await writeFile(file, md)
  const store = new Store(file, new TodoFiles(file), () => {})
  await store.load()
  const subs = new PushSubscriptions(join(dir, 'push.json'))
  subs.add(SUB)
  let clock = new Date(startUtc)
  const sent: { endpoint: string; payload: unknown }[] = []
  let fail: number | null = null
  const scheduler = new ReminderScheduler({
    store, subs, tz: 'Europe/Berlin', now: () => clock,
    send: async (sub, payload) => {
      if (fail) throw Object.assign(new Error('gone'), { statusCode: fail })
      sent.push({ endpoint: sub.endpoint, payload: JSON.parse(payload) })
    },
  })
  return { dir, store, subs, sent, scheduler, setClock: (utc: string) => (clock = new Date(utc)), failWith: (c: number) => (fail = c) }
}

test('sends once when the reminder time comes', async () => {
  // 08:59:40 UTC+1 is 07:59:40Z.
  const { scheduler, sent, setClock, store } = await setup('# Todos\n\n- [ ] Pay rent @2026-11-24T09:00\n', '2026-11-24T07:59:40Z')
  await scheduler.tick()
  expect(sent).toEqual([])
  setClock('2026-11-24T08:00:10Z')
  await scheduler.tick()
  expect(sent).toEqual([{ endpoint: SUB.endpoint, payload: { title: 'Pay rent', text: 'Pay rent', url: `/#todo/${store.items[0].id}` } }])
  setClock('2026-11-24T08:00:40Z')
  await scheduler.tick()
  expect(sent).toHaveLength(1)
})

test('reminders already past at startup and done todos are not sent', async () => {
  const { scheduler, sent, setClock } = await setup(
    '# Todos\n\n- [ ] Old @2026-11-24T08:00\n\n## Done\n\n- [x] Finished @2026-11-24T09:01\n',
    '2026-11-24T08:30:00Z',
  )
  setClock('2026-11-24T08:05:00Z')
  await scheduler.tick()
  setClock('2026-11-24T09:00:00Z')
  await scheduler.tick()
  expect(sent).toEqual([])
})

test('a subscription the push service reports gone is removed', async () => {
  const { scheduler, subs, setClock, failWith } = await setup('# Todos\n\n- [ ] Pay @2026-11-24T09:00\n', '2026-11-24T07:59:00Z')
  failWith(410)
  setClock('2026-11-24T08:00:00Z')
  await scheduler.tick()
  expect(subs.list()).toEqual([])
})

test('other send errors keep the subscription', async () => {
  const { scheduler, subs, setClock, failWith } = await setup('# Todos\n\n- [ ] Pay @2026-11-24T09:00\n', '2026-11-24T07:59:00Z')
  failWith(500)
  setClock('2026-11-24T08:00:00Z')
  await scheduler.tick()
  expect(subs.list()).toHaveLength(1)
})

test('subscriptions are kept in their file', async () => {
  const { dir, subs } = await setup('# Todos\n', '2026-11-24T07:59:00Z')
  subs.add({ ...SUB, endpoint: 'https://push.example/2' })
  subs.add(SUB) // same endpoint again replaces, doesn't duplicate
  const again = new PushSubscriptions(join(dir, 'push.json'))
  expect(again.list().map(s => s.endpoint)).toEqual(['https://push.example/2', SUB.endpoint])
})
