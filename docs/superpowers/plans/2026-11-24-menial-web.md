<!--
SPDX-FileCopyrightText: 2026 Christopher De Nicolo

SPDX-License-Identifier: MIT
-->

# Menial Web Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A hosted, login-protected web app (PWA) on example.com that edits the same git-synced `Todos.md` as the Menial Mac app, with a todo-aware git merge driver in both.

**Architecture:** One Node process holds a git clone of `~/todo.git`, a port of Menial's `MarkdownCodec`/`TodoStore`/`GitSync`, an HTTP API with SSE live updates, and a Web Push reminder scheduler. A React PWA is the UI. A shared TypeScript merge (and a Swift twin in Menial) is registered as git merge driver `menial-todos`.

**Tech Stack:** Node 24 (≥22), TypeScript, Hono + `@hono/node-server`, React 18 + Vite, `web-push`, Vitest (+ jsdom, @testing-library/react). Swift 6 for the Menial change.

**Spec:** `docs/superpowers/specs/2026-11-24-menial-web-design.md`

## Global Constraints

- The file format must stay byte-compatible with Menial's `MarkdownCodec.serialize` (Sources/Menial/TodoItem.swift). Folder names: `<file stem with spaces→->-images`, `…-files`.
- Reminders are local wall-clock strings `YYYY-MM-DDTHH:MM` (no zone). The web side keeps them as strings. "Now" is computed in env `TZ` (IANA, e.g. `Europe/Berlin`).
- Commit messages use Menial's exact wording and curly quotes `“…”` (see Task 5). Fallback git identity: `Menial Web <menial-web@localhost>`.
- Commit debounce: 3 s of quiet. Periodic pull: every 60 s. Pre-mutation pull if the last pull is older than 10 s. Rename burst window: 10 s.
- Uploads: max 25 MB per file. Session: 90 days, `HttpOnly; Secure; SameSite=Lax`. Login: max 5 attempts per minute per IP.
- Reminder scheduler tick: 30 s. Reminders missed while the server was down are not sent.
- Merge driver name: `menial-todos`. `.gitattributes` line: `<todo path relative to repo root> merge=menial-todos`.
- Every new source file starts with the SPDX header used in this repo (`SPDX-FileCopyrightText: 2026 Christopher De Nicolo`, `SPDX-License-Identifier: MIT`).
- The user's real todo file is never copied into this repository.
- Server listens on `127.0.0.1:${PORT:-8787}` behind a reverse proxy; trust `X-Forwarded-For` only from 127.0.0.1.

## Review Focus

1. **Two todos with the same title.** Toggling/editing the second one changes that one, not the first; ID carry-over and merge (nth occurrence) keep both. Tests in Task 2 (merge), Task 5 (store).
2. **Path traversal in upload names and `/files/` URLs** (`../../etc/passwd`, `a/../../b`, absolute paths, `%2e%2e`). Must never read or write outside the todo file's directory. Tests in Task 5 (files) and Task 7 (route).
3. **Live update arriving while the user types** a title, notes or subtask. The focused field must not be overwritten by the SSE echo or by a change from the Mac. Test in Task 10.
4. **Server restarts with uncommitted changes in its clone** (crash between write and commit). Startup commits them as `Save uncommitted changes` before pulling. Test in Task 6.
5. **Mutation for an ID that vanished in a reload** (the Mac deleted or renamed it). The API returns 409 with the fresh state, and the client re-renders without an error banner. Tests in Task 7 and Task 9.

---

## File Structure

```
web/
  package.json, tsconfig.json, vite.config.ts, vitest.config.ts, .gitignore
  shared/
    types.ts          TodoItem, Subtask, Attachment, Priority, AppState, GitStatus
    codec.ts          parse/serialize + helpers (port of MarkdownCodec)
    todo.ts           matches(), isDue(), shownPriority(), openItems(), localNow(), reminderPresets()
    merge.ts          mergeTodos(base, current, other): string | null
  server/
    config.ts         loadConfig(env): Config
    files.ts          TodoFiles: paths, storeImage, storeAttachment, resolve, deleteUnused
    store.ts          Store: items + all mutations + load/save + change events
    git.ts            GitSync: queue, debounce, commit, pull, push, conflict branch, bootstrap
    merge-driver.ts   CLI: node merge-driver.js %O %A %B
    auth.ts           password check, session cookie, rate limit
    push.ts           PushSubscriptions + ReminderScheduler
    app.ts            createApp(deps): Hono (routes, SSE, static files)
    index.ts          wires everything, starts timers and server
  client/
    index.html, main.tsx, api.ts, useAppState.ts
    App.tsx, Login.tsx, Header.tsx, AddField.tsx, TodoRow.tsx, TodoMenu.tsx
    Details.tsx, ReminderPicker.tsx, PriorityChips.tsx, Subtasks.tsx, Media.tsx, ImagePreview.tsx
    Settings.tsx, push.ts, styles.css
    public/manifest.webmanifest, public/sw.js, public/icon-192.png, public/icon-512.png
  scripts/setup.ts    prints PASSWORD_HASH, SESSION_SECRET, VAPID keys
  test/
    vectors/codec/*.md          inputs (synthetic, no personal data)
    vectors/codec/*.swift.md    Menial's output, generated (Task 4)
    vectors/merge/<case>/{base,current,other,expected}.md
    helpers/repo.ts             temp bare repo + clone helpers for git tests
    *.test.ts(x)
  deploy/menial-web.service, deploy/Caddyfile.example, deploy/nginx.conf.example
  README.md
Sources/Menial/TodoMerge.swift   (new) Swift twin of shared/merge.ts + driver entry
Sources/Menial/main.swift        (modify) handle --merge-todos before AppKit
Sources/Menial/GitSync.swift     (modify) pass the driver on pull
README.md                        (modify) "Web app" + "Todo-aware merging" sections
```

