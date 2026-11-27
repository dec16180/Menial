// SPDX-FileCopyrightText: 2026 Christopher De Nicolo
//
// SPDX-License-Identifier: MIT

// Starts Menial Web: clones the todo repository, loads the todos, and serves the app.

import { mkdirSync } from 'node:fs'
import { dirname, join, posix } from 'node:path'
import { fileURLToPath } from 'node:url'
import { serve } from '@hono/node-server'
import webpush from 'web-push'
import { createApp } from './app'
import { loadConfig } from './config'
import { TodoFiles } from './files'
import { GitSync } from './git'
import { PushSubscriptions, ReminderScheduler } from './push'
import { Store } from './store'

const PULL_INTERVAL_MS = 60_000

async function main() {
  const config = loadConfig()
  mkdirSync(config.dataDir, { recursive: true })

  const todoFile = join(config.cloneDir, config.todoPath)
  const files = new TodoFiles(todoFile)
  const todoDir = posix.dirname(config.todoPath)
  // Copies of images and files are removed only after a sync: a merge may keep the todo.
  const store: Store = new Store(todoFile, files, (change, key) => git.record(change, key), { deferCleanup: true })
  const git: GitSync = new GitSync({
    cloneDir: config.cloneDir,
    todoPath: config.todoPath,
    folders: () => [files.imagesFolder, files.filesFolder].map(f => posix.join(todoDir, f)),
    driverCommand: config.driverCommand,
    // Pulls run while no edit writes the file, and the list is reloaded before the next one.
    withFile: work => store.exclusive(work),
  })

  await git.init(config.repoUrl, config.branch)
  if (git.status.lastError) console.error(git.status.lastError)
  await store.load()
  setInterval(() => void git.pull(), PULL_INTERVAL_MS)

  const push = new PushSubscriptions(join(config.dataDir, 'push-subscriptions.json'))
  webpush.setVapidDetails(config.vapid.subject, config.vapid.publicKey, config.vapid.privateKey)
  const scheduler = new ReminderScheduler({
    store, subs: push, tz: config.tz,
    send: (sub, payload) => webpush.sendNotification(sub, payload, { TTL: 3600 }),
  })
  scheduler.start()

  const here = dirname(fileURLToPath(import.meta.url))
  const app = createApp({ store, git, files, push, config, clientDir: join(here, '../client') })
  const server = serve({ fetch: app.fetch, hostname: config.host, port: config.port }, info =>
    console.log(`Menial Web listening on http://${config.host}:${info.port}`),
  )

  // Commits anything still pending before the service stops.
  const shutdown = async () => {
    scheduler.stop()
    server.close()
    await git.flush()
    process.exit(0)
  }
  process.on('SIGTERM', () => void shutdown())
  process.on('SIGINT', () => void shutdown())
}

main().catch(error => {
  console.error(error instanceof Error ? error.message : error)
  process.exit(1)
})
