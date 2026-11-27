// SPDX-FileCopyrightText: 2026 Christopher De Nicolo
//
// SPDX-License-Identifier: MIT

/** 1 is the most urgent. Stored as a trailing `!1`, `!2` or `!3` on the todo line. */
export type Priority = 1 | 2 | 3

/** A checklist entry inside a todo, stored as an indented `- [ ]` line. */
export interface Subtask {
  id: string
  text: string
  done: boolean
}

/** A file attached to a todo, stored as an indented `- [name](path)` line. */
export interface Attachment {
  name: string
  /** As written in the Markdown file, usually relative to the todo file. */
  path: string
}

/** One todo as it lives in the Markdown file. */
export interface TodoItem {
  id: string
  text: string
  done: boolean
  priority: Priority | null
  /** Local wall-clock time `YYYY-MM-DDTHH:MM`, no time zone. */
  reminder: string | null
  subtasks: Subtask[]
  /** Image paths as written in `  ![](path)` lines. */
  images: string[]
  attachments: Attachment[]
  /** Any other indented text under the todo, without its indentation. */
  notes: string
}

export interface GitStatus {
  repo: boolean
  working: boolean
  lastCommit: string | null
  lastError: string | null
  conflictBranch: string | null
}

export interface AppState {
  items: TodoItem[]
  git: GitStatus
  tz: string
  fileName: string
}
