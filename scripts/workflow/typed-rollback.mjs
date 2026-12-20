// Rollback drill for the typed-views rollout. It only touches synthetic or closed copies in a
// new scratch directory. Never point it at a live workspace, an open editor or a running database.
import { spawnSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, readFile, realpath, rename, rm, rmdir, writeFile } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { isDeepStrictEqual as equal } from 'node:util'
import { kernel } from '../../packages/type-kernel/dist/check.js'
import {
  createEngineKernels, resolveTypedFeatures, TYPED_FEATURES, TypedRollout, UniAnkiArtifactStore, UniditSidecarEngine, UNIMAP_TYPES_FILE,
} from '../../packages/uniengine/dist/index.js'
import {
  createMindMapDocument, createMindMapNode, parseUmFile, serializeUmFile,
} from '../../packages/unimap-engine/dist/index.js'
import { backupLegacy, inspectLegacy, restoreLegacy as restoreCopy } from './inspect-legacy.mjs'
import { dbFile, directory, inventoryFiles, outside, readDatabase, scanCopy } from './inspect-legacy-copy.mjs'

export { resolveTypedFeatures, TYPED_FEATURES }

/** Versions, licenses and sources as registered in THIRD_PARTY_NOTICES.md and the lock file. */
export const TOOLCHAIN = Object.freeze([
  ['Node.js', '24.14.1', 'MIT', 'https://github.com/nodejs/node/tree/v24.14.1', '脚本、node:sqlite 与测试'],
  ['pnpm', '11.23.0', 'MIT', 'https://github.com/pnpm/pnpm/tree/v11.23.0', '锁文件离线安装'],
  ['Lean', '4.36.0', 'Apache-2.0', 'https://github.com/leanprover/lean4/tree/v4.36.0', '类型校验，宿主安装'],
  ['Vue', '3.5.26', 'MIT', 'https://github.com/vuejs/core/tree/v3.5.26', '文档树渲染'],
  ['jsonc-parser', '3.3.1', 'MIT', 'https://github.com/microsoft/node-jsonc-parser/tree/v3.3.1', '模板定位'],
  ['htmlparser2', '10.1.0', 'MIT', 'https://github.com/fb55/htmlparser2/tree/v10.1.0', 'HTML 与 SVG 读回'],
  ['Playwright for Python', '1.63.0', 'Apache-2.0', 'https://github.com/microsoft/playwright-python', 'PDF 生成，宿主安装'],
  ['pypdfium2', '5.14.0', 'BSD-3-Clause OR Apache-2.0', 'https://github.com/pypdfium2-team/pypdfium2', 'PDF 读回'],
  ['python-docx', '1.2.0', 'MIT', 'https://github.com/python-openxml/python-docx', 'DOCX 读回'],
].map(([name, version, license, source, use]) => Object.freeze({ name, version, license, source, use })))

