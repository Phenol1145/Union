// Copy this folder anywhere with Node 24. Only the published adapter package is needed at mount time.
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'

const target = process.argv[2]
if (!['vscode', 'workflow', 'mcp', 'view'].includes(target)) throw Error('Expected vscode, workflow, mcp or view')
const out = new URL('dist/' + target + '/', import.meta.url)
await mkdir(out, { recursive: true })
if (target === 'view') {
  const source = await readFile(new URL('./view.js', import.meta.url))
  const manifest = {
    id: 'example.operations', version: '1.0.0', entry: 'view.js', apiVersion: 1,
    sha256: createHash('sha256').update(source).digest('hex'),
    input: 'catalog.v1', output: 'selection.v1', capabilities: ['selection.emit'],
  }
  await writeFile(new URL('view.js', out), source)
  await writeFile(new URL('manifest.json', out), JSON.stringify(manifest, null, 2))
} else {
  const definition = JSON.parse(await readFile(new URL('./manifest.json', import.meta.url)))
  const adapter = { vscode: 'mountCommands', workflow: 'workflowNodes', mcp: 'createMcpEntry' }[target]
  const location = '@uni/operation-entries' + (target === 'mcp' ? '/mcp' : '')
  const code = [
    'import { ' + adapter + ' } from ' + JSON.stringify(location),
    'const manifest = ' + JSON.stringify(definition),
    'export function mount(options) { return ' + adapter + '({ ...options, manifests: [manifest] }) }',
  ]
  const declarations = [
    "import type { TypedCalls } from '@uni/operation-entries'",
    'import type { ' + adapter + ' } from ' + JSON.stringify(location),
    'type Operation = ' + definition.operations.filter(op => op.entries.includes(target) &&
      !op.permissions.includes('local-admin')).map(op => JSON.stringify(op)).join(' | '),
    'type Adapter = typeof ' + adapter,
    "export function mount(options: Omit<Parameters<Adapter>[0], 'manifests'>):",
    "  Omit<ReturnType<Adapter>, 'invoke'> & TypedCalls<Operation>",
  ]
  await writeFile(new URL('index.mjs', out), code.join('\n'))
  await writeFile(new URL('index.d.mts', out), declarations.join('\n'))
}
