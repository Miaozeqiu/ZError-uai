import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const revision = process.env.GITHUB_SHA || execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim()
assert.match(revision, /^[a-f0-9]{40}$/)
const out = resolve(root, 'dist/release')
await rm(out, { recursive: true, force: true })
await mkdir(out, { recursive: true })
await copyFile(resolve(root, 'LICENSE'), resolve(out, 'LICENSE'))
const packages = [['uai', 'experience.json'], ['uai-learning', 'learning/experience.json']]
for (const [id, path] of packages) {
  // Reuse the same self-contained snapshot as HTTP development, pinned to the source commit.
  const snapshot = JSON.parse(await readFile(resolve(root, 'dist', path), 'utf8'))
  assert.equal(snapshot.website.id, id)
  assert.equal(snapshot.runtime.apiVersion, 2)
  assert.ok(snapshot.runtime.tools.length && snapshot.files['SKILL.md'] && snapshot.files['site-graph.json'])
  const asset = path === 'experience.json' ? path : id + '.experience.json'
  await writeFile(resolve(out, asset), JSON.stringify({ ...snapshot, revision }) + '\n')
}
