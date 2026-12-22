import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { stopDaemon } from '../../../packages/gateway-console/src/daemon.mjs'
import { getMatrixCellDefinitions, runCombosMatrix } from './combos-matrix.mjs'

const execFileAsync = promisify(execFile)
const CONSOLE_BIN = fileURLToPath(new URL('../../../packages/gateway-console/bin/console.mjs', import.meta.url))

async function runNodeCli(args, { cwd, env } = {}) {
  return new Promise((resolveRun, rejectRun) => {
    const child = spawn(process.execPath, [CONSOLE_BIN, ...args], {
      cwd,
      env: { ...process.env, ...env },
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    child.stdout.setEncoding('utf8').on('data', c => {
      stdout += c
    })
    child.stderr.setEncoding('utf8').on('data', c => {
      stderr += c
    })
    child.on('error', rejectRun)
    child.on('close', code => {
      let json = null
      let errorJson = null
      try {
        if (stdout.trim()) json = JSON.parse(stdout.trim())
      } catch {
        /* ignore non-JSON stdout */
      }
      try {
        if (stderr.trim()) {
          const lines = stderr.trim().split('\n')
          errorJson = JSON.parse(lines[lines.length - 1])
        }
      } catch {
        /* ignore non-JSON stderr */
      }
      resolveRun({ code, stdout: stdout.trim(), stderr: stderr.trim(), json, errorJson })
    })
    child.stdin.end()
  })
}

function makeSignedTestBundle(dir) {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  const codeBody = `
const records = new Map();
export function createPlugins({ approved, options }) {
  if (!options.dataRoot) throw new Error('missing dataRoot');
  return approved.map(manifest => ({
    manifest,
    setup: () => (op, params) => {
      if (op.method === 'storeText') {
        const id = params.key || 'item-1';
        records.set(id, { id, revision: '1', title: params.title, body: params.body });
        return { id, revision: '1' };
      }
      if (op.method === 'search') {
        return [...records.values()]
          .filter(r => !params.query || r.title.includes(params.query))
          .map(r => ({ id: r.id }));
      }
      if (op.method === 'delete') {
        return { deleted: records.delete(params.id) };
      }
      return { ok: true };
    },
  }));
}
export function probe() {
  return { library: true, lean: false };
}
`
  const bytes = Buffer.from(codeBody, 'utf8')
  const sha256 = createHash('sha256').update(bytes).digest('hex')
  const pkg = {
    manifest: {
      schemaVersion: 1,
      kind: 'runtime',
      id: 'unidataengine',
      host: 'unidataengine',
      version: '2.1.0',
      platforms: ['*'],
      dependencies: {},
      conflicts: [],
      operations: [],
    },
    files: [{ executable: true, size: bytes.length, path: 'bin/entry.mjs', sha256 }],
  }
  const payload = JSON.stringify({ version: 1, packages: [pkg] })
  const signature = sign(null, Buffer.from(payload), privateKey).toString('base64')
  const bundlePath = join(dir, 'bundle.json')
  writeFileSync(
    bundlePath,
    JSON.stringify({
      catalog: { publisher: 'test', payload, signature },
      files: { [sha256]: bytes.toString('base64') },
    }),
  )
  const configPath = join(dir, 'config.json')
  writeFileSync(
    configPath,
    JSON.stringify({
      keys: { test: publicKey.export({ type: 'spki', format: 'pem' }) },
      engines: [
        {
          id: 'unidataengine',
          autoStart: true,
          optionalCapabilities: ['lean'],
          approved: [
            {
              schemaVersion: 1,
              kind: 'plugin',
              id: 'storage.resources',
              host: 'unidataengine',
              version: '1.0.0',
              platforms: ['*'],
              dependencies: {},
              conflicts: [],
              operations: [
                {
                  id: 'storage.resources.storeText',
                  ns: 'storage.resources',
                  method: 'storeText',
                  contractVersion: '1.0.0',
                  provider: 'storage.resources',
                  permissions: ['write'],
                  entries: ['workflow'],
                  mode: 'sync',
                  input: {
                    type: 'object',
                    properties: {
                      key: { type: 'string' },
                      title: { type: 'string' },
                      body: { type: 'string' },
                      expectedRevision: { type: 'string' },
                    },
                    required: ['key', 'title', 'body', 'expectedRevision'],
                  },
                  output: {
                    type: 'object',
                    properties: { id: { type: 'string' }, revision: { type: 'string' } },
                    required: ['id', 'revision'],
                  },
                },
                {
                  id: 'storage.resources.search',
                  ns: 'storage.resources',
                  method: 'search',
                  contractVersion: '1.0.0',
                  provider: 'storage.resources',
                  permissions: ['read'],
                  entries: ['workflow'],
                  mode: 'sync',
                  input: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
                  output: { type: 'array', items: { type: 'object', properties: { id: { type: 'string' } } } },
                },
                {
                  id: 'storage.resources.delete',
                  ns: 'storage.resources',
                  method: 'delete',
                  contractVersion: '1.0.0',
                  provider: 'storage.resources',
                  permissions: ['write'],
                  entries: ['workflow'],
                  mode: 'sync',
                  input: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
                  output: { type: 'object', properties: { deleted: { type: 'boolean' } }, required: ['deleted'] },
                },
              ],
            },
          ],
          options: { owner: 'local', workspace: 'local' },
        },
      ],
      offline: bundlePath,
    }),
  )
  return { bundlePath, configPath }
}

test('console.mjs quickstart --wizard and --gui wiring preserves #106 exit codes and supports headless fallback', { timeout: 60_000 }, async t => {
  const work = mkdtempSync(join(tmpdir(), 'union-cli-onb-wire-'))
  t.after(() => rmSync(work, { recursive: true, force: true }))
  const { bundlePath, configPath } = makeSignedTestBundle(work)
  const stateWiz = join(work, 'state-wizard')
  const stateGui = join(work, 'state-gui')
  const stateFallback = join(work, 'state-fallback')
  t.after(async () => {
    for (const dir of [stateWiz, stateGui, stateFallback]) {
      try {
        await stopDaemon(dir)
      } catch {
        /* ignore */
      }
    }
  })

  // 1. --wizard --dry-run does not mutate state
  const dryRes = await runNodeCli(
    [
      '--state-dir',
      stateWiz,
      'quickstart',
      '--wizard',
      '--non-interactive',
      '--config',
      configPath,
      '--bundle',
      bundlePath,
      '--profile',
      'knowledge',
      '--combination',
      'cli-only',
      '--dry-run',
      '--json',
    ],
    { cwd: work },
  )
  assert.equal(dryRes.code, 0, dryRes.stderr)
  assert.equal(dryRes.json.dryRun, true)
  assert.equal(existsSync(stateWiz), false)

  // 2. --wizard --no exits deterministically with code 6 (CANCELLED) and zero writes
  const cancelRes = await runNodeCli(
    ['--state-dir', stateWiz, 'quickstart', '--wizard', '--non-interactive', '--no', '--json'],
    { cwd: work },
  )
  assert.equal(cancelRes.code, 6)
  assert.equal(cancelRes.errorJson.error, 'CANCELLED')
  assert.equal(existsSync(stateWiz), false)

  // 3. --wizard --yes completes onboarding cleanly
  const wizOk = await runNodeCli(
    [
      '--state-dir',
      stateWiz,
      'quickstart',
      '--wizard',
      '--non-interactive',
      '--yes',
      '--config',
      configPath,
      '--bundle',
      bundlePath,
      '--profile',
      'knowledge',
      '--combination',
      'cli-only',
      '--json',
    ],
    { cwd: work },
  )
  assert.equal(wizOk.code, 0, wizOk.stderr)
  assert.equal(wizOk.json.ok, true)
  assert.equal(wizOk.json.applied, true)
  assert.equal(wizOk.json.plan.combination, 'cli-only')

  // 4. --gui in headless DISPLAY="" fails deterministically with exit 12 (GUI_DISPLAY_UNAVAILABLE) and CLI fallback hint
  const guiHeadless = await runNodeCli(
    ['--state-dir', stateGui, 'quickstart', '--gui', '--no-browser'],
    { cwd: work, env: { DISPLAY: '' } },
  )
  assert.equal(guiHeadless.code, 12)
  assert.equal(guiHeadless.errorJson.error, 'GUI_DISPLAY_UNAVAILABLE')
  assert.match(guiHeadless.errorJson.recovery, /quickstart --cli/)
  assert.equal(existsSync(stateGui), false)

  // 5. --gui --auto-fallback-cli in headless DISPLAY="" falls back to CLI onboarding and succeeds
  const guiAuto = await runNodeCli(
    [
      '--state-dir',
      stateFallback,
      'quickstart',
      '--gui',
      '--auto-fallback-cli',
      '--non-interactive',
      '--yes',
      '--config',
      configPath,
      '--bundle',
      bundlePath,
      '--profile',
      'knowledge',
      '--combination',
      'cli-only',
      '--json',
    ],
    { cwd: work, env: { DISPLAY: '' } },
  )
  assert.equal(guiAuto.code, 0, guiAuto.stderr)
  assert.equal(guiAuto.json.fallbackToCli, true)
  assert.equal(guiAuto.json.cliResult.ok, true)
  assert.equal(guiAuto.json.cliResult.applied, true)

  // 6. --wizard and --gui together rejected with exit 2 (INVALID_REQUEST)
  const bothFlags = await runNodeCli(['--state-dir', stateGui, 'quickstart', '--wizard', '--gui'], { cwd: work })
  assert.equal(bothFlags.code, 2)
  assert.equal(bothFlags.errorJson.error, 'INVALID_REQUEST')

  // 7. --gui --no-browser on desktop serves dist-onboarding and shuts down cleanly via POST /api/close
  if (process.platform === 'darwin' || process.env.DISPLAY || process.env.WAYLAND_DISPLAY) {
    const child = spawn(
      process.execPath,
      [CONSOLE_BIN, '--state-dir', stateGui, 'quickstart', '--gui', '--no-browser'],
      { cwd: work, stdio: ['ignore', 'pipe', 'pipe'] },
    )
    let out = ''
    child.stdout.setEncoding('utf8')
    const launched = await new Promise((resolveLaunch, rejectLaunch) => {
      const timer = setTimeout(() => rejectLaunch(new Error('GUI onboarding launch timed out')), 10_000)
      child.stdout.on('data', chunk => {
        out += chunk
        const line = out.trim().split('\n')[0]
        if (line) {
          try {
            const parsed = JSON.parse(line)
            clearTimeout(timer)
            resolveLaunch(parsed)
          } catch {
            /* wait for complete JSON line */
          }
        }
      })
      child.once('exit', code => {
        clearTimeout(timer)
        rejectLaunch(new Error(`GUI onboarding exited early (${code})`))
      })
    })
    assert.equal(launched.ok, true)
    assert.equal(launched.launched, true)
    const { origin, hash } = new URL(launched.launchUrl)
    const sess = await (
      await fetch(origin + '/api/session', {
        method: 'POST',
        headers: { authorization: 'Bearer ' + hash.slice(1), origin },
      })
    ).json()
    assert.equal(sess.ok, true)
    const det = await (
      await fetch(origin + '/api/detect', {
        method: 'POST',
        headers: { authorization: 'Bearer ' + sess.token, origin, 'content-type': 'application/json' },
        body: JSON.stringify({ stateDir: stateGui }),
      })
    ).json()
    assert.equal(det.ok, true)
    await fetch(origin + '/api/close', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + sess.token, origin, 'content-type': 'application/json' },
      body: JSON.stringify({}),
    })
    const exitCode = await new Promise(res => child.once('exit', res))
    assert.equal(exitCode, 0)
  }
})

