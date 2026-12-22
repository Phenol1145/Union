/**
 * Uni- Universal Shared Dataset Hub (unidataset)
 * Core standardized types & schema specifications
 */

export type DatasetCategory =
  | 'tables'
  | 'graphs'
  | 'code'
  | 'literature'
  | 'docs'
  | 'materials';

export const DATASET_CATEGORIES: readonly DatasetCategory[] = [
  'tables',
  'graphs',
  'code',
  'literature',
  'docs',
  'materials',
] as const;

export interface DatasetMetadata {
  id: string;                      // Unique ID (UUIDv4 or slug)
  category: DatasetCategory;       // Dataset Category
  title: string;                   // Display title
  version: number;                 // Monotonically increasing version number
  createdAt: number;               // Milliseconds timestamp
  updatedAt: number;               // Milliseconds timestamp
  tags?: string[];                 // Optional categorization tags
  schemaVersion: string;           // e.g. "1.0.0"
  extra?: Record<string, unknown>; // Application-specific metadata
}

// 1. Tables (多维表格)
export type TableColumnType =
  | import('../medium/index.js').BasicType
  | 'select'
  | 'relation'
  | 'formula';

export interface TableColumnOption {
  label: string;
  value: string;
  color?: string;
}

export interface TableColumn {
  id: string;
  key: string;
  label: string;
  type: TableColumnType;
  width?: number;
  options?: TableColumnOption[];
}

// Optional presentation metadata. It never replaces the source or its Medium scalar type.
export type TableCellFormat = { kind: 'formula' } | { kind: 'code'; language: string };

export interface TableRow {
  id: string;
  cells: Record<string, unknown>;
  /** Same keys as cells. An absent entry keeps the ordinary text editor. */
  cellTypes?: Record<string, TableCellFormat>;
}

export interface TableFilter {
  columnKey: string;
  operator: 'equals' | 'contains' | 'gt' | 'gte' | 'lt' | 'lte' | 'isEmpty';
  value?: unknown;
}

export interface TableSort {
  columnKey: string;
  direction: 'asc' | 'desc';
}

export interface TableView {
  id: string;
  name: string;
  type: 'table' | 'kanban' | 'gallery';
  filters?: TableFilter[];
  sorts?: TableSort[];
  visibleColumns?: string[];
}

export interface TableDatasetPayload {
  columns: TableColumn[];
  rows: TableRow[];
  views?: TableView[];
}

// 2. Graphs (知识网络/图谱)
export interface GraphNode {
  id: string;
  label: string;
  category?: string;
  properties?: Record<string, unknown>;
  style?: {
    color?: string;
    shape?: 'rect' | 'round' | 'diamond' | 'ellipse';
    icon?: string;
  };
}

export type GraphEdgeKind =
  | 'prerequisite'
  | 'depends'
  | 'derives'
  | 'references';

export interface GraphEdge {
  id: string;
  source: string;
  target: string;
  label?: string;
  kind?: GraphEdgeKind;
  directed: boolean;
  weight?: number;
}

export interface GraphCluster {
  id: string;
  label: string;
  nodeIds: string[];
}

export interface GraphDatasetPayload {
  nodes: GraphNode[];
  edges: GraphEdge[];
  clusters?: GraphCluster[];
}

// 3. Code (代码切片)
export interface CodeSymbolAnchor {
  name: string;
  kind: 'function' | 'theorem' | 'type' | 'class' | 'variable';
  filePath?: string;
  range?: {
    startLine: number;
    startCol?: number;
    endLine: number;
    endCol?: number;
  };
}

export interface CodeSliceDatasetPayload {
  language: string;
  code: string;
  symbol?: CodeSymbolAnchor;
  docstring?: string;
}

// 4. Literature (文献摘录)
export interface LiteratureCitation {
  title: string;
  authors: string[];
  year?: number;
  doi?: string;
  venue?: string;
  url?: string;
}

export interface LiteratureClip {
  id: string;
  quote: string;
  page?: number;
  comment?: string;
  tags?: string[];
}

export interface LiteratureDatasetPayload {
  citation: LiteratureCitation;
  clips: LiteratureClip[];
}

// 5. Docs (富长文与结构化大纲)
export interface DocHeading {
  id: string;
  text: string;
  level: number;
}

export interface DocDatasetPayload {
  format: 'markdown' | 'blocks';
  content: string;
  toc?: DocHeading[];
}

// 6. Materials (多媒体与三维资产)
export type MaterialMediaType = 'image' | 'video' | 'model3d' | 'design';

export interface MaterialElement {
  id: string;
  name: string;
  type: 'mesh' | 'bone' | 'layer' | 'cuepoint';
  properties?: Record<string, unknown>;
}

export interface MaterialDatasetPayload {
  mediaType: MaterialMediaType;
  mimeType: string;
  assetPath: string;                // Relative path in vault, e.g. "assets/materials/model.glb"
  fileSize: number;
  checksum: string;                 // e.g. sha256 or fnv hash
  thumbnailPath?: string;
  previewQuality?: {
    width?: number;
    height?: number;
    duration?: number;
  };
  spatial?: {
    boundingBox?: {
      min: [number, number, number];
      max: [number, number, number];
    };
    meshCount?: number;
    materialsCount?: number;
    defaultCamera?: {
      position: [number, number, number];
      target: [number, number, number];
    };
  };
  temporal?: {
    duration: number;               // Duration in seconds
    fps?: number;
  };
  elements?: MaterialElement[];
}

// Unified mapping and dataset item envelope
export type DatasetPayloadMap = {
  tables: TableDatasetPayload;
  graphs: GraphDatasetPayload;
  code: CodeSliceDatasetPayload;
  literature: LiteratureDatasetPayload;
  docs: DocDatasetPayload;
  materials: MaterialDatasetPayload;
};

export interface DatasetItem<T extends DatasetCategory = DatasetCategory> {
  meta: DatasetMetadata;
  payload: DatasetPayloadMap[T];
}

// Validation Error & Result
export interface ValidationError {
  path: string;
  message: string;
  code: string;
}

export interface ValidationResult {
  valid: boolean;
  errors: ValidationError[];
}
