import type { DbKernel } from '../kernels/index.js'

export interface DocumentKey { category: 'tables' | 'graphs'; id: string }
interface DatasetEvent extends DocumentKey {
  cursor: number
  revision: number
  agentId: string
  action: string
  ts: number
  taskId: string | null
  outcome: string
  expectedRevision: number | null
}

/**
 * A revision is created by SQLite itself, including local edits, restores and
 * deletes. Failed operations are audited without advancing the revision.
 * Installed only when the library is used by an authenticated agent.
 */
export class AgentJournal {
  constructor(readonly db: DbKernel) {
    db.transaction(() => {
      db.sqlExec(`CREATE TABLE IF NOT EXISTS dataset_agent_events (
        cursor INTEGER PRIMARY KEY AUTOINCREMENT, category TEXT NOT NULL, id TEXT NOT NULL,
        revision INTEGER NOT NULL, agentId TEXT NOT NULL, action TEXT NOT NULL, ts INTEGER NOT NULL,
        taskId TEXT, outcome TEXT NOT NULL, expectedRevision INTEGER
      )`)
      db.sqlExec(`CREATE UNIQUE INDEX IF NOT EXISTS dataset_agent_version ON dataset_agent_events
        (category,id,revision) WHERE outcome='applied'`)
      db.sqlExec(`CREATE INDEX IF NOT EXISTS dataset_agent_cursor ON dataset_agent_events(category,id,cursor)`)
      db.sqlExec(`INSERT INTO dataset_agent_events(category,id,revision,agentId,action,ts,outcome)
        SELECT category,id,1,'local','baseline',updated_at,'applied' FROM datasets d
        WHERE category IN ('tables','graphs') AND NOT EXISTS (
          SELECT 1 FROM dataset_agent_events e WHERE e.category=d.category AND e.id=d.id AND e.outcome='applied'
        )`)
      for (const operation of ['INSERT','UPDATE','DELETE']) {
        const row = operation === 'DELETE' ? 'OLD' : 'NEW'
        db.sqlExec(`CREATE TRIGGER IF NOT EXISTS dataset_agent_${operation} AFTER ${operation} ON datasets
          WHEN ${row}.category IN ('tables','graphs') BEGIN
            INSERT INTO dataset_agent_events(category,id,revision,agentId,action,ts,outcome)
            VALUES (${row}.category,${row}.id,1+COALESCE((
              SELECT MAX(revision) FROM dataset_agent_events WHERE outcome='applied'
              AND category=${row}.category AND id=${row}.id
            ),0),'local','${operation.toLowerCase()}',CAST(unixepoch('subsec')*1000 AS INTEGER),'applied');
          END`)
      }
    })
  }

  revision({category,id}:DocumentKey) {
    return this.db.sqlQuery<{rev:number}>(`SELECT COALESCE(MAX(revision),0) AS rev FROM dataset_agent_events
      WHERE category=? AND id=? AND outcome='applied'`,[category,id])[0].rev
  }

  attribute(key:DocumentKey, expected:number, agent:string, action:string, taskId?:string) {
    const revision = expected+1
    const result = this.db.sqlExec(`UPDATE dataset_agent_events SET agentId=?,action=?,taskId=?,expectedRevision=?
      WHERE category=? AND id=? AND revision=? AND outcome='applied' AND agentId='local'`,
      [agent,action,taskId ?? null,expected,key.category,key.id,revision])
    if (result.changes !== 1) throw new Error('Missing dataset write receipt')
    return revision
  }

  record(key:DocumentKey, agent:string, action:string, outcome:string, expected?:number) {
    this.db.sqlExec(`INSERT INTO dataset_agent_events(category,id,revision,agentId,action,ts,outcome,expectedRevision)
      VALUES (?,?,?,?,?,?,?,?)`,[key.category,key.id,this.revision(key),agent,action,Date.now(),outcome,expected ?? null])
  }

  page(key:DocumentKey, after:number, limit:number, audit:boolean, taskIds?:string[]) {
    const rows = this.db.sqlQuery<DatasetEvent>(`SELECT * FROM dataset_agent_events
      WHERE category=? AND id=? AND cursor>? ${audit ? '' : "AND outcome='applied'"}
      ORDER BY cursor LIMIT ?`,[key.category,key.id,after,limit])
    const events = rows.map(({taskId,...row}) => taskId && taskIds?.includes(taskId) ? {...row,taskId} : row)
    return {events,cursor:events.at(-1)?.cursor ?? after,revision:this.revision(key)}
  }
}
