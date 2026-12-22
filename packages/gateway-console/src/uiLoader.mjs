import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstatSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { SUPPORTED_MANAGEMENT_API_VERSIONS } from '@uni/platform-contracts'
import {
  inspectUiInstallation,
  installUi,
  planUiInstall,
  verifyUiBundle,
} from '../../gateway-packages/src/uiInstall.mjs'
import { cleanupStaleState, readPrivateDiscovery, startDaemon, statePaths } from './daemon.mjs'
import { check } from './management.mjs'

export const DEFAULT_DIST_UI_DIR = fileURLToPath(new URL('../dist-ui', import.meta.url))

const ROUTE_TO_ASSET = Object.freeze({
  '/': 'index.html',
  '/index.html': 'index.html',
  '/app.js': 'app.js',
  '/style.css': 'style.css',
  '/LICENSE': 'LICENSE',
  '/THIRD_PARTY_NOTICES.md': 'THIRD_PARTY_NOTICES.md',
})

function sha256Hex(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

export function resolveUiStateDir(stateDir) {
  return resolve(stateDir ?? process.env.UNI_CONSOLE_STATE_DIR ?? join(homedir(), '.union', 'console'))
}

export function loadUiBundle(
  uiDir,
  { supportedApiVersions = SUPPORTED_MANAGEMENT_API_VERSIONS, expectedDigest } = {},
) {
  const verified = verifyUiBundle(uiDir, { supportedApiVersions, expectedDigest })
  const routeAssets = new Map()
  for (const [route, assetPath] of Object.entries(ROUTE_TO_ASSET)) {
    const asset = verified.assetsByPath.get(assetPath)
    if (asset) routeAssets.set(route, asset)
  }
  check(routeAssets.has('/') && routeAssets.has('/app.js') && routeAssets.has('/style.css'), 'INVALID_UI_MANIFEST')
  return {
    dir: verified.dir,
    manifest: verified.manifest,
    bundleDigest: verified.bundleDigest,
    assetsByPath: verified.assetsByPath,
    routeAssets,
  }
}

export function readVerifiedUiAsset(loadedUi, pathname) {
  if (!loadedUi?.routeAssets) return null
  const asset = loadedUi.routeAssets.get(pathname)
  if (!asset) return null
  const stat = lstatSync(asset.absPath, { throwIfNoEntry: false })
  check(Boolean(stat) && stat.isFile() && !stat.isSymbolicLink() && stat.nlink === 1, 'DIGEST_MISMATCH')
  const bytes = readFileSync(asset.absPath)
  check(stat.size === asset.size && bytes.length === asset.size, 'DIGEST_MISMATCH')
  check(sha256Hex(bytes) === asset.sha256, 'DIGEST_MISMATCH')
  return {
    bytes,
    contentType: asset.contentType,
    asset,
  }
}

export function resolveAttachedUi({
  stateDir,
  withUi = false,
  uiDir,
  supportedApiVersions = SUPPORTED_MANAGEMENT_API_VERSIONS,
} = {}) {
  if (withUi && uiDir) {
    const bundle = loadUiBundle(uiDir, { supportedApiVersions })
    return { attached: true, source: 'explicit-dir', generation: 0, error: null, ...bundle }
  }

  const inspection = stateDir
    ? inspectUiInstallation(stateDir, { verify: false, supportedApiVersions })
    : { installed: false, enabled: false, generation: 0, error: null }

  if (withUi) {
    if (inspection.installed) {
      check(inspection.enabled, 'UI_DISABLED')
      check(Boolean(inspection.slotDir) && !inspection.error, inspection.error ?? 'UI_ASSETS_MISSING')
      const bundle = loadUiBundle(inspection.slotDir, {
        supportedApiVersions,
        expectedDigest: inspection.bundleDigest,
      })
      return {
        attached: true,
        source: 'installed',
        generation: inspection.generation,
        error: null,
        ...bundle,
      }
    }
    const bundle = loadUiBundle(DEFAULT_DIST_UI_DIR, { supportedApiVersions })
    return { attached: true, source: 'bundled-dist-ui', generation: 0, error: null, ...bundle }
  }

  if (!inspection.installed) {
    return {
      attached: false,
      source: 'headless',
      reason: 'HEADLESS_MODE',
      generation: inspection.generation ?? 0,
      error: inspection.error ?? null,
    }
  }
  if (!inspection.enabled) {
    return {
      attached: false,
      source: 'headless',
      reason: 'UI_DISABLED',
      generation: inspection.generation ?? 0,
      error: null,
    }
  }

  const verified = inspectUiInstallation(stateDir, { verify: true, supportedApiVersions })
  if (!verified.verified || !verified.activeDir) {
    return {
      attached: false,
      source: 'installed-invalid',
      reason: verified.error ?? 'DIGEST_MISMATCH',
      generation: verified.generation ?? 0,
      error: verified.error ?? 'DIGEST_MISMATCH',
    }
  }

  try {
    const bundle = loadUiBundle(verified.activeDir, {
      supportedApiVersions,
      expectedDigest: verified.bundleDigest,
    })
    return {
      attached: true,
      source: 'installed',
      generation: verified.generation,
      error: null,
      ...bundle,
    }
  } catch (error) {
    return {
      attached: false,
      source: 'installed-invalid',
      reason: error?.code ?? 'DIGEST_MISMATCH',
      generation: verified.generation ?? 0,
      error: error?.code ?? 'DIGEST_MISMATCH',
    }
  }
}

async function callDaemonManage(origin, secret, action, args = []) {
  const response = await fetch(`${origin}/manage`, {
    method: 'POST',
    redirect: 'error',
    headers: {
      Authorization: `Bearer ${secret}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ action, args }),
  })
  const data = await response.json()
  check(response.ok, data?.error ?? 'FAILED')
  return data
}

async function fetchDaemonHealth(origin) {
  const response = await fetch(`${origin}/health`, {
    method: 'GET',
    redirect: 'error',
    signal: AbortSignal.timeout(2000),
  })
  const data = await response.json()
  check(response.ok, data?.error ?? 'FAILED')
  return data
}

export async function openBrowserUrl(url) {
  return new Promise(resolveOpen => {
    const command =
      process.platform === 'darwin'
        ? ['/usr/bin/open', [url]]
        : process.platform === 'win32'
          ? ['cmd.exe', ['/c', 'start', '', url]]
          : ['xdg-open', [url]]
    execFile(command[0], command[1], error => {
      if (error) resolveOpen({ opened: false, error: error.message })
      else resolveOpen({ opened: true })
    })
  })
}

export async function launchUi({
  stateDir,
  startIfStopped = false,
  installIfMissing = false,
  uiSourceDir,
  allowBundledFallback = false,
  configFile,
  port = 0,
  rpcPort = 0,
  entrypoint,
  openBrowser = true,
  openUrl = openBrowserUrl,
  onPrompt,
} = {}) {
  const resolvedStateDir = resolveUiStateDir(stateDir)
  let state = await cleanupStaleState(resolvedStateDir)
  let uiState = inspectUiInstallation(resolvedStateDir, { verify: true })
  let startedDaemon = false

  if (!state.running) {
    let shouldStart = startIfStopped === true
    if (!shouldStart && typeof onPrompt === 'function') {
      shouldStart = Boolean(
        await onPrompt({
          kind: 'start-daemon',
          stateRoot: resolvedStateDir,
          uiInstalled: uiState.installed,
          uiEnabled: uiState.enabled,
        }),
      )
    }
    if (!shouldStart) {
      return {
        launched: false,
        reused: false,
        startedDaemon: false,
        code: 'DAEMON_NOT_RUNNING',
        stateRoot: resolvedStateDir,
        uiInstalled: uiState.installed,
        uiEnabled: uiState.enabled,
        guidance: uiState.installed
          ? 'UniGateway daemon is not running. Confirm start or run `unigateway start`.'
          : 'UniGateway daemon is not running and optional UI is not installed. Install UI and start the service.',
      }
    }

    if (!uiState.installed) {
      if (installIfMissing && uiSourceDir) {
        const plan = planUiInstall({ stateDir: resolvedStateDir, sourceDir: uiSourceDir })
        installUi({ stateDir: resolvedStateDir, sourceDir: uiSourceDir, plan, confirm: plan.planId })
        uiState = inspectUiInstallation(resolvedStateDir, { verify: true })
      } else if (!allowBundledFallback) {
        return {
          launched: false,
          reused: false,
          startedDaemon: false,
          code: 'UI_NOT_INSTALLED',
          stateRoot: resolvedStateDir,
          uiInstalled: false,
          uiEnabled: false,
          guidance: 'Optional UniGateway UI is not installed. Install it via `ui.install` first.',
        }
      }
    } else if (!uiState.enabled) {
      return {
        launched: false,
        reused: false,
        startedDaemon: false,
        code: 'UI_DISABLED',
        stateRoot: resolvedStateDir,
        uiInstalled: true,
        uiEnabled: false,
        guidance: 'Optional UniGateway UI is installed but disabled. Enable it via `ui.enable` before launching.',
      }
    } else if (!uiState.verified) {
      return {
        launched: false,
        reused: false,
        startedDaemon: false,
        code: uiState.error ?? 'DIGEST_MISMATCH',
        stateRoot: resolvedStateDir,
        uiInstalled: true,
        uiEnabled: true,
        guidance: 'Installed UniGateway UI failed integrity verification. Reinstall via `ui.install`.',
      }
    }

    await startDaemon({
      stateDir: resolvedStateDir,
      configFile,
      port,
      rpcPort,
      withUi: true,
      ...(entrypoint ? { entrypoint } : {}),
    })
    startedDaemon = true
    state = await cleanupStaleState(resolvedStateDir)
  }

  const { discoveryFile } = statePaths(resolvedStateDir)
  const discovery = readPrivateDiscovery(discoveryFile)
  let health = await fetchDaemonHealth(discovery.origin)

  if (!health.uiAttached) {
    uiState = inspectUiInstallation(resolvedStateDir, { verify: true })
    if (installIfMissing && uiSourceDir && !uiState.installed) {
      const plan = await callDaemonManage(discovery.origin, discovery.secret, 'plan.preview', [
        'ui-install',
        uiSourceDir,
      ])
      await callDaemonManage(discovery.origin, discovery.secret, 'ui.install', [
        { sourceDir: uiSourceDir, planId: plan.planId },
      ])
      health = await fetchDaemonHealth(discovery.origin)
    } else {
      const code =
        uiState.installed && !uiState.enabled
          ? 'UI_DISABLED'
          : uiState.installed && !uiState.verified
            ? uiState.error ?? 'DIGEST_MISMATCH'
            : health.capabilities?.ui?.reason && health.capabilities.ui.reason !== 'HEADLESS_MODE'
              ? health.capabilities.ui.reason
              : 'UI_NOT_INSTALLED'
      return {
        launched: false,
        reused: !startedDaemon,
        startedDaemon,
        code,
        instanceId: health.instanceId,
        pid: health.pid,
        origin: discovery.origin,
        stateRoot: resolvedStateDir,
        uiInstalled: uiState.installed,
        uiEnabled: uiState.enabled,
        guidance:
          health.capabilities?.ui?.recovery ??
          'Install or enable optional UniGateway UI before opening the graphical interface.',
      }
    }
  }

  const { url } = await callDaemonManage(discovery.origin, discovery.secret, 'link.issue', [])
  let browserOpened = false
  let browserError
  if (openBrowser) {
    const opened = await openUrl(url)
    browserOpened = Boolean(opened?.opened)
    if (opened?.error) browserError = opened.error
  }

  return {
    launched: true,
    reused: !startedDaemon,
    startedDaemon,
    instanceId: health.instanceId,
    pid: health.pid,
    origin: discovery.origin,
    url,
    stateRoot: resolvedStateDir,
    browserOpened,
    ...(browserError ? { browserError } : {}),
  }
}
