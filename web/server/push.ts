// SPDX-FileCopyrightText: 2026 Christopher De Nicolo
//
// SPDX-License-Identifier: MIT

// Web Push: the devices that asked for reminders, and the scheduler that sends them.

import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'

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
