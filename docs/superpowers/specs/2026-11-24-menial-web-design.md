<!--
SPDX-FileCopyrightText: 2026 Christopher De Nicolo

SPDX-License-Identifier: MIT
-->

# Menial Web — Design

Status: draft, 2026-11-24

## Intent

Menial is a macOS menu bar todo app whose database is a Markdown file
(`Todos.md`) committed to a git repository. Menial Web makes the same todos
reachable from a phone and any browser, as a hosted service behind a login,
**while the Mac app keeps running on the same data**. git is the sync channel
between the two: the web server holds its own clone of the todo repository,
commits and pushes like Menial does, and Menial picks the changes up with its
normal pull.

## Goals

- One personal account; open the list from a phone (installable PWA) or any desktop browser.
- Feature parity with the Menial popover and details window, wherever a browser allows it:
  - add a todo; trailing `!1`–`!3` and `@YYYY-MM-DD[THH:MM]` tags set priority and reminder as you type
  - check off / reopen, rename in place, delete, clear done
  - priorities 1–3 with the same colors and sort order (1 → 2 → 3 → none; due reminders count as 1)
  - reminders with presets (in 1 hour, tomorrow 9:00, next week 9:00), a date-time picker, and a push notification when due; tapping it opens the todo
  - search with the same rules as `TodoItem.matches` (all words, case- and accent-insensitive, `!1`, `@2026-11`)
  - details view per todo: notes, subtasks, images (upload, phone camera, paste on desktop, large preview), attachments (upload, download)
  - row badges for subtasks done/total, image count, attachment count, reminder date
- The file stays byte-compatible with Menial: same parser and serializer, same folder names (`<File>-images/`, `<File>-files/`), same unique-name rules, same cleanup of unused copies.
- git behaviour like Menial: batch changes until 3 s of quiet, commit only the todo file and its two folders, commit messages in the same wording (`Complete “…”`, `Rename “a” to “b”`, `… and N more changes`), then `pull --rebase --autostash` and `push`.
- Changes from the Mac show up in the browser without reloading the page.

## Non-goals

- Several users, sharing, or teams.
- Replacing the Mac app. Menial gets exactly one change: the todo-aware merge (see "Merging"). Nothing else in it changes.
- Offline editing. (The installed PWA may show the last loaded list read-only when offline.)
- Choosing or switching the todo file from the UI, `git init`, launch at login. File and repo are set in server config.
- Resolving git conflicts in the UI. The todo-aware merge is there so that conflicts don't need resolving.

## Anti-goals (a failure even if it works)

- Losing a todo or a change made on either side, silently.
- Rewriting the file in a way that makes Menial reorder, drop or reformat anything beyond what Menial itself would write.
- Publishing the todos: no unauthenticated access to the list, images or attachments.
- A commit per keystroke.

## Constraints

- Hosted publicly on the internet → HTTPS, real authentication, rate-limited login.
- Needs a persistent disk for the git clone and an always-on process (pull timer, reminder scheduler).
- Hosted on the user's own server `example.com`, which already holds the todo repository as the bare repo `~/todo.git` (Menial's remote is `you@example.com:~/todo.git`). Menial already has sync on (`gitSync = 1`).
- The repo is small (~1 MB, a handful of tracked files) and only holds the todos, so a plain full clone is fine.
- Changes from the web reach the Mac on Menial's next pull (up to 5 min) or its next own commit. That's accepted.
- Reminder tags are **local time without a zone**. The server has no "local" — it uses one configured IANA time zone (`TZ`, e.g. `Europe/Berlin`) for parsing, writing and firing reminders. The browser shows and edits times in that same zone.
- iPhone web push only works for a PWA added to the home screen (iOS 16.4+).
- The Mac will also notify for the same reminders. Duplicate notifications (Mac + phone) are accepted.

## Approaches considered

1. **Server with its own git clone (chosen).** A Node/TypeScript server with a persistent volume clones the repo and runs the real `git` CLI, mirroring `GitSync.swift`. Works with any git host, fast, same semantics as Menial. Costs an always-on small server (~0–5 €/month) and a one-time setup.
2. **Serverless via the GitHub API.** Read/write `Todos.md` through the Contents API on Vercel/Cloudflare. Free and nothing to run, but tied to GitHub, hard to batch typing into one commit, awkward for large attachments, and reminders need an extra scheduler.
3. **Database-backed app replacing Menial.** Simplest and most robust, but disconnects the Mac app — rejected by the user.

The user chose approach 1, hosted on example.com, with the todo-aware merge on both sides (option a below).

Merge options considered:
a) **todo-aware merge in both the server and Menial (chosen)**, so neither side gets stuck on everyday parallel edits;
b) todo-aware merge only on the server, with Menial unchanged. A Mac-side conflict would still leave Menial diverged until it's fixed by hand in Terminal;
c) plain line merge + conflict branch. Simplest, but because the serializer rewrites and reorders the whole file, everyday parallel edits would conflict often.

