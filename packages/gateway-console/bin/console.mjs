#!/usr/bin/env node
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  unwatchFile,
  watchFile,
  writeFileSync,
} from 'node:fs'
import { configureDynamicLink } from '../src/dynamicLink.mjs'
import { readPrivateJson, statePaths } from '../src/daemon.mjs'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { createInterface } from 'node:readline/promises'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import {
  MANAGEMENT_API_VERSION,
  RESERVED_DATA_ENGINE_COMMANDS,
  SUPPORTED_MANAGEMENT_API_VERSIONS,
  assertNoCliNameConflict,
} from '@uni/platform-contracts'
import {
  inspectUiInstallation,
  installUi,
  planUiInstall,
  planUiRemove,
  removeUi,
  rollbackUi,
  setUiEnabled,
} from '@uni/gateway-packages/ui'
import {
  DEFAULT_DIST_ONBOARDING_DIR,
  DEFAULT_DIST_UI_DIR,
  ONBOARDING_ERROR_CATALOG,
  checkHealth,
  cleanupStaleState,
  getDaemonStatus,
  launchGuiOnboarding,
  launchUi,
  requestConsole,
  restartDaemon,
  runOnboardingWizard,
  startConsole,
  startDaemon,
  stopDaemon,
} from '../src/index.mjs'

const DEFAULT_CLI_VERSION = import.meta.unionReleaseVersion ?? '0.1.0'
const DEFAULT_PLAN_TTL_MS = 15 * 60 * 1000
const MAX_STORED_PLANS = 32
const DEFAULT_PROFILES = Object.freeze({
  knowledge: ['unidataengine'],
  research: ['unidataengine', 'uniflowengine'],
  automation: ['uniflowengine'],
})

export const EXIT_CODES = Object.freeze({
  OK: 0,
  INTERNAL: 1,
  USAGE: 2,
  NOT_RUNNING: 3,
  CONFLICT: 4,
  UNAUTHORIZED: 5,
  CANCELLED: 6,
  PLAN_ERROR: 7,
  UI_MISSING: 8,
  NOT_FOUND: 9,
  SECURITY: 10,
  FILE_EXISTS: 11,
  DEGRADED: 12,
})

const CODE_TO_EXIT = Object.freeze({
  INVALID_REQUEST: EXIT_CODES.USAGE,
  UNKNOWN_COMMAND: EXIT_CODES.USAGE,
  INVALID_PARAMS: EXIT_CODES.USAGE,
  INVALID_SOURCE: EXIT_CODES.USAGE,
  NOT_RUNNING: EXIT_CODES.NOT_RUNNING,
  UNREACHABLE: EXIT_CODES.NOT_RUNNING,
  ALREADY_RUNNING: EXIT_CODES.CONFLICT,
  CONFLICT: EXIT_CODES.CONFLICT,
  BUSY: EXIT_CODES.CONFLICT,
  INSTANCE_MISMATCH: EXIT_CODES.CONFLICT,
  UNAUTHORIZED: EXIT_CODES.UNAUTHORIZED,
  FORBIDDEN: EXIT_CODES.UNAUTHORIZED,
  LOCAL_CLI_ONLY: EXIT_CODES.UNAUTHORIZED,
  BUSINESS_RPC_FORBIDDEN: EXIT_CODES.UNAUTHORIZED,
  SCOPE_VIOLATION: EXIT_CODES.UNAUTHORIZED,
  CANCELLED: EXIT_CODES.CANCELLED,
  CONFIRMATION_REQUIRED: EXIT_CODES.CANCELLED,
  NON_INTERACTIVE_ABORT: EXIT_CODES.CANCELLED,
  PLAN_EXPIRED: EXIT_CODES.PLAN_ERROR,
  STALE_PLAN: EXIT_CODES.PLAN_ERROR,
  PLAN_INVALID: EXIT_CODES.PLAN_ERROR,
  PLAN_CONFLICT: EXIT_CODES.PLAN_ERROR,
  NO_CHANGES: EXIT_CODES.PLAN_ERROR,
  UI_NOT_ATTACHED: EXIT_CODES.UI_MISSING,
  UI_ASSETS_MISSING: EXIT_CODES.UI_MISSING,
  UI_DISABLED: EXIT_CODES.UI_MISSING,
  UI_NOT_INSTALLED: EXIT_CODES.UI_MISSING,
  DAEMON_NOT_RUNNING: EXIT_CODES.NOT_RUNNING,
  UNTRUSTED_UI_PACKAGE: EXIT_CODES.SECURITY,
  INVALID_UI_MANIFEST: EXIT_CODES.SECURITY,
  NOT_FOUND: EXIT_CODES.NOT_FOUND,
  NOT_INSTALLED: EXIT_CODES.NOT_FOUND,
  NO_PREVIOUS: EXIT_CODES.NOT_FOUND,
  PINNED: EXIT_CODES.CONFLICT,
  DIGEST_MISMATCH: EXIT_CODES.SECURITY,
  BAD_SIGNATURE: EXIT_CODES.SECURITY,
  UNKNOWN_PUBLISHER: EXIT_CODES.SECURITY,
  INVALID_RELEASE: EXIT_CODES.SECURITY,
  UNSAFE_STATE: EXIT_CODES.SECURITY,
  UNSAFE_PATH: EXIT_CODES.SECURITY,
  UNEXPECTED_CONTENT: EXIT_CODES.SECURITY,
  VERSION_REUSED: EXIT_CODES.SECURITY,
  INVALID_STATE: EXIT_CODES.SECURITY,
  INVALID_RUNTIME: EXIT_CODES.SECURITY,
  FILE_EXISTS: EXIT_CODES.FILE_EXISTS,
  EEXIST: EXIT_CODES.FILE_EXISTS,
  DEGRADED: EXIT_CODES.DEGRADED,
  CAPABILITY_FAILED: EXIT_CODES.DEGRADED,
  TIMEOUT: EXIT_CODES.DEGRADED,
  READY_TIMEOUT: EXIT_CODES.DEGRADED,
  START_FAILED: EXIT_CODES.DEGRADED,
  EARLY_EXIT: EXIT_CODES.DEGRADED,
  PROBE_FAILED: EXIT_CODES.DEGRADED,
  TRACE_UNAVAILABLE: EXIT_CODES.DEGRADED,
  SOURCE_FAILED: EXIT_CODES.DEGRADED,
  ENOSPC: EXIT_CODES.DEGRADED,
  EADDRINUSE: EXIT_CODES.DEGRADED,
  INVALID_ONBOARDING_INPUT: EXIT_CODES.USAGE,
  INVALID_TRANSITION: EXIT_CODES.USAGE,
  MISSING_CONFIRMATION: EXIT_CODES.CANCELLED,
  PLAN_DIGEST_MISMATCH: EXIT_CODES.PLAN_ERROR,
  VERSION_INCOMPATIBLE: EXIT_CODES.PLAN_ERROR,
  RESUME_CONFLICT: EXIT_CODES.CONFLICT,
  EXISTING_STATE_CONFLICT: EXIT_CODES.CONFLICT,
  INSTALL_INTERRUPTED: EXIT_CODES.CONFLICT,
  UNVERIFIED_ARTIFACT: EXIT_CODES.SECURITY,
  UNSAFE_INSTALL_PATH: EXIT_CODES.SECURITY,
  PERMISSION_DENIED: EXIT_CODES.UNAUTHORIZED,
  INSTANCE_NOT_FOUND: EXIT_CODES.NOT_RUNNING,
  ONBOARDING_ASSETS_MISSING: EXIT_CODES.UI_MISSING,
  INVALID_ONBOARDING_MANIFEST: EXIT_CODES.SECURITY,
  MISSING_TOOLCHAIN: EXIT_CODES.DEGRADED,
  NETWORK_UNAVAILABLE: EXIT_CODES.DEGRADED,
  PROXY_ERROR: EXIT_CODES.DEGRADED,
  DISK_SPACE_INSUFFICIENT: EXIT_CODES.DEGRADED,
  REMOTE_UNREACHABLE: EXIT_CODES.DEGRADED,
  GUI_DISPLAY_UNAVAILABLE: EXIT_CODES.DEGRADED,
})

const KNOWN_COMMANDS = Object.freeze([
  'help',
  'version',
  'quickstart',
  'link-vscode',
  'unlink-vscode',
  'serve',
  'start',
  'stop',
  'restart',
  'status',
  'health',
  'capabilities',
  'engines',
  'packages',
  'routes',
  'grants',
  'probe',
  'import',
  'refresh',
  'plan',
  'apply',
  'repair',
  'upgrade',
  'update',
  'rollback',
  'remove',
  'connect',
  'disconnect',
  'grant',
  'revoke',
  'client',
  'logs',
  'trace',
  'link',
  'ui',
])

