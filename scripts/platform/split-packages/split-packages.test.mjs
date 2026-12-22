import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'
import { gzipSync } from 'node:zlib'
import {
  RESERVED_DATA_ENGINE_COMMANDS,
  assertNoCliNameConflict,
  validateChannelIsolation,
} from '../../../packages/platform-contracts/dist/index.js'
import {
  DEFAULT_DIST_UI_DIR,
  DEFAULT_WORKBENCH_DIST_DIR,
  computeBundleDigest,
  packSplitRelease,
  sha256Hex,
} from './pack-split.mjs'
import {
  assertCliHasZeroUiAssets,
  extractAndVerifySplitArchive,
  extractTarGz,
  verifySplitDirectory,
  verifySplitRelease,
} from './verify-split.mjs'

const execFileAsync = promisify(execFile)

function resignArtifactDir(artifactDir, manifest, publisher, privateKey, publicKey) {
  const files = []
  function walk(prefix = '') {
    const absDir = prefix ? join(artifactDir, prefix) : artifactDir
    for (const entry of readdirSync(absDir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name
      const abs = join(artifactDir, rel)
      if (entry.isDirectory()) walk(rel)
      else if (entry.isFile() && rel.startsWith('payload/')) {
        const bytes = readFileSync(abs)
        files.push({
          path: rel,
          size: bytes.length,
          sha256: sha256Hex(bytes),
          executable: (statSync(abs).mode & 0o111) !== 0,
        })
      }
    }
  }
  walk()
  manifest.files = files
  manifest.bundleDigest = computeBundleDigest(files)
  const manifestText = JSON.stringify(manifest, null, 2) + '\n'
  const manifestBytes = Buffer.from(manifestText, 'utf8')
  const sigEnvelope = {
    schemaVersion: 1,
    algorithm: 'ed25519',
    publisher,
    keyId: sha256Hex(publicKey.export({ type: 'spki', format: 'der' })),
    manifestSha256: sha256Hex(manifestBytes),
    payload: manifestText,
    signature: sign(null, manifestBytes, privateKey).toString('base64'),
  }
  writeFileSync(join(artifactDir, 'split-manifest.json'), manifestBytes)
  writeFileSync(join(artifactDir, 'split-manifest.sig.json'), JSON.stringify(sigEnvelope, null, 2) + '\n')

  const sumEntries = []
  function walkAll(prefix = '') {
    const absDir = prefix ? join(artifactDir, prefix) : artifactDir
    for (const entry of readdirSync(absDir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name
      const abs = join(artifactDir, rel)
      if (entry.isDirectory()) walkAll(rel)
      else if (entry.isFile() && rel !== 'SHA256SUMS') {
        sumEntries.push(`${sha256Hex(readFileSync(abs))}  ${rel}\n`)
      }
    }
  }
  walkAll()
  writeFileSync(join(artifactDir, 'SHA256SUMS'), sumEntries.join(''))
}

async function runCmd(cmd, args, { cwd, env } = {}) {
  try {
    const { stdout, stderr } = await execFileAsync(cmd, args, { cwd, env })
    return { code: 0, stdout: stdout.trim(), stderr: stderr.trim(), json: stdout.trim() ? JSON.parse(stdout.trim()) : null }
  } catch (error) {
    let errorJson = null
    try {
      if (error.stderr?.trim()) errorJson = JSON.parse(error.stderr.trim().split('\n').at(-1))
    } catch {
      /* ignore non-JSON stderr */
    }
    return {
      code: error.code ?? 1,
      stdout: error.stdout?.trim() ?? '',
      stderr: error.stderr?.trim() ?? '',
      errorJson,
    }
  }
}

function buildMaliciousTarGz(entryName, typeflag, content = Buffer.from('evil\n')) {
  const header = Buffer.alloc(512, 0)
  header.write(entryName, 0, 100, 'utf8')
  header.write('0000644\0', 100, 8, 'ascii')
  header.write('0000000\0', 108, 8, 'ascii')
  header.write('0000000\0', 116, 8, 'ascii')
  header.write((typeflag === '0' ? content.length : 0).toString(8).padStart(11, '0') + '\0', 124, 12, 'ascii')
  header.write('00000000000\0', 136, 12, 'ascii')
  header.fill(0x20, 148, 156)
  header.write(typeflag, 156, 1, 'ascii')
  header.write('ustar\0', 257, 6, 'ascii')
  header.write('00', 263, 2, 'ascii')
  let sum = 0
  for (let i = 0; i < 512; i++) sum += header[i]
  header.write(sum.toString(8).padStart(6, '0') + '\0 ', 148, 8, 'ascii')

  const blocks = [header]
  if (typeflag === '0') {
    blocks.push(content)
    const rem = content.length % 512
    if (rem) blocks.push(Buffer.alloc(512 - rem, 0))
  }
  blocks.push(Buffer.alloc(1024, 0))
  return gzipSync(Buffer.concat(blocks))
}

test('packs 3 deterministic signed split artifacts from one candidate SHA and verifies independent extraction', async t => {
  const work = mkdtempSync(join(tmpdir(), 'union-split-det-'))
  t.after(() => rmSync(work, { recursive: true, force: true }))

  const signingKey = generateKeyPairSync('ed25519')
  const candidateSha = 'a'.repeat(40)
  const outA = join(work, 'release-a')
  const outB = join(work, 'release-b')
  const extractDir = join(work, 'extracted')

  const resA = await packSplitRelease({ outDir: outA, candidateSha, signingKey })
  const resB = await packSplitRelease({ outDir: outB, candidateSha, signingKey })

  assert.equal(resA.candidateSha, candidateSha)
  assert.equal(resB.candidateSha, candidateSha)

  for (const name of ['unigateway-cli', 'unigateway-ui', 'union-workbench']) {
    const aInfo = resA.releaseIndex.artifacts[name]
    const bInfo = resB.releaseIndex.artifacts[name]
    assert.equal(aInfo.archiveSha256, bInfo.archiveSha256, `Archive SHA-256 must be deterministic for ${name}`)
    assert.equal(aInfo.bundleDigest, bInfo.bundleDigest, `bundleDigest must be deterministic for ${name}`)
    assert.equal(aInfo.archiveSize, bInfo.archiveSize)

    // System tar can inspect the generated archive cleanly
    const { stdout } = await execFileAsync('/usr/bin/tar', ['-tzf', join(outA, aInfo.archive)])
    assert.ok(stdout.includes('split-manifest.json'))
    assert.ok(stdout.includes('split-manifest.sig.json'))
  }

  // Independent extraction & verification into isolated directories
  const verified = verifySplitRelease(outA, {
    keys: { union: signingKey.publicKey },
    extractBaseDir: extractDir,
    distUiDir: DEFAULT_DIST_UI_DIR,
    workbenchDistDir: DEFAULT_WORKBENCH_DIST_DIR,
  })
  assert.equal(verified.verified, true)
  assert.equal(verified.results['unigateway-cli'].archiveResult.manifest.id, 'unigateway.cli')
  assert.equal(verified.results['unigateway-ui'].archiveResult.manifest.id, 'unigateway.management-ui')
  assert.equal(verified.results['union-workbench'].archiveResult.manifest.id, 'union.workbench')
  assert.equal(verified.results['unigateway-cli'].archiveResult.manifest.ownership.primaryDownload, true)
  assert.equal(verified.results['unigateway-ui'].archiveResult.manifest.ownership.primaryDownload, false)
  assert.equal(verified.results['union-workbench'].archiveResult.manifest.ownership.primaryDownload, false)
})

test('pure unigateway-cli runs headless offline dual-engine install with zero UI, then independently installs/removes unigateway-ui', { timeout: 120_000 }, async t => {
  const work = mkdtempSync(join(tmpdir(), 'union-split-e2e-'))
  t.after(() => rmSync(work, { recursive: true, force: true }))

  const signingKey = generateKeyPairSync('ed25519')
  const releaseDir = join(work, 'release')
  const cliRoot = join(work, 'isolated-cli')
  const uiRoot = join(work, 'isolated-ui')
  const stateDir = join(work, 'console-state')

  const packed = await packSplitRelease({ outDir: releaseDir, signingKey })
  const cliArchive = extractAndVerifySplitArchive(join(releaseDir, 'unigateway-cli.tar.gz'), cliRoot, {
    keys: { union: signingKey.publicKey },
  })
  assert.equal(cliArchive.verified, true)
  assert.equal(existsSync(join(cliRoot, 'payload/dist-ui')), false)
  assert.equal(existsSync(join(cliRoot, 'payload/public')), false)
  assert.equal(existsSync(join(cliRoot, 'payload/index.html')), false)
  assert.equal(existsSync(join(cliRoot, 'payload/UniGateway.command')), false)

  const cliBin = join(cliRoot, 'payload/unigateway')
  const env = {
    HOME: work,
    TMPDIR: work,
    PATH: join(work, 'empty-path'),
    UNI_NODE_BIN: process.execPath,
    UNI_CONSOLE_STATE_DIR: stateDir,
  }
  t.after(async () => {
    await runCmd(cliBin, ['stop'], { cwd: work, env })
  })

  // 1. CLI metadata reports optional UI absent and never claims reserved UniDataEngine commands
  const helpRes = await runCmd(cliBin, ['help', '--json'], { cwd: work, env })
  assert.equal(helpRes.code, 0, helpRes.stderr)
  assert.equal(helpRes.json.optionalUi.installed, false)
  assert.deepEqual(helpRes.json.reservedDataEngineCommands, [...RESERVED_DATA_ENGINE_COMMANDS])
  assertNoCliNameConflict(cliArchive.manifest.commands)

  const verRes = await runCmd(cliBin, ['version', '--json'], { cwd: work, env })
  assert.equal(verRes.code, 0)
  assert.equal(verRes.json.managementApiVersion, 1)

  // Opting into --with-ui on pure CLI fails cleanly with UI_ASSETS_MISSING (exit 8)
  const noUiServe = await runCmd(cliBin, ['start', '--with-ui'], { cwd: work, env })
  assert.equal(noUiServe.code, 8)
  assert.equal(noUiServe.errorJson.error, 'UI_ASSETS_MISSING')

  // 2. Offline dual-engine installation (unidataengine + uniflowengine) in headless mode without any UI
  const quick = await runCmd(cliBin, ['quickstart', '--profile', 'research', '--yes', '--json'], { cwd: work, env })
  assert.equal(quick.code, 0, quick.stderr)
  assert.equal(quick.json.ok, true)
  assert.equal(quick.json.daemon.mode, 'headless')
  assert.equal(quick.json.daemon.uiAttached, false)

  const statusHeadless = await runCmd(cliBin, ['status'], { cwd: work, env })
  assert.equal(statusHeadless.code, 0)
  assert.equal(statusHeadless.json.mode, 'headless')
  assert.equal(statusHeadless.json.uiAttached, false)
  assert.deepEqual(
    statusHeadless.json.installed.map(p => p.id).sort(),
    ['unidataengine', 'uniflowengine'],
  )

  // Probe verifies both engines are operational without UI (uniflowengine strict ready; unidataengine library ready)
  const probeFlow = await runCmd(cliBin, ['probe', 'uniflowengine', '--strict'], { cwd: work, env })
  assert.equal(probeFlow.code, 0, probeFlow.stderr)
  assert.equal(probeFlow.json.status, 'ready')
  assert.equal(probeFlow.json.capabilities.executor.available, true)

  const probeData = await runCmd(cliBin, ['probe', 'unidataengine'], { cwd: work, env })
  assert.equal(probeData.code, 0, probeData.stderr)
  assert.equal(probeData.json.capabilities.library.available, true)

  // Business RPC works headlessly with dual engines
  const actor = { userId: 'local', workspaceId: 'local' }
  assert.equal(
    (await runCmd(cliBin, ['grant', JSON.stringify({ ...actor, id: 'g-store', operationId: 'storage.resources.storeText', permissions: ['write'] })], { cwd: work, env })).code,
    0,
  )
  assert.equal(
    (await runCmd(cliBin, ['grant', JSON.stringify({ ...actor, id: 'g-search', operationId: 'storage.resources.search', permissions: ['read'] })], { cwd: work, env })).code,
    0,
  )
  const clientFile = join(work, 'biz-client.json')
  assert.equal(
    (await runCmd(cliBin, ['client', JSON.stringify({ ...actor, entry: 'workflow' }), '--output', clientFile], { cwd: work, env })).code,
    0,
  )
  const client = JSON.parse(readFileSync(clientFile, 'utf8'))
  const storeRes = await (
    await fetch(client.url + '/rpc', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + client.token },
      body: JSON.stringify({
        ns: 'storage.resources',
        method: 'storeText',
        params: { key: 'split-note', title: 'split', body: 'headless dual engine', expectedRevision: '' },
        auth: { token: client.token },
        idempotencyKey: 'split-1',
      }),
    })
  ).json()
  assert.equal(storeRes.ok, true)

  // 3. Extract optional unigateway-ui separately and install/remove without disrupting engines or RPC
  const uiArchive = extractAndVerifySplitArchive(join(releaseDir, 'unigateway-ui.tar.gz'), uiRoot, {
    keys: { union: signingKey.publicKey },
  })
  assert.equal(uiArchive.verified, true)

  const uiInstall = await runCmd(cliBin, ['ui', 'install', join(uiRoot, 'payload'), '--yes'], { cwd: work, env })
  assert.equal(uiInstall.code, 0, uiInstall.stderr)
  assert.equal(uiInstall.json.installed, true)
  assert.equal(uiInstall.json.uiAttached, true)
  assert.equal(uiInstall.json.mode, 'with-ui')

  const linkRes = await runCmd(cliBin, ['link'], { cwd: work, env })
  assert.equal(linkRes.code, 0, linkRes.stderr)
  const launchUrl = new URL(linkRes.json.url)
  const htmlRes = await fetch(launchUrl.origin + '/')
  assert.equal(htmlRes.status, 200)
  assert.match(await htmlRes.text(), /UniGateway/)

  const uiRemove = await runCmd(cliBin, ['ui', 'remove', '--yes'], { cwd: work, env })
  assert.equal(uiRemove.code, 0, uiRemove.stderr)
  assert.equal(uiRemove.json.installed, false)
  assert.equal(uiRemove.json.uiAttached, false)
  assert.equal(uiRemove.json.mode, 'headless')
  assert.equal((await fetch(launchUrl.origin + '/')).status, 404)

  // Dual engines and business RPC survive UI attach/remove intact
  const searchAfter = await (
    await fetch(client.url + '/rpc', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + client.token },
      body: JSON.stringify({
        ns: 'storage.resources',
        method: 'search',
        params: { query: 'headless dual engine' },
        auth: { token: client.token },
      }),
    })
  ).json()
  assert.equal(searchAfter.ok, true)
  assert.equal(searchAfter.result.length, 1)
  assert.equal(packed.releaseIndex.artifacts['unigateway-cli'].id, 'unigateway.cli')
})