## Design

### Architecture

```
Phone / browser (PWA)  ──HTTPS──▶  Node server  ──git CLI──▶  clone on volume  ◀──push/pull──▶  remote (e.g. GitHub)  ◀──▶  Menial on the Mac
                         ◀─SSE──    (single process)
                         ◀─Web Push (VAPID)
```

One process, one in-memory `items` array, one git queue — the same shape as `TodoStore` + `GitSync`.

### Server

- **Store** (port of `TodoStore`): holds `items`, applies mutations, serializes the whole file on each change, writes atomically, records the change for git. All operations of `TodoStore` exist as API calls: add, toggle, rename, setPriority, setReminder, delete, clearDone, setNotes, add/toggle/rename/deleteSubtask, add/removeImage, add/removeAttachment.
- **Codec** (port of `MarkdownCodec`): parse, serialize, splitTags, parseReminder (rejecting bent dates like Feb 30), byPriority, parseImage, parseAttachment, linkText, imageLink, dedent, singleLine. Ported test-first, with golden-file tests: a file Menial wrote must round-trip unchanged.
- **IDs**: ephemeral server-side IDs, carried over across reloads by matching title, as in `carryOverIDs`. A client mutation that names an unknown ID gets `409` and the client refetches.
- **Git** (port of `GitSync`): serial queue; 3 s debounce with change keys (`rename:<id>`, `reminder:<id>`) so bursts make one message; `add -A` of file + folders, commit only paths with staged changes; fallback identity `Menial Web <menial-web@localhost>`; then pull `--rebase --autostash` and push. Pull on start and every **60 s** (and right before applying a mutation if the last pull is older than 10 s). After any pull that changes the file, reload and broadcast.
- **Conflicts**: pulls use the todo-aware merge driver (see "Merging"), so they normally succeed. If the merge still fails (e.g. the file doesn't parse), the server runs `rebase --abort`, saves its local commits to a branch `menial-web/conflict-<timestamp>` and pushes it, resets to the upstream, reloads, and shows a banner in the UI ("A change from the web couldn't be merged; it's saved on branch …"). The server never stays diverged, and nothing is lost.
- **File watching** is not needed: only git changes the clone, and the server reloads after each pull.
- **Uploads**: multipart; images go to `<File>-images/<8 hex>.<ext>`, other files to `<File>-files/<name>` with `Name 2.ext` on collisions. Limit 25 MB per file. Files are served only to an authenticated session, with `Content-Disposition` for attachments.
- **Live updates**: Server-Sent Events push the full item list after every change (the list is small). The client renders whatever it last received.
- **Reminders**: every 30 s the scheduler finds open todos whose reminder fell into the last window and sends a Web Push (VAPID) to all saved subscriptions; title = todo text, click opens `/#todo/<id>` (matched by title if the ID changed, as in `openTodo`). Reminders that came due while the server was down are not sent late; they only show red. Push subscriptions are stored in a small JSON file on the volume, **outside** the git clone.
- **Config** (env vars): `REPO_URL`, `GIT_BRANCH`, `TODO_PATH` (path of the todo file inside the repo, default `Todos.md`), `TZ`, `PASSWORD_HASH` (argon2/bcrypt), `SESSION_SECRET`, `VAPID_PUBLIC_KEY`/`VAPID_PRIVATE_KEY`, git credentials (SSH deploy key with write access, or HTTPS token), `DATA_DIR` (volume mount).

### Merging (server and Menial)

The serializer rewrites the whole file and moves todos (into `## Done`, or by priority), so line-based merges conflict on edits that don't really collide. Both sides therefore register a **git merge driver** that merges by todo:

- A committed `.gitattributes` in the todo repo: `<TodoFile> merge=menial-todos` (also for `Todos.md` when the path is the default). The server adds it on first start if it's missing, as its own commit (`Add todo-aware merging`).
- The driver gets `%O %A %B` (base, current, other), parses all three with the codec, merges, writes the serialized result to `%A`, and exits 0. If any of the three doesn't parse sanely, it exits 1, and git falls back to a normal conflict (then the existing failure paths apply).
- Registering the driver: git reads drivers only from config, not from the repo, so each side passes it on its own `pull`: `git -c merge.menial-todos.name=… -c merge.menial-todos.driver="<cmd> %O %A %B" pull --rebase …`.
  - Server: `<cmd>` = `node <app>/merge-driver.js`.
  - Menial: `<cmd>` = its own executable with `--merge-todos` (`main.swift` handles that argument before starting AppKit and exits). The path is quoted for spaces.
- **Merge rules** (identical in TypeScript and Swift):
  - Todos are matched across the three versions by title (exact, then the n-th occurrence for duplicates).
  - Added on one side → kept. Deleted on one side and unchanged on the other → deleted. Deleted on one side but **changed** on the other → kept with the change (never lose work).
  - A rename on one side counts as delete + add. If the other side changed the old one, both survive (the user tidies up). Nothing is lost.
  - Per field (done, priority, reminder): the side that changed it wins. If both changed it differently, `%B` wins. During `pull --rebase`, `%B` is the local commit being replayed, i.e. the newer edit.
  - Notes: one side changed → take it. Both changed → `%B`'s notes, then a blank line, then `%A`'s notes if they differ, so no text is lost.
  - Subtasks (by text), images and attachments (by path): three-way set merge. Additions from both sides are kept, removals apply, and order follows `%B` with `%A`'s new entries appended.
  - The output order of open todos follows the merged list: `%B`'s order, with `%A`'s new todos inserted at the top as Menial does for new ones. Then `serialize` re-sorts by priority as always.
- **Shared test vectors**: a folder of cases (`base.md`, `current.md`, `other.md`, `expected.md`) run by both the Vitest suite and a Swift test target, so both drivers stay identical. The codec round-trip fixtures are generated with Menial's own Swift `MarkdownCodec` and checked by the TypeScript port. The user's real todo file is never committed.
- A file can only be cleaned up as unused (`deleteFilesIfUnused`) after the merged list has been reloaded, so an image added on the other side is never deleted.

### Authentication

Single user. Password login → long-lived (90 days), `HttpOnly`, `Secure`, `SameSite=Lax` session cookie signed with `SESSION_SECRET`. Login is rate-limited (e.g. 5 tries/minute/IP). All API, SSE and file routes need the session. A logout button.

### Client

- A single-page app, mobile-first, which also works well at desktop width. It mirrors the popover: header (title, open-count summary, search, settings), add field, open list, collapsible "Done" section with "Clear done", error banner.
- A row has a circle (toggle), title, priority color, badges, and the reminder date (red when due). A tap anywhere but the circle opens details. Long-press on phone or right-click on desktop opens a menu with Edit, Priority, Remind Me and Delete.
- Details is a full-screen sheet on phone and a side panel on desktop. It has the title, priority chips (tap the selected chip again to clear), the reminder (presets + picker + clear), notes (saved while typing, debounced), subtasks, image grid (tap → large preview), attachments (tap → download), and Add Images (`accept="image/*"`, camera on phone) and Add Files.
- Settings view: git status (last commit time, last error, conflict banner), "Sync now", enable notifications on this device, logout.
- PWA: manifest, icons, service worker for app shell + push handling.
- Keyboard on desktop: ⌘/Ctrl-F search, Esc closes search/details, Return adds.

### Deployment (example.com)

- Runs on `example.com`, next to the bare repo. The server's clone uses the local path (`REPO_URL=/home/you/todo.git` or similar) as `origin`, so no deploy key and no network round trip are needed.
- Process: Node 22 under a systemd user service, or Docker Compose if Docker is already there. The builder checks what the server has and picks one, preferring what's already installed. It's reachable over HTTPS on a subdomain (proposed: `todo.example.com`) through the reverse proxy already on the server (nginx/Caddy/Apache). If none exists, Caddy with automatic certificates. SSE needs proxy buffering off for that route.
- Data dir (clone, push subscriptions, sessions) under the service user's home.
- `web/README.md` covers the setup: build and copy (or `git pull` the app repo) to the server, `npm run setup` prints the VAPID keys, password hash and session secret, the env file, the service unit, the proxy snippet, and DNS for the subdomain. Then open the URL on the phone and add it to the home screen.
- Updating Menial on the Mac is part of the rollout: the version with `--merge-todos` must be installed before or together with the server's first `.gitattributes` commit. An older Menial ignores the attribute (an unknown driver falls back to a normal merge), so nothing breaks; it just conflicts as before.

### Code location

A new top-level `web/` folder in this repository (`web/server`, `web/client`, shared `web/shared` for the codec, the merge and types). In the Swift app: a `TodoMerge.swift` with the merge, the `--merge-todos` entry in `main.swift`, the `-c merge…` arguments on Menial's pull in `GitSync.swift`, and a test target for the shared vectors (`Package.swift`). The repo README gets a short "Web app" section that links to `web/README.md` and a note on todo-aware merging.

### Tech choices (builder's call, proposed)

TypeScript throughout; server Hono on Node; client React + Vite; `web-push` for Web Push; Vitest for tests. The codec lives in `shared` and is used by the server (authoritative) and the client (search, tag parsing preview).

## Left to the builder

- Exact visual design (follow Menial's look: system font, the red/orange/blue priority colors, compact rows).
- API route shapes, SSE event format, component structure.
- Exact rate-limit and debounce numbers within the ranges above.
