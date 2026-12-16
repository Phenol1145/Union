import {
  DATASET_CATEGORIES,
  DatasetCategory,
  DatasetItem,
  ValidationError,
  ValidationResult,
} from './types.js';

export function validateDatasetItem(input: unknown): ValidationResult {
  const errors: ValidationError[] = [];

  if (!input || typeof input !== 'object') {
    return {
      valid: false,
      errors: [
        { path: '', message: 'Dataset item must be a non-null object', code: 'INVALID_OBJECT' },
      ],
    };
  }

  const item = input as Record<string, unknown>;

  // 1. Validate meta
  if (!item.meta || typeof item.meta !== 'object') {
    errors.push({ path: 'meta', message: 'Missing meta object', code: 'MISSING_META' });
  } else {
    const meta = item.meta as Record<string, unknown>;

    if (typeof meta.id !== 'string' || !meta.id.trim()) {
      errors.push({ path: 'meta.id', message: 'meta.id must be a non-empty string', code: 'INVALID_ID' });
    }

    if (!DATASET_CATEGORIES.includes(meta.category as DatasetCategory)) {
      errors.push({
        path: 'meta.category',
        message: `meta.category must be one of: ${DATASET_CATEGORIES.join(', ')}`,
        code: 'INVALID_CATEGORY',
      });
    }

    if (typeof meta.title !== 'string') {
      errors.push({ path: 'meta.title', message: 'meta.title must be a string', code: 'INVALID_TITLE' });
    }

    if (typeof meta.version !== 'number' || !Number.isInteger(meta.version) || meta.version < 0) {
      errors.push({ path: 'meta.version', message: 'meta.version must be a non-negative integer', code: 'INVALID_VERSION' });
    }

    if (typeof meta.createdAt !== 'number') {
      errors.push({ path: 'meta.createdAt', message: 'meta.createdAt must be a timestamp number', code: 'INVALID_TIMESTAMP' });
    }

    if (typeof meta.updatedAt !== 'number') {
      errors.push({ path: 'meta.updatedAt', message: 'meta.updatedAt must be a timestamp number', code: 'INVALID_TIMESTAMP' });
    }

    if (typeof meta.schemaVersion !== 'string' || !meta.schemaVersion.trim()) {
      errors.push({ path: 'meta.schemaVersion', message: 'meta.schemaVersion must be a non-empty string', code: 'INVALID_SCHEMA_VERSION' });
    }
  }

  // 2. Validate payload
  if (!item.payload || typeof item.payload !== 'object') {
    errors.push({ path: 'payload', message: 'Missing payload object', code: 'MISSING_PAYLOAD' });
    return { valid: errors.length === 0, errors };
  }

  const category = (item.meta as Record<string, unknown> | undefined)?.category as DatasetCategory | undefined;
  const payload = item.payload as Record<string, unknown>;

  if (category === 'tables') {
    if (!Array.isArray(payload.columns)) {
      errors.push({ path: 'payload.columns', message: 'columns must be an array', code: 'INVALID_COLUMNS' });
    } else {
      payload.columns.forEach((col, idx) => {
        if (!col || typeof col !== 'object' || typeof col.id !== 'string' || typeof col.key !== 'string' || typeof col.label !== 'string' || typeof col.type !== 'string') {
          errors.push({ path: `payload.columns[${idx}]`, message: 'column must have id, key, label, type', code: 'INVALID_COLUMN' });
        }
      });
    }
    if (!Array.isArray(payload.rows)) {
      errors.push({ path: 'payload.rows', message: 'rows must be an array', code: 'INVALID_ROWS' });
    } else {
      payload.rows.forEach((row, idx) => {
        if (!row || typeof row !== 'object' || typeof row.id !== 'string' || typeof row.cells !== 'object' || row.cells === null) {
          errors.push({ path: `payload.rows[${idx}]`, message: 'row must have string id and cells object', code: 'INVALID_ROW' });
        }
      });
    }
  } else if (category === 'graphs') {
    if (!Array.isArray(payload.nodes)) {
      errors.push({ path: 'payload.nodes', message: 'nodes must be an array', code: 'INVALID_NODES' });
    } else {
      payload.nodes.forEach((node, idx) => {
        if (!node || typeof node !== 'object' || typeof node.id !== 'string' || typeof node.label !== 'string') {
          errors.push({ path: `payload.nodes[${idx}]`, message: 'node must have id and label', code: 'INVALID_NODE' });
        }
      });
    }
    if (!Array.isArray(payload.edges)) {
      errors.push({ path: 'payload.edges', message: 'edges must be an array', code: 'INVALID_EDGES' });
    } else {
      payload.edges.forEach((edge, idx) => {
        if (!edge || typeof edge !== 'object' || typeof edge.id !== 'string' || typeof edge.source !== 'string' || typeof edge.target !== 'string' || typeof edge.directed !== 'boolean') {
          errors.push({ path: `payload.edges[${idx}]`, message: 'edge must have id, source, target, directed boolean', code: 'INVALID_EDGE' });
        }
      });
    }
  } else if (category === 'code') {
    if (typeof payload.language !== 'string' || !payload.language.trim()) {
      errors.push({ path: 'payload.language', message: 'language must be a non-empty string', code: 'INVALID_LANGUAGE' });
    }
    if (typeof payload.code !== 'string') {
      errors.push({ path: 'payload.code', message: 'code must be a string', code: 'INVALID_CODE' });
    }
  } else if (category === 'literature') {
    if (!payload.citation || typeof payload.citation !== 'object') {
      errors.push({ path: 'payload.citation', message: 'citation must be an object', code: 'INVALID_CITATION' });
    } else {
      const citation = payload.citation as Record<string, unknown>;
      if (typeof citation.title !== 'string' || !citation.title.trim()) {
        errors.push({ path: 'payload.citation.title', message: 'citation.title must be a non-empty string', code: 'INVALID_CITATION_TITLE' });
      }
      if (!Array.isArray(citation.authors)) {
        errors.push({ path: 'payload.citation.authors', message: 'citation.authors must be an array', code: 'INVALID_AUTHORS' });
      }
    }
    if (!Array.isArray(payload.clips)) {
      errors.push({ path: 'payload.clips', message: 'clips must be an array', code: 'INVALID_CLIPS' });
    } else {
      payload.clips.forEach((clip, idx) => {
        if (!clip || typeof clip !== 'object' || typeof clip.id !== 'string' || typeof clip.quote !== 'string') {
          errors.push({ path: `payload.clips[${idx}]`, message: 'clip must have id and quote', code: 'INVALID_CLIP' });
        }
      });
    }
  } else if (category === 'docs') {
    if (payload.format !== 'markdown' && payload.format !== 'blocks') {
      errors.push({ path: 'payload.format', message: 'format must be "markdown" or "blocks"', code: 'INVALID_FORMAT' });
    }
    if (typeof payload.content !== 'string') {
      errors.push({ path: 'payload.content', message: 'content must be a string', code: 'INVALID_CONTENT' });
    }
  } else if (category === 'materials') {
    const validMediaTypes = ['image', 'video', 'model3d', 'design'];
    if (!validMediaTypes.includes(payload.mediaType as string)) {
      errors.push({
        path: 'payload.mediaType',
        message: `mediaType must be one of: ${validMediaTypes.join(', ')}`,
        code: 'INVALID_MEDIA_TYPE',
      });
    }
    if (typeof payload.mimeType !== 'string' || !payload.mimeType.trim()) {
      errors.push({ path: 'payload.mimeType', message: 'mimeType must be a non-empty string', code: 'INVALID_MIME_TYPE' });
    }
    if (typeof payload.assetPath !== 'string' || !payload.assetPath.trim()) {
      errors.push({ path: 'payload.assetPath', message: 'assetPath must be a non-empty string', code: 'INVALID_ASSET_PATH' });
    }
    if (typeof payload.fileSize !== 'number' || payload.fileSize < 0) {
      errors.push({ path: 'payload.fileSize', message: 'fileSize must be a non-negative number', code: 'INVALID_FILE_SIZE' });
    }
    if (typeof payload.checksum !== 'string' || !payload.checksum.trim()) {
      errors.push({ path: 'payload.checksum', message: 'checksum must be a non-empty string', code: 'INVALID_CHECKSUM' });
    }
  }

  return {
    valid: errors.length === 0,
    errors,
  };
}

export function isDatasetItem<T extends DatasetCategory = DatasetCategory>(input: unknown): input is DatasetItem<T> {
  return validateDatasetItem(input).valid;
}

export function assertDatasetItem<T extends DatasetCategory = DatasetCategory>(input: unknown): asserts input is DatasetItem<T> {
  const result = validateDatasetItem(input);
  if (!result.valid) {
    const msg = result.errors.map((e) => `[${e.path}] ${e.message}`).join('; ');
    throw new Error(`Invalid dataset item: ${msg}`);
  }
}
