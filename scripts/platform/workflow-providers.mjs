// Integration of the limited operations from #16 and #17. One installation per approved workspace and task.
import { AsyncLocalStorage } from 'node:async_hooks'
import { join } from 'node:path'
import { ContractError, validateManifest } from '../../packages/platform-contracts/dist/index.js'
import { createEngineKernels } from '../../packages/uniengine/dist/kernels/index.js'
import { SearchSubengine } from '../../packages/uniengine/dist/search/index.js'
import { createFlowTransport } from '../../packages/uniflowengine/src/network.mjs'

const text = {type:'string'}, integer = {type:'integer'}
const list = items => ({type:'array',items})
const object = properties => ({type:'object',properties,required:Object.keys(properties)})
const ref = {id:text,version:text}
const choice = {id:text,revision:text}
const row = {...ref,title:text,source:text,text,page:integer}
const operation = {operation:text}
const board = {title:text,width:integer,height:integer}
const clock = object({...operation,status:text,progress:integer})
const all = ['vscode','workflow','mcp']

function action(method, permissions, input, output, entries=all, mode='sync') {
  return { method, permissions, input:object(input), output, entries, mode, contractVersion:'1.0.0' }
}
const actions = {
  unisearch:[
    action('query',['network','write'],{query:text},object({eventId:text,results:list(object({title:text,url:text}))}),['workflow']),
    action('capture',['network','read','write'],{eventId:text,url:text},
      object({...choice,title:text,kind:text,digest:text,status:text}),['workflow']),
  ],
  unidata:[
    action('import',['read','write'],choice,object({id:text,resourceId:text,revision:text})),
    action('rows',['read'],{query:text},list(object(row))),
  ],
  unidit:[
    action('fields',['read'],ref,object({text,selection:text,
      slots:list(object({role:text,label:text,valueType:text,multiplicity:text}))})),
  ],
  unipapers:[action('annotate',['read','write'],{selection:text,text},object(ref))],
  unianki:[action('card',['read','write'],{selection:text,front:text,back:text},object(ref))],
  unioffice:[action('csv',['read'],ref,object({raw:text,filename:text,mime:text,sha256:text,source:text,losses:list(text)}))],
  unidesign:[
    action('save',['write'],{...operation,...board},object(board)),
    action('svg',['read'],operation,object({svg:text,sha256:text})),
  ],
  unichem:[action('measure',['read','write'],{...operation,sample:text,a:integer,b:integer},
    object({distance:{type:'number'},labels:list(text)}))],
  unitime:[
    action('start',['write'],{...operation,title:text,seconds:integer},clock,all,'task'),
    action('status',['read'],operation,clock),
    action('cancel',['write'],operation,clock),
  ],
  unimanager:[action('create',['write'],{...operation,title:text},object({title:text,issueId:text,identifier:text}))],
}

export const viewManifests = Object.freeze(Object.entries(actions).map(([ns,operations]) => {
  const id = 'desk.' + ns
  return validateManifest({
    schemaVersion:1,id,version:'1.0.0',kind:'plugin',host:'unidataengine',platforms:['*'],dependencies:{},conflicts:[],
    operations:operations.map(op=>({...op,id:ns+'.'+op.method+'.v1',provider:id,ns})),
  })
}))

export const viewDelegations = {
  'unisearch.query.v1':['flow.network.request.v1'],
  'unisearch.capture.v1':['flow.network.request.v1','storage.resources.ingestWeb'],
  'unidata.import.v1':['storage.resources.snapshot','storage.resources.select'],
}

function deny() { throw new ContractError('FORBIDDEN','scope','工作台操作未获授权') }
function notFound() { throw new ContractError('NOT_FOUND','capability','工作台能力不可用') }
function storage(ctx,method,params) {
  return ctx.call({ns:'storage.resources',method,contractVersion:'1.0.0',params},[method==='ingestWeb'?'write':'read'])
}

