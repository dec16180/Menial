// SPDX-FileCopyrightText: 2026 Christopher De Nicolo
//
// SPDX-License-Identifier: MIT

import { useEffect, useRef, useState, type ClipboardEvent, type DragEvent } from 'react'
import { reminderPresets } from '../shared/todo'
import type { AppState, Priority, TodoItem } from '../shared/types'
import { api, fileUrl } from './api'
import { PRIORITY_LABELS } from './format'

interface Props {
  item: TodoItem
  now: string
  run: (request: Promise<AppState>) => Promise<void>
  onClose: () => void
}

/** Everything about one todo: a sheet on phones, a side panel on wide screens. */
export function Details({ item, now, run, onClose }: Props) {
  const [preview, setPreview] = useState<string | null>(null)
  const id = item.id

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      if (preview) setPreview(null)
      else onClose()
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [preview, onClose])

  const upload = (files: File[]) => {
    const images = files.filter(f => f.type.startsWith('image/'))
    const others = files.filter(f => !f.type.startsWith('image/'))
    if (images.length) void run(api.upload(id, 'images', images))
    if (others.length) void run(api.upload(id, 'attachments', others))
  }
  const paste = (e: ClipboardEvent) => {
    const files = Array.from(e.clipboardData?.files ?? [])
    if (!files.length) return
    e.preventDefault()
    upload(files)
  }
  const drop = (e: DragEvent) => {
    e.preventDefault()
    upload(Array.from(e.dataTransfer?.files ?? []))
  }

  return (
    <>
      <div className="scrim" onClick={onClose} />
      <section
        className="details" role="dialog" aria-label="Details"
        onPaste={paste} onDragOver={e => e.preventDefault()} onDrop={drop}
      >
        <div className="details-bar">
          <button type="button" className="link" onClick={onClose}>Close</button>
        </div>

        <EditableText
          label="Title" value={item.text} delay={400} className="details-title"
          onSave={text => text.trim() && void run(api.patch(id, { text }))}
        />

        <div className="chips" role="group" aria-label="Priority">
          {([1, 2, 3] as Priority[]).map(p => (
            <button
              key={p} type="button" className={`chip p${p}`} aria-pressed={item.priority === p}
              onClick={() => void run(api.patch(id, { priority: item.priority === p ? null : p }))}
            >
              {p} {PRIORITY_LABELS[p]}
            </button>
          ))}
        </div>

        <ReminderPicker reminder={item.reminder} now={now} onChange={reminder => void run(api.patch(id, { reminder }))} />

        <h2>Notes</h2>
        <EditableText
          label="Notes" value={item.notes} delay={600} multiline className="notes"
          onSave={notes => void run(api.patch(id, { notes }))}
        />

        <h2>Subtasks</h2>
        <Subtasks item={item} run={run} />

        <h2>Images</h2>
        {item.images.length > 0 && (
          <div className="image-grid">
            {item.images.map(path => (
              <div key={path} className="thumb">
                <button type="button" aria-label={`Show image ${path.split('/').pop()}`} onClick={() => setPreview(path)}>
                  <img src={fileUrl(path)} alt="" loading="lazy" />
                </button>
                <button type="button" className="remove" aria-label={`Remove image ${path.split('/').pop()}`}
                  onClick={() => void run(api.removeMedia(id, 'images', path))}>✕</button>
              </div>
            ))}
          </div>
        )}
        <FilePicker label="Add Images…" accept="image/*" onFiles={files => void run(api.upload(id, 'images', files))} />

        <h2>Attachments</h2>
        {item.attachments.length > 0 && (
          <ul className="attachments">
            {item.attachments.map(file => (
              <li key={file.path}>
                <a href={fileUrl(file.path)} download={file.name}>{file.name}</a>
                <button type="button" className="remove" aria-label={`Remove “${file.name}”`}
                  onClick={() => void run(api.removeMedia(id, 'attachments', file.path))}>✕</button>
              </li>
            ))}
          </ul>
        )}
        <FilePicker label="Add Files…" onFiles={files => void run(api.upload(id, 'attachments', files))} />
        <p className="hint">You can also drop files here or paste a screenshot.</p>

        <button type="button" className="delete-todo" onClick={() => {
          void run(api.remove(id))
          onClose()
        }}>Delete Todo</button>
      </section>

      {preview && (
        <div className="preview" role="dialog" aria-label="Image preview" onClick={() => setPreview(null)}>
          <img src={fileUrl(preview)} alt={preview.split('/').pop()} />
        </div>
      )}
    </>
  )
}

