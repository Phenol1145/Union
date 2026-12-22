import { readTensor, tableTensor, type TensorReference } from '@uni/unidataset'
import type { DbKernel } from '../kernels/index.js'

type Version = {
  revision: number
  source: string | null
  snapshot: string | null
  diagnostic: string | null
}

function unpack(version?: Version) {
  return version?.snapshot ? readTensor(JSON.parse(version.snapshot)) : undefined
}

/** One database per workspace. Existing raw tables remain readable, even if they cannot be typed. */
export class TensorStore {
  private readonly db: DbKernel
  private readonly initialize: () => void

  constructor(db: DbKernel, initialize: () => void) {
    this.db = db
    this.initialize = initialize
    if (!db.isClosed()) db.sqlExec(`CREATE TABLE IF NOT EXISTS dataset_tensor_versions (
      table_id TEXT NOT NULL, revision INTEGER NOT NULL, source TEXT, snapshot TEXT, diagnostic TEXT,
      PRIMARY KEY (table_id, revision)
    )`)
  }

  private version(id: string, revision?: number) {
    if (revision !== undefined && (!Number.isSafeInteger(revision) || revision < 1)) {
      throw new Error('INVALID_REVISION')
    }
    return this.db.sqlQuery<Version>(
      'SELECT revision,source,snapshot,diagnostic FROM dataset_tensor_versions WHERE table_id=? ' +
      (revision === undefined ? 'ORDER BY revision DESC LIMIT 1' : 'AND revision=?'),
      revision === undefined ? [id] : [id,revision]
    )[0]
  }

  /** Called inside the dataset transaction, before replacing its original row. */
  record(id: string, source: string | null) {
    const previous = this.version(id)
    if (previous?.source === source || (!previous && source === null)) return
    let revision = (previous?.revision ?? 0) + 1
    let snapshot: string | null = null
    let diagnostic: string | null = null
    if (source !== null) {
      const prior = unpack(previous)
      try {
        const data = JSON.parse(source)
        if ((data.meta?.id ?? data.id ?? id) !== id) throw new TypeError('WRONG_TABLE')
        // Dataset versions and tensor history advance independently on a restore or a re-import.
        if (!previous && data.payload && Number.isSafeInteger(data.meta?.version) && data.meta.version > 0) {
          revision = data.meta.version
        }
        const input = data.payload ? { ...data, meta: { ...data.meta, id, version: revision } } : { ...data, id }
        const tensor = tableTensor(input, prior)
        snapshot = JSON.stringify({ ...tensor.toJSON(), revision })
      } catch (error) {
        if (!(error instanceof TypeError || error instanceof SyntaxError)) throw error
        diagnostic = /^[A-Z_]+$/.test(error.message) ? error.message : 'INVALID_TABLE'
      }
    } else diagnostic = 'DELETED'
    this.db.sqlExec(
      'INSERT INTO dataset_tensor_versions(table_id,revision,source,snapshot,diagnostic) VALUES(?,?,?,?,?)',
      [id,revision,source,snapshot,diagnostic]
    )
  }

  /** Bring forward the pre-upgrade table, including a change made with an older editor. */
  sync(id: string) {
    const row = this.db.sqlQuery<{json:string}>("SELECT json FROM datasets WHERE category='tables' AND id=?", [id])[0]
    this.record(id, row?.json ?? null)
  }

  private lookup(id: string, revision?: number) {
    this.initialize()
    return this.db.transaction(() => {
      this.sync(id)
      return this.version(id, revision)
    })
  }

  read(id: string, revision?: number) { return unpack(this.lookup(id, revision)) }
  diagnostic(id: string) { return this.lookup(id)?.diagnostic }
  original(id: string, revision: number, expected: number) {
    if (this.lookup(id)?.revision !== expected) throw new Error('STALE_REVISION')
    const source = this.version(id, revision)?.source
    if (!source) throw new Error('MISSING_TABLE')
    return JSON.parse(source)
  }

  resolve(ref: TensorReference) {
    const tensor = this.read(ref.tensorId, ref.revision === 'live' ? undefined : ref.revision)
    const cell = tensor?.resolve(ref)
    if (!cell || !tensor) return undefined
    return {
      tensorId: tensor.id, elementId: cell.id, revision: tensor.revision, value: cell.value,
      ...(cell.format && { format: cell.format }),
    }
  }
}
