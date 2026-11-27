// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Christopher De Nicolo
//
// SPDX-License-Identifier: MIT

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { App } from '../../client/App'
import { appState, FakeEventSource, mockFetch, todo } from './helpers'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  history.replaceState(null, '', '/')
})

async function openDetails(items = [todo('Alpha', { notes: 'old notes', priority: 2 })]) {
  const calls = mockFetch(appState(items))
  location.hash = `#todo/${items[0].id}`
  render(<App />)
  const dialog = await screen.findByRole('dialog', { name: 'Details' })
  return { calls, dialog }
}

test('#todo/<id> opens the details; Close goes back to the list', async () => {
  const { dialog } = await openDetails()
  expect(within(dialog).getByLabelText('Title')).toHaveProperty('value', 'Alpha')
  expect(within(dialog).getByLabelText('Notes')).toHaveProperty('value', 'old notes')
  fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
})

test('notes save once, 600 ms after typing stops', async () => {
  const { calls, dialog } = await openDetails()
  const notes = within(dialog).getByLabelText('Notes')
  fireEvent.focus(notes)
  fireEvent.change(notes, { target: { value: 'n' } })
  fireEvent.change(notes, { target: { value: 'new' } })
  await new Promise(r => setTimeout(r, 300))
  expect(calls.filter(c => c.method === 'PATCH')).toEqual([])
  await waitFor(() => expect(calls.filter(c => c.method === 'PATCH')).toEqual([
    { method: 'PATCH', url: '/api/todos/Alpha', body: { notes: 'new' } },
  ]))
})

test('a live update does not overwrite notes while they are being edited', async () => {
  const { dialog } = await openDetails()
  const notes = within(dialog).getByLabelText('Notes') as HTMLTextAreaElement
  fireEvent.focus(notes)
  FakeEventSource.emit(appState([todo('Alpha', { notes: 'changed on the Mac', priority: 2 })]))
  expect(notes.value).toBe('old notes')
  fireEvent.blur(notes)
  expect(notes.value).toBe('changed on the Mac')
})

test('a live update does not overwrite the title while it is being edited', async () => {
  const { dialog } = await openDetails()
  const title = within(dialog).getByLabelText('Title') as HTMLInputElement
  fireEvent.focus(title)
  fireEvent.change(title, { target: { value: 'Alpha typing' } })
  FakeEventSource.emit(appState([todo('Alpha', { notes: 'old notes', priority: 2 }), todo('Other')]))
  expect(title.value).toBe('Alpha typing')
})

test('reminder presets, picker and clear', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-11-24T08:00:00Z'))
  const { calls, dialog } = await openDetails()
  fireEvent.click(within(dialog).getByRole('button', { name: 'Tomorrow' }))
  await waitFor(() => expect(calls.at(-1)).toMatchObject({ method: 'PATCH', body: { reminder: '2026-11-25T09:00' } }))
  fireEvent.change(within(dialog).getByLabelText('Remind me at'), { target: { value: '2026-12-24T18:00' } })
  await waitFor(() => expect(calls.at(-1)).toMatchObject({ body: { reminder: '2026-12-24T18:00' } }))
})

test('tapping the selected priority clears it', async () => {
  const { calls, dialog } = await openDetails()
  const medium = within(dialog).getByRole('button', { name: '2 Medium' })
  expect(medium.getAttribute('aria-pressed')).toBe('true')
  fireEvent.click(medium)
  await waitFor(() => expect(calls.at(-1)).toMatchObject({ method: 'PATCH', body: { priority: null } }))
  fireEvent.click(within(dialog).getByRole('button', { name: '1 High' }))
  await waitFor(() => expect(calls.at(-1)).toMatchObject({ body: { priority: 1 } }))
})

