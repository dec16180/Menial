// SPDX-FileCopyrightText: 2026 Christopher De Nicolo
//
// SPDX-License-Identifier: MIT

import type { AppState, Priority } from '../shared/types'

/** The session is missing or expired. */
export class Unauthorized extends Error {}

/** The server refused or failed a request; the message is meant for people. */
export class ApiError extends Error {}

async function request<T = AppState>(method: string, url: string, body?: unknown): Promise<T> {
  const init: RequestInit = { method, credentials: 'same-origin' }
  if (body instanceof FormData) {
    init.body = body
  } else if (body !== undefined) {
    init.body = JSON.stringify(body)
    init.headers = { 'content-type': 'application/json' }
  }
  let res: Response
  try {
    res = await fetch(url, init)
  } catch {
    throw new ApiError('No connection to the server.')
  }
  if (res.status === 401 && url !== '/api/login') throw new Unauthorized()
  // 409: the todo is gone (changed elsewhere); the answer is the fresh state.
  if (res.ok || res.status === 409) return (res.status === 204 ? null : await res.json()) as T
  const error = await res.json().catch(() => ({}))
  throw new ApiError(error.error ?? `Request failed (${res.status}).`)
}

export interface TodoPatch {
  text?: string
  done?: boolean
  priority?: Priority | null
  reminder?: string | null
  notes?: string
}

export type MediaKind = 'images' | 'attachments'

const todo = (id: string) => `/api/todos/${encodeURIComponent(id)}`

export const api = {
  state: () => request('GET', '/api/state'),
  add: (text: string) => request('POST', '/api/todos', { text }),
  patch: (id: string, fields: TodoPatch) => request('PATCH', todo(id), fields),
  remove: (id: string) => request('DELETE', todo(id)),
  clearDone: () => request('POST', '/api/todos/clear-done'),
  subtask: {
    add: (id: string, text: string) => request('POST', `${todo(id)}/subtasks`, { text }),
    patch: (id: string, sid: string, fields: { text?: string; done?: boolean }) =>
      request('PATCH', `${todo(id)}/subtasks/${encodeURIComponent(sid)}`, fields),
    remove: (id: string, sid: string) => request('DELETE', `${todo(id)}/subtasks/${encodeURIComponent(sid)}`),
  },
  upload: (id: string, kind: MediaKind, files: File[]) => {
    const form = new FormData()
    for (const file of files) form.append('files', file, file.name)
    return request('POST', `${todo(id)}/${kind}`, form)
  },
  removeMedia: (id: string, kind: MediaKind, path: string) =>
    request('DELETE', `${todo(id)}/${kind}?path=${encodeURIComponent(path)}`),
  sync: () => request('POST', '/api/sync'),
  login: async (password: string) => {
    await request<null>('POST', '/api/login', { password })
  },
  logout: async () => {
    await request<null>('POST', '/api/logout')
  },
  pushKey: () => request<{ key: string }>('GET', '/api/push/key'),
  subscribe: (sub: PushSubscriptionJSON) => request<null>('POST', '/api/push/subscribe', sub),
  unsubscribe: (endpoint: string) => request<null>('POST', '/api/push/unsubscribe', { endpoint }),
}

/** URL of an image or attachment path from the todo file. */
export function fileUrl(path: string): string {
  return '/files/' + path.split('/').map(encodeURIComponent).join('/')
}