---

### Task 1: Scaffold `web/` and port the codec

**Files:**
- Create: `web/package.json`, `web/tsconfig.json`, `web/vitest.config.ts`, `web/.gitignore`, `web/shared/types.ts`, `web/shared/codec.ts`
- Test: `web/test/codec.test.ts`, `web/test/vectors/codec/*.md`

**Interfaces:**
- Produces (`shared/types.ts`):
  ```ts
  export type Priority = 1 | 2 | 3
  export interface Subtask { id: string; text: string; done: boolean }
  export interface Attachment { name: string; path: string }
  export interface TodoItem {
    id: string; text: string; done: boolean; priority: Priority | null
    reminder: string | null          // "YYYY-MM-DDTHH:MM", local wall time
    subtasks: Subtask[]; images: string[]; attachments: Attachment[]; notes: string
  }
  export interface GitStatus { repo: boolean; working: boolean; lastCommit: string | null; lastError: string | null; conflictBranch: string | null }
  export interface AppState { items: TodoItem[]; git: GitStatus; tz: string; fileName: string }
  ```
- Produces (`shared/codec.ts`), each a straight port of the Swift function with the same name:
  `parse(md: string): TodoItem[]` (fresh `crypto.randomUUID()` ids), `serialize(items: TodoItem[]): string`, `parseTask(line): {done, text} | null`, `splitTags(text): {text, priority, reminder}`, `parseReminder(tag: string): string | null` (accepts `@YYYY-MM-DD` → `T09:00`, rejects impossible dates like Feb 30), `byPriority<T>(items: T[], prio: (t: T) => Priority | null = i => i.priority): T[]` (stable), `parseImage`, `parseAttachment`, `linkText`, `imageLink`, `dedent`, `singleLine`, `reminderTag(r: string): string` (`"@" + r`).

- [ ] **Step 1:** Create `package.json` (scripts: `dev`, `build` = `vite build && tsc -p tsconfig.server.json`, `start` = `node dist/server/index.js`, `test` = `vitest run`, `setup` = `tsx scripts/setup.ts`), `tsconfig.json` (strict, ES2022, `moduleResolution: bundler`, `jsx: react-jsx`), and `vitest.config.ts` (default env `node`; `client/**` tests use `jsdom` via `environmentMatchGlobs`). Run `npm install` in `web/`. Expected: no errors.
- [ ] **Step 2: Write the codec vectors and failing tests.** Add synthetic inputs in `test/vectors/codec/`: `basic.md` (the README example), `tags.md` (`!1 @2026-11-02`, tags in either order, `@2026-02-30` stays text, `Pay !4`, a lone `!1` stays the title), `notes.md` (paragraphs with several blank lines, a web link `- [site](https://x)` that stays a note, a tab-indented line), `media.md` (image with spaces `![](<Todos-images/a b.png>)`, attachment named `x` so `- [x](Todos-files/x)` is an attachment and not a subtask, CRLF line endings), `messy.md` (`* [X]`, `+ [ ]`, loose top-level paragraphs, a `## Done` with an open item under it, a heading in between). `codec.test.ts` asserts on parse results field by field for each, plus:
  ```ts
  test('serialize(parse(x)) is idempotent', () => { for (const f of vectors) { const once = serialize(parse(read(f))); expect(serialize(parse(once))).toBe(once) } })
  test('basic.md round-trips byte for byte', () => expect(serialize(parse(read('basic.md')))).toBe(read('basic.md')))
  test('open items written by priority, done under ## Done', ...)   // exact expected string
  test('splitTags', () => expect(splitTags('Pay rent @2026-11-02 !1')).toEqual({ text: 'Pay rent', priority: 1, reminder: '2026-11-02T09:00' }))
  ```
- [ ] **Step 3:** Run `npx vitest run test/codec.test.ts`. Expected: FAIL (module not found).
- [ ] **Step 4:** Implement `shared/types.ts` and `shared/codec.ts` by porting `Sources/Menial/TodoItem.swift` lines 81–319 line for line. `parseReminder` validates by round-tripping through `Date.UTC` components (the year, month, day, hour and minute must come back unchanged).
- [ ] **Step 5:** Run `npx vitest run test/codec.test.ts`. Expected: PASS.
- [ ] **Step 6:** Commit: `git add web && git commit -m "Port Menial's Markdown codec to TypeScript"`

### Task 2: Todo helpers and the todo-aware merge (TypeScript)

**Files:**
- Create: `web/shared/todo.ts`, `web/shared/merge.ts`, `web/test/vectors/merge/<case>/{base,current,other,expected}.md`
- Test: `web/test/todo.test.ts`, `web/test/merge.test.ts`

