import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmod, lstat, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { promisify } from 'node:util'

export interface CompileSchema {
    id: string
    name: string
    slots: readonly {
        role: string
        label: string
        targetType?: string
        valueType?: string
        multiplicity?: string
    }[]
}

interface Options {
    storageDir: string
    workspace: string
    keep: boolean
    strict: boolean
    registeredIds?: readonly string[]
}

const toolchain = '4.36.0'
const commit = '611c117bfaf7b7ae1cfcf246ce6fba31e8f509e9'
const hash = (data: string | Buffer) => createHash('sha256').update(data).digest('hex')
const run = promisify(execFile)
const scalars = new Map(Object.entries({
    text: 'String', integer: 'Int', number: 'Float', real: 'Float', boolean: 'Bool', date: 'Date', null: 'Unit',
}))

function quantity(type: string, count?: string) {
    switch (count) {
        case 'one': case '1': return type
        case 'optional': case '?': return 'Option ' + type
        case 'one-or-more': case '+': return '{ xs : List ' + type + ' // xs ≠ [] }'
        case undefined: case 'many': case '*': return 'List ' + type
        default: throw new Error('字段数量无效。')
    }
}

function text(value: string) {
    if (typeof value !== 'string' || !value.trim() || /[\0\uD800-\uDFFF]/u.test(value)) {
        throw new Error('类型或字段信息无效。')
    }
    return value
}

// Only generated identifiers, natural numbers and closed Lean syntax reach the compiler.
// Slot labels, user names and role identifiers live in the sidecar, never in Lean comments or literals.
function generate(schemas: readonly CompileSchema[], registeredIds: readonly string[]) {
    if (!schemas.length || schemas.length > 512) throw new Error('请一次选择 1 至 512 个类型。')
    const ids = schemas.map(s => text(s.id))
    const targets = new Map(ids.map((id, index) => [id, index]))
    if (targets.size !== ids.length) throw new Error('类型标识重复。')
    const registered = new Set([...registeredIds, ...ids])
    const lines = [
        'structure Date where', '  iso : String',
        'structure Value where', '  serialized : String',
        // Pins avoid recursively expanding cyclic schemas. Payload is a nominal constraint on the referenced value.
        'structure Ref (schema : Nat) (payload : Type) where',
        '  workspace : String', '  objectId : String', '  revision : String',
    ]
    let fields = 0
    const types = schemas.map(({ id, name, slots }, i) => {
        if (!Array.isArray(slots) || (fields += slots.length) > 4096) throw new Error('请检查字段列表，单次最多 4096 个字段。')
        const leanName = 'T' + i
        const roles = new Set<string>()
        lines.push('structure ' + leanName + ' where')
        const mapped = slots.map(({ role, label, targetType = '*', valueType, multiplicity }, index) => {
            if (roles.has(text(role))) throw new Error('字段角色重复。')
            roles.add(role)
            const leanName = 'f' + index
            const legacy = !registered.has(targetType) && scalars.get(text(targetType))
            const value = valueType === undefined ? legacy || 'Value' : scalars.get(valueType)
            if (!value) throw new Error('字段基本类型无效。')
            let element = value
            if (!legacy && targetType !== '*' && targetType !== 'none') {
                if (!targets.has(targetType)) targets.set(targetType, targets.size)
                element = '(Ref ' + targets.get(targetType) + ' ' + value + ')'
            }
            lines.push('  ' + leanName + ' : ' + quantity(element, multiplicity))
            return { role, label: text(label), leanName, targetType, valueType, multiplicity }
        })
        return { id, name: text(name), leanName, slots: mapped }
    })
    const mapping = { version: 1, toolchain, commit, types, targets: [...targets.keys()] }
    const body = lines.join('\n')
    const data = JSON.stringify(mapping)
    if (Buffer.byteLength(data) > 1024 * 1024) throw new Error('类型定义过大，请缩小本次编译范围。')
    const digest = hash(data + '\n' + body)
    const moduleName = 'UnionTypes' + digest.slice(0, 32)
    const source = 'namespace ' + moduleName + '\n' + body + '\nend ' + moduleName + '\n'
    return { mapping, digest, moduleName, source }
}

const limits = { timeout: 15000, killSignal: 'SIGKILL' as const, maxBuffer: 65536, windowsHide: true }
const baseEnv = process.platform === 'win32' ? { SystemRoot: process.env.SystemRoot } : {}