const COMMAND_HELP = Object.freeze({
  help: 'help [COMMAND] [--json] — Show CLI usage, commands, exit codes, and reserved names',
  version: 'version [--json] — Show UniGateway CLI version, Management API version, and runtime info',
  'link-vscode': 'link-vscode [--yes|--dry-run] — Bind this verified CLI and its private package worker to VS Code',
  'unlink-vscode': 'unlink-vscode [--yes|--dry-run] — Remove the VS Code binding without deleting package data',
  quickstart:
    'quickstart [--wizard|--cli|--gui] [--config FILE] [--bundle FILE] [--profile NAME] [--combination NAME] [--engines LIST] [--with-ui] [--ui-dir DIR] [--with-workbench] [--workbench-dir DIR] [--resume] [--plan-digest SHA256] [--ttl S|--ttl-ms MS] [--attach-existing] [--no-browser] [--auto-fallback-cli] [--yes|--no|--dry-run] [--json] — Non-interactive, terminal wizard, or GUI first-run setup',
  serve:
    'serve [--daemon|-d] [--with-ui [--open]] [--ui-dir DIR] [--config FILE] [--port N] [--rpc-port N] [--json] — Run management server in foreground or detached daemon',
  start:
    'start [ENGINE_ID] [--foreground] [--with-ui] [--config FILE] [--port N] [--rpc-port N] — Start detached daemon (0 args) or managed engine (1 arg)',
  stop: 'stop [ENGINE_ID] — Stop detached daemon (0 args) or managed engine (1 arg)',
  restart: 'restart [ENGINE_ID] [--with-ui] [--config FILE] [--port N] [--rpc-port N] — Restart daemon or managed engine',
  status: 'status — Show daemon state, installed packages, engines, routes, grants, and optional UI status',
  health: 'health — Probe local management daemon /health endpoint',
  capabilities: 'capabilities — Show Management API compatibility and service capabilities',
  engines: 'engines — List managed engines and readiness states',
  packages: 'packages — List installed packages and available catalog entries',
  routes: 'routes — List active business RPC routes registered on UniGateway',
  grants: 'grants — List active business operation grants (redacted)',
  probe: 'probe [TARGET_ID] [--strict] — Probe all engines/remotes (0 args) or a specific target (1 arg)',
  import: 'import FILE — Import and verify a signed offline release bundle',
  refresh: 'refresh — Refresh package catalog from trusted configured HTTPS/loopback source',
  plan: 'plan <install|update|upgrade|repair|rollback|remove> ID[@VERSION]... [--ttl S|--ttl-ms MS] | plan pending | plan cancel [PLAN_ID] — Preview, inspect, or cancel signed change plan',
  apply: 'apply PLAN_ID [--plan-digest SHA256] [--cancel|--no] — Confirm and apply a pending plan',
  repair: 'repair [ID...] [--yes|--no|--dry-run] — Plan and optionally apply verified package repair',
  upgrade: 'upgrade [ID[@VERSION]...] [--yes|--no|--dry-run] — Plan and optionally apply package upgrade',
  update: 'update [ID[@VERSION]...] [--yes|--no|--dry-run] — Alias for upgrade',
  rollback: 'rollback ID [--yes|--no|--dry-run] — Plan and optionally apply rollback to previous slot',
  remove: 'remove ID... [--yes|--no|--dry-run] — Plan and optionally remove managed packages (data preserved)',
  connect: 'connect REMOTE_ID — Attach preconfigured remote gateway target',
  disconnect: 'disconnect REMOTE_ID — Detach remote gateway target without stopping local engines',
  grant: 'grant JSON | --operation ID --permissions LIST --user ID --workspace ID [--task ID] [--id ID] — Issue business grant',
  revoke: 'revoke GRANT_ID | revoke --all --yes — Revoke business grant(s)',
  client: 'client JSON --output FILE [--force] — Issue 0600 business client credential file (never overwrites without --force)',
  logs: 'logs [--output FILE] [--force] — Read or export redacted audit/event logs',
  trace: 'trace [--scope JSON] < scope.json — Query protected caller/workspace/task correlation trace (local CLI only)',
  link: 'link — Issue a one-time management UI launch link (requires --with-ui)',
  ui: 'ui <status|install|enable|disable|remove|rollback|revoke|open> [DIR] [--source-dir DIR] [--expected-digest SHA256] [--plan-digest SHA256] [--ttl S|--ttl-ms MS] [--yes|--no|--dry-run|--cancel] [--start] [--no-browser] [--json] — Manage optional UniGateway UI lifecycle',
})

function fail(code, message, extra = {}) {
  throw Object.assign(new Error(message || code), { code, ...extra })
}

function normalizeCode(error) {
  if (error?.code === 'EEXIST') return 'FILE_EXISTS'
  if (typeof error?.code === 'string' && error.code.startsWith('ERR_PARSE_ARGS')) return 'INVALID_REQUEST'
  if (typeof error?.code === 'string' && /^[A-Z_]{2,40}$/.test(error.code)) return error.code
  return 'INVALID_REQUEST'
}

function exitCodeFor(code, explicitExit) {
  if (Number.isInteger(explicitExit) && explicitExit > 0 && explicitExit < 128) return explicitExit
  return CODE_TO_EXIT[code] ?? EXIT_CODES.INTERNAL
}