**Interfaces:**
- Consumes: `parse`, `serialize`, types from Task 1.
- Produces (`shared/todo.ts`):
  `localNow(tz: string, at?: Date): string` (`YYYY-MM-DDTHH:MM` via `Intl.DateTimeFormat`), `isDue(item, now: string): boolean`, `shownPriority(item, now): Priority | null`, `openItems(items, now): TodoItem[]` (byPriority on shownPriority), `doneItems(items)`, `matches(item, query, now): boolean`, `reminderPresets(now: string): { inAnHour: string; tomorrow: string; nextWeek: string }`.
- Produces (`shared/merge.ts`): `mergeTodos(base: string, current: string, other: string): string | null`. Here `current` = `%A` and `other` = `%B`. It returns the serialized merge, or `null` when an input "doesn't parse sanely" (defined as: the input is non-empty after trim, but `parse` finds 0 todos while the text contains a line matching `/^[-*+]\s+\[[ xX]\]/m`).

- [ ] **Step 1: Failing tests for `todo.ts`:** `matches` ignores case and accents (`steuererklarung` matches `Steuererklärung`, using `normalize('NFD')` with combining marks stripped, then `toLocaleLowerCase`); all words must match; `!1` matches a due todo with stored priority 3; `@2026-11` matches reminder `2026-11-02T09:00`; it searches notes, subtask text and attachment names. `isDue` is false for done todos. `localNow('Europe/Berlin', new Date('2026-11-24T08:00:00Z'))` is `'2026-11-24T09:00'`. Presets: `tomorrow` from `2026-11-24T22:30` is `2026-11-25T09:00`, `inAnHour` crosses midnight correctly.
- [ ] **Step 2: Merge vectors**, one folder each, written by hand: `identical` (all three equal → expected = serialize(parse)), `add-both-sides`, `toggle-vs-edit-neighbour` (one side checks todo A (moves to Done), the other edits notes of todo B), `delete-vs-unchanged`, `delete-vs-changed` (kept, with the change), `rename-vs-edit-old` (both survive), `both-change-priority` (other wins), `both-change-notes` (other's notes + blank line + current's), `subtasks-set-merge` (both add, one removes), `images-and-attachments`, `duplicate-titles` (two "Call mom", the second one changed on one side). New todos from `current` are inserted at the top.
- [ ] **Step 3:** `merge.test.ts` runs every vector: `expect(mergeTodos(base, current, other)).toBe(expected)`. It also asserts that `mergeTodos(x, x, x) === serialize(parse(x))` for all codec vectors, and that `mergeTodos('', '- [ ] a\n', garbageWithTasks)` returns `null`. Run `npx vitest run test/todo.test.ts test/merge.test.ts`. Expected: FAIL.
- [ ] **Step 4:** Implement `todo.ts`.
- [ ] **Step 5:** Implement `merge.ts`. The algorithm, since the rules leave ordering open:
  ```
  key(item, list) = text + "\u0000" + (index of this item among items with the same text in that list)
  B = other, A = current, O = base (maps key → item)
  result = []
  for each b in other (in order):
    o = O[key]; a = A[key]
    if !o: push b                                           // added in other (or added in both)
    else if !a: push b if changed(o,b) else drop            // current deleted it
    else push fieldMerge(o, a, b)
  for each a in current not in other:
    o = O[key]
    if !o: insert a at the top (keep current's relative order)   // added in current
    else if changed(o,a): push a                            // other deleted, current changed → keep
  fieldMerge: done/priority/reminder/text: b differs from o ? b : a
              notes: a==o ? b : b==o ? a : (a==b ? b : b + "\n\n" + a)
              subtasks (key: text), images, attachments (key: path): three-way set merge, order = b's, then a's additions
  changed(x,y) compares all fields except ids.
  return serialize(result)
  ```
- [ ] **Step 6:** Run the tests. Expected: PASS. Commit: `git commit -m "Add todo helpers and todo-aware merge"`

### Task 3: Merge driver CLI (Node)

**Files:**
- Create: `web/server/merge-driver.ts`, `web/tsconfig.server.json` (compiles `server/` + `shared/` to `dist/`)
- Test: `web/test/merge-driver.test.ts`

**Interfaces:**
- Consumes: `mergeTodos` from Task 2.
- Produces: `dist/server/merge-driver.js`. Usage: `node merge-driver.js <O> <A> <B>`. It writes the result to `<A>` and exits 0, or exits 1 when `mergeTodos` returns `null`. It also exports `runDriver(argv: string[]): number` for tests.

- [ ] **Step 1: Failing test:** a git integration test using `test/helpers/repo.ts`. The helper is `makeRepo(): Promise<{ bare: string; clone(name): Promise<string>; git(dir, ...args): Promise<string> }>` on `fs.mkdtemp`, with `user.name`/`email` set per clone. Two clones of a bare repo with `.gitattributes` `Todos.md merge=menial-todos`. Clone X checks off todo A and pushes. Clone Y edits the notes of todo B, then `git -c merge.menial-todos.driver="node <tsx-compiled driver> %O %A %B" pull --rebase`. Assert that the exit code is 0 and the file equals the expected vector `toggle-vs-edit-neighbour/expected.md`. Also test that without `-c …driver` the same pull conflicts, which proves the test is real.
- [ ] **Step 2:** Run it. Expected: FAIL.
- [ ] **Step 3:** Implement `runDriver` and the CLI entry. In tests, invoke the driver via `npx tsx server/merge-driver.ts`.
- [ ] **Step 4:** Run it. Expected: PASS. Commit: `git commit -m "Add Node merge driver for todo files"`