/**
 * A text field that saves while typing (debounced). While it has focus, changes
 * arriving from the server don't replace what is being typed.
 */
function EditableText({ label, value, delay, multiline, className, onSave }: {
  label: string
  value: string
  delay: number
  multiline?: boolean
  className?: string
  onSave: (value: string) => void
}) {
  const [text, setText] = useState(value)
  const focused = useRef(false)
  const pending = useRef<string | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const save = useRef(onSave)
  save.current = onSave

  useEffect(() => {
    if (!focused.current && pending.current === null) setText(value)
  }, [value])

  const flush = () => {
    if (timer.current) clearTimeout(timer.current)
    timer.current = null
    if (pending.current !== null) save.current(pending.current)
    pending.current = null
  }
  useEffect(() => flush, [])

  const props = {
    'aria-label': label,
    className,
    value: text,
    onFocus: () => {
      focused.current = true
    },
    onBlur: () => {
      focused.current = false
      const typed = pending.current !== null
      flush()
      // Without own changes, show what the server has now.
      if (!typed) setText(value)
    },
    onChange: (e: { target: { value: string } }) => {
      setText(e.target.value)
      pending.current = e.target.value
      if (timer.current) clearTimeout(timer.current)
      timer.current = setTimeout(flush, delay)
    },
  }
  return multiline ? <textarea rows={4} placeholder="Notes" {...props} /> : <input {...props} />
}

function ReminderPicker({ reminder, now, onChange }: { reminder: string | null; now: string; onChange: (r: string | null) => void }) {
  const presets = reminderPresets(now)
  return (
    <div className="reminder-picker">
      <label>
        <span>Remind me at</span>
        <input
          type="datetime-local" value={reminder ?? ''}
          onChange={e => {
            const value = e.target.value.slice(0, 16)
            onChange(value.length === 16 ? value : null)
          }}
        />
      </label>
      <div className="chips">
        <button type="button" className="chip" onClick={() => onChange(presets.inAnHour)}>In 1 Hour</button>
        <button type="button" className="chip" onClick={() => onChange(presets.tomorrow)}>Tomorrow</button>
        <button type="button" className="chip" onClick={() => onChange(presets.nextWeek)}>Next Week</button>
        {reminder && <button type="button" className="chip" onClick={() => onChange(null)}>Clear</button>}
      </div>
    </div>
  )
}

function Subtasks({ item, run }: { item: TodoItem; run: Props['run'] }) {
  const [draft, setDraft] = useState('')
  return (
    <div className="subtasks">
      <ul>
        {item.subtasks.map(sub => (
          <li key={sub.id} className={sub.done ? 'done' : ''}>
            <input
              type="checkbox" checked={sub.done} aria-label={sub.text}
              onChange={() => void run(api.subtask.patch(item.id, sub.id, { done: !sub.done }))}
            />
            <EditableText
              label={`Subtask ${sub.text}`} value={sub.text} delay={600} className="subtask-text"
              onSave={text => text.trim() && void run(api.subtask.patch(item.id, sub.id, { text }))}
            />
            <button type="button" className="remove" aria-label={`Delete subtask “${sub.text}”`}
              onClick={() => void run(api.subtask.remove(item.id, sub.id))}>✕</button>
          </li>
        ))}
      </ul>
      <input
        className="subtask-add" placeholder="Add a subtask…" value={draft} aria-label="Add a subtask"
        onChange={e => setDraft(e.target.value)}
        onKeyDown={e => {
          if (e.key !== 'Enter' || e.nativeEvent.isComposing || !draft.trim()) return
          void run(api.subtask.add(item.id, draft))
          setDraft('')
        }}
      />
    </div>
  )
}

function FilePicker({ label, accept, onFiles }: { label: string; accept?: string; onFiles: (files: File[]) => void }) {
  return (
    <label className="file-picker">
      {label}
      <input
        type="file" multiple accept={accept}
        onChange={e => {
          const files = Array.from(e.target.files ?? [])
          if (files.length) onFiles(files)
          e.target.value = ''
        }}
      />
    </label>
  )
}
