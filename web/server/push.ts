// SPDX-FileCopyrightText: 2026 Christopher De Nicolo
//
// SPDX-License-Identifier: MIT

// Web Push: the devices that asked for reminders, and the scheduler that sends them.

import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { localNow } from '../shared/todo'
import type { Store } from './store'

export interface PushSubscriptionData {
  endpoint: string
  expirationTime?: number | null
  keys: { p256dh: string; auth: string }
}

/** Subscriptions in a JSON file outside the git clone. */
export class PushSubscriptions {
  private subs: PushSubscriptionData[]

  constructor(private readonly file: string) {
    this.subs = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : []
  }

  list(): PushSubscriptionData[] {
    return [...this.subs]
  }

  add(sub: PushSubscriptionData): void {
    this.subs = [...this.subs.filter(s => s.endpoint !== sub.endpoint), sub]
    this.save()
  }

  remove(endpoint: string): void {
    this.subs = this.subs.filter(s => s.endpoint !== endpoint)
    this.save()
  }

  private save(): void {
    writeFileSync(this.file + '.tmp', JSON.stringify(this.subs, null, 2))
    renameSync(this.file + '.tmp', this.file)
  }
}

export interface SchedulerOptions {
  store: Store
  subs: PushSubscriptions
  /** Reminders are wall-clock times in this zone. */
  tz: string
  /** Delivers one notification, e.g. web-push's sendNotification. */
  send: (sub: PushSubscriptionData, payload: string) => Promise<unknown>
  now?: () => Date
}

/**
 * Sends a push for each open todo whose reminder time arrived since the last tick.
 * It starts from the time it was created, so reminders that came due while the
 * server wasn't running only show red in the list.
 */
export class ReminderScheduler {
  private lastCheck: string
  private timer: NodeJS.Timeout | null = null
  private readonly now: () => Date

  constructor(private readonly opts: SchedulerOptions) {
    this.now = opts.now ?? (() => new Date())
    this.lastCheck = localNow(opts.tz, this.now())
  }

  start(intervalMs = 30_000): void {
    this.timer = setInterval(() => void this.tick(), intervalMs)
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
  }

  async tick(): Promise<void> {
    const now = localNow(this.opts.tz, this.now())
    const since = this.lastCheck
    this.lastCheck = now
    const due = this.opts.store.items.filter(i => !i.done && i.reminder && i.reminder > since && i.reminder <= now)
    for (const item of due) {
      const payload = JSON.stringify({ title: item.text, text: item.text, url: `/#todo/${item.id}` })
      for (const sub of this.opts.subs.list()) {
        try {
          await this.opts.send(sub, payload)
        } catch (error) {
          const status = (error as { statusCode?: number }).statusCode
          // The browser unsubscribed or the subscription expired.
          if (status === 404 || status === 410) this.opts.subs.remove(sub.endpoint)
          else console.error(`push to ${new URL(sub.endpoint).host} failed: ${(error as Error).message}`)
        }
      }
    }
  }
}
