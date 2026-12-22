import { ContractError, validateManifest } from '../../../packages/platform-contracts/dist/index.js'

const text={type:'string'},integer={type:'integer'}
const record=properties=>({type:'object',properties,required:Object.keys(properties)})
export const bookManifest=validateManifest({
  schemaVersion:1,id:'abstract.book',host:'unidataengine',version:'1.0.0',kind:'plugin',
  platforms:['*'],dependencies:{},conflicts:[],
  operations:[{
    id:'book.save.v1',provider:'abstract.book',ns:'abstract.book',method:'save',contractVersion:'1.0.0',
    permissions:['write'],entries:['workflow','vscode','mcp'],mode:'sync',
    input:record({source:text,expectedRevision:integer}),
    output:record({tensorId:text,elementId:text,revision:integer}),
  }],
})

// A single versioned scratch cell for the portable, single-workspace profile.
// Saving it never submits a task, and the client cannot choose a path or interpreter.
export function createBookPlugin({store,authorize}) {
  return {manifest:bookManifest,setup:()=> (_op,{source,expectedRevision},actor)=>{
    if (!authorize(actor) || !actor.taskId) throw new ContractError('FORBIDDEN','book','无法访问代码格')
    if (Buffer.byteLength(source)>65536 || expectedRevision<0) {
      throw new ContractError('INVALID_PARAMS','source','源码或修订无效')
    }
    return store.kernels.db.transaction(()=>{
      const previous=store.tensors.read('book')
      if ((previous?.revision??0)!==expectedRevision || store.tensors.diagnostic('book')) {
        throw new ContractError('CONFLICT','expectedRevision','代码格已更改')
      }
      store.save('tables','book',{
        id:'book',name:'UniLab',columns:[{id:'a',name:'Code'}],
        rows:[{id:'r',cells:{a:source},cellTypes:{a:{kind:'code',language:'javascript'}}}],
      },{skipFileMirror:true})
      const table=store.tensors.read('book')
      return table.ref(table.at(0,0).id,'pinned')
    })
  }}
}
