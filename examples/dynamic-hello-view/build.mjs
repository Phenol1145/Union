// Build independently with Node.js >= 24. No workspace imports or npm install needed.
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'

const base = new URL('./', import.meta.url)
const rawManifest = JSON.parse(await readFile(new URL('manifest.json', base), 'utf8'))
const entryRel = rawManifest.entry || 'view.js'
const source = await readFile(new URL(`src/${entryRel}`, base))
const sha256 = createHash('sha256').update(source).digest('hex')

const dist = new URL('dist/', base)
await mkdir(dist, { recursive: true })
await writeFile(new URL(entryRel, dist), source)

const manifest = {
  ...rawManifest,
  entry: entryRel,
  sha256,
  assets: [
    {
      path: entryRel,
      size: source.byteLength,
      sha256,
    },
  ],
}

await writeFile(new URL('manifest.json', dist), JSON.stringify(manifest, null, 2) + '\n')
console.log(manifest.id, manifest.issuer, manifest.version, sha256)
