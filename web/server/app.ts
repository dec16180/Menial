// SPDX-FileCopyrightText: 2026 Christopher De Nicolo
//
// SPDX-License-Identifier: MIT

// HTTP API, live updates (Server-Sent Events) and file serving. Everything but the
// login and the app shell needs the session cookie.

import { existsSync } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import { basename, dirname, extname, join } from 'node:path'
import type { EventEmitter } from 'node:events'
import { Hono, type Context } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { deleteCookie, getCookie, setCookie } from 'hono/cookie'
import { streamSSE } from 'hono/streaming'
import { serveStatic } from '@hono/node-server/serve-static'
import { getConnInfo } from '@hono/node-server/conninfo'
import { parseReminder } from '../shared/codec'
import type { AppState, GitStatus, Priority } from '../shared/types'
import { checkSession, makeSession, RateLimiter, SESSION_COOKIE, SESSION_DAYS, verifyPassword } from './auth'
import type { Config } from './config'
import type { TodoFiles } from './files'
import type { PushSubscriptionData, PushSubscriptions } from './push'
import { Store, UnknownTodo, type Upload } from './store'

export const MAX_UPLOAD = 25 * 1024 * 1024

export interface GitLike extends EventEmitter {
  status: GitStatus
  pullIfStale(): Promise<void>
  sync(): Promise<void>
}

export interface AppDeps {
  store: Store
  git: GitLike
  files: TodoFiles
  push: PushSubscriptions
  config: Pick<Config, 'tz' | 'passwordHash' | 'sessionSecret' | 'vapid'> & { cookieSecure?: boolean }
  /** The built client (dist/client); not served when missing. */
  clientDir?: string
}

class BadRequest extends Error {}

const TYPES: Record<string, string> = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
  '.heic': 'image/heic', '.svg': 'image/svg+xml', '.pdf': 'application/pdf', '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8', '.csv': 'text/csv; charset=utf-8', '.json': 'application/json',
  '.zip': 'application/zip', '.doc': 'application/msword',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.odt': 'application/vnd.oasis.opendocument.text',
}

