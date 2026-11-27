// SPDX-FileCopyrightText: 2026 Christopher De Nicolo
//
// SPDX-License-Identifier: MIT

import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

export interface Config {
  dataDir: string
  /** Where the server keeps its clone of the todo repository. */
  cloneDir: string
  repoUrl: string
  branch?: string
  /** The todo file, relative to the repository root. */
  todoPath: string
  tz: string
  passwordHash: string
  sessionSecret: string
  vapid: { publicKey: string; privateKey: string; subject: string }
  port: number
  driverCommand: string
}

const REQUIRED = ['REPO_URL', 'TZ', 'PASSWORD_HASH', 'SESSION_SECRET', 'VAPID_PUBLIC_KEY', 'VAPID_PRIVATE_KEY', 'VAPID_SUBJECT', 'DATA_DIR']

const quote = (s: string) => `'${s.replaceAll("'", `'\\''`)}'`

export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  const missing = REQUIRED.filter(k => !env[k])
  if (missing.length) throw new Error(`Missing settings: ${missing.join(', ')}`)
  try {
    new Intl.DateTimeFormat('en', { timeZone: env.TZ })
  } catch {
    throw new Error(`TZ is not a known time zone: ${env.TZ}`)
  }
  if (env.SESSION_SECRET!.length < 32) throw new Error('SESSION_SECRET must be at least 32 characters')
  // The bundled driver sits next to this file in dist/server.
  const here = dirname(fileURLToPath(import.meta.url))
  return {
    dataDir: env.DATA_DIR!,
    cloneDir: join(env.DATA_DIR!, 'repo'),
    repoUrl: env.REPO_URL!,
    branch: env.GIT_BRANCH || undefined,
    todoPath: env.TODO_PATH || 'Todos.md',
    tz: env.TZ!,
    passwordHash: env.PASSWORD_HASH!,
    sessionSecret: env.SESSION_SECRET!,
    vapid: { publicKey: env.VAPID_PUBLIC_KEY!, privateKey: env.VAPID_PRIVATE_KEY!, subject: env.VAPID_SUBJECT! },
    port: Number(env.PORT || 8787),
    driverCommand: env.MERGE_DRIVER || `${quote(process.execPath)} ${quote(join(here, 'merge-driver.js'))} %O %A %B`,
  }
}