// Resolve the pinned elan installation directly. Never search the workspace, PATH, or an elan override.
async function compiler() {
    const home = process.env.ELAN_HOME || join(homedir(), '.elan')
    const lean = join(home, 'toolchains', 'leanprover--lean4---v' + toolchain, 'bin', process.platform === 'win32' ? 'lean.exe' : 'lean')
    if (isAbsolute(lean)) {
        const info = await run(lean, ['--version'], { ...limits, cwd: home, env: baseEnv }).catch(() => undefined)
        if (info?.stdout.startsWith('Lean (version ' + toolchain + ',') && info.stdout.includes('commit ' + commit + ',')) return lean
    }
    throw new Error('未找到匹配的 Lean 4.36.0，请先通过 elan 安装 leanprover/lean4:v4.36.0。')
}

async function build(lean: string, dir: string, moduleName: string, strict: boolean) {
    const args = ['-j1', '-M2048', '-T500000', ...(strict ? ['-DwarningAsError=true'] : [])]
    const options = { ...limits, cwd: dir, env: { ...baseEnv, LEAN_PATH: '.' } }
    try {
        await run(lean, [...args, '-o', moduleName + '.olean', moduleName + '.lean'], options)
        await writeFile(join(dir, 'Verify.lean'), 'import ' + moduleName + '\nexample : Type := ' + moduleName + '.T0\n')
        await run(lean, [...args, 'Verify.lean'], options)
        await rm(join(dir, 'Verify.lean'))
    } catch (error) {
        const { stdout, killed } = error as { stdout?: string, killed?: boolean }
        if (killed) throw new Error('Lean 类型编译超时，请缩小本次编译范围。')
        throw new Error('Lean 类型编译或导入失败。' + (stdout || '').slice(0, 512))
    }
}

async function artifactRoot(storageDir: string, workspace: string) {
    const parent = join(storageDir, 'lean-types')
    const root = join(parent, hash(workspace))
    for (const dir of [storageDir, parent, root]) {
        await mkdir(dir, { recursive: true, mode: 0o700 })
        if (!(await lstat(dir)).isDirectory()) throw new Error('类型产物目录不安全。')
    }
    return root
}

let active = 0

/** Compile even on repeat requests. Never import a retained binary supplied by a prior session. */
export async function compileLeanTypes(types: readonly CompileSchema[], options: Options): Promise<{
    moduleName: string
    oleanPath?: string
}> {
    const { storageDir, workspace, keep, strict, registeredIds = [] } = options
    if (!isAbsolute(storageDir) || !workspace.trim()) throw new Error('缺少类型产物目录或工作区。')
    if (active >= 2) throw new Error('当前类型编译任务较多，请稍后重试。')
    const { mapping, digest, moduleName, source } = generate(types, registeredIds)
    active++
    let stage: string | undefined
    let archived = false
    try {
        const lean = await compiler()
        const root = keep ? await artifactRoot(storageDir, workspace) : tmpdir()
        stage = await mkdtemp(join(root, '.compile-'))
        const file = (ext: string) => moduleName + '.' + ext
        await writeFile(join(stage, file('lean')), source, { mode: 0o600 })
        await build(lean, stage, moduleName, strict)
        if (!keep) return { moduleName }
        const binary = join(stage, file('olean'))
        await chmod(binary, 0o600)
        const oleanSha256 = hash(await readFile(binary))
        await writeFile(join(stage, file('json')), JSON.stringify({ ...mapping, moduleName, digest, oleanSha256 }, null, 2), { mode: 0o600 })
        const destination = join(root, digest)
        try {
            await rename(stage, destination)
            archived = true
        } catch (err) {
            if (!['EEXIST', 'ENOTEMPTY'].includes((err as NodeJS.ErrnoException).code ?? '')) throw err
            // A concurrent or earlier identical build may already occupy this immutable location.
            if (!(await lstat(destination)).isDirectory()) throw new Error('类型产物路径冲突。')
            for (const ext of ['lean', 'olean', 'json']) {
                const prior = join(destination, file(ext))
                const fresh = await readFile(join(stage, file(ext)))
                const stat = await lstat(prior)
                if (!stat.isFile() || stat.size !== fresh.length || !(await readFile(prior)).equals(fresh)) {
                    throw new Error('同一类型修订的留存产物不一致，已停止保存。')
                }
            }
        }
        return { moduleName, oleanPath: join(destination, file('olean')) }
    } finally {
        active--
        if (stage && !archived) await rm(stage, { recursive: true, force: true })
    }
}
