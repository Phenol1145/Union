import { callGatewayRpc, rpcCall } from './rpc.js';

/** Cordis plugin name. */
export const name = 'tool-unistorage';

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

function createViewsListTool(config) {
  return {
    name: 'unistorage_views_list',
    description: 'List all configured UniStorage Base views in the active vault.',
    parameters: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          method: { type: 'string' },
          result: { description: 'UniStorage storage.views.list canonical JSON result.' },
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
      title: 'unistorage_views_list',
      rawInput: args,
    }),
    async execute(_args = {}, exec = {}) {
      const result = await rpcCall('storage.views', 'list', {}, {
        config,
        timeoutMs: 30_000,
        signal: exec?.signal,
      });
      return { method: 'storage.views.list', result };
    },
  };
}

function createViewsQueryTool(config) {
  return {
    name: 'unistorage_views_query',
    description: 'Query rows from a UniStorage Base view by viewId (defaults to "all-files").',
    parameters: {
      type: 'object',
      properties: {
        viewId: {
          type: 'string',
          description: 'Optional UniStorage Base view identifier (defaults to "all-files").',
        },
        limit: {
          type: 'integer',
          description: 'Optional maximum number of rows to return.',
        },
      },
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          method: { type: 'string' },
          result: { description: 'UniStorage storage.views.query canonical JSON result.' },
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
      title: 'unistorage_views_query',
      rawInput: args,
    }),
    async execute(args = {}, exec = {}) {
      const input = args === undefined || args === null ? {} : asObject(args, 'unistorage_views_query');
      const params = {};
      if (input.viewId !== undefined) {
        if (typeof input.viewId !== 'string' || input.viewId.trim().length === 0) {
          throw new Error('unistorage_views_query "viewId" must be a non-empty string');
        }
        params.viewId = input.viewId;
      }
      if (input.limit !== undefined) {
        if (typeof input.limit !== 'number' || !Number.isInteger(input.limit) || input.limit <= 0) {
          throw new Error('unistorage_views_query "limit" must be a positive integer');
        }
        params.limit = input.limit;
      }
      const result = await rpcCall('storage.views', 'query', params, {
        config,
        timeoutMs: 30_000,
        signal: exec?.signal,
      });
      return { method: 'storage.views.query', result };
    },
  };
}

function createSystemTablesListTool(config) {
  return {
    name: 'unistorage_system_tables_list',
    description: 'List UniStorage system tables (such as vault_plugin_mounts and vault_files).',
    parameters: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          method: { type: 'string' },
          result: { description: 'UniStorage storage.systemTables.list canonical JSON result.' },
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
      title: 'unistorage_system_tables_list',
      rawInput: args,
    }),
    async execute(_args = {}, exec = {}) {
      const result = await rpcCall('storage.systemTables', 'list', {}, {
        config,
        timeoutMs: 30_000,
        signal: exec?.signal,
      });
      return { method: 'storage.systemTables.list', result };
    },
  };
}

function createSystemTablesQueryTool(config) {
  return {
    name: 'unistorage_system_tables_query',
    description: 'Query rows from a UniStorage system table ("vault_plugin_mounts" or "vault_files").',
    parameters: {
      type: 'object',
      properties: {
        tableId: {
          type: 'string',
          enum: ['vault_plugin_mounts', 'vault_files'],
          description: 'System table identifier ("vault_plugin_mounts" or "vault_files").',
        },
        search: {
          type: 'string',
          description: 'Optional substring filter applied to table rows.',
        },
        limit: {
          type: 'integer',
          description: 'Optional maximum number of rows to return.',
        },
        offset: {
          type: 'integer',
          description: 'Optional pagination offset.',
        },
        syncFile: {
          type: 'boolean',
          description: 'Optional flag to sync backing file state before querying.',
        },
      },
      required: ['tableId'],
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          method: { type: 'string' },
          result: { description: 'UniStorage storage.systemTables.query canonical JSON result.' },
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
      title: 'unistorage_system_tables_query',
      rawInput: args,
    }),
    async execute(args, exec = {}) {
      const input = asObject(args, 'unistorage_system_tables_query');
      if (input.tableId !== 'vault_plugin_mounts' && input.tableId !== 'vault_files') {
        throw new Error('unistorage_system_tables_query "tableId" must be "vault_plugin_mounts" or "vault_files"');
      }
      const params = { tableId: input.tableId };
      if (input.search !== undefined) {
        if (typeof input.search !== 'string') {
          throw new Error('unistorage_system_tables_query "search" must be a string');
        }
        params.search = input.search;
      }
      if (input.limit !== undefined) {
        if (typeof input.limit !== 'number' || !Number.isInteger(input.limit) || input.limit <= 0) {
          throw new Error('unistorage_system_tables_query "limit" must be a positive integer');
        }
        params.limit = input.limit;
      }
      if (input.offset !== undefined) {
        if (typeof input.offset !== 'number' || !Number.isInteger(input.offset) || input.offset < 0) {
          throw new Error('unistorage_system_tables_query "offset" must be a non-negative integer');
        }
        params.offset = input.offset;
      }
      if (input.syncFile !== undefined) {
        if (typeof input.syncFile !== 'boolean') {
          throw new Error('unistorage_system_tables_query "syncFile" must be a boolean');
        }
        params.syncFile = input.syncFile;
      }
      const result = await rpcCall('storage.systemTables', 'query', params, {
        config,
        timeoutMs: 30_000,
        signal: exec?.signal,
      });
      return { method: 'storage.systemTables.query', result };
    },
  };
}

