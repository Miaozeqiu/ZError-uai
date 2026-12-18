import assert from 'node:assert/strict'
import { copyFile, mkdir, readdir, readFile, rm } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

// Stage only the package files. Never pick up a previously built runtime from skills/.
const root = fileURLToPath(new URL('../', import.meta.url))
const out = resolve(root, 'dist/release')
await rm(out, { recursive: true, force: true })
await mkdir(out, { recursive: true })
await copyFile(resolve(root, 'LICENSE'), resolve(out, 'LICENSE'))
const packages = {"uai":"runtime.json","uai-learning":"learning/runtime.json"}
for (const [id, runtime] of Object.entries(packages)) {
  const source = resolve(root, 'skills', id), target = resolve(out, 'skills', id)
  const website = JSON.parse(await readFile(resolve(source, 'website.json'), 'utf8'))
  assert.equal(website.id, id)
  assert.match(website.icon, /^assets\/[\w-]+\.(?:ico|png|jpe?g|webp|gif)$/)
  const files = ['website.json', 'SKILL.md', 'site-graph.json', website.icon]
  const refs = await readdir(resolve(source, 'references')).catch(error => {
    if (error.code === 'ENOENT') return []
    throw error
  })
  for (const ref of refs) {
    assert.match(ref, /^[a-z0-9][a-z0-9-]*\.md$/)
    files.push('references/' + ref)
  }
  for (const path of files) {
    await mkdir(resolve(target, path, '..'), { recursive: true })
    await copyFile(resolve(source, path), resolve(target, path))
  }
  if (runtime) await copyFile(resolve(root, 'dist', runtime), resolve(target, 'runtime.json'))
}
