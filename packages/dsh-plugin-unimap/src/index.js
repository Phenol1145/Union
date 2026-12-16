import { callGatewayRpc, rpcCall } from './rpc.js';

/** Cordis plugin name. */
export const name = 'tool-unimap';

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

function createVaultListTool(config) {
  return {
    name: 'unimap_vault_list',
    description: 'List UniMap mindmap files inside the active vault or a specified subdirectory.',
    parameters: {
      type: 'object',
      properties: {
        dir: {
          type: 'string',
          description: 'Optional vault-relative directory path to list.',
        },
      },
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          method: { type: 'string' },
          result: { description: 'UniMap vault.list canonical JSON result.' },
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
      title: 'unimap_vault_list',
      rawInput: args,
    }),
    async execute(args = {}, exec = {}) {
      const input = args === undefined || args === null ? {} : asObject(args, 'unimap_vault_list');
      const params = {};
      if (input.dir !== undefined) {
        if (typeof input.dir !== 'string') {
          throw new Error('unimap_vault_list "dir" must be a string');
        }
        params.dir = input.dir;
      }
      const result = await rpcCall('vault', 'list', params, {
        config,
        timeoutMs: 30_000,
        signal: exec?.signal,
      });
      return { method: 'vault.list', result };
    },
  };
}

function createVaultReadTextTool(config) {
  return {
    name: 'unimap_vault_read_text',
    description: 'Read raw text content of a UniMap (.um, .olook, .mmd, .mermaid) file in the active vault.',
    parameters: {
      type: 'object',
      properties: {
        file: {
          type: 'string',
          description: 'Vault-relative path to the UniMap file.',
        },
      },
      required: ['file'],
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          method: { type: 'string' },
          result: { description: 'UniMap vault.readText canonical JSON result.' },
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
      title: 'unimap_vault_read_text',
      rawInput: args,
    }),
    async execute(args, exec = {}) {
      const input = asObject(args, 'unimap_vault_read_text');
      if (typeof input.file !== 'string' || input.file.trim().length === 0) {
        throw new Error('unimap_vault_read_text requires a non-empty string "file" parameter');
      }
      const result = await rpcCall('vault', 'readText', { file: input.file }, {
        config,
        timeoutMs: 30_000,
        signal: exec?.signal,
      });
      return { method: 'vault.readText', result };
    },
  };
}

function createVaultWriteTextTool(config) {
  return {
    name: 'unimap_vault_write_text',
    description: 'Validate and atomically write raw text content to a UniMap (.um, .olook, .mmd, .mermaid) file.',
    parameters: {
      type: 'object',
      properties: {
        file: {
          type: 'string',
          description: 'Vault-relative path to the UniMap file.',
        },
        text: {
          type: 'string',
          description: 'Non-empty raw DSL, JSON, or Mermaid source text to write.',
        },
      },
      required: ['file', 'text'],
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          method: { type: 'string' },
          result: { description: 'UniMap vault.writeText canonical JSON result.' },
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
      title: 'unimap_vault_write_text',
      rawInput: args,
    }),
    async execute(args, exec = {}) {
      const input = asObject(args, 'unimap_vault_write_text');
      if (typeof input.file !== 'string' || input.file.trim().length === 0) {
        throw new Error('unimap_vault_write_text requires a non-empty string "file" parameter');
      }
      if (typeof input.text !== 'string' || input.text.trim().length === 0) {
        throw new Error('unimap_vault_write_text requires a non-empty string "text" parameter');
      }
      const result = await rpcCall('vault', 'writeText', { file: input.file, text: input.text }, {
        config,
        timeoutMs: 30_000,
        signal: exec?.signal,
      });
      return { method: 'vault.writeText', result };
    },
  };
}

function createUmtGetTool(config) {
  return {
    name: 'unimap_umt_get',
    description: 'Read the active UniMap Types (UMT) schema configuration via unidit.umt.get.',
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
          result: { description: 'UniMap unidit.umt.get canonical JSON result.' },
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
      title: 'unimap_umt_get',
      rawInput: args,
    }),
    async execute(_args = {}, exec = {}) {
      const result = await rpcCall('unidit.umt', 'get', {}, {
        config,
        timeoutMs: 30_000,
        signal: exec?.signal,
      });
      return { method: 'unidit.umt.get', result };
    },
  };
}

/**
 * Build the 4 UniMap DSH tool definitions for a given plugin config.
 *
 * @param {object} [config]
 */
export function createUniMapTools(config = {}) {
  return [
    createVaultListTool(config),
    createVaultReadTextTool(config),
    createVaultWriteTextTool(config),
    createUmtGetTool(config),
  ];
}

/**
 * Cordis plugin entrypoint: mounts UniMap tools onto `ctx.tools` and disposes
 * all registrations cleanly via `ctx.effect`.
 *
 * @param {object} ctx
 * @param {object} [config]
 */
export function apply(ctx, config = {}) {
  const registerAll = () => {
    const disposers = createUniMapTools(config).map((tool) => ctx.tools.register(tool));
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
    return ctx.effect(registerAll, 'tool-unimap');
  }
  return registerAll();
}

export { callGatewayRpc, rpcCall, resolveGatewayToken, resolveGatewayUrl } from './rpc.js';