const build = 'pnpm --filter \'./packages/*\' -r run build && '
const legacyRerun = 'node --test scripts/workflow/inspect-legacy.test.mjs scripts/workflow/typed-rollback.test.mjs'
const unavailable = {
  manager: 'MANAGER_RECEIPTS_MISSING: 需绑定提供 #11 写入与对账接口的 UniManager 网关',
  lean: 'LEAN_UNAVAILABLE: 未找到 Lean 4.36.0',
  paged: 'PAGED_ENGINE_UNAVAILABLE: 未找到 Python 分页依赖',
}
const CAPABILITIES = Object.freeze([
  { id: 'legacy.unimap', entry: 'old', issue: '#34', plugins: ['UniMap'], formats: ['.umt', '.um'], rerun: legacyRerun },
  { id: 'legacy.unidit', entry: 'old', issue: '#34', plugins: ['UniDit'], formats: ['.ud', 'unidit_types'], rerun: legacyRerun },
  { id: 'legacy.unianki', entry: 'old', issue: '#34', plugins: ['UniAnki'], formats: ['.uat'], rerun: legacyRerun },
  { id: 'graph.revisions', issue: '#25', plugins: ['UniEngine'], rerun: 'node --test packages/uniengine/test/typedGraph.test.ts' },
  { id: 'gateway.selection', issue: '#26', plugins: ['UniEngine'], rerun: 'node --test packages/uniengine/test/typedSelection.test.ts' },
  {
    id: 'check.lean', issue: '#28', plugins: ['UniDit'], requires: ['lean'],
    rerun: 'node --test packages/type-kernel/test/check.test.ts packages/uniengine/test/construction.test.ts',
  },
  { id: 'unidit.abstract', issue: '#29', plugins: ['UniDit'], requires: ['lean'], rerun: 'node --test packages/uniengine/test/abstract.test.ts' },
  {
    id: 'views.template', issue: '#30', plugins: ['presentation'],
    rerun: 'node --test packages/presentation/test/renderer.test.ts',
  },
  {
    id: 'views.blocks', issue: '#31', plugins: ['presentation', 'view-sdk', 'UniMap'],
    rerun: 'node --test packages/presentation/test/blocks.test.ts packages/view-sdk/test/typedBlocks.test.mjs',
  },
  { id: 'export.html', issue: '#32', plugins: ['product'], targets: ['html'], losses: ['figure.3d'], rerun: 'node --test packages/uniengine/test/docExport.test.ts' },
  {
    id: 'export.svg', issue: '#32', plugins: ['product'], targets: ['svg'],
    losses: ['quiz.expand', 'table.structure', 'code.layout', 'figure.3d'],
    rerun: 'node --test packages/uniengine/test/docExport.test.ts',
  },
  {
    id: 'export.pdf', issue: '#33', plugins: ['product'], targets: ['pdf'], requires: ['paged'],
    losses: ['page.layout', 'quiz.expand', 'code.layout', 'figure.3d', 'table.structure'],
    rerun: 'node --test packages/uniengine/test/pagedExport.test.ts',
  },
  {
    id: 'export.docx', issue: '#33', plugins: ['product'], targets: ['docx'], requires: ['paged'],
    losses: ['page.layout', 'quiz.expand', 'code.layout', 'figure.3d'],
    rerun: 'node --test packages/presentation/test/docx.test.ts packages/uniengine/test/pagedExport.test.ts',
  },
  { id: 'editor.shared', issue: '#36', plugins: ['UniMap', 'UniDit'], rerun: 'pnpm --dir vscode-unimap test test/sharedTypeEditor.test.ts' },
  {
    id: 'workflow.pilot', issue: '#35', plugins: ['UniEngine', 'presentation'], targets: ['html', 'svg'], requires: ['lean'],
    rerun: 'node --test scripts/workflow/typed-views.contracts.test.mjs scripts/workflow/typed-views.test.mjs',
  },
  {
    id: 'workflow.roundtrip', issue: '#37', plugins: ['UniMap', 'UniManager'],
    requires: ['manager'],
    rerun: 'node --test scripts/workflow/typed-roundtrip.test.mjs',
  },
].map(row => Object.freeze({ entry: 'new', ...row, rerun: (row.rerun.startsWith('node') ? build : '') + row.rerun })))

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')
function fail(code) {
  throw Object.assign(new Error(code), { code })
}
function check(ok, code) {
  if (!ok) fail(code)
}
const openKernels = root => createEngineKernels({ workspaceRoot: root, dbPath: join(root, dbFile) })

// No discovery, ambient credentials or test writes. The host supplies its own mounted gateway.
export function probeToolchain({ env = process.env, gateway } = {}) {
  const manager = Boolean(gateway?.services?.manager?.workflow) &&
    ['workflowTarget', 'workflowIssueCreate', 'workflowStatus', 'issueGet']
      .every(method => gateway.hasMethod?.('manager', method) === true)
  const { PATH, HOME, ELAN_HOME, SystemRoot } = env
  const options = { encoding: 'utf8', timeout: 15_000, windowsHide: true }
  const lean = spawnSync('lean', ['--version'], {
    ...options, env: { PATH, HOME, ELAN_HOME, SystemRoot, ELAN_TOOLCHAIN: kernel.toolchain },
  })
  const version = lean.status === 0 ? /version (\d+\.\d+\.\d+)/.exec(lean.stdout)?.[1] ?? null : null
  const paged = spawnSync(process.platform === 'win32' ? 'python' : 'python3',
    ['-I', '-B', '-c', 'import playwright, pypdfium2, docx'], { ...options, env: { PATH, HOME, SystemRoot } })
  return Object.freeze({
    node: process.versions.node,
    manager: Object.freeze({ available: manager }),
    lean: Object.freeze({ available: 'leanprover/lean4:v' + version === kernel.toolchain, version }),
    paged: Object.freeze({ available: paged.status === 0 }),
    toolchain: TOOLCHAIN,
  })
}