### Task 4: Swift twin of the merge in Menial + parity tests

**Files:**
- Create: `Sources/Menial/TodoMerge.swift`
- Modify: `Sources/Menial/main.swift` (before `MainActor.assumeIsolated`), `Sources/Menial/GitSync.swift` (`pull(_:)`, ~line 202)
- Create: `web/scripts/gen-swift-vectors.sh`, `web/test/vectors/codec/*.swift.md` (generated)
- Test: `web/test/swift-parity.test.ts`

**Interfaces:**
- Produces (Swift): `enum TodoMerge { static func merge(base: String, current: String, other: String) -> String?; static func runDriver(_ args: [String]) -> Int32 }`. These mirror `mergeTodos`/`runDriver` exactly, including the "doesn't parse sanely" rule and the algorithm in Task 2 Step 5. Fields are compared without `id`.
- `main.swift`: `if CommandLine.arguments.count == 5, CommandLine.arguments[1] == "--merge-todos" { exit(TodoMerge.runDriver(Array(CommandLine.arguments.dropFirst(2)))) }`
- `GitSync.pull`: prepend `-c merge.menial-todos.name=Menial todo merge -c merge.menial-todos.driver=<q(exe)> --merge-todos %O %A %B`, where `exe = Bundle.main.executablePath` and `q` single-quotes and escapes `'` as `'\''`.

- [ ] **Step 1: Failing parity test** `swift-parity.test.ts`. It is skipped unless `process.platform === 'darwin'` and `../.build/debug/Menial` exists. (1) For every merge vector, copy `current.md` to a temp file, run `Menial --merge-todos base tmp other`, and expect the exit code 0 and the content `=== expected.md`. (2) For every codec input, the committed `*.swift.md` `=== serialize(parse(input))` from TS.
- [ ] **Step 2:** Write `gen-swift-vectors.sh`. It runs `swift build` at the repo root; then, for each `test/vectors/codec/*.md` (excluding `*.swift.md`), it copies the input three times and runs `Menial --merge-todos c1 c2 c3`. An identical merge equals Menial's own serialize. The result goes to `<name>.swift.md`. Run the script. Expected: it fails because `--merge-todos` doesn't exist yet (Menial would launch the UI: the script uses `timeout 10`, and a non-zero exit fails it).
- [ ] **Step 3:** Implement `TodoMerge.swift` and the two modifications.
- [ ] **Step 4:** Run `swift build && web/scripts/gen-swift-vectors.sh && cd web && npx vitest run test/swift-parity.test.ts`. Expected: PASS. Any mismatch is a TS-port or Swift-merge bug: fix the code, never the generated vector.
- [ ] **Step 5:** Run `./build.sh` to make sure the app still builds. Expected: `✓ Built build/Menial.app`.
- [ ] **Step 6:** Commit: `git add Sources web/scripts web/test && git commit -m "Merge todo files by todo in Menial's git pulls"`

### Task 5: Todo files and the store

**Files:**
- Create: `web/server/files.ts`, `web/server/store.ts`
- Test: `web/test/files.test.ts`, `web/test/store.test.ts`

**Interfaces:**
- Consumes: codec and `todo.ts`.
- Produces (`files.ts`): `class TodoFiles { constructor(todoFile: string); dir: string; imagesFolder: string; filesFolder: string; storeImage(data: Buffer, ext: string): Promise<string> /* "<F>-images/<8 hex>.<ext>" */; storeAttachment(data: Buffer, originalName: string): Promise<Attachment> /* unique "Name 2.ext" */; resolve(relPath: string): string | null /* absolute, or null if outside dir */; deleteUnused(paths: string[], stillUsed: TodoItem[]): Promise<void> /* only inside the two folders */ }`. `originalName` is reduced to its basename after `decodeURIComponent`; empty names and `.`/`..` are rejected.
- Produces (`store.ts`):
  ```ts
  class Store extends EventEmitter /* 'change' → (state items) */ {
    constructor(todoFile: string, files: TodoFiles, record: (change: string, key?: string) => void)
    items: TodoItem[]; load(): Promise<void> /* carries over ids by title, like carryOverIDs; failed read → loadFailed, never save */
    add(raw: string); toggle(id); rename(id, raw); setPriority(id, p: Priority | null); setReminder(id, r: string | null)
    delete(id); clearDone(); setNotes(id, notes); addSubtask(id, raw); toggleSubtask(id, sid); renameSubtask(id, sid, raw); deleteSubtask(id, sid)
    addImages(id, files: {data: Buffer, name: string}[]); removeImage(id, path); addAttachments(id, files: {data: Buffer, name: string}[]); removeAttachment(id, path)
  }
  class UnknownTodo extends Error {}   // thrown for unknown id or subtask id
  ```
  All mutations are `async` and write the whole file atomically (temp file + `rename`). A missing file means `items = []`, and the first save creates it (record `Create todo file`).

