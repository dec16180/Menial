// SPDX-FileCopyrightText: 2026 Christopher De Nicolo
//
// SPDX-License-Identifier: MIT

import { act } from '@testing-library/react'
import type { AppState, TodoItem } from '../../shared/types'

export function todo(text: string, extra: Partial<TodoItem> = {}): TodoItem {
  return { id: text, text, done: false, priority: null, reminder: null, subtasks: [], images: [], attachments: [], notes: '', ...extra }
}

export function appState(items: TodoItem[], extra: Partial<AppState> = {}): AppState {
  return {
    items, tz: 'Europe/Berlin', fileName: 'Todos.md',
    git: { repo: true, working: false, lastCommit: null, lastError: null, conflictBranch: null },
    ...extra,
  }
}

/** Stands in for the browser's EventSource; `emit` delivers a state event. */
export class FakeEventSource {
  static instances: FakeEventSource[] = []
  listeners = new Map<string, ((e: MessageEvent) => void)[]>()
  onerror: (() => void) | null = null
  closed = false
  constructor(public url: string) {
    FakeEventSource.instances.push(this)
  }
  addEventListener(type: string, fn: (e: MessageEvent) => void) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn])
  }
  close() {
    this.closed = true
  }
  static emit(state: AppState) {
    act(() => {
      for (const es of FakeEventSource.instances.filter(e => !e.closed)) {
        for (const fn of es.listeners.get('state') ?? []) fn(new MessageEvent('state', { data: JSON.stringify(state) }))
      }
    })
  }
}

export interface Call {
  method: string
  url: string
  body: unknown
}

/**
 * Mocks fetch. `respond` decides each answer; the default answers every request
 * with `state`. Returns the recorded calls.
 */
export function mockFetch(state: AppState, respond?: (call: Call) => { status: number; body?: unknown } | undefined): Call[] {
  const calls: Call[] = []
  globalThis.fetch = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const call = {
      method: (init.method ?? 'GET').toUpperCase(),
      url: String(input),
      body: typeof init.body === 'string' ? JSON.parse(init.body) : init.body,
    }
    calls.push(call)
    const answer = respond?.(call) ?? { status: 200, body: state }
    return new Response(answer.body === undefined ? null : JSON.stringify(answer.body), {
      status: answer.status,
      headers: { 'content-type': 'application/json' },
    })
  }) as typeof fetch
  globalThis.EventSource = FakeEventSource as unknown as typeof EventSource
  FakeEventSource.instances = []
  return calls
}
