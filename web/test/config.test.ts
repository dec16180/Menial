// SPDX-FileCopyrightText: 2026 Christopher De Nicolo
//
// SPDX-License-Identifier: MIT

import { loadConfig } from '../server/config'

const full = {
  DATA_DIR: '/data', REPO_URL: '/home/you/todo.git', TZ: 'Europe/Berlin', PASSWORD_HASH: 'scrypt$a$b',
  SESSION_SECRET: 's'.repeat(64), VAPID_PUBLIC_KEY: 'pub', VAPID_PRIVATE_KEY: 'priv', VAPID_SUBJECT: 'mailto:a@example.com',
}

test('defaults', () => {
  const c = loadConfig(full)
  expect(c).toMatchObject({ dataDir: '/data', repoUrl: '/home/you/todo.git', todoPath: 'Todos.md', port: 8787, tz: 'Europe/Berlin', branch: undefined })
  expect(c.cloneDir).toBe('/data/repo')
  expect(c.driverCommand).toMatch(/^'.*node' '.*merge-driver\.js' %O %A %B$/)
})

test('lists every missing variable at once', () => {
  expect(() => loadConfig({ DATA_DIR: '/data' })).toThrow(
    'Missing settings: REPO_URL, TZ, PASSWORD_HASH, SESSION_SECRET, VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT',
  )
})

test('rejects an unknown time zone and a short session secret', () => {
  expect(() => loadConfig({ ...full, TZ: 'Mars/Base' })).toThrow(/TZ/)
  expect(() => loadConfig({ ...full, SESSION_SECRET: 'short' })).toThrow(/SESSION_SECRET/)
})

test('overrides', () => {
  const c = loadConfig({ ...full, TODO_PATH: 'notes/Todos.md', PORT: '9000', GIT_BRANCH: 'main' })
  expect(c).toMatchObject({ todoPath: 'notes/Todos.md', port: 9000, branch: 'main' })
})
