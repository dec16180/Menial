// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Christopher De Nicolo
//
// SPDX-License-Identifier: MIT

import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { App } from '../../client/App'
import { appState, FakeEventSource, mockFetch, todo } from './helpers'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  location.hash = ''
})

const NOW = new Date('2026-11-24T08:00:00Z') // 09:00 in Berlin

function useClock() {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
}

const rows = () => screen.getAllByRole('listitem').map(li => li.getAttribute('data-title'))

test('open todos sort by priority, a due reminder first and red', async () => {
  useClock()
  mockFetch(appState([
    todo('Plain'),
    todo('Low', { priority: 3 }),
    todo('Due', { priority: 3, reminder: '2026-11-24T08:30' }),
    todo('High', { priority: 1 }),
    todo('Finished', { done: true }),
  ]))
  render(<App />)
  await screen.findByText('Plain')
  expect(rows()).toEqual(['Due', 'High', 'Low', 'Plain'])
  expect(screen.getByText('Due').closest('li')!.className).toContain('due')
  expect(screen.getByText('4 open')).toBeTruthy()
  expect(screen.queryByText('Finished')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: /Done \(1\)/ }))
  expect(screen.getByText('Finished')).toBeTruthy()
})

test('typing a todo and pressing Return adds it', async () => {
  const calls = mockFetch(appState([]))
  render(<App />)
  const field = await screen.findByPlaceholderText('Add a todo…')
  fireEvent.change(field, { target: { value: 'Buy milk !2' } })
  fireEvent.keyDown(field, { key: 'Enter' })
  await waitFor(() => expect(calls.find(c => c.method === 'POST')).toEqual({ method: 'POST', url: '/api/todos', body: { text: 'Buy milk !2' } }))
  expect((field as HTMLInputElement).value).toBe('')
})

test('the circle checks a todo off', async () => {
  const calls = mockFetch(appState([todo('Alpha')]))
  render(<App />)
  await screen.findByText('Alpha')
  fireEvent.click(screen.getByRole('checkbox', { name: 'Complete “Alpha”' }))
  await waitFor(() => expect(calls.find(c => c.method === 'PATCH')).toEqual({ method: 'PATCH', url: '/api/todos/Alpha', body: { done: true } }))
})

test('clicking the row opens its details', async () => {
  mockFetch(appState([todo('Alpha')]))
  render(<App />)
  fireEvent.click(await screen.findByText('Alpha'))
  expect(location.hash).toBe('#todo/Alpha')
})

test('Ctrl-F searches, done matches show too, Esc closes', async () => {
  mockFetch(appState([todo('Steuererklärung'), todo('Milk'), todo('Steuer 2025', { done: true })]))
  render(<App />)
  await screen.findByText('Milk')
  fireEvent.keyDown(window, { key: 'f', ctrlKey: true })
  const search = screen.getByPlaceholderText('Search')
  fireEvent.change(search, { target: { value: 'steuer' } })
  expect(screen.queryByText('Milk')).toBeNull()
  expect(screen.getByText('Steuererklärung')).toBeTruthy()
  expect(screen.getByText('Steuer 2025')).toBeTruthy()
  fireEvent.keyDown(search, { key: 'Escape' })
  expect(screen.queryByPlaceholderText('Search')).toBeNull()
  expect(screen.getByText('Milk')).toBeTruthy()
})

test('a 409 shows the fresh state without an error', async () => {
  const fresh = appState([todo('Renamed on the Mac')])
  mockFetch(appState([todo('Alpha')]), call => (call.method === 'PATCH' ? { status: 409, body: fresh } : undefined))
  render(<App />)
  await screen.findByText('Alpha')
  fireEvent.click(screen.getByRole('checkbox', { name: 'Complete “Alpha”' }))
  await screen.findByText('Renamed on the Mac')
  expect(screen.queryByRole('alert')).toBeNull()
})

test('a failed request shows an error banner', async () => {
  mockFetch(appState([todo('Alpha')]), call => (call.method === 'PATCH' ? { status: 500, body: { error: 'Disk full' } } : undefined))
  render(<App />)
  await screen.findByText('Alpha')
  fireEvent.click(screen.getByRole('checkbox', { name: 'Complete “Alpha”' }))
  expect((await screen.findByRole('alert')).textContent).toContain('Disk full')
})

