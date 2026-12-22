#!/usr/bin/env node
import { execFile } from 'node:child_process'
import { parseArgs } from 'node:util'
import { homedir } from 'node:os'
import { join, resolve, dirname } from 'node:path'
import { readFileSync, writeFileSync } from 'node:fs'
import { requestConsole, startConsole } from '../src/index.mjs'

async function main() {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: {
    open: { type:'boolean' }, config: { type: 'string' }, 'state-dir': { type: 'string' }, port: { type: 'string' },
    'rpc-port': { type: 'string' }, output: { type: 'string' }, help: { type: 'boolean' },
  } })
  if (values.help) {
    console.log('unigateway-console [--state-dir DIR] serve [--config FILE] [--port N] [--rpc-port N]\n' +
      'status | link | client JSON --output FILE | import FILE | refresh | plan install|update|repair|rollback|remove ID[@VERSION]... | apply PLAN\n' +
      'start|restart|stop|probe ID | connect|disconnect REMOTE | grant JSON | revoke GRANT | logs [--output FILE] | trace < scope.json')
    return
  }
  const [action = 'serve', ...args] = positionals
  const stateDir = resolve(values['state-dir'] ?? process.env.UNI_CONSOLE_STATE_DIR ?? join(homedir(), '.union', 'console'))
  if (action === 'serve') {
    const file = values.config ?? process.env.UNI_GATEWAY_CONFIG
    const config = file ? JSON.parse(readFileSync(file, 'utf8')) : {}
    if (config.offline) config.offline = resolve(dirname(file), config.offline)
    const app = await startConsole({ stateDir, config, port: Number(values.port ?? 0), rpcPort: Number(values['rpc-port'] ?? 0) })
    process.once('SIGTERM', app.close)
    process.once('SIGINT', app.close)
    if (values.open && process.platform === 'darwin') {
      execFile('/usr/bin/open',[app.url],error=>{
        if (error) console.log(JSON.stringify({url:app.url}))
        else console.log('UniGateway 正在运行。按 Control+C 停止本机服务。')
      })
    } else console.log(JSON.stringify({ url: app.url, rpcUrl: app.rpcUrl }))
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
    writeFileSync(values.output, JSON.stringify(result), {flag:'wx', mode:0o600})
    console.log(JSON.stringify({expires:result.expires}))
  } else if (values.output && action === 'logs') {
    writeFileSync(values.output, JSON.stringify(result, null, 2), { flag: 'wx', mode: 0o600 })
    console.log(JSON.stringify({ exported: result.length }))
  } else console.log(JSON.stringify(result))
}
main().catch(error => {
  console.error(JSON.stringify({ error: /^[A-Z_]{2,40}$/.test(error?.code) ? error.code : 'INVALID_REQUEST' }))
  process.exitCode = 1
})