/** A row passes only if its branch acceptance passed and every local requirement is present. */
export function typedCapabilities(probe) {
  check(typeof probe?.lean?.available === 'boolean' && typeof probe?.paged?.available === 'boolean', 'INVALID_PROBE')
  return CAPABILITIES.map(({ requires = [], ...row }) => {
    const reason = requires.filter(name => probe[name]?.available !== true).map(name => unavailable[name]).join('；')
    return Object.freeze({ ...row, requires, status: reason ? 'closed' : 'pass', ...(reason ? { reason } : {}) })
  })
}

// Card mapping as a digest: template source and fields, registry roles with explicit card fields.
async function cardDigest(copy) {
  const cards = []
  for (const path of copy.files.filter(file => file.endsWith('.uat'))) {
    try {
      const data = JSON.parse(await readFile(join(copy.root, path), 'utf8'))
      cards.push(['template', path, data?.sourceTypeId ?? null, Array.isArray(data?.fields) ? data.fields : null])
    } catch {
      cards.push(['template', path, 'damaged'])
    }
  }
  if (copy.files.includes(dbFile) && !copy.hasSidecar) {
    try {
      await readDatabase(copy, db => {
        if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='unidit_types'").get()) return
        for (const row of db.prepare('SELECT id, slots_json, anki_projection_json FROM unidit_types ORDER BY id').iterate()) {
          try {
            const slots = JSON.parse(row.slots_json)
            const projection = JSON.parse(row.anki_projection_json ?? 'null')
            const fields = slots.filter(slot => slot?.ankiField).map(slot => [slot.role, slot.ankiField])
            if (fields.length || projection) cards.push(['registry', row.id, fields, projection])
          } catch {
            cards.push(['registry', row.id, 'damaged'])
          }
        }
      })
    } catch {
      cards.push(['registry', 'damaged'])
    }
  }
  return sha256(JSON.stringify(cards))
}

/** Read-only. `fileDigests` uses the same relative paths and SHA-256 values as the I0 manifest. */
export async function inventory(root) {
  const copy = await scanCopy(root)
  check(!copy.hasSidecar, 'DATABASE_SIDECAR')
  const fileDigests = []
  for (const path of copy.files) fileDigests.push([path, sha256(await readFile(join(copy.root, path)))])
  return { version: 1, fileDigests, dirs: copy.dirs, semantics: await inspectLegacy(copy.root), cards: await cardDigest(copy) }
}

// Retain a separate digest with the handoff so a different, internally consistent backup is rejected.
export const baselineDigest = ({ fileDigests, dirs }) => sha256(JSON.stringify([fileDigests, dirs]))

async function independentOutput(path, ...sources) {
  const target = resolve(path)
  const parent = await realpath(dirname(target))
  const result = join(parent, basename(target))
  for (const source of sources) outside(await directory(source), result)
  return result
}

function fileDiff(before, after) {
  const old = new Map(before.fileDigests)
  const now = new Map(after.fileDigests)
  return {
    added: [...now.keys()].filter(path => !old.has(path)).length,
    changed: [...now].filter(([path, digest]) => old.has(path) && old.get(path) !== digest).length,
    removed: [...old.keys()].filter(path => !now.has(path)).length,
  }
}

function compare(before, after) {
  return { files: fileDiff(before, after), semantics: equal(before.semantics, after.semantics), cards: before.cards === after.cards }
}

const note = Object.freeze({
  id: 'rollback-note', name: '升级后新增',
  slots: [{ role: 'body', label: '正文', targetType: 'text', multiplicity: '1' }],
})

/**
 * Simulate an upgrade in a new scratch directory. The source is only read: it is backed up with
 * I0, the backup is restored and checked, and the new writer runs on that copy.
 */