- [ ] **Step 1: Failing tests, `files.test.ts`:** an image goes to `Todos-images/<8 hex>.png`. `Report.pdf` twice gives `Report.pdf`, `Report 2.pdf`. Names `../../evil`, `/etc/passwd` and `a/../../b` are stored by their basename inside `Todos-files`. `resolve('../x')`, `resolve('/etc/passwd')` and `resolve('%2e%2e/x')` are `null`. `deleteUnused` keeps files still referenced by another todo and never touches files outside the two folders. A todo file `My Todos.md` uses `My-Todos-images`.
- [ ] **Step 2: Failing tests, `store.test.ts`.** The recorded messages are exact:
  - `add('Pay rent !1 @2026-11-02')` → item at index 0 with priority 1, reminder `2026-11-02T09:00`; record `Add “Pay rent”`
  - toggle → `Complete “X”` / `Reopen “X”`; `setPriority` → `Set priority 2 for “X”` / `Clear priority of “X”`; no record when unchanged
  - `setReminder` → `Set reminder @2026-11-02T09:00 for “X”`, key `reminder:<id>`; clear → `Clear reminder of “X”`
  - `rename(id, 'New title !2 @2026-11-03')` sets priority 2 and that reminder as well (tags in a rename apply, as in Menial)
  - `rename` twice within 10 s → second record `Rename “Old” to “Newer”` with key `rename:<id>` (origin kept); after > 10 s the origin resets (use fake timers)
  - `delete` → `Delete “X”` and its copied image deleted; `clearDone` with 2 → `Clear 2 done todos`, with 1 → `Clear 1 done todo`
  - `setNotes` → `Edit notes of “X”`; subtasks → `Add subtask to`, `Check off subtask of`, `Edit subtask of`, `Delete subtask of` + ` “X”`
  - attachments → `Attach “a.pdf” to “X”` / `Attach 2 files to “X”`; `Remove “a.pdf” from “X”`; images → `Add image to “X”` / `Remove image from “X”`
  - duplicate titles: two `Call mom`; toggling the second's id changes only the second; after `load()` both keep their ids
  - unknown id → `UnknownTodo`; missing file → empty, the first `add` creates it with `# Todos` heading
  - an unreadable file (simulate with a directory at the path) → `loadFailed`; mutations throw and never write
- [ ] **Step 3:** Run them. Expected: FAIL. Implement `files.ts`, then `store.ts` (port `TodoStore.swift`). Run again. Expected: PASS.
- [ ] **Step 4:** Commit: `git commit -m "Add todo store and file handling for the web server"`

### Task 6: Git sync on the server

**Files:**
- Create: `web/server/git.ts`, `web/server/config.ts`
- Test: `web/test/git.test.ts` (uses `test/helpers/repo.ts`)

**Interfaces:**
- Produces (`config.ts`): `loadConfig(env = process.env): Config`, where `Config = { dataDir; repoUrl; branch?: string; todoPath: string /* default 'Todos.md' */; tz; passwordHash; sessionSecret; vapid: {publicKey, privateKey, subject}; port: number; driverCommand: string /* default 'node <dist>/server/merge-driver.js' */ }`. It throws, listing every missing variable.
- Produces (`git.ts`):
  ```ts
  class GitSync extends EventEmitter /* 'pulled' when HEAD changed; 'status' → GitStatus */ {
    constructor(opts: { cloneDir: string; todoPath: string; folders: () => string[]; driverCommand: string; commitDelayMs = 3000 })
    init(repoUrl: string, branch?: string): Promise<void>   // clone if missing; config merge driver in .git/config; bootstrap .gitattributes; commit 'Save uncommitted changes' if dirty; pull
    record(change: string, key?: string): void              // same coalescing as GitSync.record
    flush(): Promise<void>                                  // commit pending now and wait for the queue
    pull(): Promise<void>                                   // flush first; then pull --rebase --autostash
    pullIfStale(maxAgeMs = 10_000): Promise<void>
    sync(): Promise<void>                                   // flush, pull, push
    status: GitStatus
  }
  ```
  Commit = `add -A -- <paths>`, commit only paths with staged changes, subject from `subject(changes)` (`X`, `X and 1 more change`, `X and N more changes`), and a body `- a\n- b` when > 1. Then pull + push (the first push uses `--set-upstream <first remote> HEAD`). Fallback identity when `user.email` is empty. Env `GIT_TERMINAL_PROMPT=0`. Timeout 60 s per command. `.gitattributes` bootstrap: append `<todoPath> merge=menial-todos` if absent, commit `Add todo-aware merging`. On a failed pull: `rebase --abort`; `branch menial-web/conflict-<YYYYMMDD-HHMMSS> HEAD`; push that branch; `reset --hard @{upstream}`; set `status.conflictBranch`; emit `pulled`.

- [ ] **Step 1: Failing tests:**
  - init clones the bare repo, writes `.gitattributes`, and the bare repo's log head is `Add todo-aware merging`
  - three `record` calls within 3 s → one commit `Add “a” and 2 more changes` with the body listing all three (fake timers or `commitDelayMs: 50`)
  - keyed record replaces the earlier message with the same key
  - only the todo file and folders are committed; an unrelated file `other.txt`, modified and staged by hand, stays uncommitted and staged
  - a Mac-side push (second clone, plain git + the driver) then server `pull()` → `pulled` emitted
  - parallel neighbour edits on both clones → no conflict branch, merged file pushed
  - a forced real conflict (the other clone writes a non-todo garbage file over `Todos.md` with task lines, so the driver returns 1) → `status.conflictBranch` starts with `menial-web/conflict-`, the branch exists in the bare repo, and the local HEAD equals upstream
  - restart with a dirty clone: write the file and construct a new `GitSync` + `init` → the bare repo gets `Save uncommitted changes` (Review Focus 4)
