import { build } from 'esbuild'
import { computeUiBundleDigest, verifyUiBundle } from '../../packages/gateway-packages/src/uiInstall.mjs'
import { readPublisher } from './release-key.mjs'
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { approved as data } from './runtime/data.mjs'
import { approved as flow } from './runtime/flow.mjs'

import { javascriptFlow } from '../../packages/uniflowengine/src/index.mjs'
import { transferFlows,transferDelegations } from '../../packages/uniengine/dist/abstract/transfer/index.js'

const root=fileURLToPath(new URL('../../',import.meta.url))
const read=path=>readFileSync(join(root,path))
const hash=bytes=>createHash('sha256').update(bytes).digest('hex')
const release='2.0.0'
const bootstrap=`#!/bin/sh
set -eu
ROOT="\$(CDPATH= cd -P -- "\$(/usr/bin/dirname -- "$0")" && pwd)"
export UNI_GATEWAY_CONFIG="\${UNI_GATEWAY_CONFIG:-$ROOT/config.json}"
if [ "\${1:-}" = serve ]; then set -- "$@" --with-ui; fi
exec "$ROOT/runtime/node" "$ROOT/bin/console.mjs" "$@"
`

// Resolve notices only from modules actually included in the bundles.
function collect(meta,notices) {
  for (const [input,details] of Object.entries(Object.values(meta.outputs)[0].inputs)) {
    if (!input.includes('node_modules/') || !details.bytesInOutput) continue
    let dir=dirname(join(root,input))
    while (dir!==root && dirname(dir)!==dir) {
      const file=join(dir,'package.json')
      if (existsSync(file)) {
        const pkg=JSON.parse(readFileSync(file,'utf8'))
        if (pkg.name && pkg.version) {
          const id=pkg.name+'@'+pkg.version
          if (notices.has(id)) break
          const license=readdirSync(dir).find(f=>/^licen[cs]e(\.md|\.txt)?$/i.test(f))
          let text=license?readFileSync(join(dir,license),'utf8'):''
          if (!text && id==='cordis@4.0.0-rc.16') text=read('THIRD_PARTY_NOTICES/cordis-LICENSE').toString()
          if (!text) throw Error('Missing notice for '+id)
          notices.set(id,text)
          break
        }
      }
      dir=dirname(dir)
    }
  }
}

async function bundle(path,notices) {
  const result=await build({absWorkingDir:root,entryPoints:[path],platform:'node',format:'esm',target:'node24',mainFields:['module','main'],
    bundle:true,write:false,minify:true,metafile:true,legalComments:'eof',define:{'import.meta.main':'false','import.meta.unionReleaseVersion':JSON.stringify(release)},
    banner:{js:"import {createRequire as __requireModule} from 'node:module';const require=__requireModule(import.meta.url),__filename=import.meta.filename,__dirname=import.meta.dirname;"},
  })
  collect(result.metafile,notices)
  const bytes=Buffer.from(result.outputFiles[0].contents)
  if (bytes.includes(root)) throw Error('Local build path embedded in '+path)
  return bytes
}

