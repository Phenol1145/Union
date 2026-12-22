#!/usr/bin/env node
import { execFile } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import {
  checkHealth,
  getDaemonStatus,
  requestConsole,
  restartDaemon,
  startConsole,
  startDaemon,
  stopDaemon,
} from '../src/index.mjs'

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      open: { type: 'boolean' },
      'with-ui': { type: 'boolean' },
      daemon: { type: 'boolean', short: 'd' },
      foreground: { type: 'boolean' },
      config: { type: 'string' },
      'state-dir': { type: 'string' },
      port: { type: 'string' },
      'rpc-port': { type: 'string' },
      output: { type: 'string' },
      help: { type: 'boolean' },
    },
  })
  if (values.help) {
    console.log(
      'unigateway-console [--state-dir DIR] serve [--daemon|-d] [--with-ui [--open]] [--config FILE] [--port N] [--rpc-port N]\n' +
        'start [ID] [--foreground] [--with-ui] [--config FILE] [--port N] [--rpc-port N] | stop [ID] | restart [ID]\n' +
        'status | health | link | client JSON --output FILE | import FILE | refresh | plan install|update|repair|rollback|remove ID[@VERSION]... | apply PLAN\n' +
        'probe ID | connect|disconnect REMOTE | grant JSON | revoke GRANT | logs [--output FILE] | trace < scope.json',
    )
    return
  }

  const [action = 'serve', ...args] = positionals
  const stateDir = resolve(values['state-dir'] ?? process.env.UNI_CONSOLE_STATE_DIR ?? join(homedir(), '.union', 'console'))
  const configFile = values.config ?? process.env.UNI_GATEWAY_CONFIG
  const withUi = values['with-ui'] === true
  const port = Number(values.port ?? 0)
  const rpcPort = Number(values['rpc-port'] ?? 0)

  if (values.open && !withUi) {
    throw Object.assign(Error('--open requires --with-ui'), { code: 'UI_NOT_ATTACHED' })
  }

  const isDaemonChild = process.env.UNI_CONSOLE_DAEMON_CHILD === '1'
  const runForegroundServe = async () => {
    const config = configFile ? JSON.parse(readFileSync(configFile, 'utf8')) : {}
    if (config.offline) config.offline = resolve(dirname(configFile), config.offline)
    const app = await startConsole({
      stateDir,
      config,
      configFile,
      port,
      rpcPort,
      withUi,
    })
    process.once('SIGTERM', app.close)
    process.once('SIGINT', app.close)
    if (isDaemonChild) process.on('SIGHUP', () => {})
    const summary = {
      instanceId: app.instanceId,
      pid: app.pid,
      mode: app.mode,
      uiAttached: app.uiAttached,
      origin: app.origin,
      rpcUrl: app.rpcUrl,
      ...(!isDaemonChild && app.url ? { url: app.url } : {}),
    }
    if (!isDaemonChild && values.open && withUi && process.platform === 'darwin') {
      execFile('/usr/bin/open', [app.url], error => {
        if (error) console.log(JSON.stringify(summary))
        else console.log('UniGateway 正在运行。按 Control+C 停止本机服务。')
      })
    } else {
      console.log(JSON.stringify(summary))
    }
  }

  if (action === 'serve') {
    if (values.daemon && !isDaemonChild) {
      const started = await startDaemon({ stateDir, configFile, port, rpcPort, withUi })
      console.log(JSON.stringify(started))
      return
    }
    await runForegroundServe()
    return
  }

  if (action === 'start' && args.length === 0) {
    if (values.foreground) {
      await runForegroundServe()
      return
    }
    const started = await startDaemon({ stateDir, configFile, port, rpcPort, withUi })
    console.log(JSON.stringify(started))
    return
  }

  if (action === 'stop' && args.length === 0) {
    const stopped = await stopDaemon(stateDir)
    console.log(JSON.stringify(stopped))
    return
  }

  if (action === 'restart' && args.length === 0) {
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

  if (action === 'status' && args.length === 0) {
    console.log(JSON.stringify(await getDaemonStatus(stateDir)))
    return
  }

  if (action === 'health' && args.length === 0) {
    console.log(JSON.stringify(await checkHealth(stateDir)))
    return
  }

  const bytes = action === 'import' ? readFileSync(args.shift()) : undefined
  if (action === 'trace') {
    if (args.length || process.stdin.isTTY) throw Error('scope required on stdin')
    args.push(JSON.parse(readFileSync(0, 'utf8')))
  }
  if (action === 'client' && !values.output) throw Error('output file required')
  if (action === 'client' || action === 'grant') args[0] = JSON.parse(args[0])
  const result = await requestConsole(stateDir, action, args, bytes)
  if (action === 'client') {
    writeFileSync(values.output, JSON.stringify(result), { flag: 'wx', mode: 0o600 })
    console.log(JSON.stringify({ expires: result.expires }))
  } else if (values.output && action === 'logs') {
    writeFileSync(values.output, JSON.stringify(result, null, 2), { flag: 'wx', mode: 0o600 })
    console.log(JSON.stringify({ exported: result.length }))
  } else {
    console.log(JSON.stringify(result))
  }
}

main().catch(error => {
  console.error(JSON.stringify({ error: /^[A-Z_]{2,40}$/.test(error?.code) ? error.code : 'INVALID_REQUEST' }))
  process.exitCode = 1
})