test('union-workbench extracts independently, serves offline assets with OneLook notices, and isolates privileges', async t => {
  const work = mkdtempSync(join(tmpdir(), 'union-split-wb-'))
  t.after(() => rmSync(work, { recursive: true, force: true }))

  const signingKey = generateKeyPairSync('ed25519')
  const releaseDir = join(work, 'release')
  const wbRoot = join(work, 'isolated-workbench')

  await packSplitRelease({ outDir: releaseDir, signingKey })
  const wbVerified = extractAndVerifySplitArchive(join(releaseDir, 'union-workbench.tar.gz'), wbRoot, {
    keys: { union: signingKey.publicKey },
  })
  assert.equal(wbVerified.verified, true)
  assert.equal(wbVerified.manifest.id, 'union.workbench')
  assert.equal(wbVerified.manifest.ownership.forbidsManagementPrivileges, true)

  const payloadDir = join(wbRoot, 'payload')
  const wbManifest = JSON.parse(readFileSync(join(payloadDir, 'workbench-manifest.json'), 'utf8'))
  assert.deepEqual(wbManifest.permissions, ['read', 'write'])
  assert.match(readFileSync(join(payloadDir, 'THIRD_PARTY_NOTICES.md'), 'utf8'), /OneLook/)
  assert.match(readFileSync(join(payloadDir, 'LICENSE'), 'utf8'), /QingJ/)

  // Channel isolation boundary: business-session cannot call management actions, and business-rpc cannot route management actions
  assert.throws(() => validateChannelIsolation('management-api', 'ui.install', 'business-session'), {
    code: 'FORBIDDEN',
  })
  assert.throws(() => validateChannelIsolation('business-rpc', 'ui.install', 'business-session'), {
    code: 'BUSINESS_RPC_FORBIDDEN',
  })

  // Serve extracted workbench payload over static HTTP without Vite or UniGateway UI
  const server = createServer((req, res) => {
    const rel = (req.url === '/' ? '/index.html' : req.url).replace(/^\/+/, '')
    const abs = resolve(payloadDir, rel)
    if (!abs.startsWith(payloadDir) || !existsSync(abs)) {
      res.writeHead(404)
      return res.end()
    }
    const ext = rel.split('.').pop()
    const ct = ext === 'html' ? 'text/html' : ext === 'js' ? 'application/javascript' : ext === 'css' ? 'text/css' : 'application/octet-stream'
    res.writeHead(200, { 'content-type': ct })
    res.end(readFileSync(abs))
  })
  await new Promise(resolveListen => server.listen(0, '127.0.0.1', resolveListen))
  t.after(() => new Promise(resolveClose => server.close(resolveClose)))

  const origin = `http://127.0.0.1:${server.address().port}`
  const indexRes = await fetch(origin + '/index.html')
  assert.equal(indexRes.status, 200)
  const html = await indexRes.text()
  assert.match(html, /Union Workbench/)
  assert.doesNotMatch(html, /https?:\/\//i)
})

test('negative verification rejects tampered payloads, forged signatures, incompatible API ranges, missing notices, and UI leaks in CLI', async t => {
  const work = mkdtempSync(join(tmpdir(), 'union-split-neg-'))
  t.after(() => rmSync(work, { recursive: true, force: true }))

  const trustedKey = generateKeyPairSync('ed25519')
  const attackerKey = generateKeyPairSync('ed25519')
  const releaseDir = join(work, 'release')
  await packSplitRelease({ outDir: releaseDir, signingKey: trustedKey })

  const keys = { union: trustedKey.publicKey }

  // 1. Tampered payload SHA-256 (all 3 artifacts + archive SHA-256)
  for (const [name, relTarget] of [
    ['unigateway-cli', 'payload/bin/console.mjs'],
    ['unigateway-ui', 'payload/app.js'],
    ['union-workbench', 'payload/index.html'],
  ]) {
    const dir = join(work, `tamper-${name}`)
    extractTarGz(join(releaseDir, `${name}.tar.gz`), dir)
    writeFileSync(join(dir, ...relTarget.split('/')), readFileSync(join(dir, ...relTarget.split('/')), 'utf8') + '\n// tampered\n')
    assert.throws(() => verifySplitDirectory(dir, { keys }), { code: 'DIGEST_MISMATCH' })
  }

  assert.throws(
    () =>
      extractAndVerifySplitArchive(join(releaseDir, 'unigateway-ui.tar.gz'), join(work, 'bad-arch-sha'), {
        keys,
        expectedArchiveSha256: '0'.repeat(64),
      }),
    { code: 'DIGEST_MISMATCH' },
  )

  // 2. Forged Ed25519 signature & unknown publisher & unsigned manifest edit
  const forgedSigDir = join(work, 'forged-sig')
  extractTarGz(join(releaseDir, 'unigateway-ui.tar.gz'), forgedSigDir)
  const uiMan = JSON.parse(readFileSync(join(forgedSigDir, 'split-manifest.json'), 'utf8'))
  resignArtifactDir(forgedSigDir, uiMan, 'union', attackerKey.privateKey, attackerKey.publicKey)
  assert.throws(() => verifySplitDirectory(forgedSigDir, { keys }), { code: 'BAD_SIGNATURE' })

  assert.throws(
    () => verifySplitDirectory(join(releaseDir, 'unigateway-ui'), { keys: { other: trustedKey.publicKey } }),
    { code: 'UNKNOWN_PUBLISHER' },
  )

  const editedManifestDir = join(work, 'edited-manifest')
  extractTarGz(join(releaseDir, 'unigateway-cli.tar.gz'), editedManifestDir)
  const editedMan = JSON.parse(readFileSync(join(editedManifestDir, 'split-manifest.json'), 'utf8'))
  editedMan.version = '9.9.9'
  writeFileSync(join(editedManifestDir, 'split-manifest.json'), JSON.stringify(editedMan, null, 2) + '\n')
  assert.throws(() => verifySplitDirectory(editedManifestDir, { keys }), { code: 'DIGEST_MISMATCH' })

  // 3. Incompatible host API version ranges & platforms
  assert.throws(
    () =>
      verifySplitDirectory(join(releaseDir, 'unigateway-ui'), {
        keys,
        hostCompat: { supportedManagementApiVersions: [2] },
      }),
    { code: 'UNSUPPORTED_API_VERSION' },
  )
  assert.throws(
    () =>
      verifySplitDirectory(join(releaseDir, 'union-workbench'), {
        keys,
        hostCompat: { supportedBusinessRpcVersions: [2] },
      }),
    { code: 'UNSUPPORTED_API_VERSION' },
  )
  assert.throws(
    () =>
      verifySplitDirectory(join(releaseDir, 'unigateway-ui'), {
        keys,
        hostCompat: { hostVersion: '2.0.0' },
      }),
    { code: 'INCOMPATIBLE_HOST_VERSION' },
  )
  assert.throws(
    () =>
      verifySplitDirectory(join(releaseDir, 'unigateway-cli'), {
        keys,
        hostCompat: { platform: 'windows-x64' },
      }),
    { code: 'INCOMPATIBLE_PLATFORM' },
  )

  // 4. Missing or stripped notices (even when re-signed by trusted key!)
  const missingNoticeDir = join(work, 'missing-notice')
  extractTarGz(join(releaseDir, 'union-workbench.tar.gz'), missingNoticeDir)
  unlinkSync(join(missingNoticeDir, 'payload/THIRD_PARTY_NOTICES.md'))
  const wbMan1 = JSON.parse(readFileSync(join(missingNoticeDir, 'split-manifest.json'), 'utf8'))
  resignArtifactDir(missingNoticeDir, wbMan1, 'union', trustedKey.privateKey, trustedKey.publicKey)
  assert.throws(() => verifySplitDirectory(missingNoticeDir, { keys }), { code: 'MISSING_NOTICES' })

  const strippedOneLookDir = join(work, 'stripped-onelook')
  extractTarGz(join(releaseDir, 'union-workbench.tar.gz'), strippedOneLookDir)
  writeFileSync(join(strippedOneLookDir, 'payload/THIRD_PARTY_NOTICES.md'), '# Empty notices\n')
  const wbMan2 = JSON.parse(readFileSync(join(strippedOneLookDir, 'split-manifest.json'), 'utf8'))
  resignArtifactDir(strippedOneLookDir, wbMan2, 'union', trustedKey.privateKey, trustedKey.publicKey)
  assert.throws(() => verifySplitDirectory(strippedOneLookDir, { keys }), { code: 'MISSING_NOTICES' })

  // 5. Leaked UI / Workbench files inside unigateway-cli (even when properly signed by trusted key!)
  const leakHtmlDir = join(work, 'cli-leak-html')
  extractTarGz(join(releaseDir, 'unigateway-cli.tar.gz'), leakHtmlDir)
  mkdirSync(join(leakHtmlDir, 'payload/public'), { recursive: true })
  writeFileSync(join(leakHtmlDir, 'payload/public/index.html'), '<html><body>Leaked UI</body></html>')
  const cliMan1 = JSON.parse(readFileSync(join(leakHtmlDir, 'split-manifest.json'), 'utf8'))
  resignArtifactDir(leakHtmlDir, cliMan1, 'union', trustedKey.privateKey, trustedKey.publicKey)
  assert.throws(() => verifySplitDirectory(leakHtmlDir, { keys }), { code: 'UI_ASSET_LEAK_IN_CLI' })

  // Re-signing Management UI as a launcher must not bypass the headless CLI boundary.
  const leakLauncherDir = join(work, 'cli-leak-launcher')
  extractTarGz(join(releaseDir, 'unigateway-cli.tar.gz'), leakLauncherDir)
  writeFileSync(join(leakLauncherDir, 'payload/dist-onboarding/app.js'), readFileSync(join(DEFAULT_DIST_UI_DIR, 'app.js')))
  const launcherMan = JSON.parse(readFileSync(join(leakLauncherDir, 'split-manifest.json'), 'utf8'))
  resignArtifactDir(leakLauncherDir, launcherMan, 'union', trustedKey.privateKey, trustedKey.publicKey)
  assert.throws(() => verifySplitDirectory(leakLauncherDir, { keys }), { code: 'UI_ASSET_LEAK_IN_CLI' })

  // 5b. Leaked real dist-ui/app.js bytes disguised under an innocent filename inside CLI
  const leakDigestDir = join(work, 'cli-leak-digest')
  extractTarGz(join(releaseDir, 'unigateway-cli.tar.gz'), leakDigestDir)
  writeFileSync(join(leakDigestDir, 'payload/bin/console.mjs'), readFileSync(join(DEFAULT_DIST_UI_DIR, 'app.js')))
  const cliMan2 = JSON.parse(readFileSync(join(leakDigestDir, 'split-manifest.json'), 'utf8'))
  resignArtifactDir(leakDigestDir, cliMan2, 'union', trustedKey.privateKey, trustedKey.publicKey)
  assert.throws(() => verifySplitDirectory(leakDigestDir, { keys }), { code: 'UI_ASSET_LEAK_IN_CLI' })

  // 5c. Leaked Workbench marker inside CLI console.mjs
  const leakWbMarkerDir = join(work, 'cli-leak-wb')
  extractTarGz(join(releaseDir, 'unigateway-cli.tar.gz'), leakWbMarkerDir)
  writeFileSync(
    join(leakWbMarkerDir, 'payload/bin/console.mjs'),
    readFileSync(join(leakWbMarkerDir, 'payload/bin/console.mjs'), 'utf8') + '\n// OneLookDB leaked\n',
  )
  const cliMan3 = JSON.parse(readFileSync(join(leakWbMarkerDir, 'split-manifest.json'), 'utf8'))
  resignArtifactDir(leakWbMarkerDir, cliMan3, 'union', trustedKey.privateKey, trustedKey.publicKey)
  assert.throws(() => verifySplitDirectory(leakWbMarkerDir, { keys }), { code: 'UI_ASSET_LEAK_IN_CLI' })

  // 5d. Reserved UniDataEngine command claimed in CLI manifest
  const reservedCmdDir = join(work, 'cli-reserved-cmd')
  extractTarGz(join(releaseDir, 'unigateway-cli.tar.gz'), reservedCmdDir)
  const cliMan4 = JSON.parse(readFileSync(join(reservedCmdDir, 'split-manifest.json'), 'utf8'))
  cliMan4.commands = ['unigateway', 'uni']
  resignArtifactDir(reservedCmdDir, cliMan4, 'union', trustedKey.privateKey, trustedKey.publicKey)
  assert.throws(() => verifySplitDirectory(reservedCmdDir, { keys }), { code: 'CONFLICT' })

  // 5e. Frontend/UI package injected into CLI offline.json (re-signed offline.json + manifest)
  const offlineUiDir = join(work, 'cli-offline-ui')
  extractTarGz(join(releaseDir, 'unigateway-cli.tar.gz'), offlineUiDir)
  const offlineJson = JSON.parse(readFileSync(join(offlineUiDir, 'payload/offline.json'), 'utf8'))
  const offlineCat = JSON.parse(offlineJson.catalog.payload)
  offlineCat.packages.push({
    manifest: {
      schemaVersion: 1,
      id: 'unimap.node-editor',
      host: 'unidataengine',
      kind: 'frontend',
      version: '2.1.0',
      platforms: ['*'],
      operations: [],
      dependencies: {},
      conflicts: [],
    },
    files: [],
  })
  const nextOfflinePayload = JSON.stringify(offlineCat)
  offlineJson.catalog.payload = nextOfflinePayload
  offlineJson.catalog.signature = sign(null, Buffer.from(nextOfflinePayload, 'utf8'), trustedKey.privateKey).toString('base64')
  writeFileSync(join(offlineUiDir, 'payload/offline.json'), JSON.stringify(offlineJson))
  const cliMan5 = JSON.parse(readFileSync(join(offlineUiDir, 'split-manifest.json'), 'utf8'))
  resignArtifactDir(offlineUiDir, cliMan5, 'union', trustedKey.privateKey, trustedKey.publicKey)
  assert.throws(() => verifySplitDirectory(offlineUiDir, { keys }), { code: 'UI_ASSET_LEAK_IN_CLI' })

  // 6. Workbench management privilege escalation rejected
  const wbPrivDir = join(work, 'wb-priv-leak')
  extractTarGz(join(releaseDir, 'union-workbench.tar.gz'), wbPrivDir)
  const wbMan3 = JSON.parse(readFileSync(join(wbPrivDir, 'split-manifest.json'), 'utf8'))
  wbMan3.ownership.forbidsManagementPrivileges = false
  resignArtifactDir(wbPrivDir, wbMan3, 'union', trustedKey.privateKey, trustedKey.publicKey)
  assert.throws(() => verifySplitDirectory(wbPrivDir, { keys }), { code: 'OWNERSHIP_VIOLATION' })

  // 7. Tar archive traversal & symlink injection rejected
  const travTar = join(work, 'traversal.tar.gz')
  writeFileSync(travTar, buildMaliciousTarGz('../escape.txt', '0'))
  assert.throws(() => extractTarGz(travTar, join(work, 'out-trav')), { code: 'UNSAFE_PATH' })

  const symTar = join(work, 'symlink.tar.gz')
  writeFileSync(symTar, buildMaliciousTarGz('payload/link', '2'))
  assert.throws(() => extractTarGz(symTar, join(work, 'out-sym')), { code: 'UNSAFE_PATH' })

  // Sanity check exported helper directly
  assert.doesNotThrow(() =>
    assertCliHasZeroUiAssets(
      join(releaseDir, 'unigateway-cli'),
      JSON.parse(readFileSync(join(releaseDir, 'unigateway-cli/split-manifest.json'), 'utf8')),
    ),
  )
})

test('downloaded quickstart uses the real signed engine bundles and independent optional payloads', { timeout: 120_000 }, async t => {
  const work = mkdtempSync(join(tmpdir(), 'union-first-launch-'))
  t.after(() => rmSync(work, { recursive: true, force: true }))
  const signingKey = generateKeyPairSync('ed25519')
  const outDir = join(work, 'release')
  await packSplitRelease({ outDir, signingKey })
  const extracted = join(work, 'download')
  const release = verifySplitRelease(outDir, { keys: { union: signingKey.publicKey }, extractBaseDir: extracted })
  const artifact = name => release.results[name].archiveResult
  const cli = artifact('unigateway-cli')
  const bin = join(cli.dir, 'payload/unigateway')
  const ui = join(artifact('unigateway-ui').dir, 'payload')
  const wb = join(artifact('union-workbench').dir, 'payload')

  const check = (name, body) => t.test(name, async () => {
    const home = mkdtempSync(join(work, 'home-'))
    const state = join(home, 'console')
    const env = { HOME: home, TMPDIR: home, PATH: join(home, 'empty'), UNI_NODE_BIN: process.execPath, UNI_CONSOLE_STATE_DIR: state }
    const run = (...args) => runCmd(bin, [...args, '--json'], { cwd: home, env })
    const ok = async (...args) => {
      const response = await run(...args)
      assert.equal(response.code, 0, response.stderr)
      return response.json
    }
    try {
      await body({ run, ok, state, env })
    } finally {
      await run('stop')
    }
  })

  await check('release version', async ({ ok }) => {
    assert.equal((await ok('version')).version, cli.manifest.version)
  })
  await check('lightweight launcher assets, never Management UI', async () => {
    assert.ok(cli.manifest.onboarding.supportedSurfaces.includes('gui-first-launch'))
    assert.ok(existsSync(join(cli.dir, 'payload/dist-onboarding/manifest.json')))
    assert.equal(existsSync(join(cli.dir, 'payload/dist-ui')), false)
  })
  await check('implicit wizard respects --engines and rejects an unknown combination', async ({ ok, run, state }) => {
    const args = ['quickstart', '--engines', 'unidataengine', '--combination']
    assert.notEqual((await run(...args, 'unknown', '--yes')).code, 0)
    assert.equal(existsSync(state), false)
    await ok(...args, 'cli-only', '--yes')
    assert.deepEqual((await ok('status')).installed.map(p => p.id), ['unidataengine'])
  })
  await check('abbreviated plan shares exact server expiry and cannot be applied from another client', async ({ ok, run, state }) => {
    await ok('quickstart', '--profile', 'research', '--yes')
    const { plan } = await ok('remove', 'uniflowengine', '--dry-run', '--ttl-ms', '50')
    const { pendingPlan } = await ok('plan', 'pending')
    assert.equal(pendingPlan.id, plan.id)
    assert.equal(pendingPlan.createdAt, plan.createdAt)
    assert.equal(pendingPlan.expiresAt, plan.expiresAt)
    assert.equal(plan.expiresAt - plan.createdAt, 50)
    await new Promise(resolve => setTimeout(resolve, 60))
    assert.equal((await run('apply', plan.id)).errorJson.error, 'PLAN_EXPIRED')
    const { requestConsole } = await import('../../../packages/gateway-console/src/server.mjs')
    await assert.rejects(requestConsole(state, 'apply', [plan.id]), { code: 'PLAN_EXPIRED' })
    assert.equal((await ok('status')).installed.length, 2)
  })
  await check('UI installation and removal also respect CLI deadlines on a live daemon', async ({ run, ok }) => {
    await ok('start')
    const expired = ['--ttl-ms', '0', '--yes']
    assert.equal((await run('ui', 'install', ui, ...expired)).errorJson?.error, 'PLAN_EXPIRED')
    assert.equal((await ok('ui', 'status')).installed, false)
    await ok('ui', 'install', ui, '--yes')
    assert.equal((await run('ui', 'remove', ...expired)).errorJson?.error, 'PLAN_EXPIRED')
    assert.equal((await ok('ui', 'status')).installed, true)
  })
  await check('preview digest binds the original selection across processes', async ({ run, ok, state }) => {
    const args = ['quickstart', '--wizard', '--profile', 'research']
    const { plan } = await ok(...args, '--dry-run')
    const confirm = ['--yes', '--plan-digest', plan.planDigest]
    assert.equal((await run(...args, '--engines', 'unidataengine', ...confirm)).errorJson.error, 'PLAN_DIGEST_MISMATCH')
    assert.equal(existsSync(state), false)
    const installed = await ok(...args, ...confirm)
    for (const key of ['planId', 'instanceId', 'planDigest', 'createdAt', 'expiresAt']) {
      assert.equal(installed.plan[key], plan[key])
    }
    assert.notEqual((await run(...args, ...confirm)).code, 0)
  })
  await check('absent workbench fails before writes, including when skipping the sample', async ({ run, state }) => {
    const result = await run('quickstart', '--cli', '--combination', 'cli-plus-workbench', '--yes', '--skip-sample')
    assert.equal(result.errorJson?.error, 'UNVERIFIED_ARTIFACT')
    assert.equal(existsSync(state), false)
  })
  for (const engine of ['unidataengine', 'uniflowengine']) {
    await check('single-engine sample: ' + engine, async ({ ok }) => {
      const result = await ok('quickstart', '--cli', '--engines', engine, '--yes')
      assert.equal(result.enginesReady, true)
      assert.equal(result.sampleOperation.executed, true)
      assert.equal(result.sampleOperation.cleanedUp, true)
      assert.deepEqual((await ok('status')).installed.map(p => p.id), [engine])
      assert.deepEqual(await ok('grants'), [])
    })
  }
  for (const combination of ['cli-only', 'cli-plus-ui', 'cli-plus-workbench', 'cli-plus-ui-workbench']) {
    await check('real onboarding: ' + combination, async ({ ok, state }) => {
      const withUi = combination.includes('-ui')
      const withWb = combination.includes('-workbench')
      const result = await ok('quickstart', '--cli', '--combination', combination, '--yes',
        ...(withUi ? ['--ui-dir', ui] : []), ...(withWb ? ['--workbench-dir', wb] : []))
      assert.equal(result.sampleOperation.executed, true)
      assert.equal(result.sampleOperation.cleanedUp, true)
      assert.equal(result.enginesReady, true)
      assert.equal(result.health.uiAttached, withUi)
      assert.deepEqual(await ok('grants'), [])
      const wbState = join(state, 'workbench/state.json')
      assert.equal(existsSync(wbState), withWb)
      if (withWb) {
        const installed = JSON.parse(readFileSync(wbState))
        assert.equal(installed.installed, true)
        assert.equal(installed.workbenchBundleDigest, artifact('union-workbench').manifest.workbenchBundleDigest)
        assert.deepEqual(readFileSync(join(state, 'workbench/slots', installed.slot, 'index.html')), readFileSync(join(wb, 'index.html')))
      }
    })
  }
  await check('tampered workbench fails before writes', async ({ run, state }) => {
    writeFileSync(join(wb, 'index.html'), 'changed after verification')
    const result = await run('quickstart', '--cli', '--with-workbench', '--workbench-dir', wb, '--yes', '--skip-sample')
    assert.equal(result.errorJson?.error, 'UNVERIFIED_ARTIFACT')
    assert.equal(existsSync(state), false)
  })
})
