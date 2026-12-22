// Only the locally invoked, trusted CLI can create this user-level binding.
// No path from a workbench, extension command, or package is accepted.
import { randomUUID } from 'node:crypto'
import { lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { check, verifyArtifactFiles } from './verifyArtifact.mjs'

export function configureDynamicLink(cliUrl, unlink, preview) {
  const dir = join(homedir(), '.union-vscode-gateway')
  const file = join(dir, 'link.json')
  const current = lstatSync(dir, {throwIfNoEntry:false})
  const owned = stat => process.platform === 'win32' || (stat.uid === process.getuid() && !(stat.mode & 0o077))
  if (current) check(current.isDirectory() && owned(current), 'UNSAFE_STATE', 'Unsafe link directory')
  const previous = lstatSync(file, {throwIfNoEntry:false})
  if (previous) check(previous.isFile() && previous.nlink === 1 && owned(previous), 'UNSAFE_STATE', 'Unsafe link')
  if (unlink) {
    if (previous && !preview) unlinkSync(file)
    return {linked:false, preview}
  }

  const payload = dirname(dirname(realpathSync(fileURLToPath(cliUrl))))
  check(realpathSync(process.execPath) === join(payload,'runtime','node'),
    'INVALID_RUNTIME', 'Link from a trusted UniGateway CLI distribution with bundled Node')
  // The administrator chose this distribution. Verify its signed inventory before pinning it.
  const {keys} = JSON.parse(readFileSync(join(payload,'config.json'), 'utf8'))
  const {manifest} = verifyArtifactFiles(dirname(payload), {keys,hostCompat:{platform:process.platform + '-' + process.arch}})
  const sha = path => manifest.files.find(f => f.path === 'payload/' + path)?.sha256
  const pin = {protocol:1, payload, runtime:sha('runtime/node'), worker:sha('bin/unigateway-dynamic.mjs')}
  check(manifest.id === 'unigateway.cli' && manifest.runtimeBundled && pin.runtime && pin.worker,
    'INVALID_RUNTIME', 'Missing UniGateway dynamic package worker')
  if (!preview) {
    if (!current) mkdirSync(dir,{mode:0o700})
    const tmp = join(dir, randomUUID() + '.tmp')
    writeFileSync(tmp, JSON.stringify(pin) + '\n', {flag:'wx',mode:0o600,flush:true})
    try { renameSync(tmp, file) } catch (error) { unlinkSync(tmp); throw error }
  }
  return {linked:true, preview, version:manifest.version, candidateSha:manifest.candidateSha}
}
