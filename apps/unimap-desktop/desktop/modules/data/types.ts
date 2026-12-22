import type {
  Dataset,
  MindMapDocument,
  MindMapNode,
  PolymorphicProjection,
  TableCellType,
} from '@/types'
import type { BasicType, BasicValue } from '@uni/unidataset/medium'
import type { ConflictDraftRecord } from '@/services/offlineMigration'

export const DATA_BATCH_MODULE_IDS = [
  'unistorage',
  'unidata',
  'unimap',
  'unidit',
] as const

export type DataBatchModuleId = (typeof DATA_BATCH_MODULE_IDS)[number]

export type RevisionMode = 'live' | 'frozen'

export interface StorageCellRecord {
  readonly cellKey: string
  readonly tensorId: string
  readonly datasetId: string
  readonly datasetName: string
  readonly rowId: string
  readonly columnId: string
  readonly columnName: string
  readonly elementId: string
  readonly revision: number
  readonly rawText: string
  readonly valueType: BasicType
  readonly basicValue: BasicValue
  readonly cellType?: TableCellType
  readonly pointerUri: string
  readonly livePointer: string
  readonly frozenPointer: string
}

export interface RevisionPointerRef {
  readonly raw: string
  readonly baseUri: string
  readonly protocol: 'unidataset' | 'unimap' | 'unidoc'
  readonly kind: string
  readonly datasetId?: string
  readonly docId?: string
  readonly rowId?: string
  readonly columnId?: string
  readonly nodeId?: string
  readonly elementId?: string
  readonly mode: RevisionMode
  readonly revision?: number
}

export interface ResolvedRevisionPointer {
  readonly pointer: RevisionPointerRef
  readonly status: 'resolved' | 'frozen-cached' | 'stale' | 'broken' | 'not-found'
  readonly mode: RevisionMode
  readonly sourceRevision?: number
  readonly pinnedRevision?: number
  readonly value?: string
  readonly valueType?: BasicType
  readonly cellType?: TableCellType
  readonly nodeText?: string
  readonly reason?: string
}

export interface AbstractSliceCell {
  readonly order: number
  readonly tensorId: string
  readonly datasetId: string
  readonly elementId: string
  readonly requestedMode: RevisionMode
  readonly revision: number
  readonly rawText: string
  readonly valueType: BasicType
  readonly cellType?: TableCellType
  readonly pointerUri: string
  readonly revisionPointer: string
}

export interface AbstractSliceSelection {
  readonly sliceId: string
  readonly workspaceId: string
  readonly createdAt: number
  readonly cells: readonly AbstractSliceCell[]
}

export type UniqueArtifactTarget = 'um' | 'html' | 'svg'

export type UniqueLossCode = 'formula.source' | 'code.layout'

export interface UniqueArtifactLoss {
  readonly key: string
  readonly code: UniqueLossCode
  readonly reason: string
  readonly replacement: string
  readonly confirmed: boolean
}

export interface UniqueArtifactReceipt {
  readonly tensorId: string
  readonly elementId: string
  readonly revision: number
  readonly mode: RevisionMode
  readonly pointerUri: string
}

export interface UniqueArtifactPackage {
  readonly artifactId: string
  readonly target: UniqueArtifactTarget
  readonly content: string
  readonly digest: string
  readonly losses: readonly UniqueArtifactLoss[]
  readonly receipts: readonly UniqueArtifactReceipt[]
  readonly includeSource: boolean
  readonly createdAt: number
}

export interface ReopenedUniqueNode {
  readonly id: string
  readonly kind: 'code' | 'formula' | 'text' | BasicType
  readonly text: string
  readonly language?: string
  readonly valueType?: BasicType
  readonly note?: string
}

export interface ReopenedUniqueArtifact {
  readonly target: UniqueArtifactTarget
  readonly artifactId: string
  readonly digest: string
  readonly offlineVerified: true
  readonly title: string
  readonly nodes: readonly ReopenedUniqueNode[]
}

export interface WritebackPreview {
  readonly operationId: string
  readonly artifactId: string
  readonly artifactDigest: string
  readonly nodeId: string
  readonly targetDatasetId: string
  readonly targetRowId: string
  readonly targetColumnId: string
  readonly targetElementId: string
  readonly baseRevision: number
  readonly proposedValue: string
  readonly valueType: BasicType
  readonly cellType?: TableCellType
  readonly createdAt: number
}

export interface WritebackCommitResult {
  readonly committed: true
  readonly operationId: string
  readonly targetDatasetId: string
  readonly newRevision: number
  readonly writtenValue: string
  readonly targetDigest: string
}

export interface WritebackCancelResult {
  readonly cancelled: true
  readonly operationId: string
  readonly targetUnchanged: true
  readonly preservedDraft: ConflictDraftRecord
}

export type UniditFieldType =
  | 'string'
  | 'int'
  | 'real'
  | 'bool'
  | 'date'
  | 'null'
  | 'pointer'

export interface UniditTypedField {
  readonly role: string
  readonly label: string
  readonly fieldType: UniditFieldType
  readonly value: string | number | boolean | null
  readonly rawInput: string
  readonly pointerRef?: RevisionPointerRef
  readonly required?: boolean
}

export interface UniditTypedFieldRecord {
  readonly typeId: string
  readonly typeName: string
  readonly revision: number
  readonly updatedAt: number
  readonly fields: readonly UniditTypedField[]
}

export interface MapBindingOverview {
  readonly docId: string
  readonly nodeId: string
  readonly nodeText: string
  readonly pointerRef?: {
    readonly pointerId: string
    readonly projection: PolymorphicProjection
  }
  readonly tableView?: {
    readonly datasetId: string
    readonly rowIds: readonly string[]
    readonly columnIds: readonly string[]
    readonly revision?: number
    readonly mode: RevisionMode
    readonly resolvedStatus: ResolvedRevisionPointer['status']
  }
}

export interface DataWorkbenchDatasetAdapter {
  getDataset(datasetId: string): Dataset | undefined
  listDatasets(): readonly Dataset[]
  saveDataset(dataset: Dataset): Promise<void> | void
}

export interface DataWorkbenchDocumentAdapter {
  getDocument(docId: string): MindMapDocument | undefined
  listDocuments(): readonly MindMapDocument[]
  saveDocument(doc: MindMapDocument): Promise<void> | void
}

export interface DataModuleViewContext {
  readonly moduleId: DataBatchModuleId
  readonly extensionId: string
  readonly activeWorkspaceId: string
  readonly gatewayConnected: boolean
  readonly hostKind: 'standalone-workbench'
}

export interface DataModuleSelectionPayload {
  readonly moduleId: DataBatchModuleId
  readonly kind: string
  readonly itemIds: readonly string[]
  readonly primaryId?: string
}

export function isMindMapNodeCode(node: MindMapNode): boolean {
  return Boolean(node.data?.code)
}
