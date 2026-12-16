import { callGatewayRpc, rpcCall } from './rpc.js';

/** Cordis plugin name. */
export const name = 'tool-unidesign';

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

function createFileListTool(config) {
  return {
    name: 'unidesign_file_list',
    description: 'List all UniDesign files in the active workspace via design.fileList.',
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
          result: { description: 'UniDesign design.fileList canonical JSON result.' },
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
      title: 'unidesign_file_list',
      rawInput: args,
    }),
    async execute(_args = {}, exec = {}) {
      const result = await rpcCall('design', 'fileList', {}, {
        config,
        timeoutMs: 30_000,
        signal: exec?.signal,
      });
      return { method: 'design.fileList', result };
    },
  };
}

function createTokensListTool(config) {
  return {
    name: 'unidesign_tokens_list',
    description: 'List UniDesign W3C design token sets, optionally filtered by fileId via design.tokensList.',
    parameters: {
      type: 'object',
      properties: {
        fileId: {
          type: 'string',
          description: 'Optional design file ID to filter token sets.',
        },
      },
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          method: { type: 'string' },
          result: { description: 'UniDesign design.tokensList canonical JSON result.' },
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
      title: 'unidesign_tokens_list',
      rawInput: args,
    }),
    async execute(args = {}, exec = {}) {
      const input = args === undefined || args === null ? {} : asObject(args, 'unidesign_tokens_list');
      const params = {};
      if (input.fileId !== undefined) {
        if (typeof input.fileId !== 'string' || input.fileId.trim().length === 0) {
          throw new Error('unidesign_tokens_list "fileId" must be a non-empty string');
        }
        params.fileId = input.fileId;
      }
      const result = await rpcCall('design', 'tokensList', params, {
        config,
        timeoutMs: 30_000,
        signal: exec?.signal,
      });
      return { method: 'design.tokensList', result };
    },
  };
}

function createBoardListTool(config) {
  return {
    name: 'unidesign_board_list',
    description: 'List UniDesign artboards, optionally filtered by fileId or pageId via design.boardList.',
    parameters: {
      type: 'object',
      properties: {
        fileId: {
          type: 'string',
          description: 'Optional design file ID filter.',
        },
        pageId: {
          type: 'string',
          description: 'Optional design page ID filter.',
        },
      },
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          method: { type: 'string' },
          result: { description: 'UniDesign design.boardList canonical JSON result.' },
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
      title: 'unidesign_board_list',
      rawInput: args,
    }),
    async execute(args = {}, exec = {}) {
      const input = args === undefined || args === null ? {} : asObject(args, 'unidesign_board_list');
      const params = {};
      if (input.fileId !== undefined) {
        if (typeof input.fileId !== 'string' || input.fileId.trim().length === 0) {
          throw new Error('unidesign_board_list "fileId" must be a non-empty string');
        }
        params.fileId = input.fileId;
      }
      if (input.pageId !== undefined) {
        if (typeof input.pageId !== 'string' || input.pageId.trim().length === 0) {
          throw new Error('unidesign_board_list "pageId" must be a non-empty string');
        }
        params.pageId = input.pageId;
      }
      const result = await rpcCall('design', 'boardList', params, {
        config,
        timeoutMs: 30_000,
        signal: exec?.signal,
      });
      return { method: 'design.boardList', result };
    },
  };
}

/**
 * Build the 3 UniDesign DSH tool definitions for a given plugin config.
 *
 * @param {object} [config]
 */
export function createUniDesignTools(config = {}) {
  return [
    createFileListTool(config),
    createTokensListTool(config),
    createBoardListTool(config),
  ];
}

/**
 * Cordis plugin entrypoint: mounts UniDesign tools onto `ctx.tools` and disposes
 * all registrations cleanly via `ctx.effect`.
 *
 * @param {object} ctx
 * @param {object} [config]
 */
export function apply(ctx, config = {}) {
  const registerAll = () => {
    const disposers = createUniDesignTools(config).map((tool) => ctx.tools.register(tool));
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
    return ctx.effect(registerAll, 'tool-unidesign');
  }
  return registerAll();
}

export { callGatewayRpc, rpcCall, resolveGatewayToken, resolveGatewayUrl } from './rpc.js';
