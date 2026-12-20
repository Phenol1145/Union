import { fileURLToPath } from 'node:url'
import { startPilot } from './forms-http.mjs'

const compose = process.argv.includes('--compose')
const app = await startPilot(compose ? {
  flows:{ingest:process.env.INGEST_FLOW,produce:process.env.PRODUCE_FLOW},
  port:Number(process.env.WORKBENCH_PORT),
  web:'/opt/union/web', storage:'/home/node',
} : {web:fileURLToPath(new URL('../../dist/',import.meta.url))})
console.log('Union pilot ' + app.origin)
for (const signal of ['SIGINT','SIGTERM']) process.once(signal,() => app.close())
