// SPDX-FileCopyrightText: 2026 Christopher De Nicolo
//
// SPDX-License-Identifier: MIT

// Commits the todo file to the server's clone and syncs it, as Menial's GitSync
// does on the Mac: changes are batched until things are quiet, only the todo file
// and its folders are committed, and every commit is followed by pull + push.
// Pulls use the todo-aware merge driver. If a pull still fails, the web change is
// saved on a branch and the clone goes back to the upstream, so it never stays stuck.

import { execFile } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { existsSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { GitStatus } from '../shared/types'

export const DRIVER_NAME = 'menial-todos'

export interface GitSyncOptions {
  cloneDir: string
  /** The todo file, relative to the repository root. */
  todoPath: string
  /** The images and files folders, relative to the repository root. */
  folders: () => string[]
  /** Command line git runs as the merge driver, with %O %A %B. */
  driverCommand: string
  commitDelayMs?: number
}

interface Result {
  ok: boolean
  out: string
  err: string
}

export class GitSync extends EventEmitter {
  status: GitStatus = { repo: false, working: false, lastCommit: null, lastError: null, conflictBranch: null }

  private pending: { key?: string; text: string }[] = []
  private timer: NodeJS.Timeout | null = null
  private queue: Promise<void> = Promise.resolve()
  private lastPull = 0
  private readonly dir: string
  private readonly delay: number

  constructor(private readonly opts: GitSyncOptions) {
    super()
    this.dir = opts.cloneDir
    this.delay = opts.commitDelayMs ?? 3000
  }

  /** Clones if needed, registers the merge driver, commits leftovers and pulls. */
  init(repoUrl: string, branch?: string): Promise<void> {
    return this.enqueue(async () => {
      if (!existsSync(join(this.dir, '.git'))) {
        const args = ['clone', '--quiet', ...(branch ? ['--branch', branch] : []), repoUrl, this.dir]
        const clone = await this.git(args, process.cwd())
        if (!clone.ok) return this.fail('git clone failed', clone)
      }
      this.update({ repo: true })
      await this.git(['config', `merge.${DRIVER_NAME}.name`, 'Menial todo merge'])
      await this.git(['config', `merge.${DRIVER_NAME}.driver`, this.opts.driverCommand])
      // Changes written while the server wasn't running (or crashed) weren't committed.
      await this.commit(['Save uncommitted changes'])
      await this.ensureAttributes()
    })
  }

  /** Notes a change; a commit follows once things are quiet for a moment. */
  record(change: string, key?: string): void {
    const same = key ? this.pending.find(p => p.key === key) : undefined
    if (same) same.text = change
    else if (this.pending[this.pending.length - 1]?.text !== change) this.pending.push({ key, text: change })
    if (this.timer) clearTimeout(this.timer)
    this.timer = setTimeout(() => void this.commitNow(), this.delay)
  }

  /** Commits anything pending now and waits until git is idle. */
  async flush(): Promise<void> {
    if (this.pending.length) this.commitNow()
    await this.queue
  }

  /** Pulls changes from the remote (committing anything pending first). */
  pull(): Promise<void> {
    if (this.pending.length) return this.commitNow()
    return this.enqueue(() => this.pullStep())
  }

  /** Pulls first if the last pull is older than `maxAgeMs`, so edits start from fresh data. */
  async pullIfStale(maxAgeMs = 10_000): Promise<void> {
    if (Date.now() - this.lastPull > maxAgeMs) await this.pull()
  }

  /** "Sync now": commit, pull and push. */
  async sync(): Promise<void> {
    await this.flush()
    await this.enqueue(async () => {
      await this.pullStep()
      await this.push()
    })
  }

  // MARK: - Steps

  private commitNow(): Promise<void> {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    const changes = this.pending.map(p => p.text)
    this.pending = []
    return this.enqueue(() => this.commit(changes))
  }

  private enqueue(step: () => Promise<void>): Promise<void> {
    const next = this.queue.then(async () => {
      this.update({ working: true })
      try {
        await step()
      } finally {
        this.update({ working: false })
      }
    })
    this.queue = next.catch(() => {})
    return next
  }

  private async commit(changes: string[]): Promise<void> {
    if (!this.status.repo) return
    const paths = [this.opts.todoPath, ...this.opts.folders()].filter(p => existsSync(join(this.dir, p)))
    if (paths.length) {
      const add = await this.git(['add', '-A', '--', ...paths])
      if (!add.ok) return this.fail('git add failed', add)
      // Only name paths with staged changes: `git commit -- <path>` fails for a path git doesn't know.
      const changed: string[] = []
      for (const path of paths) {
        const diff = await this.git(['diff', '--cached', '--name-only', '--', path])
        if (!diff.ok) return this.fail('git diff failed', diff)
        if (diff.out) changed.push(path)
      }
      if (changed.length) {
        const args = [...(await this.identity()), 'commit', '--quiet', '-m', subject(changes)]
        if (changes.length > 1) args.push('-m', changes.map(c => `- ${c}`).join('\n'))
        // Committing only these paths leaves anything else that is staged alone.
        const commit = await this.git([...args, '--', ...changed])
        if (!commit.ok) return this.fail('git commit failed', commit)
        this.update({ lastCommit: new Date().toISOString(), lastError: null })
      }
    }
    await this.pullStep()
    await this.push()
  }

  /** Adds `<todo path> merge=menial-todos` to .gitattributes if it isn't there yet. */
  private async ensureAttributes(): Promise<void> {
    const file = join(this.dir, '.gitattributes')
    const line = `${this.opts.todoPath} merge=${DRIVER_NAME}`
    const text = existsSync(file) ? await readFile(file, 'utf8') : ''
    if (text.split('\n').some(l => l.trim().split(/\s+/).join(' ') === line)) return
    await writeFile(file, text + (text && !text.endsWith('\n') ? '\n' : '') + line + '\n')
    await this.git(['add', '--', '.gitattributes'])
    const commit = await this.git([...(await this.identity()), 'commit', '--quiet', '-m', 'Add todo-aware merging', '--', '.gitattributes'])
    if (!commit.ok) return this.fail('git commit failed', commit)
    await this.pullStep()
    await this.push()
  }

  private async pullStep(): Promise<void> {
    this.lastPull = Date.now()
    if (!this.status.repo || !(await this.git(['rev-parse', '--abbrev-ref', '@{upstream}'])).ok) return
    const before = (await this.git(['rev-parse', 'HEAD'])).out
    const pull = await this.git([...(await this.identity()), 'pull', '--rebase', '--autostash', '--quiet'])
    if (!pull.ok) {
      if (this.rebaseInProgress()) await this.saveConflict()
      this.fail('git pull failed', pull)
      await this.emitIfMoved(before)
      return
    }
    if (this.status.lastError?.startsWith('git pull failed')) this.update({ lastError: null })
    await this.emitIfMoved(before)
  }

  private async emitIfMoved(before: string): Promise<void> {
    const after = (await this.git(['rev-parse', 'HEAD'])).out
    if (after !== before) this.emit('pulled')
  }

  private rebaseInProgress(): boolean {
    return existsSync(join(this.dir, '.git/rebase-merge')) || existsSync(join(this.dir, '.git/rebase-apply'))
  }

  /** Keeps the local commits on a branch, pushes it, and goes back to the upstream. */
  private async saveConflict(): Promise<void> {
    await this.git(['rebase', '--abort'])
    const branch = `menial-web/conflict-${timestamp(new Date())}`
    await this.git(['branch', branch, 'HEAD'])
    const remote = (await this.git(['remote'])).out.split('\n')[0]
    if (remote) await this.git(['push', '--quiet', remote, branch])
    await this.git(['reset', '--hard', '--quiet', '@{upstream}'])
    this.update({ conflictBranch: branch })
  }

  private async push(): Promise<void> {
    const remote = (await this.git(['remote'])).out.split('\n')[0]
    if (!remote) return
    const hasUpstream = (await this.git(['rev-parse', '--abbrev-ref', '@{upstream}'])).ok
    const args = hasUpstream ? ['push', '--quiet'] : ['push', '--quiet', '--set-upstream', remote, 'HEAD']
    const push = await this.git(args)
    if (push.ok) {
      if (this.status.lastError?.startsWith('git push failed')) this.update({ lastError: null })
    } else {
      this.fail('git push failed', push)
    }
  }

  /** A fallback author when git has no user.email set up. */
  private async identity(): Promise<string[]> {
    const email = await this.git(['config', 'user.email'])
    return email.ok && email.out ? [] : ['-c', 'user.name=Menial Web', '-c', 'user.email=menial-web@localhost']
  }

  private fail(what: string, result: Result): void {
    const detail = result.err || result.out
    this.update({ lastError: detail ? `${what}: ${detail}` : what })
  }

  private update(patch: Partial<GitStatus>): void {
    this.status = { ...this.status, ...patch }
    this.emit('status', this.status)
  }

  private git(args: string[], cwd = this.dir): Promise<Result> {
    return new Promise(resolve => {
      execFile(
        'git', args,
        { cwd, timeout: 60_000, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' }, maxBuffer: 16 * 1024 * 1024 },
        (error, stdout, stderr) => resolve({ ok: !error, out: stdout.trim(), err: stderr.trim() || (error?.message ?? '') }),
      )
    })
  }
}

function subject(changes: string[]): string {
  if (changes.length === 0) return 'Update todos'
  if (changes.length === 1) return changes[0]
  const more = changes.length - 1
  return `${changes[0]} and ${more} more change${more === 1 ? '' : 's'}`
}

function timestamp(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
}