- [ ] **Step 2:** Run them. Expected: FAIL. Implement `config.ts` and `git.ts` (`child_process.execFile`, one promise-chain queue as in `GitSync.enqueue`). Run again. Expected: PASS.
- [ ] **Step 3:** Commit: `git commit -m "Add git sync with conflict fallback for the web server"`

### Task 7: Auth, HTTP API, SSE, file serving

**Files:**
- Create: `web/server/auth.ts`, `web/server/app.ts`
- Test: `web/test/auth.test.ts`, `web/test/app.test.ts`

**Interfaces:**
- Produces (`auth.ts`): `hashPassword(pw): Promise<string>` (`scrypt$<salt hex>$<hash hex>`, N=2^15), `verifyPassword(pw, hash): Promise<boolean>` (timing-safe), `makeSession(secret, now = Date.now()): string` (`<expiresMs>.<hmac-sha256 hex>`, 90 days), `checkSession(value, secret, now): boolean`, `class RateLimiter { constructor(limit = 5, windowMs = 60_000); hit(key: string, now?): boolean }`.
- Produces (`app.ts`): `createApp(deps: { store: Store; git: GitSync; files: TodoFiles; push: PushSubscriptions; config: Config }): Hono`. Routes (all except login and static assets need the cookie `menial_session`, else 401):
  - `POST /api/login {password}` → 204 + cookie | 401 | 429; `POST /api/logout` → 204, cookie cleared
  - `GET /api/state` → `AppState`; `GET /api/events` → SSE, `event: state` with `AppState` JSON on connect and on every store `change`, git `status` or `pulled`; a `: ping` comment every 25 s
  - `POST /api/todos {text}`; `PATCH /api/todos/:id {text?, done?, priority?, reminder?, notes?}`; `DELETE /api/todos/:id`; `POST /api/todos/clear-done`
  - `POST /api/todos/:id/subtasks {text}`; `PATCH /api/todos/:id/subtasks/:sid {text?, done?}`; `DELETE /api/todos/:id/subtasks/:sid`
  - `POST /api/todos/:id/images` and `/attachments` (multipart `files`, 25 MB each → 413); `DELETE /api/todos/:id/images?path=` and `/attachments?path=`
  - `POST /api/sync` → `git.sync()`; `GET /api/push/key`; `POST /api/push/subscribe`; `POST /api/push/unsubscribe`
  - `GET /files/*` → `files.resolve`; 404 if null or missing. Images inline; everything under the files folder gets `Content-Disposition: attachment; filename*=UTF-8''…`. `Cache-Control: private`.
  - every mutation first calls `git.pullIfStale()` and answers 200 with `AppState`; `UnknownTodo` → **409** with `AppState`
  - static client from `dist/client` with SPA fallback to `index.html`

- [ ] **Step 1: Failing tests (`auth.test.ts`):** hash/verify round-trip, wrong password false; a session expires after 90 days; a tampered signature is rejected; the 6th hit within a minute → false, allowed again after the window.
- [ ] **Step 2: Failing tests (`app.test.ts`)** with `app.request(...)` against a real Store on a temp dir and a fake GitSync/PushSubscriptions: 401 without cookie on `/api/state`, `/api/events`, `/files/Todos-images/x.png`; the login flow sets the cookie (`HttpOnly`, `Secure`, `SameSite=Lax`, `Max-Age=7776000`); add → state contains it; PATCH an unknown id → 409 with body `.items` (Review Focus 5); `GET /files/..%2f..%2fetc%2fpasswd` → 404 (Review Focus 2); upload an image then `GET` its path → 200 `image/png`; attachment → `Content-Disposition: attachment`; 26 MB upload → 413; the SSE stream's first event is `state`.
- [ ] **Step 3:** Run them. Expected: FAIL. Implement. Run again. Expected: PASS.
- [ ] **Step 4:** Commit: `git commit -m "Add authenticated HTTP API with live updates"`

### Task 8: Web Push reminders and server entry point

**Files:**
- Create: `web/server/push.ts`, `web/server/index.ts`
- Test: `web/test/push.test.ts`

**Interfaces:**
- Produces (`push.ts`): `class PushSubscriptions { constructor(file: string); list(); add(sub: PushSubscriptionJSON); remove(endpoint: string) }` (JSON file in `dataDir`, outside the clone) and `class ReminderScheduler { constructor(opts: { store: Store; subs: PushSubscriptions; tz: string; send: (sub, payload: string) => Promise<void> /* web-push sendNotification */; now?: () => Date }); start(intervalMs = 30_000); tick(): Promise<void> }`. `tick` sends for open todos with `lastCheck < reminder <= now` (local strings); `lastCheck` starts at the startup time. Payload `{"title": text, "url": "/#todo/<id>", "text": text}`. A subscription that answers 404/410 is removed.
- `index.ts`: `loadConfig` → `GitSync.init` → `Store.load` → wire `git.on('pulled', () => store.load())`, `store.record → git.record` → `setInterval(git.pull, 60_000)` → scheduler → `serve(createApp(...), {hostname: '127.0.0.1', port})`. On SIGTERM: `await git.flush()`, then exit.

