/** A reattachable cell submission. The worker and data sessions remain in the trusted host. */
export interface LabTaskSession {
  call(request:{ns:string;method:string;params:Record<string,unknown>}): Promise<unknown>
}
export interface LabCellRef {
  projectId:string
  tensorId:string
  elementId:string
  revision:number
  operationId:string
}
export interface LabTask {
  jobId:string
  operationId:string
  status:'queued'|'running'|'unknown'|'committed'|'rejected'|'cancelled'
  progress:number
  reason?:string
  receiptId?:string
}
export interface LabExecutionOutput {
  status:'committed'
  tensorId:string
  elementId:string
  revision:number
  receiptId:string
  stdout:string
  stderr:string
  exitCode:number
}
export function createLabTasks(session: LabTaskSession) {
  const task = (method:string,params:Record<string,unknown>) =>
    session.call({ns:'flow',method,params}) as Promise<LabTask>
  return {
    async submit({projectId,tensorId,elementId,revision,operationId}: LabCellRef) {
      if (!Number.isSafeInteger(revision) || revision<1) throw new Error('需要固定的代码修订号')
      return task('submit',{projectId,flowId:'cell.'+tensorId,inputRef:elementId,revision:String(revision),operationId})
    },
    status:(operationId:string)=>task('status',{operationId}),
    cancel:(operationId:string)=>task('cancel',{operationId}),
    reconcile:(operationId:string)=>task('reconcile',{operationId}),
    result:({projectId,operationId}:Pick<LabCellRef,'projectId'|'operationId'>)=>
      session.call({ns:'lab',method:'findResult',params:{projectId,operationId}}) as
        Promise<LabExecutionOutput|{status:'unknown'}>,
  }
}
