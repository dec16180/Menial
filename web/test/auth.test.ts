// SPDX-FileCopyrightText: 2026 Christopher De Nicolo
//
// SPDX-License-Identifier: MIT

import { checkSession, hashPassword, makeSession, RateLimiter, SESSION_DAYS, verifyPassword } from '../server/auth'

test('password hash round-trip', async () => {
  const hash = await hashPassword('correct horse')
  expect(hash).toMatch(/^scrypt\$[0-9a-f]{32}\$[0-9a-f]{128}$/)
  expect(await verifyPassword('correct horse', hash)).toBe(true)
  expect(await verifyPassword('wrong', hash)).toBe(false)
  expect(await verifyPassword('x', 'garbage')).toBe(false)
})

test('sessions last 90 days and refuse tampering', () => {
  const secret = 'k'.repeat(64)
  const now = Date.UTC(2026, 10, 24)
  const session = makeSession(secret, now)
  expect(SESSION_DAYS).toBe(90)
  expect(checkSession(session, secret, now + 89 * 86_400_000)).toBe(true)
  expect(checkSession(session, secret, now + 91 * 86_400_000)).toBe(false)
  expect(checkSession(session, 'other'.repeat(13), now)).toBe(false)
  const [expires, sig] = session.split('.')
  expect(checkSession(`${Number(expires) + 1}.${sig}`, secret, now)).toBe(false)
  expect(checkSession('', secret, now)).toBe(false)
  expect(checkSession(undefined, secret, now)).toBe(false)
})

test('rate limiter allows 5 attempts per minute per key', () => {
  const limiter = new RateLimiter(5, 60_000)
  for (let i = 0; i < 5; i++) expect(limiter.hit('1.2.3.4', 1000)).toBe(true)
  expect(limiter.hit('1.2.3.4', 1000)).toBe(false)
  expect(limiter.hit('5.6.7.8', 1000)).toBe(true)
  expect(limiter.hit('1.2.3.4', 61_001)).toBe(true)
})
