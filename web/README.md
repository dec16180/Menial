<!--
SPDX-FileCopyrightText: 2026 Christopher De Nicolo

SPDX-License-Identifier: MIT
-->

# Menial Web

Your Menial todos in the browser, on your phone and from anywhere — the same `Todos.md`, synced through the same git repository as the Mac app.

The server keeps its own clone of the todo repository. Every change in the browser rewrites the file the way Menial does, is committed with a message in Menial's wording (`Complete “Renew passport”`), and is pushed. The server pulls every minute, so changes from the Mac show up in the browser on their own; Menial picks up changes from the web on its next pull (up to 5 minutes).

## What it does

- Everything in the Menial popover and details window: add (with `!1`–`!3` and `@2026-11-02T14:30` as you type), check off, rename, priorities, reminders, search, notes, subtasks, images and attachments.
- Installs to the phone's Home Screen and sends **reminders as push notifications**. On iPhone this needs iOS 16.4 or later and the app opened from the Home Screen.
- One account with a password; sessions last 90 days.
- Live updates: a change from the Mac or another browser appears without reloading.

Not included: choosing another todo file from the UI, creating repositories, several users.

## How the Mac and the web stay in sync

Both sides rewrite the whole file, and checking a todo off moves it to `## Done`. git's line-based merge would call that a conflict even when you changed different todos. So both Menial and the server merge **todo by todo**:

- A `.gitattributes` line in the todo repository (`Todos.md merge=menial-todos`) tells git to use the todo-aware merge for the file. The server adds it on first start.
- Menial registers itself as that merge driver on every pull; the server does the same in its clone.
- A todo changed on one side is taken over. If both sides changed the same field, the newer edit wins. If both edited the notes, both texts are kept. A todo deleted on one side but changed on the other is kept.
- If a merge still fails, the server saves its change on a branch `menial-web/conflict-<time>`, pushes that branch, and goes back to the remote's version. The app shows a banner with the branch name; nothing is lost.

**Install the new Menial on your Mac first** (`./build.sh --install` in the repository root). An older Menial still works, but it doesn't know the todo-aware merge and runs into conflicts as before.

## Requirements

- A Linux server with Node.js 22 or later, git, and systemd. Docker is not needed.
- A reverse proxy with HTTPS (Caddy, nginx, …) and a domain name for the app.
- The todo repository reachable from the server. On the same server, a local path is simplest; otherwise an SSH deploy key with write access.

## Install

On the server:

```bash
git clone https://github.com/dec16180/Menial.git ~/menial-web
cd ~/menial-web/web
npm ci
npm run build
```

### Settings

```bash
cp deploy/menial-web.env.example ~/.config/menial-web.env
chmod 600 ~/.config/menial-web.env
npm run setup >> ~/.config/menial-web.env   # asks for the password
```

Then edit `~/.config/menial-web.env`:

| Variable | Example | |
|---|---|---|
| `REPO_URL` | `/home/you/todo.git` | The todo repository: a local path, or an SSH URL |
| `GIT_BRANCH` | `main` | Optional; the remote's default branch otherwise |
| `TODO_PATH` | `Todos.md` | The todo file inside the repository |
| `TZ` | `Europe/Berlin` | Reminder times in the file are local times in this zone |
| `DATA_DIR` | `/home/you/.local/share/menial-web` | The server's clone and push subscriptions |
| `PORT` | `8787` | |
| `HOST` | `127.0.0.1` | Address to listen on; the server's VPN address when there's no proxy (see below) |
| `COOKIE_SECURE` | `true` | `false` only for plain HTTP inside a VPN |
| `VAPID_SUBJECT` | `mailto:you@example.com` | A contact address for push services |
| `PASSWORD_HASH`, `SESSION_SECRET`, `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` | | From `npm run setup` |

Keep the single quotes around the values: the password hash contains `$` signs. To change the password later, run `npm run setup` again and replace `PASSWORD_HASH` (replacing `SESSION_SECRET` also logs out every device).

If git on the server has no `user.name`/`user.email`, commits are authored as `Menial Web <menial-web@localhost>`.

### Run it

```bash
mkdir -p ~/.config/systemd/user
cp deploy/menial-web.service ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now menial-web
loginctl enable-linger "$USER"     # keeps it running after you log out
journalctl --user -u menial-web -f # logs
```

### HTTPS

Point a DNS name (e.g. `todo.example.com`) at the server and add it to your reverse proxy — see `deploy/Caddyfile.example` and `deploy/nginx.conf.example`. Two things matter:

- **Live updates** (`/api/events`) must not be buffered by the proxy.
- **Uploads** up to 25 MB per file; allow request bodies up to about 110 MB.

The app only works over HTTPS (the login cookie is `Secure`).

### Inside a VPN, without HTTPS

If the server is only reachable through a VPN you already use, you can skip the proxy: set `HOST` to the server's VPN address (e.g. `10.8.0.5`) and `COOKIE_SECURE='false'`, and open `http://10.8.0.5:8787`. Everything works except what browsers only allow over HTTPS: **no push reminders on the phone** (they still notify on the Mac) and no installing it as an app. Put HTTPS in front later and both come back.

### Updating

```bash
cd ~/menial-web && git pull && cd web && npm ci && npm run build
systemctl --user restart menial-web
```

## On your phone

1. Open the address in Safari (iPhone) or Chrome (Android) and log in.
2. iPhone: Share → **Add to Home Screen**, then open Menial from the Home Screen.
3. ⚙︎ → **Enable Notifications**.

Reminders also notify on the Mac, so you get both. Reminders that came due while the server was down aren't sent late; they just show red.

## Troubleshooting

- **Banner “saved on branch menial-web/conflict-…”** — a merge failed (usually a file edited by hand into something that isn't a todo list). Look at the branch with `git log -p menial-web/conflict-…` in a clone, copy over what you need, then delete the branch.
- **“git push failed” / “git pull failed” in Settings** — run `git -C $DATA_DIR/repo pull` as the service user and fix what it says (SSH key, permissions).
- **No notifications on the iPhone** — the app must be opened from the Home Screen, and notifications allowed for it under Settings → Notifications.
- **Logged out right away / login loops** — the site must be served over HTTPS.
- **The list doesn't update by itself** — your proxy buffers `/api/events`; see above.

## Development

```bash
npm install
npm test               # all tests (the Swift parity tests need `swift build` in the repository root)
npm run dev:server     # API on 127.0.0.1:8787 (needs the env variables)
npm run dev            # the client with hot reload, proxied to the API
scripts/gen-swift-vectors.sh   # after changing the codec vectors: regenerate Menial's output
```

Layout: `shared/` (the file format, search, and the todo-aware merge — used by server and client), `server/` (store, git sync, API, push), `client/` (React app, service worker), `test/` (unit and integration tests, shared vectors).
