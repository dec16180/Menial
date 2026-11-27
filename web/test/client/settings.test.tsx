// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Christopher De Nicolo
//
// SPDX-License-Identifier: MIT

import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { App } from '../../client/App'
import { appState, mockFetch, todo } from './helpers'

afterEach(() => {
  cleanup()
  history.replaceState(null, '', '/')
})

const conflict = appState([todo('Alpha')], {
  git: { repo: true, working: false, lastCommit: '2026-11-24T08:00:00.000Z', lastError: 'git pull failed: conflict', conflictBranch: 'menial-web/conflict-20261124-090000' },
})

test('settings show git status, the conflict branch and sync', async () => {
  const calls = mockFetch(conflict)
  location.hash = '#settings'
  render(<App />)
  const settings = await screen.findByRole('dialog', { name: 'Settings' })
  expect(settings.textContent).toContain('Todos.md')
  expect(settings.textContent).toContain('git pull failed: conflict')
  expect(settings.textContent).toContain("A change from the web couldn't be merged; it's saved on branch menial-web/conflict-20261124-090000.")
  fireEvent.click(within(settings).getByRole('button', { name: 'Sync Now' }))
  await waitFor(() => expect(calls.at(-1)).toMatchObject({ method: 'POST', url: '/api/sync' }))
})

test('the conflict banner also shows above the list', async () => {
  mockFetch(conflict)
  render(<App />)
  await screen.findByText('Alpha')
  expect(document.body.textContent).toContain('saved on branch menial-web/conflict-20261124-090000')
})

test('the gear opens settings; Log out shows the login', async () => {
  let loggedOut = false
  mockFetch(appState([todo('Alpha')]), call => {
    if (call.url === '/api/logout') {
      loggedOut = true
      return { status: 204 }
    }
    return loggedOut ? { status: 401, body: { error: 'Not logged in.' } } : undefined
  })
  render(<App />)
  await screen.findByText('Alpha')
  fireEvent.click(screen.getByRole('button', { name: 'Settings' }))
  const settings = await screen.findByRole('dialog', { name: 'Settings' })
  fireEvent.click(within(settings).getByRole('button', { name: 'Log Out' }))
  await screen.findByLabelText('Password')
})

test('without push support the notification button explains why', async () => {
  mockFetch(appState([]))
  location.hash = '#settings'
  render(<App />)
  const settings = await screen.findByRole('dialog', { name: 'Settings' })
  expect(settings.textContent).toMatch(/This browser can't show reminders|Add Menial to your Home Screen to get reminders/)
})
