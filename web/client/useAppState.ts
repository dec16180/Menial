// SPDX-FileCopyrightText: 2026 Christopher De Nicolo
//
// SPDX-License-Identifier: MIT

import { useCallback, useEffect, useState } from 'react'
import { localNow } from '../shared/todo'
import type { AppState } from '../shared/types'
import { api, Unauthorized } from './api'

export interface AppStateHandle {
  state: AppState | null
  needsLogin: boolean
  error: string | null
  /** Loads the state again, e.g. after logging in. */
  connect: () => Promise<void>
  /** Runs a request that answers with the state, and shows it (or its error). */
  run: (request: Promise<AppState>) => Promise<void>
  dismissError: () => void
}

/** The server's state: fetched once, then kept current by the event stream. */
export function useAppState(): AppStateHandle {
  const [state, setState] = useState<AppState | null>(null)
  const [needsLogin, setNeedsLogin] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const fail = useCallback((e: unknown) => {
    if (e instanceof Unauthorized) setNeedsLogin(true)
    else setError((e as Error).message)
  }, [])

  const connect = useCallback(async () => {
    try {
      setState(await api.state())
      setNeedsLogin(false)
    } catch (e) {
      fail(e)
    }
  }, [fail])

  const run = useCallback(async (request: Promise<AppState>) => {
    try {
      setState(await request)
      setError(null)
    } catch (e) {
      fail(e)
    }
  }, [fail])

  useEffect(() => {
    void connect()
  }, [connect])

  const loaded = state !== null
  useEffect(() => {
    if (!loaded || needsLogin) return
    const events = new EventSource('/api/events')
    events.addEventListener('state', e => setState(JSON.parse((e as MessageEvent).data)))
    // A closed stream usually means the session expired; finding out shows the login.
    events.onerror = () => {
      if (events.readyState === 2) void connect()
    }
    // Phones suspend pages; catch up when it's shown again.
    const visible = () => {
      if (document.visibilityState === 'visible') void connect()
    }
    document.addEventListener('visibilitychange', visible)
    return () => {
      events.close()
      document.removeEventListener('visibilitychange', visible)
    }
  }, [loaded, needsLogin, connect])

  return { state, needsLogin, error, connect, run, dismissError: () => setError(null) }
}

/** The wall-clock time in the todo file's zone, updated every 30 seconds. */
export function useNow(tz: string | undefined): string {
  const [tick, setTick] = useState(0)
  useEffect(() => {
    const timer = setInterval(() => setTick(t => t + 1), 30_000)
    return () => clearInterval(timer)
  }, [])
  void tick
  return localNow(tz ?? 'UTC')
}

/** The part of the URL after `#`, kept in sync with navigation. */
export function useHash(): string {
  const [hash, setHash] = useState(location.hash)
  useEffect(() => {
    const update = () => setHash(location.hash)
    window.addEventListener('hashchange', update)
    return () => window.removeEventListener('hashchange', update)
  }, [])
  return hash
}
