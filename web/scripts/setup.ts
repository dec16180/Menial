// SPDX-FileCopyrightText: 2026 Christopher De Nicolo
//
// SPDX-License-Identifier: MIT

// `npm run setup`: asks for the password and prints the secret settings for the
// env file. Values are single-quoted, so the `$` in the hash survives a shell too.

import { randomBytes } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import webpush from 'web-push'
import { hashPassword } from '../server/auth'

export async function envLines(password: string): Promise<string[]> {
  const vapid = webpush.generateVAPIDKeys()
  return [
    `PASSWORD_HASH='${await hashPassword(password)}'`,
    `SESSION_SECRET='${randomBytes(32).toString('hex')}'`,
    `VAPID_PUBLIC_KEY='${vapid.publicKey}'`,
    `VAPID_PRIVATE_KEY='${vapid.privateKey}'`,
  ]
}

/** Reads a line without echoing it. */
function askHidden(question: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const stdin = process.stdin
    if (!stdin.isTTY) return reject(new Error('Run this in a terminal.'))
    process.stderr.write(question)
    stdin.setRawMode(true)
    stdin.resume()
    stdin.setEncoding('utf8')
    let value = ''
    const onData = (chunk: string) => {
      for (const ch of chunk) {
        if (ch === '\r' || ch === '\n') {
          stdin.setRawMode(false)
          stdin.pause()
          stdin.off('data', onData)
          process.stderr.write('\n')
          return resolve(value)
        }
        if (ch === '\u0003') process.exit(130)
        if (ch === '\u007f') value = value.slice(0, -1)
        else value += ch
      }
    }
    stdin.on('data', onData)
  })
}

async function main() {
  const password = await askHidden('Password for Menial Web: ')
  if (password.length < 8) throw new Error('Use at least 8 characters.')
  if ((await askHidden('Same again: ')) !== password) throw new Error("The passwords don't match.")
  console.error('\nAdd these lines to the env file (keep them secret):\n')
  for (const line of await envLines(password)) console.log(line)
}

const entry = process.argv[1]
if (entry && import.meta.url === pathToFileURL(realpathSync(entry)).href) {
  main().catch(error => {
    console.error(error.message)
    process.exit(1)
  })
}
