// SPDX-FileCopyrightText: 2026 Christopher De Nicolo
//
// SPDX-License-Identifier: MIT

import { EventEmitter } from 'node:events'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createApp } from '../server/app'
import { hashPassword } from '../server/auth'
import { TodoFiles } from '../server/files'
import { PushSubscriptions } from '../server/push'
import { Store } from '../server/store'
import type { AppState, GitStatus } from '../shared/types'

class FakeGit extends EventEmitter {
  status: GitStatus = { repo: true, working: false, lastCommit: null, lastError: null, conflictBranch: null }
  pulls = 0
  syncs = 0
  async pullIfStale() { this.pulls++ }
  async sync() { this.syncs++ }
}

let password: string
beforeAll(async () => { password = await hashPassword('secret') })

async function setup(extra: { cookieSecure?: boolean } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'app-'))
  const file = join(dir, 'Todos.md')
  await writeFile(file, '# Todos\n\n- [ ] Alpha\n')
  const files = new TodoFiles(file)
  const store = new Store(file, files, () => {})
  await store.load()
  const git = new FakeGit()
  const push = new PushSubscriptions(join(dir, 'push.json'))
  const app = createApp({
    store, git, files, push,
    config: { ...extra, tz: 'Europe/Berlin', passwordHash: password, sessionSecret: 'k'.repeat(64), vapid: { publicKey: 'PUB', privateKey: 'x', subject: 'mailto:a@b' } },
  })
  const login = await app.request('/api/login', { method: 'POST', body: JSON.stringify({ password: 'secret' }), headers: { 'content-type': 'application/json' } })
  const cookie = login.headers.get('set-cookie')!.split(';')[0]
  const req = (path: string, init: RequestInit = {}) =>
    app.request(path, { ...init, headers: { cookie, ...(init.body && typeof init.body === 'string' ? { 'content-type': 'application/json' } : {}), ...(init.headers ?? {}) } })
  const json = async (path: string, method: string, body?: unknown) => req(path, { method, body: body === undefined ? undefined : JSON.stringify(body) })
  return { app, store, git, push, login, cookie, req, json, dir }
}

describe('authentication', () => {
  test('protected routes need the session cookie', async () => {
    const { app } = await setup()
    for (const path of ['/api/state', '/api/events', '/files/Todos-images/x.png', '/api/push/key']) {
      expect((await app.request(path)).status, path).toBe(401)
    }
  })

  test('login sets a long-lived, locked-down cookie', async () => {
    const { login } = await setup()
    expect(login.status).toBe(204)
    const cookie = login.headers.get('set-cookie')!
    expect(cookie).toMatch(/^menial_session=/)
    for (const part of ['HttpOnly', 'Secure', 'SameSite=Lax', 'Max-Age=7776000', 'Path=/']) expect(cookie).toContain(part)
  })

  test('without HTTPS (COOKIE_SECURE=false) the cookie drops Secure', async () => {
    const { login } = await setup({ cookieSecure: false })
    const cookie = login.headers.get('set-cookie')!
    expect(cookie).toContain('HttpOnly')
    expect(cookie).not.toContain('Secure')
  })

  test('wrong passwords get 401, then 429', async () => {
    const { app } = await setup()
    const attempt = () => app.request('/api/login', { method: 'POST', body: JSON.stringify({ password: 'nope' }), headers: { 'content-type': 'application/json', 'x-forwarded-for': '9.9.9.9' } })
    const codes = []
    for (let i = 0; i < 6; i++) codes.push((await attempt()).status)
    expect(codes).toEqual([401, 401, 401, 401, 401, 429])
  })

  test('logout clears the cookie', async () => {
    const { req } = await setup()
    const res = await req('/api/logout', { method: 'POST' })
    expect(res.status).toBe(204)
    expect(res.headers.get('set-cookie')).toMatch(/menial_session=;.*Max-Age=0/)
  })
})

