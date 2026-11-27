// SPDX-FileCopyrightText: 2026 Christopher De Nicolo
//
// SPDX-License-Identifier: MIT

// One account: a password hash in the config, and a signed session cookie.

import { createHmac, randomBytes, scrypt, timingSafeEqual } from 'node:crypto'

export const SESSION_DAYS = 90
export const SESSION_COOKIE = 'menial_session'

const SCRYPT = { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }

function derive(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) =>
    scrypt(password.normalize('NFC'), salt, 64, SCRYPT, (error, key) => (error ? reject(error) : resolve(key))),
  )
}

/** `scrypt$<salt hex>$<hash hex>` */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16)
  return `scrypt$${salt.toString('hex')}$${(await derive(password, salt)).toString('hex')}`
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [kind, salt, hash] = stored.split('$')
  if (kind !== 'scrypt' || !salt || !hash || hash.length !== 128) return false
  const key = await derive(password, Buffer.from(salt, 'hex'))
  return timingSafeEqual(key, Buffer.from(hash, 'hex'))
}

function sign(expires: string, secret: string): string {
  return createHmac('sha256', secret).update(expires).digest('hex')
}

/** `<expiry ms>.<signature>`, valid for 90 days. */
export function makeSession(secret: string, now = Date.now()): string {
  const expires = String(now + SESSION_DAYS * 86_400_000)
  return `${expires}.${sign(expires, secret)}`
}

export function checkSession(value: string | undefined, secret: string, now = Date.now()): boolean {
  const [expires, signature] = (value ?? '').split('.')
  if (!expires || !signature || !/^\d+$/.test(expires) || Number(expires) < now) return false
  const expected = Buffer.from(sign(expires, secret), 'hex')
  const given = Buffer.from(signature, 'hex')
  return given.length === expected.length && timingSafeEqual(given, expected)
}

/** Counts attempts per key in a sliding window. */
export class RateLimiter {
  private hits = new Map<string, number[]>()

  constructor(
    private readonly limit = 5,
    private readonly windowMs = 60_000,
  ) {}

  /** Records an attempt; false when the key has used up its attempts. */
  hit(key: string, now = Date.now()): boolean {
    const recent = (this.hits.get(key) ?? []).filter(t => now - t < this.windowMs)
    const allowed = recent.length < this.limit
    if (allowed) recent.push(now)
    this.hits.set(key, recent)
    return allowed
  }
}