export function createApp({ store, git, files, push, config, clientDir }: AppDeps): Hono {
  const app = new Hono()
  const limiter = new RateLimiter(5, 60_000)

  const state = (): AppState => ({
    items: store.items,
    git: store.loadError ? { ...git.status, lastError: store.loadError } : git.status,
    tz: config.tz,
    fileName: store.fileName,
  })

  app.onError((error, c) => {
    if (error instanceof BadRequest) return c.json({ error: error.message }, 400)
    if (error instanceof UnknownTodo) return c.json(state(), 409)
    console.error(error)
    return c.json({ error: error.message }, 500)
  })

  // MARK: - Session

  app.post('/api/login', async c => {
    if (!limiter.hit(clientAddress(c))) return c.json({ error: 'Too many attempts. Try again in a minute.' }, 429)
    const body = await c.req.json().catch(() => ({}))
    if (typeof body.password !== 'string' || !(await verifyPassword(body.password, config.passwordHash))) {
      return c.json({ error: 'Wrong password.' }, 401)
    }
    setCookie(c, SESSION_COOKIE, makeSession(config.sessionSecret), {
      httpOnly: true, secure: config.cookieSecure !== false, sameSite: 'Lax', path: '/', maxAge: SESSION_DAYS * 86_400,
    })
    return c.body(null, 204)
  })

  const requireSession = async (c: Context, next: () => Promise<void>) => {
    if (!checkSession(getCookie(c, SESSION_COOKIE), config.sessionSecret)) return c.json({ error: 'Not logged in.' }, 401)
    await next()
  }
  app.use('/api/*', async (c, next) => (c.req.path === '/api/login' ? next() : requireSession(c, next)))
  app.use('/files/*', requireSession)

  app.post('/api/logout', c => {
    deleteCookie(c, SESSION_COOKIE, { path: '/', secure: config.cookieSecure !== false })
    return c.body(null, 204)
  })

  // MARK: - State

  app.get('/api/state', c => c.json(state()))

  app.get('/api/events', c =>
    streamSSE(c, async stream => {
      const send = () => void stream.writeSSE({ event: 'state', data: JSON.stringify(state()) })
      send()
      store.on('change', send)
      git.on('status', send)
      const ping = setInterval(() => void stream.write(': ping\n\n'), 25_000)
      await new Promise<void>(resolve => stream.onAbort(resolve))
      clearInterval(ping)
      store.off('change', send)
      git.off('status', send)
    }),
  )

  // MARK: - Changes

  /** Pulls first if stale, applies the change, answers with the new state. */
  const change = (work: (c: Context) => Promise<unknown>) => async (c: Context) => {
    await git.pullIfStale()
    await work(c)
    return c.json(state())
  }
  const body = async (c: Context): Promise<Record<string, unknown>> => {
    const value = await c.req.json().catch(() => null)
    if (!value || typeof value !== 'object') throw new BadRequest('Expected a JSON object.')
    return value
  }

  app.post('/api/todos', change(async c => store.add(str(await body(c), 'text'))))
  app.post('/api/todos/clear-done', change(() => store.clearDone()))

  app.patch('/api/todos/:id', change(async c => {
    const id = c.req.param('id')!
    const b = await body(c)
    const item = store.items.find(i => i.id === id)
    if (!item) throw new UnknownTodo(id)
    // Validate everything before changing anything.
    const text = 'text' in b ? str(b, 'text') : undefined
    const done = 'done' in b ? bool(b, 'done') : undefined
    const priority = 'priority' in b ? prio(b.priority) : undefined
    const reminder = 'reminder' in b ? when(b.reminder) : undefined
    const notes = 'notes' in b ? str(b, 'notes') : undefined
    if (text !== undefined) await store.rename(id, text)
    if (done !== undefined && done !== store.items.find(i => i.id === id)?.done) await store.toggle(id)
    if (priority !== undefined) await store.setPriority(id, priority)
    if (reminder !== undefined) await store.setReminder(id, reminder)
    if (notes !== undefined) await store.setNotes(id, notes)
  }))

  app.delete('/api/todos/:id', change(async c => store.delete(c.req.param('id')!)))

  app.post('/api/todos/:id/subtasks', change(async c => store.addSubtask(c.req.param('id')!, str(await body(c), 'text'))))
  app.patch('/api/todos/:id/subtasks/:sid', change(async c => {
    const [id, sid] = [c.req.param('id')!, c.req.param('sid')!]
    const b = await body(c)
    const text = 'text' in b ? str(b, 'text') : undefined
    const done = 'done' in b ? bool(b, 'done') : undefined
    const sub = store.items.find(i => i.id === id)?.subtasks.find(s => s.id === sid)
    if (!sub) throw new UnknownTodo(sid)
    if (text !== undefined) await store.renameSubtask(id, sid, text)
    if (done !== undefined && done !== sub.done) await store.toggleSubtask(id, sid)
  }))
  app.delete('/api/todos/:id/subtasks/:sid', change(async c => store.deleteSubtask(c.req.param('id')!, c.req.param('sid')!)))

  const uploads = async (c: Context): Promise<Upload[]> => {
    const form = await c.req.parseBody({ all: true })
    const list = ([] as unknown[]).concat(form.files ?? [])
    const result: Upload[] = []
    for (const file of list) {
      if (!(file instanceof File)) throw new BadRequest('Expected files.')
      if (file.size > MAX_UPLOAD) throw new TooLarge(file.name)
      result.push({ data: Buffer.from(await file.arrayBuffer()), name: file.name })
    }
    return result
  }
  const limit = bodyLimit({ maxSize: 4 * MAX_UPLOAD, onError: c => c.json({ error: 'Upload too large.' }, 413) })
  const tooLarge = (handler: (c: Context) => Promise<Response>) => async (c: Context) => {
    try {
      return await handler(c)
    } catch (error) {
      if (error instanceof TooLarge) return c.json({ error: `“${error.message}” is larger than 25 MB.` }, 413)
      throw error
    }
  }
  app.post('/api/todos/:id/images', limit, tooLarge(change(async c => store.addImages(c.req.param('id')!, await uploads(c)))))
  app.post('/api/todos/:id/attachments', limit, tooLarge(change(async c => store.addAttachments(c.req.param('id')!, await uploads(c)))))
  app.delete('/api/todos/:id/images', change(async c => store.removeImage(c.req.param('id')!, c.req.query('path') ?? '')))
  app.delete('/api/todos/:id/attachments', change(async c => store.removeAttachment(c.req.param('id')!, c.req.query('path') ?? '')))

  app.post('/api/sync', async c => {
    await git.sync()
    return c.json(state())
  })

  // MARK: - Push

  app.get('/api/push/key', c => c.json({ key: config.vapid.publicKey }))
  app.post('/api/push/subscribe', async c => {
    const b = (await body(c)) as unknown as PushSubscriptionData
    if (typeof b.endpoint !== 'string' || !b.endpoint.startsWith('https://') || typeof b.keys?.p256dh !== 'string' || typeof b.keys?.auth !== 'string') {
      throw new BadRequest('Not a push subscription.')
    }
    push.add({ endpoint: b.endpoint, keys: { p256dh: b.keys.p256dh, auth: b.keys.auth }, ...(b.expirationTime ? { expirationTime: b.expirationTime } : {}) })
    return c.body(null, 204)
  })
  app.post('/api/push/unsubscribe', async c => {
    push.remove(str(await body(c), 'endpoint'))
    return c.body(null, 204)
  })

  // MARK: - Files

  app.get('/files/*', async c => {
    const raw = new URL(c.req.url).pathname.slice('/files/'.length)
    const path = files.resolve(raw)
    if (!path || !(await stat(path).catch(() => null))?.isFile()) return c.json({ error: 'Not found.' }, 404)
    const headers: Record<string, string> = {
      'content-type': TYPES[extname(path).toLowerCase()] ?? 'application/octet-stream',
      'cache-control': 'private, max-age=3600',
      'x-content-type-options': 'nosniff',
    }
    if (dirname(path) === join(files.dir, files.filesFolder) || !headers['content-type'].startsWith('image/') || path.endsWith('.svg')) {
      headers['content-disposition'] = `attachment; filename*=UTF-8''${encodeURIComponent(basename(path))}`
    }
    return c.body(await readFile(path), 200, headers)
  })

  // MARK: - App shell

  if (clientDir && existsSync(clientDir)) {
    app.use('/*', serveStatic({ root: clientDir }))
    app.get('*', async c => c.html(await readFile(join(clientDir, 'index.html'), 'utf8')))
  }

  return app
}