export async function packageGateway({base,nodeLicense,rehearsal=false,signingKey}) {
  if (!nodeLicense || !readFileSync(nodeLicense,'utf8').includes('Copyright Node.js contributors')) {
    throw Error('Provide UNION_NODE_LICENSE for the matching Node runtime')
  }
  if (!process.version.startsWith('v24.')) throw Error('Node 24 required')
  const notices=new Map()
  mkdirSync(base,{mode:0o755})
  for (const dir of ['runtime','bin','licenses']) mkdirSync(join(base,dir))
  copyFileSync(process.execPath,join(base,'runtime/node'))
  copyFileSync(nodeLicense,join(base,'licenses/Node.txt'))
  copyFileSync(join(root,'LICENSE'),join(base,'LICENSE'))
  cpSync(join(root,'packages/gateway-console/public'),join(base,'public'),{recursive:true})
  const put=(path,bytes,mode=0o644)=>writeFileSync(join(base,path),bytes,{mode,flag:'wx'})
  // Retain the 2.0 pages and selectors. The current loader requires a verified
  // manifest and relative script URLs even for the legacy all-in-one archive.
  mkdirSync(join(base,'dist-ui'))
  const assets=Object.entries({'index.html':'text/html','app.js':'text/javascript','style.css':'text/css'}).map(([path,mime])=>{
    let bytes=readFileSync(join(base,'public',path))
    if (path==='index.html') bytes=Buffer.from(bytes.toString('utf8')
      .replace('src="/app.js"','src="./app.js"').replace('href="/style.css"','href="./style.css"'))
    put('dist-ui/'+path,bytes)
    return {path,size:bytes.length,sha256:hash(bytes),contentType:mime+'; charset=utf-8'}
  })
  put('dist-ui/manifest.json',JSON.stringify({
    schemaVersion:1,id:'unigateway.management-ui',kind:'management-ui',version:release,entrypoint:'index.html',
    managementApiCompat:{protocol:'unigateway-management-api',minVersion:1,maxVersion:1,supportedVersions:[1]},
    assets,bundleDigest:computeUiBundleDigest(assets),
  },null,2))
  verifyUiBundle(join(base,'dist-ui'))
  put('README.md',read('scripts/platform/START-HERE.md'))
  put('licenses/Upstream.md',read('THIRD_PARTY_NOTICES.md').toString()
    .replace(/\]\((?!https?:)([^)]+)\)/g,'](https://github.com/Phenol1145/Union/blob/v'+release+'/$1)'))
  put('licenses/KityMinder.txt',read('THIRD_PARTY_NOTICES/kityminder-LICENSE'))
  put('licenses/Pi.txt',read('packages/pi-agent/LICENSE'))
  put('licenses/TypeBox.txt',read('packages/pi-agent/THIRD_PARTY_NOTICES/typebox-LICENSE'))
  put('unigateway',bootstrap,0o755)
  put('UniGateway.command',bootstrap.replace('console.mjs" "$@"','console.mjs" serve --with-ui --open'),0o755)
  put('bin/console.mjs',await bundle('packages/gateway-console/bin/console.mjs',notices))
  put('bin/worker.mjs',await bundle('packages/gateway-supervisor/src/worker.mjs',notices))
  put('bin/recover.mjs',read('packages/gateway-packages/src/recover.mjs'))
  const engines=[
    {id:'unidataengine',approved:data,autoStart:true,probeTimeoutMs:3500,options:{owner:'local',workspace:'local'},
      optionalCapabilities:['lean'],capabilityMap:Object.fromEntries(data.flatMap(pkg=>pkg.operations.map(op=>
        [op.id,op.method==='verifyTorsion'?['library','lean']:['library']])) )},
    {id:'uniflowengine',approved:flow,autoStart:true,probeTimeoutMs:3500,options:{providers:{},flows:{
        ...transferFlows,'cell.book':javascriptFlow({projectId:'local',tensorId:'book'}),
      }},
      capabilityMap:Object.fromEntries(flow.flatMap(pkg=>pkg.operations.map(op=>[op.id,['executor']])))},
  ]
  const files={},packages=[]
  function addPackage(manifest,contents) {
    packages.push({manifest,files:Object.entries(contents).map(([path,bytes])=>{
      const sha256=hash(bytes)
      files[sha256]=bytes.toString('base64')
      return {path,size:bytes.length,sha256,executable:path.startsWith('bin/')}
    })})
  }
  for (const name of ['unistorage-cell-picker','unimap-node-editor']) {
    const dir='examples/'+name+'/'
    const view=JSON.parse(read(dir+'manifest.json'))
    const script=read(dir+'src/view.js')
    const manifest={schemaVersion:1,id:view.id,host:'unidataengine',kind:'frontend',version:view.version,
      platforms:['*'],operations:[],dependencies:{},conflicts:[]}
    addPackage(manifest,{'view.js':script,'manifest.json':Buffer.from(JSON.stringify({...view,sha256:hash(script)},null,2)+'\n')})
  }
  for (const {id} of engines) {
    const entry=await bundle('scripts/platform/runtime/'+(id==='unidataengine'?'data':'flow')+'.mjs',notices)
    const extras=id==='unidataengine'?{
      'lean-toolchain':read('packages/type-kernel/lean-toolchain'),
      'Union/Check.lean':read('packages/type-kernel/Union/Check.lean'),
    }:{'bin/lab-worker.mjs':await bundle('packages/uniflowengine/src/lab-worker.mjs',notices)}
    // Only the test invocation adds a pre-release slot. It is never distributed.
    for (const version of rehearsal?['1.99.0',release]:[release]) {
      const manifest={schemaVersion:1,id,host:id,kind:'runtime',version,
        platforms:[process.platform+'-'+process.arch],operations:[],dependencies:{},conflicts:[]}
      const contents={'bin/entry.mjs':Buffer.concat([entry,Buffer.from('\n// Union '+version+'\n')]),...extras}
      addPackage(manifest,contents)
    }
  }
  const {privateKey,publicKey}=signingKey??generateKeyPairSync('ed25519')
  const payload=JSON.stringify({version:1,packages})
  const catalog={publisher:'union',payload,signature:sign(null,Buffer.from(payload),privateKey).toString('base64')}
  put('offline.json',JSON.stringify({catalog,files}))
  put('config.json',JSON.stringify({keys:{union:publicKey.export({type:'spki',format:'pem'})},
    offline:'./offline.json',engines,
    delegations:{...transferDelegations,
      'flow.runCell.v1':['tensor.resolve.v1','lab.saveResult.v1'],
      'flow.reconcile.v1':[...transferDelegations['flow.reconcile.v1'],'lab.findResult.v1'],
    },
    delegatedOnly:['lab.saveResult.v1',...Object.values(transferDelegations).flat()],
  },null,2))
  put('licenses/Dependencies.txt',[...notices].sort().map(([id,text])=>id+'\n\n'+text).join('\n\n'))
  const listing=readdirSync(base,{recursive:true,withFileTypes:true}).filter(f=>f.isFile())
    .map(f=>relative(base,join(f.parentPath,f.name))).sort()
  put('SHA256SUMS',listing.map(file=>hash(readFileSync(join(base,file)))+'  '+file+'\n').join(''))
}

if (import.meta.main) {
  if (!process.argv[2]) throw Error('Destination directory required')
  const signingKey=process.env.UNION_PUBLISHER_FILE?readPublisher(process.env.UNION_PUBLISHER_FILE):undefined
  await packageGateway({base:resolve(process.argv[2]),nodeLicense:process.env.UNION_NODE_LICENSE,signingKey})
}
