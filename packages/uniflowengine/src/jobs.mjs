import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { ContractError } from '@uni/platform-contracts'

export function fail(code, path) {
  throw new ContractError(code, path, '无法处理工作流任务')
}

export function snapshot(row) {
  const { operationId, jobId, flowId, projectId, status, receiptId, resultRef, reason } = row
  const progress = status === 'queued' ? 0 : ['running','unknown'].includes(status) ? 50 : 100
  return {
    operationId, jobId, flowId, projectId, status, progress,
    ...(receiptId && { receiptId }), ...(resultRef && { resultRef }), ...(reason && { reason }),
  }
}

// A job file belongs to one running host. Hold the SQLite lock across transactions,
// so a second host cannot mistake live claims for interrupted work.
export function openJobs(dbPath) {
  const db = new DatabaseSync(dbPath)
  function transaction(change) {
    db.exec('BEGIN IMMEDIATE')
    try {
      const result = change()
      db.exec('COMMIT')
      return result
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }
  function get(operationId) {
    return db.prepare('SELECT * FROM flow_jobs WHERE operationId=?').get(operationId)
  }
  function record(operationId) {
    const row = get(operationId)
    db.prepare(`INSERT INTO flow_audit
      (userId,workspaceId,taskId,traceId,flowId,jobId,operationId,projectId,status,receiptId,reason,changedAt)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run(row.userId,row.workspaceId,row.taskId,row.traceId,
      row.flowId,row.jobId,row.operationId,row.projectId,row.status,row.receiptId,row.reason,Date.now())
    return row
  }
  function update(operationId,traceId,status,{ receiptId=null,resultRef=null,reason=null }={}) {
    db.prepare(`UPDATE flow_jobs SET status=?,traceId=?,receiptId=?,resultRef=?,reason=?
      WHERE operationId=?`).run(status,traceId,receiptId,resultRef,reason,operationId)
    return record(operationId)
  }
  try {
    db.exec(`PRAGMA locking_mode=EXCLUSIVE;
      PRAGMA synchronous=FULL;
      CREATE TABLE IF NOT EXISTS flow_jobs (
        operationId TEXT PRIMARY KEY, jobId TEXT UNIQUE NOT NULL, userId TEXT NOT NULL,
        workspaceId TEXT NOT NULL, taskId TEXT NOT NULL, traceId TEXT NOT NULL, flowId TEXT NOT NULL,
        projectId TEXT NOT NULL, revision TEXT NOT NULL, inputRef TEXT NOT NULL, binding TEXT NOT NULL,
        status TEXT NOT NULL, receiptId TEXT, resultRef TEXT, reason TEXT
      );
      CREATE TABLE IF NOT EXISTS flow_audit (
        userId TEXT, workspaceId TEXT, taskId TEXT, traceId TEXT, flowId TEXT, jobId TEXT,
        operationId TEXT, projectId TEXT, status TEXT, receiptId TEXT, reason TEXT, changedAt INTEGER
      )`)
    transaction(() => {
      const interrupted = db.prepare("SELECT operationId,traceId FROM flow_jobs WHERE status='running'").all()
      for (const row of interrupted) update(row.operationId,row.traceId,'unknown',{reason:'restart'})
    })
  } catch (error) {
    db.close()
    throw error
  }
  return {
    close:()=>db.close(),
    access(method, p, ctx, flows) {
      const {userId,workspaceId,taskId,traceId} = ctx
      const {operationId,flowId,projectId,revision,inputRef} = p
      const row = get(operationId)
      if (row && (row.userId !== userId || row.workspaceId !== workspaceId || row.taskId !== taskId)) {
        fail('FORBIDDEN','scope')
      }
      if (!row && method !== 'submit') fail('NOT_FOUND','operationId')
      const flow = flows.get(row?.flowId ?? flowId)
      if (!flow || flow.projectId !== (row?.projectId ?? projectId)) fail('FORBIDDEN','projectId')
      if (method === 'submit') {
        if (row) {
          if (flowId !== row.flowId || projectId !== row.projectId || revision !== row.revision ||
              inputRef !== row.inputRef) fail('CONFLICT','operationId')
        } else {
          return transaction(() => {
            db.prepare(`INSERT INTO flow_jobs
              (operationId,jobId,userId,workspaceId,taskId,traceId,flowId,projectId,revision,inputRef,binding,status)
              VALUES (?,?,?,?,?,?,?,?,?,?,?,'queued')`).run(operationId,randomUUID(),userId,workspaceId,taskId,
              traceId,flowId,projectId,revision,inputRef,flow.binding)
            return record(operationId)
          })
        }
      }
      if (row.binding !== flow.binding && ['run','runCell','reconcile'].includes(method)) fail('CONFLICT','flowId')
      return row
    },
    // No await between inspecting a state and changing it. The only asynchronous
    // boundary is the external operation, after the running claim is durable.
    change(row,ctx,status,details) {
      return transaction(() => update(row.operationId,ctx.traceId,status,details))
    },
  }
}
