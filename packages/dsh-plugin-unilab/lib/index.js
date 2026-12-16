import { callGatewayRpc } from './rpc.js';

/** Cordis plugin name. */
export const name = 'tool-unilab';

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

function createEvalTool(config) {
  return {
    name: 'unilab_eval',
    description: 'Execute Python code inside UniLab\'s persistent IPython PTC kernel and return stdout, stderr, rich outputs, and execution metadata.',
    parameters: {
      type: 'object',
      properties: {
        code: {
          type: 'string',
          description: 'Python source code to execute in the persistent UniLab IPython kernel.',
        },
        sessionId: {
          type: 'string',
          description: 'Optional UniLab kernel session identifier to target or reuse.',
        },
        timeoutMs: {
          type: 'integer',
          description: 'Optional execution timeout in milliseconds.',
        },
      },
      required: ['code'],
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          method: { type: 'string' },
          result: { description: 'UniLab lab.ptc.exec canonical JSON result.' },
        },
        required: ['method', 'result'],
        additionalProperties: false,
      },
      render: (_args, value) => formatJsonText(value),
    },
    timeoutMs: 120_000,
    isConcurrencySafe: () => false,
    presentCall: (args) => ({
      card: 'generic',
      title: 'unilab_eval',
      rawInput: args,
    }),
    async execute(args, exec = {}) {
      const input = asObject(args, 'unilab_eval');
      if (typeof input.code !== 'string' || input.code.trim().length === 0) {
        throw new Error('unilab_eval requires a non-empty string "code" parameter');
      }
      const params = { code: input.code };
      if (typeof input.sessionId === 'string' && input.sessionId.trim().length > 0) {
        params.sessionId = input.sessionId;
      }
      if (typeof input.timeoutMs === 'number' && Number.isInteger(input.timeoutMs) && input.timeoutMs > 0) {
        params.timeoutMs = input.timeoutMs;
      }
      const rpcTimeoutMs = params.timeoutMs ? Math.max(params.timeoutMs + 5_000, 30_000) : 120_000;
      const result = await callGatewayRpc('lab.ptc.exec', params, {
        config,
        timeoutMs: rpcTimeoutMs,
        signal: exec?.signal,
      });
      return { method: 'lab.ptc.exec', result };
    },
  };
}

function createTracesTool(config) {
  return {
    name: 'unilab_traces',
    description: 'List recent UniLab execution traces including code cells, timestamps, and outcomes.',
    parameters: {
      type: 'object',
      properties: {
        limit: {
          type: 'integer',
          description: 'Optional maximum number of recent traces to return.',
        },
      },
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          method: { type: 'string' },
          result: { description: 'UniLab lab.traces.list canonical JSON result.' },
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
      title: 'unilab_traces',
      rawInput: args,
    }),
    async execute(args = {}, exec = {}) {
      const input = args === undefined || args === null ? {} : asObject(args, 'unilab_traces');
      const params = {};
      if (input.limit !== undefined) {
        if (typeof input.limit !== 'number' || !Number.isInteger(input.limit) || input.limit <= 0) {
          throw new Error('unilab_traces "limit" must be a positive integer');
        }
        params.limit = input.limit;
      }
      const result = await callGatewayRpc('lab.traces.list', params, {
        config,
        timeoutMs: 30_000,
        signal: exec?.signal,
      });
      return { method: 'lab.traces.list', result };
    },
  };
}

function createNotebookRunTool(config) {
  return {
    name: 'unilab_notebook_run',
    description: 'Run a Jupyter/UniLab notebook or a single cell via UniLab and return execution outputs.',
    parameters: {
      type: 'object',
      properties: {
        path: {
          type: 'string',
          description: 'Workspace-relative or absolute path to the notebook file.',
        },
        cellIndex: {
          type: 'integer',
          description: 'Optional zero-based cell index to execute instead of the full notebook.',
        },
      },
      required: ['path'],
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          method: { type: 'string' },
          result: { description: 'UniLab lab.notebooks.run canonical JSON result.' },
        },
        required: ['method', 'result'],
        additionalProperties: false,
      },
      render: (_args, value) => formatJsonText(value),
    },
    timeoutMs: 120_000,
    isConcurrencySafe: () => false,
    presentCall: (args) => ({
      card: 'generic',
      title: 'unilab_notebook_run',
      rawInput: args,
    }),
    async execute(args, exec = {}) {
      const input = asObject(args, 'unilab_notebook_run');
      if (typeof input.path !== 'string' || input.path.trim().length === 0) {
        throw new Error('unilab_notebook_run requires a non-empty string "path" parameter');
      }
      const params = { path: input.path };
      if (input.cellIndex !== undefined) {
        if (typeof input.cellIndex !== 'number' || !Number.isInteger(input.cellIndex) || input.cellIndex < 0) {
          throw new Error('unilab_notebook_run "cellIndex" must be a non-negative integer');
        }
        params.cellIndex = input.cellIndex;
      }
      const result = await callGatewayRpc('lab.notebooks.run', params, {
        config,
        timeoutMs: 120_000,
        signal: exec?.signal,
      });
      return { method: 'lab.notebooks.run', result };
    },
  };
}

/**
 * Build the 3 UniLab DSH tool definitions for a given plugin config.
 *
 * @param {object} [config]
 */
export function createUniLabTools(config = {}) {
  return [
    createEvalTool(config),
    createTracesTool(config),
    createNotebookRunTool(config),
  ];
}

/**
 * Cordis plugin entrypoint: mounts UniLab tools onto `ctx.tools` and disposes
 * all registrations cleanly via `ctx.effect`.
 *
 * @param {object} ctx
 * @param {object} [config]
 */
export function apply(ctx, config = {}) {
  const registerAll = () => {
    const disposers = createUniLabTools(config).map((tool) => ctx.tools.register(tool));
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
    return ctx.effect(registerAll, 'tool-unilab');
  }
  return registerAll();
}

export { callGatewayRpc, resolveGatewayToken, resolveGatewayUrl } from './rpc.js';
