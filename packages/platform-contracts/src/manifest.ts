import { conflict, field, id, invalid, list, oneOf, record, unique, version } from './checks.js'
import { readSchema, type ObjectSchema, type ValueSchema } from './schema.js'

const host = oneOf('unidataengine', 'uniflowengine', 'unigateway')
const kind = oneOf('runtime', 'plugin', 'kernel', 'frontend', 'resource')
export const permission = oneOf('read', 'write', 'network', 'execute', 'local-admin')
export const entry = oneOf('vscode', 'workflow', 'mcp', 'local-admin')

export type HostId = ReturnType<typeof host>
export type PackageKind = ReturnType<typeof kind>
export type Permission = ReturnType<typeof permission>
export type EntryPoint = ReturnType<typeof entry>

export interface OperationDefinition {
  readonly id: string
  readonly ns: string
  readonly method: string
  readonly contractVersion: string
  readonly provider: string
  readonly input: ObjectSchema
  readonly output: ValueSchema
  readonly mode: 'sync' | 'task'
  readonly permissions: readonly Permission[]
  readonly entries: readonly EntryPoint[]
}

export interface PackageManifest {
  readonly schemaVersion: 1
  readonly id: string
  readonly version: string
  readonly kind: PackageKind
  readonly host: HostId
  readonly platforms: readonly string[]
  readonly dependencies: Readonly<Record<string, string>>
  readonly conflicts: readonly string[]
  readonly operations: readonly OperationDefinition[]
}

function readOperation(raw: unknown, path: string, provider: string): OperationDefinition {
  const op = record(raw, path, [
    'id', 'ns', 'method', 'contractVersion', 'provider', 'input', 'output', 'mode', 'permissions', 'entries',
  ])
  if (op.provider !== provider) invalid(path + '.provider', '提供者必须是声明包')
  const input = readSchema(op.input, path + '.input')
  if (input.type !== 'object') invalid(path + '.input.type', '请求参数必须为对象')
  return Object.freeze({
    id: id(op.id, path + '.id'),
    ns: id(op.ns, path + '.ns'),
    method: id(op.method, path + '.method'),
    contractVersion: version(op.contractVersion, path + '.contractVersion'),
    provider, input,
    output: readSchema(op.output, path + '.output'),
    mode: oneOf('sync', 'task')(op.mode, path + '.mode'),
    permissions: unique(op.permissions, path + '.permissions', permission),
    entries: unique(op.entries, path + '.entries', entry),
  })
}

function platform(raw: unknown, path: string) {
  return raw === '*' ? raw : id(raw, path)
}

function readManifest(raw: unknown, path: string): PackageManifest {
  const pkg = record(raw, path, [
    'schemaVersion', 'id', 'version', 'kind', 'host', 'platforms', 'dependencies', 'conflicts', 'operations',
  ])
  const at = (key: string) => field(path, key)
  if (pkg.schemaVersion !== 1) invalid(at('schemaVersion'), '不支持的清单版本')
  const packageId = id(pkg.id, at('id'))
  const deps = record(pkg.dependencies, at('dependencies'))
  const dependencies = Object.fromEntries(Object.entries(deps).map(([key, range]) => {
    const here = at('dependencies.' + key)
    if (typeof range !== 'string') invalid(here)
    version(range.replace(/^\^/, ''), here)
    return [id(key, here), range]
  }))
  const operations = list(pkg.operations, at('operations'), (op, index) => readOperation(op, index, packageId))
  return Object.freeze({
    schemaVersion: 1,
    id: packageId,
    version: version(pkg.version, at('version')),
    kind: kind(pkg.kind, at('kind')),
    host: host(pkg.host, at('host')),
    platforms: unique(pkg.platforms, at('platforms'), platform),
    dependencies: Object.freeze(dependencies),
    conflicts: unique(pkg.conflicts, at('conflicts'), id, true),
    operations: Object.freeze(operations),
  })
}

function checkOperations(manifests: PackageManifest[], single = false) {
  const ids = new Set<string>()
  const routes = new Set<string>()
  manifests.forEach((pkg, index) => pkg.operations.forEach((op, position) => {
    const path = (single ? '' : 'packages[' + index + '].') + 'operations[' + position + ']'
    if (ids.has(op.id)) conflict(path + '.id', '操作 ID 重复')
    ids.add(op.id)
    const route = [op.ns, op.method, op.contractVersion].join('/')
    if (routes.has(route)) conflict(path + '.provider', '同一操作版本有多个提供者')
    routes.add(route)
  }))
}

export function validateManifest(raw: unknown): PackageManifest {
  const manifest = readManifest(raw, '')
  checkOperations([manifest], true)
  return manifest
}

// Both sides have already passed the three-component version check.
function satisfies(actual: string, range: string): boolean {
  if (!range.startsWith('^')) return actual === range
  const expected = range.slice(1).split('.').map(Number)
  const current = actual.split('.').map(Number)
  for (let i = 0; i < 3; i++) {
    if (current[i] !== expected[i]) return current[i] > expected[i] && expected.slice(0, i).some(Boolean)
  }
  return true
}

/** Validate the whole proposed installation before returning any package to the loader. */
export function validatePackages(raw: unknown, options: { platform?: string } = {}): PackageManifest[] {
  const packages = list(raw, 'packages', readManifest)
  const indices = new Map<string, number>()
  packages.forEach((pkg, i) => {
    if (indices.has(pkg.id)) conflict('packages[' + i + '].id', '包 ID 重复')
    indices.set(pkg.id, i)
    if (options.platform !== undefined && !pkg.platforms.includes('*') && !pkg.platforms.includes(options.platform)) {
      conflict('packages[' + i + '].platforms', '不兼容当前平台')
    }
  })
  checkOperations(packages)

  const edges = packages.map((pkg, i) => {
    const path = 'packages[' + i + ']'
    pkg.conflicts.forEach((key, j) => {
      if (indices.has(key)) conflict(path + '.conflicts[' + j + ']', '存在互斥包')
    })
    return Object.entries(pkg.dependencies).map(([key, range]) => {
      const here = path + '.dependencies.' + key
      const j = indices.get(key)
      if (j === undefined) conflict(here, '缺少依赖')
      if (!satisfies(packages[j].version, range)) conflict(here, '依赖版本不兼容')
      return { index: j, path: here }
    })
  })

  // Keep dependency depth off the JavaScript stack, even for untrusted catalogs.
  const result: PackageManifest[] = []
  const visiting = new Set<number>()
  const done = new Set<number>()
  for (const start of packages.keys()) {
    if (done.has(start)) continue
    const stack = [{ index: start, cursor: 0 }]
    while (stack.length) {
      const frame = stack[stack.length - 1]
      visiting.add(frame.index)
      const dep = edges[frame.index][frame.cursor++]
      if (!dep) {
        visiting.delete(frame.index)
        done.add(frame.index)
        result.push(packages[frame.index])
        stack.pop()
      } else if (visiting.has(dep.index)) {
        conflict(dep.path, '循环依赖')
      } else if (!done.has(dep.index)) {
        stack.push({ index: dep.index, cursor: 0 })
      }
    }
  }
  return result
}