export async function upgradeLegacy(root, scratch, { capabilities = typedCapabilities(probeToolchain()) } = {}) {
  const features = resolveTypedFeatures({ 'editor.shared': true, 'graph.revisions': true }, capabilities)
  check(features['editor.shared'] && features['graph.revisions'], 'FEATURE_CLOSED')
  const target = await independentOutput(scratch, root)
  await mkdir(target, { mode: 0o700 })
  try {
    const original = await inventory(root)
    const path = join(target, 'backup')
    await backupLegacy(root, path)
    const workspace = join(target, 'workspace')
    await restoreCopy(path, workspace)
    const copy = await inventory(workspace)
    check(equal(copy.fileDigests, original.fileDigests) && equal(copy.dirs, original.dirs), 'BACKUP_MISMATCH')
    const rollout = new TypedRollout(workspace, features)
    rollout.enable(note.id, 'graph.revisions')
    rollout.enable(note.id, 'editor.shared')
    const kernels = openKernels(workspace)
    try {
      const { editor } = new UniditSidecarEngine(kernels, { rollout })
      const state = editor.get()
      check(!Object.hasOwn(state.revisions, note.id), 'TYPE_ID_CONFLICT')
      const reply = editor.save({
        workspace: state.workspace, typeId: note.id, type: structuredClone(note),
        revision: 'new', requestId: randomUUID(), generation: 1,
      })
      check(reply.status === 'saved', 'UPGRADE_FAILED')
    } finally {
      rollout.downgrade()
      kernels.dispose()
    }
    // Content created after the switch. It must survive in the safekeeping copy.
    await mkdir(join(workspace, 'drafts'), { recursive: true, mode: 0o700 })
    const draft = createMindMapNode({ text: '升级后新增草稿', data: { typeId: note.id } })
    await writeFile(join(workspace, 'drafts', 'after-upgrade.um'),
      serializeUmFile(createMindMapDocument({ root: draft }), { format: 'json' }), { flag: 'wx', mode: 0o600 })
    const entries = Object.freeze({ 'editor.shared': 'saved' })
    return Object.freeze({ path, workspace, scratch: target, baselineDigest: baselineDigest(original), upgrade: Object.freeze({ entries, features }) })
  } catch (error) {
    await rm(target, { recursive: true, force: true })
    throw error
  }
}

const entryDisposition = '保持关闭。旧文件按备份原样保留，人工核对该插件后在新目录重跑演练。'
const dispositions = {
  ACCESS_REVOKED: '授权已收回，停止演练且不再读取。重新授权后在新目录重跑。',
  PERMISSION_DENIED: '文件或目录无权访问，停止演练。恢复权限后在新目录重跑。',
  WRITE_INTERRUPTED: '写入中断，已删除未完成的暂存目录。旧备份、工作区和已完成的保全副本保持不变，在新目录重跑。',
  BACKUP_MISMATCH: '备份与基线不符，停止切换。核对已输出目录，改用另一份已验证的备份。',
  PRESERVE_MISMATCH: '保全副本已变化，停止切换。保留升级工作区，另建保全副本并复核。',
  RESTORE_MISMATCH: '还原件与清单不符，已删除暂存目录。保留备份并人工核对。',
  UNSAFE_ENTRY: '发现链接或特殊条目，未跟随读取。人工移除后在新目录重跑。',
  NESTED_DESTINATION: '输出目录位于输入内，未写入。请改用独立目录。',
  DATABASE_SIDECAR: '数据库仍有日志文件，先用原应用正常关闭再重跑。',
  OUTPUT_EXISTS: '输出目录已存在，未覆盖。请指定新目录。',
  INVALID_BACKUP: '备份描述不完整，未执行任何步骤。',
  ROLLBACK_FAILED: '演练失败，保留备份与工作区，人工核对。',
}

function codeOf(error) {
  const code = error?.code ?? error?.message
  if (code === 'EACCES' || code === 'EPERM') return 'PERMISSION_DENIED'
  if (code === 'EEXIST') return 'OUTPUT_EXISTS'
  return Object.hasOwn(dispositions, code) ? code : 'ROLLBACK_FAILED'
}

