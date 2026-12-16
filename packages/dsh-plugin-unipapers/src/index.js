import { callGatewayRpc, rpcCall } from './rpc.js';

/** Cordis plugin name. */
export const name = 'tool-unipapers';

/** Cordis services required by this plugin. */
export const inject = ['tools'];

function formatJsonText(value) {
  return [{ type: 'text', text: JSON.stringify(value, null, 2) }];
}

function asObject(args, toolName) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) {
    throw new Error(`${toolName} requires an object argument`);
  }
  return args;
}

function createDatasetGetTool(config) {
  return {
    name: 'unipapers_dataset_get',
    description: 'Read a literature or papers dataset entry by category and ID via UniEngine dataset.get.',
    parameters: {
      type: 'object',
      properties: {
        category: {
          type: 'string',
          description: 'Dataset category (e.g. "literature", "papers", "tables").',
        },
        id: {
          type: 'string',
          description: 'Dataset entry identifier.',
        },
      },
      required: ['category', 'id'],
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          method: { type: 'string' },
          result: { description: 'UniPapers dataset.get canonical JSON result.' },
        },
        required: ['method', 'result'],
        additionalProperties: false,
      },
      render: (_args, value) => formatJsonText(value),
    },
    timeoutMs: 30_000,
    isConcurrencySafe: () => true,
    presentCall: (args) => ({
      card: 'generic',
      title: 'unipapers_dataset_get',
      rawInput: args,
    }),
    async execute(args, exec = {}) {
      const input = asObject(args, 'unipapers_dataset_get');
      if (typeof input.category !== 'string' || input.category.trim().length === 0) {
        throw new Error('unipapers_dataset_get requires a non-empty string "category" parameter');
      }
      if (typeof input.id !== 'string' || input.id.trim().length === 0) {
        throw new Error('unipapers_dataset_get requires a non-empty string "id" parameter');
      }
      const result = await rpcCall('dataset', 'get', { category: input.category, id: input.id }, {
        config,
        timeoutMs: 30_000,
        signal: exec?.signal,
      });
      return { method: 'dataset.get', result };
    },
  };
}

function createMaterialsListTool(config) {
  return {
    name: 'unipapers_materials_list',
    description: 'List materials and literature assets in UniStorage via materials.list.',
    parameters: {
      type: 'object',
      properties: {
        assetType: { type: 'string', description: 'Optional material asset type filter.' },
        triageStatus: { type: 'string', description: 'Optional triage status filter.' },
        collectionId: { type: 'string', description: 'Optional collection ID filter.' },
        vaultDir: { type: 'string', description: 'Optional vault directory filter.' },
        minRating: { type: 'number', description: 'Optional minimum rating filter.' },
        yearFrom: { type: 'integer', description: 'Optional publication year lower bound.' },
        yearTo: { type: 'integer', description: 'Optional publication year upper bound.' },
        sortBy: { type: 'string', description: 'Optional sort field.' },
        sortDir: { type: 'string', enum: ['asc', 'desc'], description: 'Optional sort direction.' },
        limit: { type: 'integer', description: 'Optional maximum number of items to return.' },
        offset: { type: 'integer', description: 'Optional pagination offset.' },
      },
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          method: { type: 'string' },
          result: { description: 'UniPapers materials.list canonical JSON result.' },
        },
        required: ['method', 'result'],
        additionalProperties: false,
      },
      render: (_args, value) => formatJsonText(value),
    },
    timeoutMs: 30_000,
    isConcurrencySafe: () => true,
    presentCall: (args) => ({
      card: 'generic',
      title: 'unipapers_materials_list',
      rawInput: args,
    }),
    async execute(args = {}, exec = {}) {
      const input = args === undefined || args === null ? {} : asObject(args, 'unipapers_materials_list');
      const params = {};
      for (const key of ['assetType', 'triageStatus', 'collectionId', 'vaultDir', 'sortBy', 'sortDir']) {
        if (input[key] !== undefined) {
          if (typeof input[key] !== 'string') {
            throw new Error(`unipapers_materials_list "${key}" must be a string`);
          }
          params[key] = input[key];
        }
      }
      if (input.minRating !== undefined) {
        if (typeof input.minRating !== 'number' || !Number.isFinite(input.minRating)) {
          throw new Error('unipapers_materials_list "minRating" must be a finite number');
        }
        params.minRating = input.minRating;
      }
      for (const key of ['yearFrom', 'yearTo']) {
        if (input[key] !== undefined) {
          if (typeof input[key] !== 'number' || !Number.isInteger(input[key])) {
            throw new Error(`unipapers_materials_list "${key}" must be an integer`);
          }
          params[key] = input[key];
        }
      }
      if (input.limit !== undefined) {
        if (typeof input.limit !== 'number' || !Number.isInteger(input.limit) || input.limit <= 0) {
          throw new Error('unipapers_materials_list "limit" must be a positive integer');
        }
        params.limit = input.limit;
      }
      if (input.offset !== undefined) {
        if (typeof input.offset !== 'number' || !Number.isInteger(input.offset) || input.offset < 0) {
          throw new Error('unipapers_materials_list "offset" must be a non-negative integer');
        }
        params.offset = input.offset;
      }
      const result = await rpcCall('materials', 'list', params, {
        config,
        timeoutMs: 30_000,
        signal: exec?.signal,
      });
      return { method: 'materials.list', result };
    },
  };
}

