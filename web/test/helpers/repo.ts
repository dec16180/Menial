// SPDX-FileCopyrightText: 2026 Christopher De Nicolo
//
// SPDX-License-Identifier: MIT

import { execFile } from 'node:child_process'
import { mkdtemp, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'

const run = promisify(execFile)

export const WEB_ROOT = join(__dirname, '../..')
/** Runs the TypeScript merge driver without a build step. */
export const DRIVER_COMMAND = `'${join(WEB_ROOT, 'node_modules/.bin/tsx')}' '${join(WEB_ROOT, 'server/merge-driver.ts')}' %O %A %B`

export async function git(dir: string, ...args: string[]): Promise<string> {
  const { stdout } = await run('git', args, { cwd: dir, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } })
  return stdout.trim()
}

/** Like `git`, but returns the exit code instead of throwing. */
export async function gitStatus(dir: string, ...args: string[]): Promise<number> {
  try {
    await git(dir, ...args)
    return 0
  } catch (e) {
    return (e as { code?: number }).code ?? 1
  }
}

export interface TestRepo {
  root: string
  bare: string
  /** A fresh clone with its own identity. */
  clone(name: string): Promise<string>
}

/** A bare repository seeded with `files` (path → content) in one commit on `main`. */
export async function makeRepo(files: Record<string, string> = {}): Promise<TestRepo> {
  const root = await mkdtemp(join(tmpdir(), 'menial-web-'))
  const bare = join(root, 'todo.git')
  await run('git', ['init', '--bare', '-q', '-b', 'main', bare])
  const clone = async (name: string) => {
    const dir = join(root, name)
    await run('git', ['clone', '-q', bare, dir])
    await git(dir, 'config', 'user.name', name)
    await git(dir, 'config', 'user.email', `${name}@example.com`)
    await git(dir, 'config', 'pull.rebase', 'true')
    return dir
  }
  const seed = await clone('seed')
  await git(seed, 'checkout', '-q', '-b', 'main')
  for (const [path, content] of Object.entries({ 'README': 'seed\n', ...files })) {
    await mkdir(dirname(join(seed, path)), { recursive: true })
    await writeFile(join(seed, path), content)
  }
  await git(seed, 'add', '-A')
  await git(seed, 'commit', '-q', '-m', 'Seed')
  await git(seed, 'push', '-q', '-u', 'origin', 'main')
  return { root, bare, clone }
}