describe('todos', () => {
  test('state and add', async () => {
    const { json } = await setup()
    const state: AppState = await (await json('/api/state', 'GET')).json()
    expect(state).toMatchObject({ tz: 'Europe/Berlin', fileName: 'Todos.md', items: [{ text: 'Alpha' }] })
    const after: AppState = await (await json('/api/todos', 'POST', { text: 'Buy milk !2' })).json()
    expect(after.items[0]).toMatchObject({ text: 'Buy milk', priority: 2 })
  })

  test('every change pulls first if stale', async () => {
    const { json, git } = await setup()
    await json('/api/todos', 'POST', { text: 'x' })
    expect(git.pulls).toBe(1)
  })

  test('PATCH applies each field', async () => {
    const { json, store } = await setup()
    const id = store.items[0].id
    const res = await json(`/api/todos/${id}`, 'PATCH', { text: 'Alpha 2', done: true, priority: 3, reminder: '2026-12-01T08:00', notes: 'n' })
    expect(res.status).toBe(200)
    expect(store.items[0]).toMatchObject({ text: 'Alpha 2', done: true, priority: 3, reminder: '2026-12-01T08:00', notes: 'n' })
    await json(`/api/todos/${id}`, 'PATCH', { priority: null, reminder: null })
    expect(store.items[0]).toMatchObject({ priority: null, reminder: null })
  })

  test('PATCH rejects bad values', async () => {
    const { json, store } = await setup()
    const id = store.items[0].id
    expect((await json(`/api/todos/${id}`, 'PATCH', { priority: 4 })).status).toBe(400)
    expect((await json(`/api/todos/${id}`, 'PATCH', { reminder: '2026-02-30T09:00' })).status).toBe(400)
    expect((await json(`/api/todos/${id}`, 'PATCH', { done: 'yes' })).status).toBe(400)
  })

  test('an unknown id answers 409 with the fresh state', async () => {
    const { json } = await setup()
    const res = await json('/api/todos/gone', 'PATCH', { done: true })
    expect(res.status).toBe(409)
    expect((await res.json()).items[0].text).toBe('Alpha')
  })

  test('subtasks, delete and clear done', async () => {
    const { json, store } = await setup()
    const id = store.items[0].id
    await json(`/api/todos/${id}/subtasks`, 'POST', { text: 'step' })
    const sid = store.items[0].subtasks[0].id
    await json(`/api/todos/${id}/subtasks/${sid}`, 'PATCH', { done: true, text: 'step 1' })
    expect(store.items[0].subtasks[0]).toMatchObject({ text: 'step 1', done: true })
    await json(`/api/todos/${id}/subtasks/${sid}`, 'DELETE')
    expect(store.items[0].subtasks).toEqual([])
    await json(`/api/todos/${id}`, 'PATCH', { done: true })
    await json('/api/todos/clear-done', 'POST')
    expect(store.items).toEqual([])
    await json('/api/todos', 'POST', { text: 'y' })
    await json(`/api/todos/${store.items[0].id}`, 'DELETE')
    expect(store.items).toEqual([])
  })

  test('sync calls git', async () => {
    const { json, git } = await setup()
    expect((await json('/api/sync', 'POST')).status).toBe(200)
    expect(git.syncs).toBe(1)
  })
})

describe('files', () => {
  const upload = (name: string, size: number, type = 'application/octet-stream') => {
    const form = new FormData()
    form.append('files', new File([new Uint8Array(size)], name, { type }))
    return form
  }

  test('an uploaded image is served inline to the session only', async () => {
    const { req, store, app } = await setup()
    const id = store.items[0].id
    expect((await req(`/api/todos/${id}/images`, { method: 'POST', body: upload('shot.png', 10, 'image/png') })).status).toBe(200)
    const path = store.items[0].images[0]
    const res = await req('/files/' + path)
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('image/png')
    expect(res.headers.get('cache-control')).toBe('private, max-age=3600')
    expect((await app.request('/files/' + path)).status).toBe(401)
    await req(`/api/todos/${id}/images?path=${encodeURIComponent(path)}`, { method: 'DELETE' })
    expect(store.items[0].images).toEqual([])
  })

  test('an attachment downloads under its name', async () => {
    const { req, store } = await setup()
    const id = store.items[0].id
    await req(`/api/todos/${id}/attachments`, { method: 'POST', body: upload('Bericht März.pdf', 10) })
    const { path } = store.items[0].attachments[0]
    const res = await req('/files/' + path.split('/').map(encodeURIComponent).join('/'))
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('application/pdf')
    expect(res.headers.get('content-disposition')).toBe(`attachment; filename*=UTF-8''Bericht%20M%C3%A4rz.pdf`)
    await req(`/api/todos/${id}/attachments?path=${encodeURIComponent(path)}`, { method: 'DELETE' })
    expect(store.items[0].attachments).toEqual([])
  })

  test('uploads over 25 MB are refused', async () => {
    const { req, store } = await setup()
    const res = await req(`/api/todos/${store.items[0].id}/attachments`, { method: 'POST', body: upload('big.bin', 26 * 1024 * 1024) })
    expect(res.status).toBe(413)
    expect(store.items[0].attachments).toEqual([])
  })

  test('paths outside the todo folder are not served', async () => {
    const { req, dir } = await setup()
    await writeFile(join(dir, '..', 'secret.txt'), 'no')
    for (const path of ['..%2fsecret.txt', '..%2f..%2fetc%2fpasswd', '%2e%2e/secret.txt', 'Todos.md/..%2f..%2fsecret.txt', '.git/config']) {
      expect((await req('/files/' + path)).status, path).toBe(404)
    }
  })
})

describe('live updates and push', () => {
  test('the event stream starts with the state', async () => {
    const { req } = await setup()
    const res = await req('/api/events')
    expect(res.headers.get('content-type')).toMatch(/text\/event-stream/)
    const reader = res.body!.getReader()
    const { value } = await reader.read()
    const text = new TextDecoder().decode(value)
    expect(text).toMatch(/^event: state\ndata: \{.*"Alpha"/)
    await reader.cancel()
  })

  test('push key and subscriptions', async () => {
    const { json, push } = await setup()
    expect(await (await json('/api/push/key', 'GET')).json()).toEqual({ key: 'PUB' })
    const sub = { endpoint: 'https://push.example/1', keys: { p256dh: 'a', auth: 'b' } }
    expect((await json('/api/push/subscribe', 'POST', sub)).status).toBe(204)
    expect(push.list()).toEqual([sub])
    await json('/api/push/unsubscribe', 'POST', { endpoint: sub.endpoint })
    expect(push.list()).toEqual([])
  })
})