function createMetaPatchFieldTool(config) {
  return {
    name: 'unistorage_meta_patch_field',
    description: 'Patch a single metadata field on a UniStorage entry identified by physicalId.',
    parameters: {
      type: 'object',
      properties: {
        physicalId: {
          type: 'string',
          description: 'Physical entry identifier in UniStorage.',
        },
        field: {
          type: 'string',
          description: 'Metadata field key to update.',
        },
        value: {
          description: 'New JSON value to assign to the metadata field.',
        },
        entryKind: {
          type: 'string',
          description: 'Optional entry kind hint for metadata validation.',
        },
      },
      required: ['physicalId', 'field'],
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          method: { type: 'string' },
          result: { description: 'UniStorage storage.meta.patchField canonical JSON result.' },
        },
        required: ['method', 'result'],
        additionalProperties: false,
      },
      render: (_args, value) => formatJsonText(value),
    },
    timeoutMs: 30_000,
    isConcurrencySafe: () => false,
    presentCall: (args) => ({
      card: 'generic',
      title: 'unistorage_meta_patch_field',
      rawInput: args,
    }),
    async execute(args, exec = {}) {
      const input = asObject(args, 'unistorage_meta_patch_field');
      if (typeof input.physicalId !== 'string' || input.physicalId.trim().length === 0) {
        throw new Error('unistorage_meta_patch_field requires a non-empty string "physicalId" parameter');
      }
      if (typeof input.field !== 'string' || input.field.trim().length === 0) {
        throw new Error('unistorage_meta_patch_field requires a non-empty string "field" parameter');
      }
      const params = {
        physicalId: input.physicalId,
        field: input.field,
      };
      if ('value' in input) {
        params.value = input.value;
      }
      if (input.entryKind !== undefined) {
        if (typeof input.entryKind !== 'string' || input.entryKind.trim().length === 0) {
          throw new Error('unistorage_meta_patch_field "entryKind" must be a non-empty string');
        }
        params.entryKind = input.entryKind;
      }
      const result = await rpcCall('storage.meta', 'patchField', params, {
        config,
        timeoutMs: 30_000,
        signal: exec?.signal,
      });
      return { method: 'storage.meta.patchField', result };
    },
  };
}

function createMountsListTool(config) {
  return {
    name: 'unistorage_mounts_list',
    description: 'List mounted directories across UniStorage spaces (materials, workspace, product).',
    parameters: {
      type: 'object',
      properties: {
        role: {
          type: 'string',
          enum: ['materials', 'workspace', 'product'],
          description: 'Optional storage space role filter ("materials", "workspace", or "product").',
        },
      },
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          method: { type: 'string' },
          result: { description: 'UniStorage storage.mounts.list canonical JSON result.' },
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
      title: 'unistorage_mounts_list',
      rawInput: args,
    }),
    async execute(args = {}, exec = {}) {
      const input = args === undefined || args === null ? {} : asObject(args, 'unistorage_mounts_list');
      const params = {};
      if (input.role !== undefined) {
        if (input.role !== 'materials' && input.role !== 'workspace' && input.role !== 'product') {
          throw new Error('unistorage_mounts_list "role" must be "materials", "workspace", or "product"');
        }
        params.role = input.role;
      }
      const result = await rpcCall('storage.mounts', 'list', params, {
        config,
        timeoutMs: 30_000,
        signal: exec?.signal,
      });
      return { method: 'storage.mounts.list', result };
    },
  };
}

/**
 * Build the 6 UniStorage DSH tool definitions for a given plugin config.
 *
 * @param {object} [config]
 */
export function createUniStorageTools(config = {}) {
  return [
    createViewsListTool(config),
    createViewsQueryTool(config),
    createSystemTablesListTool(config),
    createSystemTablesQueryTool(config),
    createMetaPatchFieldTool(config),
    createMountsListTool(config),
  ];
}

/**
 * Cordis plugin entrypoint: mounts UniStorage tools onto `ctx.tools` and disposes
 * all registrations cleanly via `ctx.effect`.
 *
 * @param {object} ctx
 * @param {object} [config]
 */
export function apply(ctx, config = {}) {
  const registerAll = () => {
    const disposers = createUniStorageTools(config).map((tool) => ctx.tools.register(tool));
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
    return ctx.effect(registerAll, 'tool-unistorage');
  }
  return registerAll();
}

export { callGatewayRpc, rpcCall, resolveGatewayToken, resolveGatewayUrl } from './rpc.js';
