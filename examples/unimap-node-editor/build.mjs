// Build with Node only. No workspace imports or dependencies.
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'

const base = new URL('./', import.meta.url)
const manifest = JSON.parse(await readFile(new URL('manifest.json', base), 'utf8'))
const source = await readFile(new URL('src/view.js', base), 'utf8')
const sha256 = createHash('sha256').update(source).digest('hex')
const out = new URL('dist/', base)
await mkdir(out, { recursive: true })
await writeFile(new URL('view.js', out), source)
await writeFile(new URL('manifest.json', out), JSON.stringify({ ...manifest, sha256 }, null, 2) + '\n')
console.log(manifest.id, manifest.version, sha256)