test('subtasks: add, check off, delete', async () => {
  const { calls, dialog } = await openDetails([todo('Alpha', { subtasks: [{ id: 's1', text: 'Step', done: false }] })])
  const add = within(dialog).getByPlaceholderText('Add a subtask…')
  fireEvent.change(add, { target: { value: 'Next step' } })
  fireEvent.keyDown(add, { key: 'Enter' })
  await waitFor(() => expect(calls.at(-1)).toMatchObject({ method: 'POST', url: '/api/todos/Alpha/subtasks', body: { text: 'Next step' } }))
  fireEvent.click(within(dialog).getByRole('checkbox', { name: 'Step' }))
  await waitFor(() => expect(calls.at(-1)).toMatchObject({ method: 'PATCH', url: '/api/todos/Alpha/subtasks/s1', body: { done: true } }))
  fireEvent.click(within(dialog).getByRole('button', { name: 'Delete subtask “Step”' }))
  await waitFor(() => expect(calls.at(-1)).toMatchObject({ method: 'DELETE', url: '/api/todos/Alpha/subtasks/s1' }))
})

test('pasting an image uploads it to the images', async () => {
  const { calls, dialog } = await openDetails()
  const file = new File(['png'], 'shot.png', { type: 'image/png' })
  fireEvent.paste(dialog, { clipboardData: { files: [file] } })
  await waitFor(() => expect(calls.at(-1)).toMatchObject({ method: 'POST', url: '/api/todos/Alpha/images' }))
  expect((calls.at(-1)!.body as FormData).getAll('files').map(f => (f as File).name)).toEqual(['shot.png'])
})

test('dropping files sorts images and other files', async () => {
  const { calls, dialog } = await openDetails()
  const pdf = new File(['%PDF'], 'Report.pdf', { type: 'application/pdf' })
  const jpg = new File(['jpg'], 'photo.jpg', { type: 'image/jpeg' })
  fireEvent.drop(dialog, { dataTransfer: { files: [pdf, jpg] } })
  await waitFor(() => expect(calls.filter(c => c.method === 'POST').map(c => c.url).sort()).toEqual([
    '/api/todos/Alpha/attachments', '/api/todos/Alpha/images',
  ]))
})

test('images open a large preview; attachments link to their file', async () => {
  const { dialog } = await openDetails([todo('Alpha', {
    images: ['Todos-images/a b.png'],
    attachments: [{ name: 'Bericht März.pdf', path: 'Todos-files/Bericht März.pdf' }],
  })])
  const link = within(dialog).getByRole('link', { name: 'Bericht März.pdf' })
  expect(link.getAttribute('href')).toBe('/files/Todos-files/Bericht%20M%C3%A4rz.pdf')
  fireEvent.click(within(dialog).getByRole('button', { name: 'Show image a b.png' }))
  const preview = screen.getByRole('dialog', { name: 'Image preview' })
  expect(within(preview).getByRole('img').getAttribute('src')).toBe('/files/Todos-images/a%20b.png')
  fireEvent.keyDown(window, { key: 'Escape' })
  expect(screen.queryByRole('dialog', { name: 'Image preview' })).toBeNull()
  expect(screen.getByRole('dialog', { name: 'Details' })).toBeTruthy()
})

test('when the opened id disappears, a todo with the same title stays open', async () => {
  const { dialog } = await openDetails([todo('Alpha')])
  // The Mac rewrote the file; the server gave the todo a new id.
  FakeEventSource.emit(appState([{ ...todo('Alpha'), id: 'new-id', notes: 'from the Mac' }]))
  expect(within(dialog).getByLabelText('Notes')).toHaveProperty('value', 'from the Mac')
  act(() => FakeEventSource.emit(appState([todo('Something else')])))
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Details' })).toBeNull())
})

test('Delete removes the todo and closes the details', async () => {
  const { calls, dialog } = await openDetails()
  fireEvent.click(within(dialog).getByRole('button', { name: 'Delete Todo' }))
  await waitFor(() => expect(calls.at(-1)).toMatchObject({ method: 'DELETE', url: '/api/todos/Alpha' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
})
