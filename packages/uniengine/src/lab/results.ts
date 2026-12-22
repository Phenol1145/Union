import {randomUUID} from 'node:crypto'
import type {EnginePlugin} from '@uni/engine-host'
import {ContractError,validateManifest} from '@uni/platform-contracts'
import type {KernelDatasetStore} from '../dataset/store.js'

const string = {type:'string'} as const
const integer = {type:'integer'} as const
const key = {operationId:string,projectId:string}
const data = {tensorId:string,elementId:string,revision:integer,stdout:string,stderr:string,exitCode:integer}
const receipt = {status:string,receiptId:string,resultRef:string,reason:string}
export const labResultsManifest = validateManifest({
  schemaVersion:1,id:'lab.results',version:'1.0.0',host:'unidataengine',kind:'plugin',
  platforms:['*'],dependencies:{},conflicts:[],
  operations:['saveResult','findResult'].map(method=>{
    const save = method==='saveResult'
    const properties = save ? {...key,...data} : key
    return {
      id:'lab.'+method+'.v1',provider:'lab.results',contractVersion:'1.0.0',ns:'lab',method,mode:'sync',
      permissions:[save?'write':'read'],entries:save?['workflow']:['workflow','vscode','mcp'],
      input:{type:'object',properties,required:Object.keys(properties)},
      output:{type:'object',properties:save?receipt:{...receipt,...data},required:['status']},
    }
  }),
})

type Owner = {userId:string;workspaceId:string;taskId:string;projectId:string}
type RecordKey = {operationId:string;projectId:string}
type Cell = {tensorId:string;elementId:string;revision:number}
type Output = Cell & {stdout:string;stderr:string;exitCode:number}
type Stored = Output & Owner & RecordKey & {receiptId:string}

export function createLabResultsPlugin(options:{
  store:KernelDatasetStore
  workspace:string
  authorize:(selection:Owner & Cell)=>boolean
}):EnginePlugin {
  const {store,workspace,authorize} = options
  const {db} = store.kernels
  return {
    manifest:labResultsManifest,
    setup() {
      db.sqlExec(`CREATE TABLE IF NOT EXISTS lab_results (
        operationId TEXT PRIMARY KEY, projectId TEXT NOT NULL, receiptId TEXT UNIQUE NOT NULL,
        userId TEXT NOT NULL, workspaceId TEXT NOT NULL, taskId TEXT NOT NULL, tensorId TEXT NOT NULL,
        elementId TEXT NOT NULL, revision INTEGER NOT NULL, stdout TEXT NOT NULL, stderr TEXT NOT NULL,
        exitCode INTEGER NOT NULL
      )`)
      return (op,p,ctx)=>{
        const {userId,workspaceId,taskId} = ctx
        const {operationId,projectId} = p as RecordKey
        const denied = new ContractError('FORBIDDEN','selection','无权访问此代码单元格的执行结果')
        if (!taskId || workspaceId!==workspace) throw denied
        const owner = {userId,workspaceId,taskId,projectId}
        return db.transaction(()=>{
          const row = db.sqlQuery<Stored>('SELECT * FROM lab_results WHERE operationId=?',[operationId])[0]
          if (row) {
            const {tensorId,elementId,revision,stdout,stderr,exitCode,receiptId} = row
            if (userId!==row.userId || workspaceId!==row.workspaceId || taskId!==row.taskId ||
                projectId!==row.projectId || !authorize({...owner,tensorId,elementId,revision})) throw denied
            if (op.method==='findResult') return {
              status:'committed',receiptId,resultRef:receiptId,tensorId,elementId,revision,stdout,stderr,exitCode,
            }
            if (Object.keys(data).some(k=>p[k]!==row[k as keyof Output])) {
              throw new ContractError('CONFLICT','operationId','结果与原回执不一致')
            }
            return {status:'committed',receiptId,resultRef:receiptId}
          }
          if (op.method==='findResult') return {status:'unknown'}
          const {tensorId,elementId,revision,stdout,stderr,exitCode} = p as Output
          if (!authorize({...owner,tensorId,elementId,revision})) throw denied
          if (revision<1 || Buffer.byteLength(stdout)+Buffer.byteLength(stderr)>65536) {
            throw new ContractError('INVALID_PARAMS','result','无效的输出或修订')
          }
          const live = store.tensors.resolve({tensorId,elementId,revision:'live'})
          if (!live || live.revision!==revision || live.format?.kind!=='code') {
            return {status:'rejected',reason:'source-changed'}
          }
          ctx.signal.throwIfAborted()
          const receiptId = randomUUID()
          db.sqlExec(`INSERT INTO lab_results
            (operationId,projectId,receiptId,userId,workspaceId,taskId,tensorId,elementId,revision,stdout,stderr,exitCode)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,[operationId,projectId,receiptId,userId,workspaceId,taskId,
            tensorId,elementId,revision,stdout,stderr,exitCode])
          return {status:'committed',receiptId,resultRef:receiptId}
        })
      }
    },
  }
}