- [ ] **Step 1: Failing tests:** a reminder at `2026-11-24T09:00` with the clock moving from 08:59:40 to 09:00:10 (Europe/Berlin) → one send; the next tick doesn't resend; a reminder already past at startup → no send; a done todo → no send; a 410 response removes the subscription; subscriptions survive a new `PushSubscriptions` instance on the same file.
- [ ] **Step 2:** Run them. Expected: FAIL. Implement `push.ts` and `index.ts`. Run again. Expected: PASS.
- [ ] **Step 3:** Smoke-test locally: create a bare repo in a temp dir, write an env file, run `npm run build && node dist/server/index.js`, then `curl -i localhost:8787/api/state`. Expected: 401. Log in with curl. Expected: 204 + cookie, then a state with `items: []`.
- [ ] **Step 4:** Commit: `git commit -m "Add web push reminders and server entry point"`

### Task 9: Client — login, list, add, search, live state

**Files:**
- Create: `web/vite.config.ts`, `web/client/{index.html,main.tsx,api.ts,useAppState.ts,App.tsx,Login.tsx,Header.tsx,AddField.tsx,TodoRow.tsx,TodoMenu.tsx,styles.css}`
- Test: `web/test/client/list.test.tsx`

**Interfaces:**
- Consumes: the API routes in Task 7; `openItems`, `doneItems`, `matches`, `isDue`, `localNow` from `shared/todo.ts`.
- Produces: `api.ts` — `api.state()`, `api.add(text)`, `api.patch(id, fields)`, `api.remove(id)`, `api.clearDone()`, `api.subtask.{add,patch,remove}`, `api.upload(id, 'images'|'attachments', File[])`, `api.removeMedia(id, kind, path)`, `api.sync()`, `api.login(pw)`, `api.logout()`. Each returns `AppState`. On 409 it resolves with the body's state; on 401 it throws `Unauthorized`. `useAppState(): { state: AppState | null; apply(s: AppState): void; needsLogin: boolean; error: string | null }` uses an `EventSource('/api/events')` with automatic reconnect. Vite dev proxies `/api` and `/files` to 8787.
- Clicking a row anywhere but the circle or the badges sets `location.hash = '#todo/<id>'`. The badges also open it. Details itself is Task 10; until then the hash is ignored.
- Look: system font, rows like Menial, a priority color on the circle and title (1 `#ff3b30`, 2 `#ff9500`, 3 `#007aff`), a due reminder in red. The header has the "Todos" title and a summary (`N open`), search 🔍, and settings ⚙︎. Badges: `☑ d/t`, `🖼 n`, `📎 n`, reminder `2 Nov, 09:00`. A collapsible "Done (n)" section with "Clear done". Right-click or long-press (500 ms) opens `TodoMenu` with Edit, Priority 1/2/3/None, Remind Me (presets + Clear) and Delete. Edit renames inline and saves while typing (debounced 400 ms).

- [ ] **Step 1: Failing tests** (mock `fetch` and `EventSource`): renders open items sorted with a due todo first and red; typing `Buy milk !2` + Enter calls `api.add('Buy milk !2')`; clicking the circle → `patch(id, {done: true})`; ⌘F/Ctrl-F opens search, typing filters, and matching done todos are shown; Esc closes it; a 409 response re-renders from the returned state with no error banner (Review Focus 5); 401 shows `Login`.
- [ ] **Step 2:** Run `npx vitest run test/client/list.test.tsx`. Expected: FAIL. Implement. Run again. Expected: PASS.
- [ ] **Step 3:** Run `npm run dev` against the local server from Task 8. Check at 375 px and at desktop width: add, check off, priority via the menu, search. Expected: all work and the layout has no horizontal scroll.
- [ ] **Step 4:** Commit: `git commit -m "Add web client todo list"`

### Task 10: Client — details view

**Files:**
- Create: `web/client/{Details.tsx,ReminderPicker.tsx,PriorityChips.tsx,Subtasks.tsx,Media.tsx,ImagePreview.tsx}`
- Modify: `web/client/App.tsx` (route `#todo/<id>` opens details; matched by title if the id is gone, like `openTodo`)
- Test: `web/test/client/details.test.tsx`

**Interfaces:**
- Consumes: `api.*`, `reminderPresets`.
- Produces: `<Details item={TodoItem} state onClose />`. It is a full-screen sheet below 700 px width and a right-side panel above that.
- Contents: an editable title; `PriorityChips` (tap the selected chip to clear); `ReminderPicker` (In 1 Hour / Tomorrow / Next Week / `<input type="datetime-local">` / Clear); notes `<textarea>` saved debounced 600 ms; subtasks (add with Enter, toggle, inline edit, delete); an image grid (click → `ImagePreview` overlay, Esc/tap closes); Add Images (`<input type=file accept="image/*" multiple>`, which offers the camera on phones); paste of images on desktop; drag & drop (images → images, others → attachments); an attachment list (click → `/files/...` download, ✕ removes); Delete todo.
- **Edit protection (Review Focus 3):** text inputs keep local state while focused, and incoming `item` props are ignored for that field until blur. After blur the field shows the server value.

- [ ] **Step 1: Failing tests:** opening `#todo/<id>` shows the details; typing notes → one `patch(id, {notes})` after 600 ms; **while the notes field is focused, a new state with different notes doesn't change the textarea; after blur it shows the server value**; the same for the title; Tomorrow → `patch(id, {reminder: '<tomorrow>T09:00'})`; tapping the selected priority chip → `{priority: null}`; pasting an image → `upload(id, 'images', [file])`; dropping a PDF → `upload(id, 'attachments', …)`; when the opened id disappears from the state but a todo with the same title exists, the details stay open on it.
- [ ] **Step 2:** Run them. Expected: FAIL. Implement. Run again. Expected: PASS.
- [ ] **Step 3:** Commit: `git commit -m "Add web client details view"`

