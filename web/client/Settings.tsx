// SPDX-FileCopyrightText: 2026 Christopher De Nicolo
//
// SPDX-License-Identifier: MIT

import { useEffect, useState } from 'react'
import type { AppState } from '../shared/types'
import { api } from './api'
import { disablePush, enablePush, pushEnabled, pushSupport } from './push'

interface Props {
  state: AppState
  run: (request: Promise<AppState>) => Promise<void>
  onClose: () => void
  onLoggedOut: () => void
}

export function Settings({ state, run, onClose, onLoggedOut }: Props) {
  const support = pushSupport()
  const [push, setPush] = useState<boolean | null>(null)
  const [pushError, setPushError] = useState<string | null>(null)
  const [syncing, setSyncing] = useState(false)
  const { git } = state

  useEffect(() => {
    let live = true
    pushEnabled().then(on => live && setPush(on), () => live && setPush(false))
    return () => {
      live = false
    }
  }, [])

  useEffect(() => {
    const key = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [onClose])

  const togglePush = async () => {
    setPushError(null)
    try {
      if (push) await disablePush()
      else await enablePush()
      setPush(!push)
    } catch (e) {
      setPushError((e as Error).message)
    }
  }

  return (
    <>
      <div className="scrim" onClick={onClose} />
      <section className="details settings" role="dialog" aria-label="Settings">
        <div className="details-bar">
          <button type="button" className="link" onClick={onClose}>Close</button>
        </div>
        <h1 className="settings-title">Settings</h1>

        <h2>Todo file</h2>
        <p>{state.fileName} · times in {state.tz}</p>

        <h2>Git history</h2>
        {git.conflictBranch && (
          <p className="banner warning">A change from the web couldn't be merged; it's saved on branch {git.conflictBranch}.</p>
        )}
        <p>
          {git.working ? 'Syncing…' : git.lastCommit ? `Last commit ${new Date(git.lastCommit).toLocaleString()}` : 'No commits from here yet.'}
        </p>
        {git.lastError && <p className="banner error">{git.lastError}</p>}
        <button type="button" className="chip" disabled={syncing} onClick={async () => {
          setSyncing(true)
          await run(api.sync())
          setSyncing(false)
        }}>Sync Now</button>

        <h2>Reminders on this device</h2>
        {support === 'needs-home-screen' && <p>Add Menial to your Home Screen to get reminders (Share → Add to Home Screen), then open it from there.</p>}
        {support === 'unsupported' && <p>This browser can't show reminders.</p>}
        {support === 'supported' && (
          <button type="button" className="chip" disabled={push === null} onClick={() => void togglePush()}>
            {push ? 'Turn Off Notifications' : 'Enable Notifications'}
          </button>
        )}
        {pushError && <p className="banner error">{pushError}</p>}

        <h2>Account</h2>
        <button type="button" className="chip" onClick={async () => {
          await api.logout().catch(() => {})
          onLoggedOut()
        }}>Log Out</button>
      </section>
    </>
  )
}
