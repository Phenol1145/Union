// A folder copied out of the monorepo needs only Node. No remote imports or build-time plugins.
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import catalog from './catalog.json' with { type: 'json' }

const read = name => readFile(new URL(name, import.meta.url), 'utf8')
export async function buildView(key) {
  if (!Object.hasOwn(catalog, key)) throw Error('UNKNOWN_VIEW')
  const { edit, task } = catalog[key]
  const source = ['(() => {', await read('runtime.js'), await read('src/' + key + '.js'),
    'window.mountUnionView = setup(render)', '})()'].join('\n')
  const manifest = {
    id: 'union.' + key + '.workflow', version: '1.0.0', apiVersion: 1, entry: 'view.js',
    input: 'catalog.v1', output: edit ? 'edit.v1' : 'selection.v1',
    capabilities: ['selection.emit', ...(edit ? ['edit.emit'] : []), ...(task ? ['task.observe'] : [])],
    sha256: createHash('sha256').update(source).digest('hex'),
  }
  return { manifest, source }
}

if (import.meta.main) {
  const keys = process.argv.slice(2)
  for (const key of keys.length ? keys : Object.keys(catalog)) {
    const { source, manifest } = await buildView(key)
    const out = new URL('dist/' + key + '/', import.meta.url)
    await mkdir(out, { recursive: true })
    await writeFile(new URL('view.js', out), source)
    await writeFile(new URL('manifest.json', out), JSON.stringify(manifest, null, 2) + '\n')
    console.log(key, manifest.sha256)
  }
}