test('without a session the login shows, and logging in loads the list', async () => {
  let loggedIn = false
  const calls = mockFetch(appState([todo('Alpha')]), call => {
    if (call.url === '/api/login') {
      loggedIn = (call.body as { password: string }).password === 'pw'
      return loggedIn ? { status: 204 } : { status: 401, body: { error: 'Wrong password.' } }
    }
    return loggedIn ? undefined : { status: 401, body: { error: 'Not logged in.' } }
  })
  render(<App />)
  const password = await screen.findByLabelText('Password')
  fireEvent.change(password, { target: { value: 'nope' } })
  fireEvent.submit(password.closest('form')!)
  expect(await screen.findByText('Wrong password.')).toBeTruthy()
  fireEvent.change(password, { target: { value: 'pw' } })
  fireEvent.submit(password.closest('form')!)
  await screen.findByText('Alpha')
  expect(calls.filter(c => c.url === '/api/login')).toHaveLength(2)
})

test('live updates replace the list', async () => {
  mockFetch(appState([todo('Alpha')]))
  render(<App />)
  await screen.findByText('Alpha')
  FakeEventSource.emit(appState([todo('Beta')]))
  expect(screen.getByText('Beta')).toBeTruthy()
  expect(screen.queryByText('Alpha')).toBeNull()
})

test('right-click opens the menu: priority, reminder, edit, delete', async () => {
  useClock()
  const calls = mockFetch(appState([todo('Alpha')]))
  render(<App />)
  fireEvent.contextMenu(await screen.findByText('Alpha'))
  const menu = screen.getByRole('menu')
  fireEvent.click(within(menu).getByRole('menuitem', { name: '1 High' }))
  await waitFor(() => expect(calls.at(-1)).toMatchObject({ method: 'PATCH', body: { priority: 1 } }))

  fireEvent.contextMenu(screen.getByText('Alpha'))
  fireEvent.click(within(screen.getByRole('menu')).getByRole('menuitem', { name: 'Tomorrow' }))
  await waitFor(() => expect(calls.at(-1)).toMatchObject({ body: { reminder: '2026-11-25T09:00' } }))

  fireEvent.contextMenu(screen.getByText('Alpha'))
  fireEvent.click(within(screen.getByRole('menu')).getByRole('menuitem', { name: 'Delete' }))
  await waitFor(() => expect(calls.at(-1)).toMatchObject({ method: 'DELETE', url: '/api/todos/Alpha' }))
})

test('Edit renames in place and saves while typing', async () => {
  const calls = mockFetch(appState([todo('Alpha')]))
  render(<App />)
  fireEvent.contextMenu(await screen.findByText('Alpha'))
  fireEvent.click(within(screen.getByRole('menu')).getByRole('menuitem', { name: 'Edit' }))
  const input = screen.getByDisplayValue('Alpha')
  fireEvent.change(input, { target: { value: 'Alpha two' } })
  await waitFor(() => expect(calls.at(-1)).toMatchObject({ method: 'PATCH', body: { text: 'Alpha two' } }), { timeout: 2000 })
  fireEvent.keyDown(input, { key: 'Enter' })
  expect(screen.queryByDisplayValue('Alpha two')).toBeNull()
})

test('badges show subtasks, images, attachments and the reminder', async () => {
  useClock()
  mockFetch(appState([todo('Alpha', {
    reminder: '2026-12-02T14:30',
    subtasks: [{ id: 'a', text: 'a', done: true }, { id: 'b', text: 'b', done: false }],
    images: ['Todos-images/x.png'],
    attachments: [{ name: 'f', path: 'Todos-files/f' }, { name: 'g', path: 'Todos-files/g' }],
  })]))
  render(<App />)
  const row = (await screen.findByText('Alpha')).closest('li')!
  expect(row.textContent).toContain('☑ 1/2')
  expect(row.textContent).toContain('🖼 1')
  expect(row.textContent).toContain('📎 2')
  expect(row.textContent).toContain('2 Dec, 14:30')
})