function sanitizeDiagnostic(text) {
  if (typeof text !== 'string') return ''
  return text
    .replace(/Bearer\s+[A-Za-z0-9._~+/-]+=*/gi, 'Bearer [REDACTED]')
    .replace(/(https?:\/\/)([^:@/\s]+):([^@/\s]+)@/gi, '$1[REDACTED]:[REDACTED]@')
    .replace(/(\/#)[A-Za-z0-9._~-]{12,}/g, '$1[REDACTED]')
    .replace(/(#[A-Za-z0-9_-]{20,})/g, '#[REDACTED]')
    .replace(/([?&](?:token|access_token|secret|password|auth|api_key|apiKey|key|nonce)=)[^&\s"'#]+/gi, '$1[REDACTED]')
    .replace(/("(?:secret|token|authorization|password|remoteToken|apiKey|accessToken)"\s*:\s*)"[^"]*"/gi, '$1"[REDACTED]"')
    .replace(/\b(token|secret|password|remoteToken|api_key|apiKey|access_token)=([^\s"',;}\]]+)/gi, '$1=[REDACTED]')
}

function recoveryHint(code) {
  switch (code) {
    case 'NOT_RUNNING':
      return "Start the local UniGateway daemon with 'start' or 'serve', or pass --state-dir for an active instance."
    case 'ALREADY_RUNNING':
      return "An instance is already active for this state directory. Run 'status' to inspect or 'stop' / 'restart'."
    case 'UI_ASSETS_MISSING':
      return 'Optional Management UI assets (dist-ui/ or public/) are not installed. Omit --with-ui for headless mode, or install the optional UI bundle and pass --ui-dir if needed.'
    case 'UI_NOT_ATTACHED':
      return 'Daemon is running in headless mode. Restart with --with-ui (requires optional UI assets) or run `ui install --yes` to attach optional UI.'
    case 'UI_NOT_INSTALLED':
      return 'Optional Management UI is not installed in this state directory. Run `ui install --yes` first.'
    case 'UI_DISABLED':
      return 'Optional Management UI is installed but disabled. Run `ui enable --yes` to re-enable it.'
    case 'DAEMON_NOT_RUNNING':
      return "Start the local UniGateway daemon with 'start' or pass --start to 'ui open'."
    case 'UNTRUSTED_UI_PACKAGE':
    case 'INVALID_UI_MANIFEST':
      return 'Management UI manifest or hygiene verification failed. Use a trusted unigateway.management-ui bundle.'
    case 'PLAN_EXPIRED':
    case 'STALE_PLAN':
    case 'PLAN_CONFLICT':
      return "Generate a fresh change plan with 'plan ...' before running 'apply'."
    case 'CONFIRMATION_REQUIRED':
    case 'CANCELLED':
      return 'No changes were applied. Re-run with --yes (or pass the active planId to apply) to proceed.'
    case 'FILE_EXISTS':
      return 'Target file already exists and was not overwritten. Choose a new path or pass --force explicitly.'
    case 'UNAUTHORIZED':
    case 'FORBIDDEN':
    case 'LOCAL_CLI_ONLY':
    case 'SCOPE_VIOLATION':
      return 'Verify local 0600 credentials and ensure you are not passing business or local-admin privileges.'
    case 'UNSAFE_STATE':
    case 'DIGEST_MISMATCH':
    case 'BAD_SIGNATURE':
    case 'UNKNOWN_PUBLISHER':
    case 'UNVERIFIED_ARTIFACT':
    case 'UNSAFE_INSTALL_PATH':
      return "Do not bypass verification. Inspect state directory permissions (0700/0600) or run 'repair' with a signed bundle."
    case 'ONBOARDING_ASSETS_MISSING':
      return "GUI onboarding assets (dist-onboarding/) are missing. Pass --onboarding-ui-dir DIR or run 'quickstart --wizard' / 'quickstart --cli'."
    case 'GUI_DISPLAY_UNAVAILABLE':
      return "Graphical display or browser is unavailable. Run './unigateway quickstart --cli' or './unigateway quickstart --wizard' for terminal onboarding."
    case 'MISSING_CONFIRMATION':
      return 'No changes were applied. Re-run with --yes (or --dry-run to preview) to proceed.'
    case 'DISK_SPACE_INSUFFICIENT':
    case 'ENOSPC':
      return 'Insufficient disk space or quota limit reached. Free space or select another --state-dir and retry.'
    case 'REMOTE_UNREACHABLE':
      return 'Remote UniGateway endpoint is unreachable or returned an error. Verify endpoint health/network and retry.'
    case 'NETWORK_UNAVAILABLE':
      return 'Network source is unavailable. Restore connectivity or provide a verified offline bundle via --bundle.'
    case 'INSTALL_INTERRUPTED':
      return 'Onboarding was interrupted; inspect checkpoint state and re-run with --resume --yes to continue.'
    case 'RESUME_CONFLICT':
      return 'Onboarding checkpoint is missing, tampered, or mismatched. Start fresh in a new --state-dir or inspect state.'
    default:
      return undefined
  }
}

function readPackageVersion() {
  try {
    const pkgPath = fileURLToPath(new URL('../package.json', import.meta.url))
    if (existsSync(pkgPath)) {
      const parsed = JSON.parse(readFileSync(pkgPath, 'utf8'))
      if (typeof parsed?.version === 'string' && parsed.version.trim()) return parsed.version.trim()
    }
  } catch {
    /* bundled CLI may omit package.json */
  }
  return DEFAULT_CLI_VERSION
}

function resolveUiCandidates(uiDir) {
  if (uiDir) return [resolve(uiDir)]
  return [
    fileURLToPath(new URL('../dist-ui', import.meta.url)),
    fileURLToPath(new URL('../public', import.meta.url)),
  ]
}

function inspectOptionalUi(uiDir, stateDir) {
  if (!uiDir && stateDir) {
    const installed = inspectUiInstallation(stateDir, { verify: false })
    if (installed.installed) {
      return {
        installed: true,
        enabled: installed.enabled,
        uiVersion: installed.version,
        bundleDigest: installed.bundleDigest,
        generation: installed.generation,
        source: 'installed',
      }
    }
  }
  for (const dir of resolveUiCandidates(uiDir)) {
    const index = join(dir, 'index.html')
    const app = join(dir, 'app.js')
    const style = join(dir, 'style.css')
    if (existsSync(index) && existsSync(app) && existsSync(style) && statSync(index).isFile()) {
      let uiVersion
      try {
        const manifestFile = join(dir, 'manifest.json')
        if (existsSync(manifestFile)) {
          uiVersion = JSON.parse(readFileSync(manifestFile, 'utf8'))?.version
        }
      } catch {
        /* ignore optional manifest */
      }
      return { installed: true, uiVersion }
    }
  }
  return {
    installed: false,
    installHint:
      'Optional Management UI is not installed. Run headless CLI commands directly, or install the optional UniGateway UI package (providing index.html, app.js, style.css in dist-ui/ or public/) and start with --with-ui.',
  }
}

function assertInvokedBinaryNotReserved() {
  const invoked = process.argv[1] ? basename(process.argv[1]).replace(/\.(?:[cm]?js|ts)$/i, '') : ''
  if (invoked && RESERVED_DATA_ENGINE_COMMANDS.includes(invoked.toLowerCase())) {
    assertNoCliNameConflict([invoked], 'argv[1]')
  }
}

function parsePort(raw, name) {
  if (raw === undefined) return 0
  if (!/^\d+$/.test(raw)) fail('INVALID_REQUEST', `Invalid integer for ${name}`)
  const n = Number(raw)
  if (!Number.isSafeInteger(n) || n < 0 || n > 65535) fail('INVALID_REQUEST', `${name} out of range (0-65535)`)
  return n
}

function parseTtlMs(values) {
  if (values['ttl-ms'] !== undefined && values.ttl !== undefined) fail('INVALID_REQUEST', 'Choose --ttl or --ttl-ms')
  if (values['ttl-ms'] !== undefined) {
    if (!/^\d+$/.test(values['ttl-ms']) || !Number.isSafeInteger(Date.now() + Number(values['ttl-ms']))) fail('INVALID_REQUEST', 'Invalid --ttl-ms integer')
    return Number(values['ttl-ms'])
  }
  if (values.ttl !== undefined) {
    if (!/^\d+$/.test(values.ttl) || !Number.isSafeInteger(Date.now() + Number(values.ttl) * 1000)) fail('INVALID_REQUEST', 'Invalid --ttl integer')
    return Number(values.ttl) * 1000
  }
  return DEFAULT_PLAN_TTL_MS
}

function ensurePrivateDirLocal(dir) {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const stat = lstatSync(dir)
  if (!stat.isDirectory() || stat.isSymbolicLink()) fail('UNSAFE_STATE', 'State directory must be a real directory')
  if (process.platform !== 'win32' && stat.uid !== process.getuid()) fail('UNSAFE_STATE', 'Unsafe state directory owner')
}

function checkPrivateFileReadable(file) {
  const stat = lstatSync(file, { throwIfNoEntry: false })
  if (!stat) return false
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) fail('UNSAFE_STATE', 'Unsafe private file type')
  if (process.platform !== 'win32' && (stat.uid !== process.getuid() || (stat.mode & 0o077) !== 0)) {
    fail('UNSAFE_STATE', 'Unsafe private file permissions (expected 0600)')
  }
  return true
}

function plansFilePath(stateDir) {
  return join(resolve(stateDir), 'cli-plans.json')
}

function readPlanStore(stateDir) {
  const file = plansFilePath(stateDir)
  if (!checkPrivateFileReadable(file)) return []
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'))
    return Array.isArray(parsed) ? parsed : []
  } catch {
    fail('INVALID_STATE', 'Corrupted CLI plan store')
  }
}

function writePrivateJson(file, payload) {
  const dir = dirname(file)
  ensurePrivateDirLocal(dir)
  const temp = join(dir, `.tmp-cli-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`)
  try {
    writeFileSync(temp, JSON.stringify(payload), { flag: 'wx', mode: 0o600 })
    if (process.platform !== 'win32') chmodSync(temp, 0o600)
    renameSync(temp, file)
  } catch (error) {
    try {
      unlinkSync(temp)
    } catch {
      /* ignore */
    }
    throw error
  }
}

function computePlanDigest(plan) {
  return createHash('sha256')
    .update(JSON.stringify({ id: plan.id, mode: plan.mode, changes: plan.changes }))
    .digest('hex')
}

async function recordCliPlan(stateDir, plan, ttlMs) {
  let instanceId
  try {
    const status = await getDaemonStatus(stateDir)
    instanceId = status?.instanceId
  } catch {
    /* ignore */
  }
  // The service owns the expiry and digest. Never grant extra time for CLI round trips.
  const { createdAt, expiresAt, planDigest } = plan
  if (!Number.isSafeInteger(createdAt) || !Number.isSafeInteger(expiresAt) ||
      expiresAt - createdAt !== ttlMs || planDigest !== computePlanDigest(plan)) {
    fail('PLAN_CONFLICT', 'Invalid plan metadata returned by daemon')
  }
  const existing = readPlanStore(stateDir).filter(item => item && item.id !== plan.id)
  const next = [
    {
      id: plan.id,
      mode: plan.mode,
      planDigest,
      instanceId,
      createdAt,
      expiresAt,
      used: false,
    },
    ...existing,
  ].slice(0, MAX_STORED_PLANS)
  writePrivateJson(plansFilePath(stateDir), next)
  return plan
}

async function verifyAndConsumeCliPlan(stateDir, planId, expectedDigest, fn) {
  const records = readPlanStore(stateDir)
  const idx = records.findIndex(item => item && item.id === planId)
  const record = idx >= 0 ? records[idx] : undefined
  if (record) {
    if (record.used) fail('PLAN_CONFLICT', 'Plan has already been applied')
    if (expectedDigest && record.planDigest !== expectedDigest) fail('PLAN_CONFLICT', 'Plan digest mismatch')
    if (record.instanceId) {
      let currentInstanceId
      try {
        currentInstanceId = (await getDaemonStatus(stateDir))?.instanceId
      } catch {
        /* let daemon request handle NOT_RUNNING */
      }
      if (currentInstanceId && currentInstanceId !== record.instanceId) {
        fail('INSTANCE_MISMATCH', 'Plan belongs to a different daemon instance')
      }
    }
    if (Date.now() >= record.expiresAt) fail('PLAN_EXPIRED', 'Plan has expired; preview a new plan before applying')
  } else if (expectedDigest) {
    const pendingInfo = await requestConsole(stateDir, 'plan.pending', [])
    const active = pendingInfo?.pendingPlan
    if (!active || active.id !== planId) {
      fail('PLAN_CONFLICT', 'Plan digest cannot be verified for unknown or inactive plan ID')
    }
    if (active.planDigest !== expectedDigest) {
      fail('PLAN_CONFLICT', 'Plan digest mismatch')
    }
    if (Number.isFinite(active.expiresAt) && Date.now() >= active.expiresAt) {
      fail('PLAN_EXPIRED', 'Plan has expired; preview a new plan before applying')
    }
  }
  const result = await fn()
  if (record) {
    records[idx] = { ...record, used: true, appliedAt: Date.now() }
    writePrivateJson(plansFilePath(stateDir), records)
  }
  return result
}

function writePrivateOutputFile(targetPath, content, force = false) {
  const abs = resolve(targetPath)
  const existing = lstatSync(abs, { throwIfNoEntry: false })
  if (existing) {
    if (existing.isSymbolicLink()) fail('UNSAFE_STATE', 'Refusing to write through symbolic link')
    if (!force) fail('FILE_EXISTS', 'Output file already exists; pass --force to overwrite')
    if (!existing.isFile()) fail('UNSAFE_STATE', 'Output path is not a regular file')
  }
  mkdirSync(dirname(abs), { recursive: true, mode: 0o700 })
  if (!existing) {
    writeFileSync(abs, content, { flag: 'wx', mode: 0o600 })
    if (process.platform !== 'win32') chmodSync(abs, 0o600)
    return abs
  }
  const temp = join(dirname(abs), `.tmp-out-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`)
  try {
    writeFileSync(temp, content, { flag: 'wx', mode: 0o600 })
    if (process.platform !== 'win32') chmodSync(temp, 0o600)
    renameSync(temp, abs)
  } catch (error) {
    try {
      unlinkSync(temp)
    } catch {
      /* ignore */
    }
    throw error
  }
  return abs
}

function parseJsonArg(raw, label) {
  if (typeof raw !== 'string' || !raw.trim()) fail('INVALID_REQUEST', `${label} JSON is required`)
  try {
    return JSON.parse(raw)
  } catch {
    fail('INVALID_REQUEST', `Invalid JSON for ${label}`)
  }
}

function printVersion(asJson) {
  const info = {
    name: 'unigateway',
    package: '@uni/gateway-console',
    version: readPackageVersion(),
    managementApiVersion: MANAGEMENT_API_VERSION,
    supportedApiVersions: [...SUPPORTED_MANAGEMENT_API_VERSIONS],
    nodeVersion: process.version,
    platform: `${process.platform}-${process.arch}`,
    reservedDataEngineCommands: [...RESERVED_DATA_ENGINE_COMMANDS],
  }
  if (asJson) {
    console.log(JSON.stringify(info))
  } else {
    console.log(`${info.name} ${info.version} (management-api v${info.managementApiVersion}, node ${info.nodeVersion}, ${info.platform})`)
  }
}

function printHelp(subcommand, asJson, uiInfo) {
  if (subcommand) {
    if (!Object.hasOwn(COMMAND_HELP, subcommand)) fail('UNKNOWN_COMMAND', `Unknown command: ${subcommand}`)
    if (asJson) {
      console.log(JSON.stringify({ command: subcommand, usage: COMMAND_HELP[subcommand], exitCodes: EXIT_CODES }))
    } else {
      console.log(COMMAND_HELP[subcommand])
    }
    return
  }
  const payload = {
    name: 'unigateway-console',
    version: readPackageVersion(),
    managementApiVersion: MANAGEMENT_API_VERSION,
    commands: COMMAND_HELP,
    environment: {
      UNI_CONSOLE_STATE_DIR: 'Isolated management state root (default ~/.union/console)',
      UNI_GATEWAY_CONFIG: 'Trusted deployment configuration file path',
      UNI_STATE_DIR: 'Business RPC / UniDataEngine discovery root (never mixed with management state)',
    },
    reservedDataEngineCommands: [...RESERVED_DATA_ENGINE_COMMANDS],
    optionalUi: uiInfo,
    exitCodes: EXIT_CODES,
  }
  if (asJson) {
    console.log(JSON.stringify(payload))
    return
  }
  console.log(
    'unigateway-console [--state-dir DIR] [--json] [--help] [--version]\n' +
      'Lifecycle:\n' +
      '  help [CMD] | version | quickstart [--config FILE] [--bundle FILE] [--profile NAME] [--yes|--no|--dry-run]\n' +
      '  serve [--daemon|-d] [--with-ui [--open]] [--ui-dir DIR] [--config FILE] [--port N] [--rpc-port N]\n' +
      '  start [ID] [--foreground] [--with-ui] [--config FILE] [--port N] [--rpc-port N]\n' +
      '  stop [ID] | restart [ID] | status | health | capabilities | engines | packages | routes | grants\n' +
      'Packages & Recovery:\n' +
      '  link-vscode | unlink-vscode [--yes|--dry-run]\n' +
      '  import FILE | refresh | plan install|update|upgrade|repair|rollback|remove ID[@VERSION]... [--ttl S|--ttl-ms MS]\n' +
      '  apply PLAN_ID [--plan-digest SHA256] [--cancel|--no]\n' +
      '  repair [ID...] [--yes|--no|--dry-run] | upgrade [ID[@VERSION]...] [--yes|--no|--dry-run]\n' +
      '  rollback ID [--yes|--no|--dry-run] | remove ID... [--yes|--no|--dry-run]\n' +
      'Operations & Security:\n' +
      '  probe [ID] [--strict] | connect REMOTE | disconnect REMOTE\n' +
      '  grant JSON | revoke GRANT_ID | revoke --all --yes | client JSON --output FILE [--force]\n' +
      '  logs [--output FILE] [--force] | trace [--scope JSON] < scope.json | link\n' +
      '  ui <status|install|enable|disable|remove|rollback|revoke|open> [DIR] [--yes|--no|--dry-run] [--start]\n' +
      `Reserved UniDataEngine commands (never claimed): ${RESERVED_DATA_ENGINE_COMMANDS.join(', ')}\n` +
      `Optional Management UI: ${uiInfo.installed ? 'installed' : 'not installed (headless CLI fully operational)'}`,
  )
}

async function confirmInteractive(promptText, values) {
  if (values.no || values.cancel) return false
  if (values.yes || values.confirm) return true
  const nonInteractive = values['non-interactive'] === true || values.json === true || !process.stdin.isTTY || !process.stdout.isTTY
  if (nonInteractive) {
    fail('CONFIRMATION_REQUIRED', 'Non-interactive execution requires --yes to confirm or --dry-run to preview')
  }
  const rl = createInterface({ input: process.stdin, output: process.stderr })
  try {
    const answer = (await rl.question(`${promptText} [y/N] `)).trim().toLowerCase()
    return answer === 'y' || answer === 'yes'
  } finally {
    rl.close()
  }
}

async function runPlanAndMaybeApply({ stateDir, mode, items, values, ttlMs }) {
  if (values.no || values.cancel) {
    fail('CANCELLED', `${mode} cancelled by user; no changes were made`)
  }
  const rawPlan = await requestConsole(stateDir, 'plan', [mode, ...items], undefined, { ttlMs })
  const plan = await recordCliPlan(stateDir, rawPlan, ttlMs)
  if (values['dry-run']) {
    return { dryRun: true, applied: false, plan }
  }
  const confirmed = await confirmInteractive(`Apply ${mode} plan ${plan.id} (${plan.changes.length} change(s))?`, values)
  if (!confirmed) {
    fail('CANCELLED', `${mode} cancelled by user; no changes were made`)
  }
  const result = await verifyAndConsumeCliPlan(stateDir, plan.id, values['plan-digest'], () =>
    requestConsole(stateDir, 'apply', [plan.id]),
  )
  return { applied: true, plan, result }
}

async function runProbeAll(stateDir, uiInfo, strict) {
  const health = await checkHealth(stateDir)
  if (health.status === 'stopped' || health.running === false) {
    fail('NOT_RUNNING', 'UniGateway management daemon is not running for this state directory', {
      exitCode: EXIT_CODES.NOT_RUNNING,
    })
  }
  const status = await requestConsole(stateDir, 'status', [])
  const engineTargets = Array.isArray(status.engines) ? status.engines.map(e => e.id) : []
  const remoteTargets = Array.isArray(status.remote) ? status.remote.map(r => r.id) : []
  const engines = []
  for (const id of engineTargets) {
    engines.push(await requestConsole(stateDir, 'probe', [id]))
  }
  const remote = []
  for (const id of remoteTargets) {
    remote.push(await requestConsole(stateDir, 'probe', [id]))
  }

  const requiredCapabilitiesMissing = []
  const optionalCapabilitiesMissing = []
  let enginesReady = true

  for (const engine of engines) {
    const installedEntry = status.installed?.find(item => item.id === engine.id)
    if (!installedEntry) {
      enginesReady = false
      continue
    }
    if (engine.status !== 'ready') enginesReady = false
    for (const [cap, detail] of Object.entries(engine.capabilities ?? {})) {
      if (detail && detail.available === false) {
        const entry = {
          target: engine.id,
          capability: cap,
          required: cap !== 'lean',
          recovery: detail.recovery,
        }
        if (cap === 'lean') optionalCapabilitiesMissing.push(entry)
        else requiredCapabilitiesMissing.push(entry)
      }
    }
  }
  if (!health.uiAttached) {
    optionalCapabilitiesMissing.push({
      target: 'management-ui',
      capability: 'ui',
      required: false,
      installed: uiInfo.installed,
      attached: false,
      recovery: uiInfo.installed
        ? 'Start or restart daemon with --with-ui to attach the optional Management UI.'
        : uiInfo.installHint,
    })
  }

  const report = {
    serviceOnline: true,
    daemonStatus: health.status,
    mode: health.mode,
    uiAttached: health.uiAttached,
    optionalUi: uiInfo,
    enginesReady,
    requiredCapabilitiesMissing,
    optionalCapabilitiesMissing,
    engines,
    remote,
  }
  if (strict && (!enginesReady || requiredCapabilitiesMissing.length > 0)) {
    console.log(JSON.stringify(report))
    process.exitCode = EXIT_CODES.DEGRADED
    return
  }
  console.log(JSON.stringify(report))
}

function buildWizardArgv({ stateDir, configFile, withUi, values }) {
  const argv = ['--state-dir', stateDir]
  if (configFile) argv.push('--config', configFile)
  if (values.bundle) argv.push('--bundle', values.bundle)
  if (values.profile) argv.push('--profile', values.profile)
  if (values.combination !== undefined) argv.push('--combination', values.combination)
  if (values.engines !== undefined) argv.push('--engines', values.engines)
  if (values['ui-dir']) argv.push('--ui-dir', values['ui-dir'])
  if (values['workbench-dir']) argv.push('--workbench-dir', values['workbench-dir'])
  if (values['remote-id']) argv.push('--remote-id', values['remote-id'])
  if (values['remote-url']) argv.push('--remote-url', values['remote-url'])
  if (values['plan-digest'] !== undefined) argv.push('--plan-digest', values['plan-digest'])
  if (values['non-interactive']) argv.push('--non-interactive')
  if (values.yes || values.confirm) argv.push('--yes')
  if (values.no) argv.push('--no')
  if (values.cancel) argv.push('--cancel')
  if (values['dry-run']) argv.push('--dry-run')
  if (values.resume) argv.push('--resume')
  if (values['attach-existing']) argv.push('--attach-existing')
  if (withUi) argv.push('--with-ui')
  if (values['with-workbench']) argv.push('--with-workbench')
  if (values['skip-sample']) argv.push('--skip-sample')
  if (values.json) argv.push('--json')
  return argv
}

async function runQuickstart({ stateDir, configFile, port, rpcPort, withUi, uiInfo, values, ttlMs }) {
  const useGui = values.gui === true
  if (values['plan-digest'] !== undefined && !/^[a-f0-9]{64}$/.test(values['plan-digest'])) {
    fail('PLAN_DIGEST_MISMATCH', 'Expected a SHA-256 plan digest')
  }
  const wizardOptions = ['engines', 'combination', 'with-workbench', 'workbench-dir', 'skip-sample',
    'attach-existing', 'remote-id', 'remote-url', 'resume']
  const useWizard = values.wizard === true || values.cli === true ||
    (!useGui && wizardOptions.some(key => values[key] !== undefined))
  if (useWizard && useGui) {
    fail('INVALID_REQUEST', 'Cannot combine --wizard/--cli with --gui')
  }

  if (useWizard) {
    if (withUi && !uiInfo.installed) {
      fail('UI_ASSETS_MISSING', uiInfo.installHint)
    }
    const wizardArgv = buildWizardArgv({ stateDir, configFile, withUi, values })
    const result = await runOnboardingWizard(wizardArgv, {
      overrides: { daemonEntrypoint: fileURLToPath(import.meta.url), ttlMs, port, rpcPort },
    })
    if (result?.cancelled) {
      fail('CANCELLED', result.message || 'Quickstart cancelled by user; no changes were made')
    }
    const isNonInteractive =
      values['non-interactive'] === true ||
      values['dry-run'] === true ||
      values.yes === true ||
      values.confirm === true ||
      values.resume === true ||
      !process.stdin.isTTY
    if (isNonInteractive && !values.json) {
      console.log(JSON.stringify(result))
    }
    return
  }

  if (useGui) {
    if (values.no || values.cancel) {
      fail('CANCELLED', 'Quickstart cancelled by user; no changes were made')
    }
    const cliArgs = buildWizardArgv({ stateDir, configFile, withUi, values }).filter(arg => arg !== '--json')
    const result = await launchGuiOnboarding({
      stateDir,
      configFile,
      bundlePath: values.bundle,
      uiSourceDir: values['ui-dir'],
      workbenchDir: values['workbench-dir'],
      onboardingUiDir: values['onboarding-ui-dir'] ?? DEFAULT_DIST_ONBOARDING_DIR,
      port,
      openBrowser: values['no-browser'] !== true,
      autoFallbackCli: values['auto-fallback-cli'] === true,
      skipSample: values['skip-sample'] === true,
      daemonEntrypoint: fileURLToPath(import.meta.url),
      cliArgs,
    })
    if (result.fallbackToCli) {
      if (values['auto-fallback-cli'] === true) {
        if (result.cliResult?.cancelled) {
          fail('CANCELLED', result.cliResult.message || 'Quickstart cancelled by user; no changes were made')
        }
        if (values.json) {
          console.log(JSON.stringify(result))
        }
        return
      }
      fail(
        'GUI_DISPLAY_UNAVAILABLE',
        `${ONBOARDING_ERROR_CATALOG.GUI_DISPLAY_UNAVAILABLE.message} (${result.reason})`,
        { exitCode: EXIT_CODES.DEGRADED },
      )
    }
    const closeGui = () => {
      void result.server.close()
    }
    process.once('SIGTERM', closeGui)
    process.once('SIGINT', closeGui)
    console.log(
      JSON.stringify({
        ok: true,
        launched: true,
        origin: result.origin,
        launchUrl: result.launchUrl,
        bundleDigest: result.bundleDigest,
        browserOpened: result.browserOpened,
        stateDir: result.server.stateDir,
      }),
    )
    return
  }

  if (values.no || values.cancel) {
    fail('CANCELLED', 'Quickstart cancelled by user; no changes were made')
  }
  if (withUi && !uiInfo.installed) {
    fail('UI_ASSETS_MISSING', uiInfo.installHint)
  }
  const profile = values.profile ?? 'research'
  let config = {}
  if (configFile) {
    if (!existsSync(configFile)) fail('NOT_FOUND', `Config file not found: ${configFile}`)
    config = parseJsonArg(readFileSync(configFile, 'utf8'), '--config')
  }
  const profiles = { ...DEFAULT_PROFILES, ...(config.profiles ?? {}) }
  if (!Object.hasOwn(profiles, profile) || !Array.isArray(profiles[profile]) || profiles[profile].length === 0) {
    fail('INVALID_REQUEST', `Unknown profile: ${profile}`)
  }
  const profileTargets = profiles[profile]

  if (values.bundle && !existsSync(values.bundle)) {
    fail('NOT_FOUND', `Offline bundle not found: ${values.bundle}`)
  }

  const currentStatus = await getDaemonStatus(stateDir)
  if (values['dry-run']) {
    if (!currentStatus.running) {
      console.log(
        JSON.stringify({
          dryRun: true,
          applied: false,
          daemonRunning: false,
          stateDir,
          profile,
          targets: profileTargets,
          mode: withUi ? 'with-ui' : 'headless',
          optionalUi: uiInfo,
        }),
      )
      return
    }
    const installedIds = new Set((currentStatus.installed ?? []).map(p => p.id))
    const needed = profileTargets.filter(id => !installedIds.has(id))
    const plan = needed.length > 0 ? await recordCliPlan(stateDir, await requestConsole(stateDir, 'plan', ['install', ...needed], undefined, { ttlMs }), ttlMs) : null
    console.log(
      JSON.stringify({
        dryRun: true,
        applied: false,
        daemonRunning: true,
        stateDir,
        profile,
        targets: profileTargets,
        alreadyInstalled: [...installedIds],
        plan,
        optionalUi: uiInfo,
      }),
    )
    return
  }

  // Require confirmation decision BEFORE starting daemon or mutating state in non-interactive mode.
  const confirmed = await confirmInteractive(`Run quickstart for profile '${profile}' (${profileTargets.join(', ')})?`, values)
  if (!confirmed) {
    fail('CANCELLED', 'Quickstart cancelled by user; no changes were made')
  }

  let daemonResult = null
  if (!currentStatus.running) {
    daemonResult = await startDaemon({ stateDir, configFile, port, rpcPort, withUi })
  }

  if (values.bundle) {
    await requestConsole(stateDir, 'import', [], readFileSync(values.bundle))
  }

  const statusNow = await requestConsole(stateDir, 'status', [])
  const installedIds = new Set((statusNow.installed ?? []).map(p => p.id))
  const needed = profileTargets.filter(id => !installedIds.has(id))

  let plan = null
  let applied = false
  let finalStatus = statusNow
  if (needed.length > 0) {
    const rawPlan = await requestConsole(stateDir, 'plan', ['install', ...needed], undefined, { ttlMs })
    plan = await recordCliPlan(stateDir, rawPlan, ttlMs)
    finalStatus = await verifyAndConsumeCliPlan(stateDir, plan.id, values['plan-digest'], () =>
      requestConsole(stateDir, 'apply', [plan.id]),
    )
    applied = true
  }

  const probes = []
  for (const id of profileTargets) {
    if ((finalStatus.engines ?? []).some(e => e.id === id)) {
      probes.push(await requestConsole(stateDir, 'probe', [id]))
    }
  }

  console.log(
    JSON.stringify({
      ok: true,
      profile,
      targets: profileTargets,
      applied,
      daemon: daemonResult ?? {
        running: true,
        instanceId: currentStatus.instanceId,
        pid: currentStatus.pid,
        mode: currentStatus.mode,
        uiAttached: currentStatus.uiAttached,
        origin: currentStatus.origin,
        rpcUrl: currentStatus.rpcUrl,
      },
      plan,
      probes,
      status: finalStatus,
      optionalUi: uiInfo,
    }),
  )
}

async function main() {
  assertInvokedBinaryNotReserved()

  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      help: { type: 'boolean', short: 'h' },
      version: { type: 'boolean', short: 'v' },
      json: { type: 'boolean' },
      'non-interactive': { type: 'boolean' },
      yes: { type: 'boolean', short: 'y' },
      confirm: { type: 'boolean' },
      no: { type: 'boolean' },
      cancel: { type: 'boolean' },
      'dry-run': { type: 'boolean' },
      force: { type: 'boolean', short: 'f' },
      strict: { type: 'boolean' },
      all: { type: 'boolean' },
      open: { type: 'boolean' },
      'with-ui': { type: 'boolean' },
      'ui-dir': { type: 'string' },
      'source-dir': { type: 'string' },
      'expected-digest': { type: 'string' },
      start: { type: 'boolean' },
      'no-browser': { type: 'boolean' },
      daemon: { type: 'boolean', short: 'd' },
      foreground: { type: 'boolean' },
      config: { type: 'string' },
      'state-dir': { type: 'string' },
      port: { type: 'string' },
      'rpc-port': { type: 'string' },
      output: { type: 'string', short: 'o' },
      profile: { type: 'string' },
      bundle: { type: 'string' },
      ttl: { type: 'string' },
      'ttl-ms': { type: 'string' },
      'plan-digest': { type: 'string' },
      wizard: { type: 'boolean' },
      cli: { type: 'boolean' },
      gui: { type: 'boolean' },
      combination: { type: 'string' },
      engines: { type: 'string' },
      'with-workbench': { type: 'boolean' },
      'workbench-dir': { type: 'string' },
      'onboarding-ui-dir': { type: 'string' },
      resume: { type: 'boolean' },
      'attach-existing': { type: 'boolean' },
      'remote-id': { type: 'string' },
      'remote-url': { type: 'string' },
      'skip-sample': { type: 'boolean' },
      'auto-fallback-cli': { type: 'boolean' },
      scope: { type: 'string' },
      limit: { type: 'string' },
      id: { type: 'string' },
      operation: { type: 'string' },
      permissions: { type: 'string' },
      user: { type: 'string' },
      workspace: { type: 'string' },
      task: { type: 'string' },
    },
  })

  const stateDir = resolve(values['state-dir'] ?? process.env.UNI_CONSOLE_STATE_DIR ?? join(homedir(), '.union', 'console'))
  const uiInfo = inspectOptionalUi(values['ui-dir'], stateDir)
  const asJson = values.json === true

  if (values.help) {
    printHelp(positionals[0], asJson, uiInfo)
    return
  }
  if (values.version) {
    printVersion(asJson)
    return
  }

  const [rawAction = 'serve', ...args] = positionals
  if (!KNOWN_COMMANDS.includes(rawAction)) {
    fail('UNKNOWN_COMMAND', `Unknown command: ${rawAction}`)
  }

  if (rawAction === 'help') {
    if (args.length > 1) fail('INVALID_REQUEST', 'help accepts at most one command name')
    printHelp(args[0], asJson, uiInfo)
    return
  }
  if (rawAction === 'version') {
    if (args.length > 0) fail('INVALID_REQUEST', 'version takes no positional arguments')
    printVersion(asJson)
    return
  }

  if (rawAction === 'link-vscode' || rawAction === 'unlink-vscode') {
    if (args.length) fail('INVALID_REQUEST', 'No executable path or arguments accepted')
    const unlink = rawAction === 'unlink-vscode'
    const preview = values['dry-run'] === true
    if (values.no || values.cancel || (!preview && !await confirmInteractive(unlink
      ? 'Remove this user’s UniGateway link for VS Code?'
      : 'Allow VS Code to start the local package worker from this trusted UniGateway distribution?', values))) {
      fail('CANCELLED', 'Binding unchanged')
    }
    console.log(JSON.stringify(configureDynamicLink(import.meta.url, unlink, preview)))
    return
  }

  const configFile = values.config ?? process.env.UNI_GATEWAY_CONFIG
  const withUi = values['with-ui'] === true
  const port = parsePort(values.port, '--port')
  const rpcPort = parsePort(values['rpc-port'], '--rpc-port')
  const ttlMs = parseTtlMs(values)

  if (values.open && !withUi) {
    fail('UI_NOT_ATTACHED', '--open requires --with-ui; omit --open for headless mode or attach optional UI with --with-ui')
  }
  if (withUi && !uiInfo.installed) {
    fail('UI_ASSETS_MISSING', uiInfo.installHint)
  }

  const isDaemonChild = process.env.UNI_CONSOLE_DAEMON_CHILD === '1'
  const runForegroundServe = async () => {
    let config = {}
    if (configFile) {
      if (!existsSync(configFile)) fail('NOT_FOUND', `Config file not found: ${configFile}`)
      config = parseJsonArg(readFileSync(configFile, 'utf8'), '--config')
      if (config.offline) config.offline = resolve(dirname(configFile), config.offline)
    }
    const app = await startConsole({
      stateDir,
      config,
      configFile,
      port,
      rpcPort,
      withUi,
      uiDir: values['ui-dir'],
    })
    process.once('SIGTERM', app.close)
    process.once('SIGINT', app.close)
    if (isDaemonChild) {
      process.on('SIGHUP', () => {})
      // A detached service has no terminal to tell it that a disposable
      // workspace was removed. Relinquish both listeners and workers if the
      // single-instance lock disappears or ownership passes to another process.
      const file = statePaths(stateDir).lockFile
      const checkOwner = () => {
        try {
          const owner = readPrivateJson(file)
          if (owner?.pid === app.pid && owner.instanceId === app.instanceId) return
        } catch {
          // The old daemon must also stop if the lock is no longer trustworthy.
        }
        unwatchFile(file, checkOwner)
        void app.close().catch(() => { process.exitCode = 1 })
      }
      watchFile(file, { persistent: false, interval: 1500 }, checkOwner)
      checkOwner()
    }
    const summary = {
      instanceId: app.instanceId,
      pid: app.pid,
      mode: app.mode,
      uiAttached: app.uiAttached,
      origin: app.origin,
      rpcUrl: app.rpcUrl,
      ...(!isDaemonChild && app.url ? { url: app.url } : {}),
    }
    if (!isDaemonChild && !asJson && values.open && withUi && process.platform === 'darwin') {
      execFile('/usr/bin/open', [app.url], error => {
        if (error) console.log(JSON.stringify(summary))
        else console.log('UniGateway 正在运行。按 Control+C 停止本机服务。')
      })
    } else {
      console.log(JSON.stringify(summary))
    }
  }

  if (rawAction === 'serve') {
    if (args.length > 0) fail('INVALID_REQUEST', 'serve takes no positional arguments')
    if (values.daemon && !isDaemonChild) {
      if (values['ui-dir']) fail('INVALID_REQUEST', '--ui-dir is only supported in foreground serve mode')
      const started = await startDaemon({ stateDir, configFile, port, rpcPort, withUi })
      console.log(JSON.stringify(started))
      return
    }
    await runForegroundServe()
    return
  }

  if (rawAction === 'quickstart') {
    if (args.length > 0) fail('INVALID_REQUEST', 'quickstart takes no positional arguments')
    await runQuickstart({ stateDir, configFile, port, rpcPort, withUi, uiInfo, values, ttlMs })
    return
  }

  if (rawAction === 'start') {
    if (args.length > 1) fail('INVALID_REQUEST', 'start accepts at most one engine ID')
    if (args.length === 0) {
      if (values.foreground) {
        await runForegroundServe()
        return
      }
      if (values['ui-dir']) fail('INVALID_REQUEST', '--ui-dir is only supported with serve --foreground / serve')
      const started = await startDaemon({ stateDir, configFile, port, rpcPort, withUi })
      console.log(JSON.stringify(started))
      return
    }
  }

  if (rawAction === 'stop') {
    if (args.length > 1) fail('INVALID_REQUEST', 'stop accepts at most one engine ID')
    if (args.length === 0) {
      const stopped = await stopDaemon(stateDir)
      console.log(JSON.stringify(stopped))
      return
    }
  }

  if (rawAction === 'restart') {
    if (args.length > 1) fail('INVALID_REQUEST', 'restart accepts at most one engine ID')
    if (args.length === 0) {
      const restarted = await restartDaemon({
        stateDir,
        configFile,
        port: values.port !== undefined ? port : undefined,
        rpcPort: values['rpc-port'] !== undefined ? rpcPort : undefined,
        withUi: values['with-ui'] !== undefined ? withUi : undefined,
      })
      console.log(JSON.stringify(restarted))
      return
    }
  }

  if (rawAction === 'status') {
    if (args.length > 0) fail('INVALID_REQUEST', 'status takes no positional arguments')
    const status = await getDaemonStatus(stateDir)
    console.log(JSON.stringify({ ...status, optionalUi: uiInfo }))
    return
  }

  if (rawAction === 'ui') {
    const [sub = 'status', ...rest] = args
    const uiSubcommands = ['status', 'install', 'enable', 'disable', 'remove', 'rollback', 'revoke', 'open']
    if (!uiSubcommands.includes(sub)) {
      fail('UNKNOWN_COMMAND', `Unknown ui subcommand: ${sub}`)
    }
    if (sub !== 'install' && rest.length > 0) {
      fail('INVALID_REQUEST', `ui ${sub} takes no extra positional arguments`)
    }
    if (sub === 'install' && rest.length > 1) {
      fail('INVALID_REQUEST', 'ui install accepts at most one source directory path')
    }

    if (sub === 'status') {
      const inspection = inspectUiInstallation(stateDir, { verify: true })
      const daemonState = await cleanupStaleState(stateDir)
      let liveStatus = null
      if (daemonState.running) {
        try {
          liveStatus = await getDaemonStatus(stateDir)
        } catch {
          liveStatus = null
        }
      }
      console.log(
        JSON.stringify({
          installed: inspection.installed,
          enabled: inspection.enabled,
          verified: inspection.verified,
          attached: liveStatus ? Boolean(liveStatus.uiAttached) : false,
          daemonRunning: daemonState.running,
          mode: liveStatus?.mode ?? (inspection.installed && inspection.enabled ? 'with-ui' : 'headless'),
          version: inspection.version,
          bundleDigest: inspection.bundleDigest,
          generation: inspection.generation,
          previous: inspection.previous
            ? { version: inspection.previous.version, bundleDigest: inspection.previous.bundleDigest }
            : null,
          error: inspection.error,
          stateRoot: stateDir,
        }),
      )
      return
    }

    if (sub === 'open') {
      const launched = await launchUi({
        stateDir,
        startIfStopped: values.start === true,
        configFile,
        port,
        rpcPort,
        openBrowser: values['no-browser'] !== true,
      })
      if (!launched.launched) {
        fail(launched.code ?? 'UI_NOT_ATTACHED', launched.guidance ?? launched.code, {
          exitCode: exitCodeFor(launched.code),
        })
      }
      console.log(
        JSON.stringify({
          launched: true,
          reused: launched.reused,
          startedDaemon: launched.startedDaemon,
          instanceId: launched.instanceId,
          pid: launched.pid,
          origin: launched.origin,
          stateRoot: launched.stateRoot,
          browserOpened: launched.browserOpened,
          ...(launched.browserError ? { browserError: launched.browserError } : {}),
        }),
      )
      return
    }

    if (values.no || values.cancel) {
      fail('CANCELLED', `ui ${sub} cancelled by user; no changes were made`)
    }

    const daemonState = await cleanupStaleState(stateDir)

    if (sub === 'install') {
      const defaultDist = existsSync(DEFAULT_DIST_UI_DIR) ? DEFAULT_DIST_UI_DIR : undefined
      const sourceDir = rest[0] ?? values['source-dir'] ?? values['ui-dir'] ?? defaultDist
      if (!sourceDir || !existsSync(sourceDir)) {
        fail(
          'UI_ASSETS_MISSING',
          'Optional Management UI bundle not found. Pass --source-dir DIR or install a verified unigateway.management-ui bundle.',
        )
      }
      const expectedDigest = values['expected-digest']
      const plan = daemonState.running
        ? await requestConsole(stateDir, 'plan.preview', [
            'ui-install',
            { sourceDir, ...(expectedDigest ? { expectedDigest } : {}) },
          ], undefined, { ttlMs })
        : planUiInstall({ stateDir, sourceDir, expectedDigest, ttlMs })
      if (values['plan-digest'] && values['plan-digest'] !== plan.planDigest) {
        fail('PLAN_CONFLICT', 'Plan digest mismatch')
      }
      if (values['dry-run']) {
        console.log(JSON.stringify({ dryRun: true, applied: false, daemonRunning: daemonState.running, plan }))
        return
      }
      const confirmed = await confirmInteractive(`Install optional UniGateway UI (${plan.to ?? 'latest'})?`, values)
      if (!confirmed) {
        fail('CANCELLED', 'ui install cancelled by user; no changes were made')
      }
      const result = daemonState.running
        ? await requestConsole(stateDir, 'ui.install', [
            { planId: plan.planId, sourceDir, ...(expectedDigest ? { expectedDigest } : {}) },
          ])
        : installUi({ stateDir, sourceDir, expectedDigest, plan, confirm: plan.planId })
      console.log(JSON.stringify({ applied: true, daemonRunning: daemonState.running, plan, ...result }))
      return
    }

    if (sub === 'remove') {
      const plan = daemonState.running
        ? await requestConsole(stateDir, 'plan.preview', ['ui-remove'], undefined, { ttlMs })
        : planUiRemove({ stateDir, ttlMs })
      if (values['plan-digest'] && values['plan-digest'] !== plan.planDigest) {
        fail('PLAN_CONFLICT', 'Plan digest mismatch')
      }
      if (values['dry-run']) {
        console.log(JSON.stringify({ dryRun: true, applied: false, daemonRunning: daemonState.running, plan }))
        return
      }
      const confirmed = await confirmInteractive('Remove optional UniGateway UI?', values)
      if (!confirmed) {
        fail('CANCELLED', 'ui remove cancelled by user; no changes were made')
      }
      const result = daemonState.running
        ? await requestConsole(stateDir, 'ui.remove', [{ planId: plan.planId }])
        : removeUi({ stateDir, plan, confirm: plan.planId })
      console.log(JSON.stringify({ applied: true, daemonRunning: daemonState.running, plan, ...result }))
      return
    }

    if (sub === 'enable' || sub === 'disable' || sub === 'rollback') {
      if (values['dry-run']) {
        console.log(
          JSON.stringify({
            dryRun: true,
            applied: false,
            action: `ui.${sub}`,
            daemonRunning: daemonState.running,
            current: inspectUiInstallation(stateDir, { verify: false }),
          }),
        )
        return
      }
      const confirmed = await confirmInteractive(`Execute ui ${sub}?`, values)
      if (!confirmed) {
        fail('CANCELLED', `ui ${sub} cancelled by user; no changes were made`)
      }
      const result = daemonState.running
        ? await requestConsole(stateDir, `ui.${sub}`, [{ confirm: true }])
        : sub === 'enable'
          ? setUiEnabled({ stateDir, enabled: true })
          : sub === 'disable'
            ? setUiEnabled({ stateDir, enabled: false })
            : rollbackUi({ stateDir })
      console.log(JSON.stringify({ applied: true, daemonRunning: daemonState.running, ...result }))
      return
    }

    if (sub === 'revoke') {
      if (values['dry-run']) {
        console.log(JSON.stringify({ dryRun: true, applied: false, action: 'ui.revoke', daemonRunning: daemonState.running }))
        return
      }
      const confirmed = await confirmInteractive('Revoke all active browser UI sessions and launch links?', values)
      if (!confirmed) {
        fail('CANCELLED', 'ui revoke cancelled by user; no changes were made')
      }
      const result = await requestConsole(stateDir, 'ui.revoke', [{ sessionsOnly: true }])
      console.log(JSON.stringify({ applied: true, ...result }))
      return
    }
  }

  if (rawAction === 'health') {
    if (args.length > 0) fail('INVALID_REQUEST', 'health takes no positional arguments')
    console.log(JSON.stringify(await checkHealth(stateDir)))
    return
  }

  if (rawAction === 'probe') {
    if (args.length > 1) fail('INVALID_REQUEST', 'probe accepts at most one target ID')
    if (args.length === 0) {
      await runProbeAll(stateDir, uiInfo, values.strict === true)
      return
    }
    const result = await requestConsole(stateDir, 'probe', [args[0]])
    console.log(JSON.stringify(result))
    if (values.strict && (result.status !== 'ready' || result.connected === false)) {
      process.exitCode = EXIT_CODES.DEGRADED
    }
    return
  }

  if (rawAction === 'routes') {
    if (args.length > 0) fail('INVALID_REQUEST', 'routes takes no positional arguments')
    const s = await requestConsole(stateDir, 'status', [])
    console.log(JSON.stringify({ routes: s.routes ?? [] }))
    return
  }

  if (['capabilities', 'engines', 'packages', 'grants', 'refresh', 'link'].includes(rawAction)) {
    if (args.length > 0) fail('INVALID_REQUEST', `${rawAction} takes no positional arguments`)
    console.log(JSON.stringify(await requestConsole(stateDir, rawAction, [])))
    return
  }

  if (rawAction === 'import') {
    if (args.length !== 1) fail('INVALID_REQUEST', 'import requires exactly one bundle file path')
    if (!existsSync(args[0])) fail('NOT_FOUND', `Offline bundle not found: ${args[0]}`)
    const bytes = readFileSync(args[0])
    console.log(JSON.stringify(await requestConsole(stateDir, 'import', [], bytes)))
    return
  }

  if (rawAction === 'plan') {
    if (args[0] === 'pending' || args[0] === 'show') {
      if (args.length > 1) fail('INVALID_REQUEST', `plan ${args[0]} takes no extra arguments`)
      console.log(JSON.stringify(await requestConsole(stateDir, 'plan.pending', [])))
      return
    }
    if (args[0] === 'cancel') {
      if (args.length > 2) fail('INVALID_REQUEST', 'plan cancel accepts at most one PLAN_ID')
      const cancelled = await requestConsole(stateDir, 'plan.cancel', args[1] ? [args[1]] : [])
      if (args[1]) {
        const records = readPlanStore(stateDir)
        const idx = records.findIndex(item => item && item.id === args[1])
        if (idx >= 0) {
          records[idx] = { ...records[idx], used: true, cancelledAt: Date.now() }
          writePrivateJson(plansFilePath(stateDir), records)
        }
      }
      console.log(JSON.stringify(cancelled))
      return
    }
    if (args.length < 2) fail('INVALID_REQUEST', 'plan requires <mode> and at least one package ID')
    const [modeRaw, ...items] = args
    const mode = modeRaw === 'upgrade' ? 'update' : modeRaw
    const rawPlan = await requestConsole(stateDir, 'plan', [mode, ...items], undefined, { ttlMs })
    const plan = await recordCliPlan(stateDir, rawPlan, ttlMs)
    console.log(JSON.stringify(plan))
    return
  }

  if (rawAction === 'apply') {
    if (args.length !== 1) fail('INVALID_REQUEST', 'apply requires exactly one PLAN_ID')
    if (values.no || values.cancel) {
      fail('CANCELLED', 'apply cancelled by user; no changes were made')
    }
    const planId = args[0]
    const result = await verifyAndConsumeCliPlan(stateDir, planId, values['plan-digest'], () =>
      requestConsole(
        stateDir,
        'apply',
        [planId],
        undefined,
        values['plan-digest'] ? { planDigest: values['plan-digest'] } : undefined,
      ),
    )
    console.log(JSON.stringify(result))
    return
  }

  if (['repair', 'upgrade', 'update', 'rollback', 'remove'].includes(rawAction)) {
    const mode = rawAction === 'upgrade' ? 'update' : rawAction
    let items = [...args]
    if ((mode === 'update' || mode === 'repair') && items.length === 0) {
      const s = await requestConsole(stateDir, 'status', [])
      items = (s.installed ?? []).map(pkg => pkg.id)
      if (items.length === 0) fail('NOT_INSTALLED', `No installed packages to ${rawAction}`)
    }
    if (mode === 'rollback' && items.length !== 1) {
      fail('INVALID_REQUEST', 'rollback requires exactly one package ID')
    }
    if (mode === 'remove' && items.length < 1) {
      fail('INVALID_REQUEST', 'remove requires at least one package ID')
    }
    const outcome = await runPlanAndMaybeApply({ stateDir, mode, items, values, ttlMs })
    console.log(JSON.stringify(outcome))
    return
  }

  if (rawAction === 'connect' || rawAction === 'disconnect') {
    if (args.length !== 1) fail('INVALID_REQUEST', `${rawAction} requires exactly one remote ID`)
    console.log(JSON.stringify(await requestConsole(stateDir, rawAction, [args[0]])))
    return
  }

  if (rawAction === 'grant') {
    let payload
    if (args.length === 1) {
      payload = parseJsonArg(args[0], 'grant')
    } else if (args.length === 0 && values.operation) {
      const perms = (values.permissions ?? '')
        .split(',')
        .map(s => s.trim())
        .filter(Boolean)
      if (!perms.length) fail('INVALID_REQUEST', 'grant requires --permissions')
      payload = {
        ...(values.id ? { id: values.id } : {}),
        operationId: values.operation,
        permissions: perms,
        ...(values.user ? { userId: values.user } : {}),
        ...(values.workspace ? { workspaceId: values.workspace } : {}),
        ...(values.task ? { taskId: values.task } : {}),
      }
    } else {
      fail('INVALID_REQUEST', 'grant requires a JSON payload or --operation/--permissions flags')
    }
    console.log(JSON.stringify(await requestConsole(stateDir, 'grant', [payload])))
    return
  }

  if (rawAction === 'revoke') {
    if (values.all) {
      if (args.length > 0) fail('INVALID_REQUEST', 'revoke --all takes no positional grant ID')
      if (values.no || values.cancel) fail('CANCELLED', 'revoke --all cancelled')
      const confirmed = await confirmInteractive('Revoke all active grants?', values)
      if (!confirmed) fail('CANCELLED', 'revoke --all cancelled')
      const active = await requestConsole(stateDir, 'grants', [])
      const revokedIds = []
      for (const item of active ?? []) {
        await requestConsole(stateDir, 'revoke', [item.id])
        revokedIds.push(item.id)
      }
      console.log(JSON.stringify({ revokedAll: true, revokedCount: revokedIds.length, revokedIds }))
      return
    }
    if (args.length !== 1) fail('INVALID_REQUEST', 'revoke requires exactly one grant ID (or --all)')
    console.log(JSON.stringify(await requestConsole(stateDir, 'revoke', [args[0]])))
    return
  }

  if (rawAction === 'client') {
    if (args.length !== 1) fail('INVALID_REQUEST', 'client requires a caller JSON payload')
    if (!values.output) fail('INVALID_REQUEST', '--output FILE is required for client credentials')
    const absOut = resolve(values.output)
    const existing = lstatSync(absOut, { throwIfNoEntry: false })
    if (existing) {
      if (existing.isSymbolicLink()) fail('UNSAFE_STATE', 'Refusing to write credential through symbolic link')
      if (!values.force) fail('FILE_EXISTS', 'Credential file already exists; pass --force to overwrite')
      if (!existing.isFile()) fail('UNSAFE_STATE', 'Output path is not a regular file')
    }
    const caller = parseJsonArg(args[0], 'client')
    const result = await requestConsole(stateDir, 'client', [caller])
    writePrivateOutputFile(absOut, JSON.stringify(result), values.force === true)
    console.log(JSON.stringify({ expires: result.expires }))
    return
  }

  if (rawAction === 'logs') {
    if (args.length > 0) fail('INVALID_REQUEST', 'logs takes no positional arguments')
    let limitCount
    if (values.limit !== undefined) {
      if (!/^[1-9]\d*$/.test(values.limit)) fail('INVALID_REQUEST', 'Invalid positive integer for --limit')
      limitCount = Number(values.limit)
    }
    if (values.output) {
      const absOut = resolve(values.output)
      const existing = lstatSync(absOut, { throwIfNoEntry: false })
      if (existing) {
        if (existing.isSymbolicLink()) fail('UNSAFE_STATE', 'Refusing to write logs through symbolic link')
        if (!values.force) fail('FILE_EXISTS', 'Output file already exists; pass --force to overwrite')
      }
    }
    const rawLogs = await requestConsole(stateDir, 'logs', [])
    const result = limitCount !== undefined ? rawLogs.slice(0, limitCount) : rawLogs
    if (values.output) {
      writePrivateOutputFile(values.output, JSON.stringify(result, null, 2), values.force === true)
      console.log(JSON.stringify({ exported: result.length }))
    } else {
      console.log(JSON.stringify(result))
    }
    return
  }

  if (rawAction === 'trace') {
    if (args.length > 0) fail('INVALID_REQUEST', 'trace accepts scope via stdin or --scope')
    let scope
    if (values.scope !== undefined) {
      scope = parseJsonArg(values.scope, '--scope')
    } else {
      if (process.stdin.isTTY) fail('INVALID_REQUEST', 'scope required on stdin or --scope')
      const rawStdin = readFileSync(0, 'utf8')
      scope = parseJsonArg(rawStdin, 'stdin scope')
    }
    console.log(JSON.stringify(await requestConsole(stateDir, 'trace', [scope])))
    return
  }

  console.log(JSON.stringify(await requestConsole(stateDir, rawAction, args)))
}

main().catch(error => {
  const code = normalizeCode(error)
  const exitCode = exitCodeFor(code, error?.exitCode)
  const message = sanitizeDiagnostic(error?.message ?? code)
  const recovery = recoveryHint(code)
  console.error(
    JSON.stringify({
      error: code,
      exitCode,
      message,
      ...(recovery ? { recovery } : {}),
    }),
  )
  process.exitCode = exitCode
})
