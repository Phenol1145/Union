import { readTensor, type TensorReference } from '@uni/unidataset'
import type { IDbKernel } from '../kernels/index.js'
import { AlgorithmCatalog } from './catalog.js'
import { buildAlgorithmIndex, tensorId, type AlgorithmView } from './indexes.js'

/**
 * Derived, versioned OrderedTensors. Separate from editable TableDB rows so
 * table migration and synchronization cannot overwrite a multi-axis index.
 * The trusted host selects the authorized account. No account means public views only.
 */
export class AlgorithmTensorStore {
  private readonly catalog: AlgorithmCatalog
  private readonly ids = new Map<AlgorithmView, string>()
  private readonly db: IDbKernel
  private readonly accountId?: string

  constructor(db: IDbKernel, workspace: string, accountId?: string) {
    this.db = db
    this.accountId = accountId
    this.catalog = new AlgorithmCatalog(db,workspace)
    for (const view of ['topic','difficulty','contest','progress'] as const) {
      if (view !== 'progress' || accountId !== undefined) this.ids.set(view,tensorId(workspace,view,accountId))
    }
    db.sqlExec(`CREATE TABLE IF NOT EXISTS algorithm_tensor_versions (
      tensor_id TEXT NOT NULL, revision INTEGER NOT NULL, snapshot TEXT NOT NULL,
      PRIMARY KEY(tensor_id,revision)
    )`)
  }

  rebuild(expectedRevision: number) {
    if (this.catalog.head() !== expectedRevision) throw new Error('STALE_HEAD')
    if (!expectedRevision) throw new Error('EMPTY_CATALOG')
    const index = buildAlgorithmIndex(this.catalog.read(expectedRevision),this.accountId)
    const tensors = [index.byTopic,index.byDifficulty,index.byContest]
    if (this.accountId !== undefined) tensors.push(index.byProgress)
    const rows = tensors.map(tensor => [tensor.id,tensor.revision,JSON.stringify(tensor)])
    this.db.transaction(() => {
      if (this.catalog.head() !== expectedRevision) throw new Error('STALE_HEAD')
      for (const row of rows) {
        this.db.sqlExec(`INSERT INTO algorithm_tensor_versions(tensor_id,revision,snapshot)
          VALUES(?,?,?) ON CONFLICT(tensor_id,revision) DO NOTHING`,row)
      }
    })
    return index
  }

  /** Live never falls back to a previously indexed graph revision. */
  read(view: AlgorithmView, revision = this.catalog.head()) {
    const id = this.ids.get(view)
    if (!id || !Number.isSafeInteger(revision) || revision <= 0) return undefined
    const [row] = this.db.sqlQuery<{snapshot:string}>(
      'SELECT snapshot FROM algorithm_tensor_versions WHERE tensor_id=? AND revision=?',[id,revision])
    if (!row) return undefined
    const tensor = readTensor(JSON.parse(row.snapshot))
    if (tensor.id !== id || tensor.revision !== revision) throw new Error('INVALID_ALGORITHM_TENSOR')
    return tensor
  }

  resolve(ref: TensorReference) {
    for (const [view,id] of this.ids) {
      if (ref.tensorId !== id) continue
      const tensor = this.read(view,ref.revision === 'live' ? undefined : ref.revision)
      const cell = tensor?.resolve(ref)
      if (cell && tensor) return {tensorId:id,elementId:cell.id,revision:tensor.revision,value:cell.value}
    }
  }
}