function createPointerSearchTool(config) {
  return {
    name: 'unipapers_pointer_search',
    description: 'Search UniPointer references and literature pointers via pointer.search.',
    parameters: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'Search query string.',
        },
        kind: {
          type: 'string',
          description: 'Optional pointer kind filter.',
        },
        limit: {
          type: 'integer',
          description: 'Optional maximum number of matching pointers to return.',
        },
      },
      required: ['query'],
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          method: { type: 'string' },
          result: { description: 'UniPapers pointer.search canonical JSON result.' },
        },
        required: ['method', 'result'],
        additionalProperties: false,
      },
      render: (_args, value) => formatJsonText(value),
    },
    timeoutMs: 30_000,
    isConcurrencySafe: () => true,
    presentCall: (args) => ({
      card: 'generic',
      title: 'unipapers_pointer_search',
      rawInput: args,
    }),
    async execute(args, exec = {}) {
      const input = asObject(args, 'unipapers_pointer_search');
      if (typeof input.query !== 'string' || input.query.trim().length === 0) {
        throw new Error('unipapers_pointer_search requires a non-empty string "query" parameter');
      }
      const params = { query: input.query };
      if (input.kind !== undefined) {
        if (typeof input.kind !== 'string') {
          throw new Error('unipapers_pointer_search "kind" must be a string');
        }
        params.kind = input.kind;
      }
      if (input.limit !== undefined) {
        if (typeof input.limit !== 'number' || !Number.isInteger(input.limit) || input.limit <= 0) {
          throw new Error('unipapers_pointer_search "limit" must be a positive integer');
        }
        params.limit = input.limit;
      }
      const result = await rpcCall('pointer', 'search', params, {
        config,
        timeoutMs: 30_000,
        signal: exec?.signal,
      });
      return { method: 'pointer.search', result };
    },
  };
}

function createMaterialsSearchTool(config) {
  return {
    name: 'unipapers_materials_search',
    description: 'Full-text and faceted search across UniStorage materials and papers via materials.search.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Optional full-text search query.' },
        assetTypes: { type: 'array', items: { type: 'string' }, description: 'Optional asset type filters.' },
        triageStatuses: { type: 'array', items: { type: 'string' }, description: 'Optional triage status filters.' },
        tagSlugs: { type: 'array', items: { type: 'string' }, description: 'Optional tag slug filters.' },
        collectionId: { type: 'string', description: 'Optional collection ID filter.' },
        limit: { type: 'integer', description: 'Optional maximum number of results to return.' },
        offset: { type: 'integer', description: 'Optional pagination offset.' },
      },
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          method: { type: 'string' },
          result: { description: 'UniPapers materials.search canonical JSON result.' },
        },
        required: ['method', 'result'],
        additionalProperties: false,
      },
      render: (_args, value) => formatJsonText(value),
    },
    timeoutMs: 30_000,
    isConcurrencySafe: () => true,
    presentCall: (args) => ({
      card: 'generic',
      title: 'unipapers_materials_search',
      rawInput: args,
    }),
    async execute(args = {}, exec = {}) {
      const input = args === undefined || args === null ? {} : asObject(args, 'unipapers_materials_search');
      const params = {};
      for (const key of ['query', 'collectionId']) {
        if (input[key] !== undefined) {
          if (typeof input[key] !== 'string') {
            throw new Error(`unipapers_materials_search "${key}" must be a string`);
          }
          params[key] = input[key];
        }
      }
      for (const key of ['assetTypes', 'triageStatuses', 'tagSlugs']) {
        if (input[key] !== undefined) {
          if (!Array.isArray(input[key]) || input[key].some((item) => typeof item !== 'string')) {
            throw new Error(`unipapers_materials_search "${key}" must be an array of strings`);
          }
          params[key] = input[key];
        }
      }
      if (input.limit !== undefined) {
        if (typeof input.limit !== 'number' || !Number.isInteger(input.limit) || input.limit <= 0) {
          throw new Error('unipapers_materials_search "limit" must be a positive integer');
        }
        params.limit = input.limit;
      }
      if (input.offset !== undefined) {
        if (typeof input.offset !== 'number' || !Number.isInteger(input.offset) || input.offset < 0) {
          throw new Error('unipapers_materials_search "offset" must be a non-negative integer');
        }
        params.offset = input.offset;
      }
      const result = await rpcCall('materials', 'search', params, {
        config,
        timeoutMs: 30_000,
        signal: exec?.signal,
      });
      return { method: 'materials.search', result };
    },
  };
}

/**
 * Build the 4 UniPapers DSH tool definitions for a given plugin config.
 *
 * @param {object} [config]
 */
export function createUniPapersTools(config = {}) {
  return [
    createDatasetGetTool(config),
    createMaterialsListTool(config),
    createPointerSearchTool(config),
    createMaterialsSearchTool(config),
  ];
}

/**
 * Cordis plugin entrypoint: mounts UniPapers tools onto `ctx.tools` and disposes
 * all registrations cleanly via `ctx.effect`.
 *
 * @param {object} ctx
 * @param {object} [config]
 */
export function apply(ctx, config = {}) {
  const registerAll = () => {
    const disposers = createUniPapersTools(config).map((tool) => ctx.tools.register(tool));
    let disposed = false;
    return () => {
      if (disposed) return;
      disposed = true;
      for (const dispose of disposers.reverse()) {
        if (typeof dispose === 'function') {
          dispose();
        }
      }
    };
  };

  if (typeof ctx.effect === 'function') {
    return ctx.effect(registerAll, 'tool-unipapers');
  }
  return registerAll();
}

export { callGatewayRpc, rpcCall, resolveGatewayToken, resolveGatewayUrl } from './rpc.js';