class TooLarge extends Error {}

function clientAddress(c: Context): string {
  let remote = ''
  try {
    remote = getConnInfo(c).remote.address ?? ''
  } catch {}
  // Behind the reverse proxy on the same machine, the client is in X-Forwarded-For.
  const local = !remote || remote === '127.0.0.1' || remote === '::1' || remote === '::ffff:127.0.0.1'
  const forwarded = c.req.header('x-forwarded-for')?.split(',').pop()?.trim()
  return (local && forwarded) || remote || 'unknown'
}

function str(b: Record<string, unknown>, key: string): string {
  if (typeof b[key] !== 'string') throw new BadRequest(`“${key}” must be text.`)
  return b[key] as string
}

function bool(b: Record<string, unknown>, key: string): boolean {
  if (typeof b[key] !== 'boolean') throw new BadRequest(`“${key}” must be true or false.`)
  return b[key] as boolean
}

function prio(value: unknown): Priority | null {
  if (value === null) return null
  if (value === 1 || value === 2 || value === 3) return value
  throw new BadRequest('“priority” must be 1, 2, 3 or null.')
}

function when(value: unknown): string | null {
  if (value === null) return null
  if (typeof value === 'string' && value.length === 16 && parseReminder('@' + value) === value) return value
  throw new BadRequest('“reminder” must be YYYY-MM-DDTHH:MM or null.')
}
