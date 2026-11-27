// SPDX-FileCopyrightText: 2026 Christopher De Nicolo
//
// SPDX-License-Identifier: MIT

import { verifyPassword } from '../server/auth'
import { envLines } from '../scripts/setup'

test('setup prints quoted env lines whose hash verifies', async () => {
  const lines = await envLines('correct horse')
  expect(lines.map(l => l.split('=')[0])).toEqual(['PASSWORD_HASH', 'SESSION_SECRET', 'VAPID_PUBLIC_KEY', 'VAPID_PRIVATE_KEY'])
  for (const line of lines) expect(line).toMatch(/^[A-Z_]+='[^']+'$/)
  const value = (key: string) => lines.find(l => l.startsWith(key + '='))!.split('=').slice(1).join('=').slice(1, -1)
  expect(await verifyPassword('correct horse', value('PASSWORD_HASH'))).toBe(true)
  expect(value('SESSION_SECRET')).toMatch(/^[0-9a-f]{64}$/)
})