### Task 11: Settings, PWA, push subscription

**Files:**
- Create: `web/client/{Settings.tsx,push.ts}`, `web/client/public/{manifest.webmanifest,sw.js,icon-192.png,icon-512.png}`
- Test: `web/test/client/settings.test.tsx`, `web/test/sw.test.ts`

**Interfaces:**
- Consumes: `GitStatus`, `api.sync`, `api.logout`, `/api/push/*`.
- Settings shows: the file name, last commit time, the last git error, and a conflict banner (`A change from the web couldn't be merged; it's saved on branch <name>.`). The banner also appears at the top of the main list. It also has Sync now, Enable notifications on this device (`Notification.requestPermission` → `pushManager.subscribe({userVisibleOnly: true, applicationServerKey})` → POST), and Log out. On iOS outside standalone mode, show the hint: "Add Menial to your Home Screen to get reminders."
- `sw.js`: precache the app shell on install; `push` → `showNotification(title, {body: '', data: {url}})`; `notificationclick` → focus an existing client and `navigate(url)`, or `openWindow(url)`. Icons: a simple checklist glyph in Menial blue, generated once with a small script or drawn as SVG and rasterized. The manifest has `display: standalone` and `name: Menial`.

- [ ] **Step 1: Failing tests:** Settings renders the conflict banner when `conflictBranch` is set, and "Sync now" calls `api.sync`; `sw.test.ts` loads `sw.js` with a mocked `self` and asserts that `push` calls `showNotification('Pay rent', …)` and `notificationclick` opens `/#todo/abc`.
- [ ] **Step 2:** Run them. Expected: FAIL. Implement. Run again. Expected: PASS.
- [ ] **Step 3:** Commit: `git commit -m "Add settings, PWA and push subscription to the web client"`

### Task 12: Setup script, deploy files, docs

**Files:**
- Create: `web/scripts/setup.ts`, `web/deploy/menial-web.service`, `web/deploy/Caddyfile.example`, `web/deploy/nginx.conf.example`, `web/README.md`
- Modify: `README.md` (add the "Web app" section linking to `web/README.md`, and "Todo-aware merging", which explains `.gitattributes` and that Menial registers the driver itself)

- [ ] **Step 1:** `setup.ts` asks for the password twice (hidden input), then prints the env lines `PASSWORD_HASH=…`, `SESSION_SECRET=<32 random bytes hex>`, `VAPID_PUBLIC_KEY=…`, `VAPID_PRIVATE_KEY=…`. Run `npm run setup`. Expected: 4 lines, and the hash verifies with `verifyPassword`.
- [ ] **Step 2:** `menial-web.service` is a systemd **user** unit: `WorkingDirectory=%h/menial-web`, `EnvironmentFile=%h/.config/menial-web.env`, `ExecStart=/usr/bin/env node dist/server/index.js`, `Restart=on-failure`, `KillSignal=SIGTERM`. The proxy examples for `todo.example.com` → `127.0.0.1:8787` turn buffering off for `/api/events` (`flush_interval -1` in Caddy, `proxy_buffering off` in nginx) and set `client_max_body_size 26m` in nginx.
- [ ] **Step 3:** `web/README.md` covers: what it is; requirements (Node ≥22, git, a reverse proxy with HTTPS); install on the server (clone this repo, `cd web && npm ci && npm run build`); env variables with an example (`REPO_URL=/home/you/todo.git`, `TODO_PATH=Todos.md`, `TZ=Europe/Berlin`, `DATA_DIR=/home/you/.local/share/menial-web`, `PORT=8787`, `VAPID_SUBJECT=mailto:you@example.com`); enabling the service (`systemctl --user enable --now menial-web`, `loginctl enable-linger`); the proxy and DNS for the subdomain; **the rollout order: install the new Menial on the Mac first**; adding the app to the iPhone Home Screen and enabling notifications; troubleshooting (conflict branch, push not arriving, 401 loops).
- [ ] **Step 4:** Run `cd web && npm test && npm run build`, then `swift build`. Expected: all green and the build succeeds. Commit: `git commit -m "Document and package Menial Web for deployment"`

### Task 13: Deploy to example.com (with the user)

This task touches the user's server. **Confirm each step with the user before running it.**

- [ ] **Step 1:** Ask the user for SSH access (`ssh you@example.com`). Read-only check: `node --version`, `git --version`, `systemctl --user status`, and which proxy runs (`ss -tlnp | grep -E ':80|:443'`, plus `caddy`, `nginx`, `apache2`), and whether `~/todo.git` exists. Report to the user and agree on the proxy and subdomain.
- [ ] **Step 2:** Install `./build.sh --install` on the Mac (Menial with the merge driver).
- [ ] **Step 3:** On the server: install, write the env file from `npm run setup`, start the service, add the proxy config, and reload. Expected: `curl -sI https://todo.example.com/api/state` → `401`.
- [ ] **Step 4:** End-to-end with the user: log in on the phone, add a todo, see the commit in `git log` on the Mac after Menial's pull, check off a todo on the Mac and see it in the browser within about 60 s, set a reminder 2 minutes ahead and receive the push.