test('all 8 installation combination matrix cells (4 blank + 4 v2.0.0 upgrade) pass on unified candidate SHA with Playwright & negative checks', { timeout: 300_000 }, async () => {
  assert.equal(getMatrixCellDefinitions().length, 8)
  const report = await runCombosMatrix({ withPlaywright: true })

  assert.equal(report.ok, true)
  assert.match(report.candidateSha, /^[0-9a-f]{40}$/)
  assert.equal(report.cellsTotal, 8)
  assert.equal(report.cellsPassed, 8)
  assert.equal(report.playwrightEnabled, true)

  // All 3 split artifacts share exact candidateSha & have valid SHA-256 digests
  for (const name of ['unigateway-cli', 'unigateway-ui', 'union-workbench']) {
    const info = report.artifacts[name]
    assert.ok(info, `missing artifact ${name}`)
    assert.match(info.archiveSha256, /^[0-9a-f]{64}$/)
    assert.match(info.bundleDigest, /^[0-9a-f]{64}$/)
  }

  // Verify every cell status & Playwright assertions
  for (const cell of report.cells) {
    assert.equal(cell.status, 'passed', `${cell.cellId} did not pass`)
    assert.equal(cell.candidateSha, report.candidateSha)
    assert.equal(cell.requiresVsCode, false)
    assert.equal(cell.revokedGrantNeverResurrected, true)
    assert.equal(cell.abnormalExitRecovered, true)
    assert.equal(cell.switchedVerified, true)

    if (cell.combination === 'cli-only') {
      assert.equal(cell.playwright.cliOnlyHeadless.rootStatus, 404)
      assert.equal(cell.playwright.cliOnlyHeadless.appStatus, 404)
      assert.equal(cell.playwright.cliOnlyHeadless.uiAttached, false)
    }
    if (cell.combination === 'cli+ui' || cell.combination === 'cli+ui+workbench') {
      assert.equal(cell.playwright.managementUi.ok, true)
      assert.equal(cell.playwright.managementUi.revokedOpAbsent, 'storage.resources.snapshot')
    }
    if (cell.combination === 'cli+workbench' || cell.combination === 'cli+ui+workbench') {
      assert.equal(cell.playwright.workbench.ok, true)
      assert.equal(cell.playwright.workbench.onelookAttributionVisible, true)
      assert.deepEqual(cell.playwright.workbench.tabsRecovered, [
        'table:union-sample-table',
        'literature:union-sample-literature',
      ])
    }
    if (cell.origin === 'v2.0.0-upgrade') {
      assert.equal(cell.rollback.failedUpgradePreservedState, true)
      assert.equal(cell.rollback.baselineRestoredByteForByte, true)
      assert.equal(cell.rollback.retainedPostUpgradeArchived, true)
      assert.ok(cell.rollback.verifiedDataReceipts >= 1)
      assert.ok(cell.rollback.verifiedFlowReceipts >= 2)
    }
  }

  // Verify all negative checks passed
  assert.equal(report.negativeChecks.mixedCandidateSha.code, 'CANDIDATE_SHA_MISMATCH')
  assert.equal(report.negativeChecks.tamperedDigestAndSignature.archiveDigestCode, 'DIGEST_MISMATCH')
  assert.equal(report.negativeChecks.tamperedDigestAndSignature.forgedSignatureCode, 'BAD_SIGNATURE')
  assert.equal(report.negativeChecks.incompatibleApiVersion.managementUiCode, 'UNSUPPORTED_API_VERSION')
  assert.equal(report.negativeChecks.incompatibleApiVersion.workbenchCode, 'UNSUPPORTED_API_VERSION')
  assert.equal(report.negativeChecks.revokedGrantResurrection.code, 'EXPIRED_GRANT_MUST_NOT_INHERIT')
})

test('combos-matrix CLI entry --json runs cleanly in isolated temp dir', { timeout: 300_000 }, async t => {
  const out = mkdtempSync(join(tmpdir(), 'union-combos-cli-'))
  t.after(() => rmSync(out, { recursive: true, force: true }))
  const { stdout } = await execFileAsync(
    process.execPath,
    [
      fileURLToPath(new URL('./combos-matrix.mjs', import.meta.url)),
      '--out-dir',
      out,
      '--no-playwright',
      '--json',
    ],
    { maxBuffer: 16 * 1024 * 1024 },
  )
  const parsed = JSON.parse(stdout)
  assert.equal(parsed.ok, true)
  assert.equal(parsed.cellsPassed, 8)
  assert.equal(existsSync(join(out, 'combos-matrix-report.json')), true)
})
