#!/usr/bin/env node
import { parseArgs } from 'node:util'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { createGateway, serveGateway } from '../src/index.mjs'

const {values}=parseArgs({options:{port:{type:'string',default:'47290'},'state-dir':{type:'string'}}})
const stateDir=values['state-dir'] ?? process.env.UNI_STATE_DIR ?? join(homedir(),'.union')
const gateway=createGateway()
const server=await serveGateway({gateway,port:Number(values.port),stateDir})
console.log('UniGateway',server.url)
async function stop() {
  gateway.close()
  await server.close()
}
process.once('SIGTERM',stop)
process.once('SIGINT',stop)
