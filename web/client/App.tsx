// SPDX-FileCopyrightText: 2026 Christopher De Nicolo
//
// SPDX-License-Identifier: MIT

import { useCallback, useEffect, useRef, useState } from 'react'
import { doneItems, matches, openItems } from '../shared/todo'
import type { TodoItem } from '../shared/types'
import { api } from './api'
import { Details } from './Details'
import { Login } from './Login'
import { Settings } from './Settings'
import { TodoMenu } from './TodoMenu'
import { TodoRow } from './TodoRow'
import { useAppState, useHash, useNow } from './useAppState'

export function App() {
  const app = useAppState()
  const { state, run } = app
  const now = useNow(state?.tz)
  const hash = useHash()
  const [draft, setDraft] = useState('')
  const [searching, setSearching] = useState(false)
  const [query, setQuery] = useState('')
  const [showDone, setShowDone] = useState(false)
  const [menu, setMenu] = useState<{ item: TodoItem; x: number; y: number } | null>(null)
  const [editingId, setEditingId] = useState<string | null>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const detailsTitle = useRef<string | null>(null)

  const toggleSearch = useCallback(() => {
    setSearching(s => !s)
    setQuery('')
  }, [])

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'f') {
        e.preventDefault()
        setSearching(true)
        setTimeout(() => searchRef.current?.focus())
      }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [])

  const closeMenu = useCallback(() => setMenu(null), [])
  const closeDetails = useCallback(() => navigate(''), [])

  if (app.needsLogin) return <Login onDone={() => void app.connect()} />
  if (!state) {
    return <main className="loading">{app.error ?? 'Loading…'}</main>
  }

  const filtering = searching && query.trim() !== ''
  const open = openItems(state.items, now).filter(i => !filtering || matches(i, query, now))
  const done = doneItems(state.items).filter(i => !filtering || matches(i, query, now))
  const openCount = state.items.filter(i => !i.done).length
  const detailsId = hash.startsWith('#todo/') ? decodeURIComponent(hash.slice('#todo/'.length)) : null
  // Ids only last until the server reloads the file; then the todo is found by its title.
  const detailsItem = detailsId
    ? state.items.find(i => i.id === detailsId) ??
      (detailsTitle.current !== null
        ? [...state.items].sort((a, b) => Number(a.done) - Number(b.done)).find(i => i.text === detailsTitle.current)
        : undefined)
    : undefined
  detailsTitle.current = detailsItem?.text ?? null

  const add = () => {
    if (!draft.trim()) return
    void run(api.add(draft))
    setDraft('')
  }

  const row = (item: TodoItem) => (
    <TodoRow
      key={item.id} item={item} now={now} run={run} editing={editingId === item.id}
      onMenu={(i, x, y) => setMenu({ item: i, x, y })} onEditDone={() => setEditingId(null)}
    />
  )

  return (
    <div className="app">
      <header className="header">
        <div>
          <h1>Todos</h1>
          <p className="summary">{openCount === 0 ? 'All done' : `${openCount} open`}</p>
        </div>
        <div className="header-buttons">
          <button type="button" className={searching ? 'icon active' : 'icon'} aria-label="Search todos" title="Search (⌘F)" onClick={toggleSearch}>🔍</button>
          <button type="button" className="icon" aria-label="Settings" title="Settings" onClick={() => navigate('#settings')}>⚙︎</button>
        </div>
      </header>

      <input
        className="add-field" placeholder="Add a todo…" value={draft} enterKeyHint="done"
        aria-label="Add a todo" onChange={e => setDraft(e.target.value)}
        onKeyDown={e => {
          if (e.key === 'Enter' && !e.nativeEvent.isComposing) add()
        }}
      />

      {searching && (
        <input
          ref={searchRef} className="search-field" placeholder="Search" type="search" value={query} autoFocus
          aria-label="Search" onChange={e => setQuery(e.target.value)}
          onKeyDown={e => {
            if (e.key === 'Escape') {
              setSearching(false)
              setQuery('')
            }
          }}
        />
      )}

      {state.git.conflictBranch && (
        <p className="banner warning">
          A change from the web couldn't be merged; it's saved on branch <code>{state.git.conflictBranch}</code>.
        </p>
      )}
      {app.error && (
        <p className="banner error" role="alert">
          {app.error} <button type="button" className="link" onClick={app.dismissError}>Dismiss</button>
        </p>
      )}

      <ul className="list">{open.map(row)}</ul>
      {open.length === 0 && <p className="empty">{filtering ? 'Nothing matches.' : 'Nothing to do.'}</p>}

      {done.length > 0 && (
        <section className="done-section">
          <div className="done-header">
            <button type="button" className="link" aria-expanded={showDone || filtering} onClick={() => setShowDone(s => !s)}>
              {showDone || filtering ? '▾' : '▸'} Done ({done.length})
            </button>
            {!filtering && <button type="button" className="link" onClick={() => void run(api.clearDone())}>Clear done</button>}
          </div>
          {(showDone || filtering) && <ul className="list">{done.map(row)}</ul>}
        </section>
      )}

      {hash === '#settings' && (
        <Settings state={state} run={run} onClose={closeDetails} onLoggedOut={() => {
          navigate('')
          void app.connect()
        }} />
      )}
      {detailsItem && <Details key={detailsId} item={detailsItem} now={now} run={run} onClose={closeDetails} />}

      {menu && (
        <TodoMenu
          item={menu.item} now={now} x={menu.x} y={menu.y} onClose={closeMenu}
          actions={{
            edit: () => setEditingId(menu.item.id),
            priority: p => void run(api.patch(menu.item.id, { priority: p })),
            reminder: r => void run(api.patch(menu.item.id, { reminder: r })),
            remove: () => void run(api.remove(menu.item.id)),
          }}
        />
      )}
    </div>
  )
}

/** Changes the `#…` part of the URL; an empty hash goes back to the plain list. */
export function navigate(hash: string): void {
  history.pushState(null, '', hash || location.pathname + location.search)
  window.dispatchEvent(new HashChangeEvent('hashchange'))
}