// Old entries are opened on a separate restored copy, because they may create default files.
const legacyOpeners = {
  async unimap({ files, engine, read }) {
    if (!files.includes(UNIMAP_TYPES_FILE)) return 'absent'
    return equal(engine.getUmtConfig().config, JSON.parse(await read(UNIMAP_TYPES_FILE)))
  },
  async unidit({ files, engine, read }) {
    const types = files.filter(path => /^UniDit\/types\/[^/]+\.ud$/.test(path))
    if (!types.length) return 'absent'
    for (const path of types) {
      const doc = JSON.parse(await read(path))
      const type = engine.getType({ id: doc.id }).type
      if (!type || !equal(type.slots.map(slot => slot.role), doc.slots.map(slot => slot.role))) return false
    }
    return true
  },
  async unianki({ files, kernels, read }) {
    const templates = files.filter(path => /^UniAnki\/templates\/[^/]+\.uat$/.test(path))
    if (!templates.length) return 'absent'
    const store = new UniAnkiArtifactStore(kernels.vault)
    for (const path of templates) {
      const raw = JSON.parse(await read(path))
      if (!equal((await store.get({ kind: 'uat', id: raw.id })).artifact, raw)) return false
    }
    return true
  },
  async maps({ files, read }) {
    const maps = files.filter(path => path.endsWith('.um'))
    if (!maps.length) return 'absent'
    for (const path of maps) if (!parseUmFile(await read(path)).document?.root) return false
    return true
  },
}

function editorClosed(engine) {
  try {
    const state = engine.editor.get()
    engine.editor.save({
      workspace: state.workspace, typeId: note.id, type: structuredClone(note),
      revision: 'new', requestId: randomUUID(), generation: 0,
    })
  } catch (error) {
    return error?.code === 'FEATURE_DISABLED'
  }
  return false
}

async function reopen(root, features, overrides, failures) {
  const copy = await scanCopy(root)
  const kernels = openKernels(copy.root)
  const entries = {}
  try {
    const engine = new UniditSidecarEngine(kernels, { features })
    // Openers may read only files that were present in the restored copy.
    const read = path => {
      check(copy.files.includes(path), 'UNSAFE_ENTRY')
      return readFile(join(copy.root, path), 'utf8')
    }
    const context = Object.freeze({ root: copy.root, files: copy.files, engine, kernels, read })
    for (const [entry, open] of Object.entries({ ...legacyOpeners, ...overrides })) {
      let outcome
      try {
        outcome = await open(context)
      } catch {
        outcome = 'PLUGIN_FAILED'
      }
      entries[entry] = outcome === true ? 'ok' : outcome === 'absent' ? 'absent' : 'failed'
      if (entries[entry] === 'failed') {
        failures.push({ step: 'reopen', entry, code: outcome === 'PLUGIN_FAILED' ? 'PLUGIN_FAILED' : 'ENTRY_MISMATCH', disposition: entryDisposition })
      }
    }
    entries['editor.shared'] = editorClosed(engine) ? 'closed' : 'failed'
    if (entries['editor.shared'] === 'failed') {
      failures.push({ step: 'reopen', entry: 'editor.shared', code: 'FEATURE_NOT_CLOSED', disposition: entryDisposition })
    }
  } finally {
    kernels.dispose()
  }
  return entries
}

/**
 * Copy drill: verify the I0 backup, keep the upgraded workspace in a safekeeping copy, switch every
 * typed feature off, publish the restored tree and reopen it through the old entries.
 * Every write goes to a staging directory and is renamed only after verification.
 * Throws with `code` and `drill` on any step failure, so a partial run never looks complete.
 *
 * @param {{ path: string, workspace: string, scratch: string, baselineDigest?: string, upgrade?: object }} backup
 */