// The data host supplies the provider's public origin and prefix. The gateway binds every
// request to the parent context. No session is opened on behalf of the user.
function webSearch({directory,provider},api) {
  if (!provider) return { query:notFound, capture:notFound }
  const calls = new AsyncLocalStorage()
  const transport = createFlowTransport({
    routes:{search:provider},
    open() {
      const context = calls.getStore()
      if (!context) deny()
      return { call:request=>context.call({...request,contractVersion:'1.0.0'},['network']), close() {} }
    },
  })
  const kernels = createEngineKernels({
    vaultRoot:join(directory,'captures'), dbPath:join(directory,'captures.sqlite'),webPolicy:{transport},
  })
  const search = new SearchSubengine({kernels,defaultProvider:'searxng',searxngUrl:provider.origin+provider.prefix})
  api.onDispose(async () => {
    try { await search.dispose() } finally { calls.disable(); kernels.dispose() }
  })
  return {
    async query({query},ctx) {
      const page = await calls.run(ctx,()=>search.query({q:query,limit:10}))
      return { eventId:page.eventId,results:page.results.map(({title,url})=>({title,url})) }
    },
    async capture({eventId,url},ctx) {
      await calls.run(ctx,()=>search.capture({eventId,url}))
      const [snapshot] = kernels.db.sqlQuery('SELECT raw FROM search_captures WHERE url=?',[url])
      if (!snapshot) notFound()
      return storage(ctx,'ingestWeb',{url,html:snapshot.raw})
    },
  }
}

const reference = ({id,version})=>({id,version})
function watch({operation,kind,status,progress}) {
  if (kind!=='time') deny()
  return {operation,status,progress}
}

export function createViewPlugins(options) {
  const { research, professional, authorize } = options
  function submit(kind,p) {
    const job = professional.submit({kind,...p})
    if (job.status!=='succeeded') throw new ContractError('CONFLICT','job','专业操作无法完成')
    return job.result
  }
  const handlers = {
    unidata:{
      async import({id,revision},ctx) {
        const snapshot = await storage(ctx,'snapshot',{id,revision})
        if (snapshot.kind!=='web') deny()
        const selection = await storage(ctx,'select',{id,revision,fields:['title','body']})
        if (ctx.signal.aborted) deny()
        const [title,body] = selection.values
        return research.importCaptured({resourceId:id, revision, url:snapshot.source, title:title.value, text:body.value})
      },
      rows:p=>research.search(p.query),
    },
    unidit:{fields(p) {
      const {text,selection,slots} = research.select(p)
      return {text,selection,slots}
    }},
    unipapers:{annotate:p=>reference(research.annotate(p))},
    unianki:{card:async p=>reference(await research.makeCard(p))},
    unioffice:{csv:p=>research.export(p)},
    unidesign:{save:p=>submit('design',p),svg:p=>professional.exportSvg(p)},
    unichem:{measure:p=>submit('chem',p)},
    unitime:{
      start:p=>watch(professional.submit({kind:'time',...p})),
      status:p=>watch(professional.status(p)),
      cancel(p) { watch(professional.status(p)); return watch(professional.cancel(p)) },
    },
    unimanager:{create:p=>submit('manager',p)},
  }
  return viewManifests.map(manifest=>({
    manifest,
    setup(api) {
      const ns = manifest.operations[0].ns
      const methods = ns==='unisearch' ? webSearch(options,api) : handlers[ns]
      return async (op,params,ctx) => {
        if (authorize({userId:ctx.userId,workspaceId:ctx.workspaceId,taskId:ctx.taskId})!==true) deny()
        try { return await methods[op.method](params,ctx) }
        catch (error) {
          if (error instanceof ContractError) throw error
          const code = {INVALID_INPUT:'INVALID_PARAMS',INVALID_SELECTION:'FORBIDDEN',STALE_SOURCE:'CONFLICT',
            OPERATION_CONFLICT:'CONFLICT',NOT_FOUND:'NOT_FOUND'}[error.code]
          throw new ContractError(code || 'INTERNAL','operation','工作台操作未完成')
        }
      }
    },
  }))
}
