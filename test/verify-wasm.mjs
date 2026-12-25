import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const repo = resolve(import.meta.dirname, '..')
const temp = mkdtempSync(join(tmpdir(), 'crew-wasm-'))
const built = join(temp, 'crew.wasm')
const committed = join(repo, 'wasm/crew.wasm')

const sha256 = (path) => createHash('sha256').update(readFileSync(path)).digest('hex')

try {
  execFileSync('blood', ['build', 'crew', '--target', 'wasm32-unknown-unknown', '--emit', 'cdylib', '-o', built], {
    cwd: join(repo, 'blood'),
    stdio: 'inherit',
  })
  const expected = sha256(committed)
  const actual = sha256(built)
  assert.equal(actual, expected, 'wasm/crew.wasm is out of date with blood/crew.blood; run npm run build:wasm')
  console.log(`Verified wasm/crew.wasm byte parity (${actual.slice(0, 12)})`)
} finally {
  rmSync(temp, { recursive: true, force: true })
}