export async function restoreLegacy(backup, {
  output, authorize = () => true, interrupt = () => {}, openers = {}, capabilities = [],
} = {}) {
  const steps = []
  const failures = []
  let step = 'verify'
  let out
  let created = false
  let cleanup = async () => {}
  try {
    check(['path', 'workspace', 'scratch'].every(key => typeof backup?.[key] === 'string'), 'INVALID_BACKUP')
    const enter = name => {
      step = name
      let allowed = false
      try { allowed = authorize(name) === true } catch { /* an unavailable authority is a revocation */ }
      check(allowed, 'ACCESS_REVOKED')
    }
    const commit = async (name, from, to, verify) => {
      try {
        await interrupt(name)
      } catch {
        fail('WRITE_INTERRUPTED')
      }
      if (verify) await verify()
      if (from) await rename(from, to)
      steps.push(name)
    }

    enter('verify')
    out = await independentOutput(output ?? join(backup.scratch, 'rollback'), backup.path, backup.workspace)
    const staging = { restore: join(out, '.restoring'), preserve: join(out, '.preserving') }
    cleanup = () => Promise.all(Object.values(staging).map(path => rm(path, { recursive: true, force: true })))
    await mkdir(out, { mode: 0o700 })
    created = true
    await restoreCopy(backup.path, staging.restore)
    const readManifest = async () => {
      const path = join(await directory(backup.path), 'manifest.json')
      check((await lstat(path)).isFile(), 'UNSAFE_ENTRY')
      return readFile(path, 'utf8')
    }
    const manifest = await readManifest()
    const restored = await inventory(staging.restore)
    if (backup.baselineDigest !== undefined) check(baselineDigest(restored) === backup.baselineDigest, 'BACKUP_MISMATCH')
    const { files, dirs } = JSON.parse(manifest)
    check(equal(restored.fileDigests, files) && equal(restored.dirs, dirs), 'RESTORE_MISMATCH')
    const verifyTree = async (path, code) => {
      const { fileDigests, directories } = await inventoryFiles(path)
      check(equal(fileDigests, restored.fileDigests) && equal(directories, restored.dirs), code)
    }
    const baseline = await inventory(join(backup.path, 'snapshot'))
    await commit('verify')

    enter('preserve')
    await backupLegacy(backup.workspace, staging.preserve)
    const archive = join(out, 'preserved')
    const expectedArchive = await inventoryFiles(staging.preserve)
    const verifyArchive = async path => check(equal(await inventoryFiles(path), expectedArchive), 'PRESERVE_MISMATCH')
    await commit('preserve', staging.preserve, archive, () => verifyArchive(staging.preserve))
    const upgraded = await inventory(join(archive, 'snapshot'))
    const preserved = { verified: true, ...fileDiff(baseline, upgraded) }

    enter('disable')
    const features = resolveTypedFeatures({}, capabilities)
    check(TYPED_FEATURES.every(id => features[id] === false), 'ROLLBACK_FAILED')
    await commit('disable')

    enter('restore')
    const published = join(out, 'restored')
    await commit('restore', staging.restore, published, async () => {
      // Preservation and the interrupt hook may have taken time. Recheck both sources before publishing.
      await verifyArchive(archive)
      check(await readManifest() === manifest, 'BACKUP_MISMATCH')
      await verifyTree(join(backup.path, 'snapshot'), 'BACKUP_MISMATCH')
      await verifyTree(staging.restore, 'RESTORE_MISMATCH')
    })

    enter('reopen')
    const reopened = join(out, 'reopen')
    await restoreCopy(backup.path, staging.restore)
    await verifyTree(staging.restore, 'BACKUP_MISMATCH')
    await rename(staging.restore, reopened)
    const entries = await reopen(reopened, features, openers, failures)
    await commit('reopen')
    await verifyArchive(archive)
    await verifyTree(published, 'RESTORE_MISMATCH')

    return {
      ...restored, ok: failures.length === 0, steps, failures, features, preserved, entries,
      compare: {
        upgraded: compare(baseline, upgraded),
        restored: compare(baseline, restored),
        entries: { upgraded: backup.upgrade?.entries ?? null, restored: entries },
      },
    }
  } catch (error) {
    const code = codeOf(error)
    failures.push({ step, code, disposition: dispositions[code] })
    if (created) await cleanup()
    // Remove the output only if nothing verified was kept in it.
    if (created) await rmdir(out).catch(() => {})
    throw Object.assign(new Error(code), { code, drill: { steps, failures } })
  }
}

if (import.meta.main) {
  const [mode, ...args] = process.argv.slice(2)
  try {
    if (mode === 'capabilities' && !args.length) {
      const probe = probeToolchain()
      console.log(JSON.stringify({ probe, capabilities: typedCapabilities(probe) }, null, 2))
    } else if (mode === 'rehearse' && args.length === 2) {
      const { fileDigests, dirs, semantics, ...record } = await restoreLegacy(await upgradeLegacy(args[0], args[1]))
      console.log(JSON.stringify({ files: fileDigests.length, directories: dirs.length, ...record }, null, 2))
      if (!record.ok) process.exitCode = 1
    } else {
      fail('USAGE')
    }
  } catch (error) {
    const code = error.code ?? error.message
    console.error(/^[A-Z_]+$/.test(code) ? code : 'ROLLBACK_FAILED')
    if (error.drill) console.error(JSON.stringify(error.drill, null, 2))
    process.exitCode = 1
  }
}
