import { callGatewayRpc } from './rpc.js';

/** Cordis plugin name. */
export const name = 'tool-unisearch';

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

function resolveAgentSlotId(config = {}, env = process.env) {
  const fromEnv = typeof env?.UNION_DSH_SLOT_ID === 'string' ? env.UNION_DSH_SLOT_ID.trim() : '';
  if (fromEnv.length > 0) return fromEnv;
  const fromConfig = typeof config?.agentSlotId === 'string' ? config.agentSlotId.trim() : '';
  if (fromConfig.length > 0) return fromConfig;
  return undefined;
}

function withAgentAttribution(params, config) {
  const agentSlotId = resolveAgentSlotId(config);
  return {
    ...params,
    actor: 'agent',
    ...(agentSlotId !== undefined ? { agentSlotId } : {}),
  };
}

function createWebSearchTool(config) {
  return {
    name: 'unisearch_web',
    description: 'Search the web via UniSearch. Calls are attributed to the active agent so results stream live into the UniSearch Observer.',
    parameters: {
      type: 'object',
      properties: {
        q: {
          type: 'string',
          description: 'Search query string.',
        },
        limit: {
          type: 'integer',
          description: 'Optional maximum number of search results to return.',
        },
      },
      required: ['q'],
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          method: { type: 'string' },
          result: { description: 'UniSearch search.query canonical JSON result.' },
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
      title: 'unisearch_web',
      rawInput: args,
    }),
    async execute(args, exec = {}) {
      const input = asObject(args, 'unisearch_web');
      if (typeof input.q !== 'string' || input.q.trim().length === 0) {
        throw new Error('unisearch_web requires a non-empty string "q" parameter');
      }
      const params = { q: input.q };
      if (input.limit !== undefined) {
        if (typeof input.limit !== 'number' || !Number.isInteger(input.limit) || input.limit <= 0) {
          throw new Error('unisearch_web "limit" must be a positive integer');
        }
        params.limit = input.limit;
      }
      const result = await callGatewayRpc('search.query', withAgentAttribution(params, config), {
        config,
        timeoutMs: 30_000,
        signal: exec?.signal,
      });
      return { method: 'search.query', result };
    },
  };
}

function createFetchTool(config) {
  return {
    name: 'unisearch_fetch',
    description: 'Fetch and extract readable Markdown/text from a URL via UniSearch, attributed to the active agent.',
    parameters: {
      type: 'object',
      properties: {
        url: {
          type: 'string',
          description: 'HTTP or HTTPS URL to fetch and extract as Markdown.',
        },
        maxChars: {
          type: 'integer',
          description: 'Optional maximum character budget for the extracted content.',
        },
      },
      required: ['url'],
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          method: { type: 'string' },
          result: { description: 'UniSearch search.fetch canonical JSON result.' },
        },
        required: ['method', 'result'],
        additionalProperties: false,
      },
      render: (_args, value) => formatJsonText(value),
    },
    timeoutMs: 45_000,
    isConcurrencySafe: () => true,
    presentCall: (args) => ({
      card: 'generic',
      title: 'unisearch_fetch',
      rawInput: args,
    }),
    async execute(args, exec = {}) {
      const input = asObject(args, 'unisearch_fetch');
      if (typeof input.url !== 'string' || input.url.trim().length === 0) {
        throw new Error('unisearch_fetch requires a non-empty string "url" parameter');
      }
      const params = { url: input.url, mode: 'markdown' };
      if (input.maxChars !== undefined) {
        if (typeof input.maxChars !== 'number' || !Number.isInteger(input.maxChars) || input.maxChars <= 0) {
          throw new Error('unisearch_fetch "maxChars" must be a positive integer');
        }
        params.maxChars = input.maxChars;
      }
      const result = await callGatewayRpc('search.fetch', withAgentAttribution(params, config), {
        config,
        timeoutMs: 45_000,
        signal: exec?.signal,
      });
      return { method: 'search.fetch', result };
    },
  };
}

function createClipTool(config) {
  return {
    name: 'unisearch_clip',
    description: 'Clip a researched URL and optional excerpt/tags into UniStorage Materials via UniSearch.',
    parameters: {
      type: 'object',
      properties: {
        url: {
          type: 'string',
          description: 'Source URL to clip into UniStorage Materials.',
        },
        title: {
          type: 'string',
          description: 'Title for the clipped material entry.',
        },
        excerpt: {
          type: 'string',
          description: 'Optional summary or excerpt from the source page.',
        },
        tags: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional tags to attach to the clipped material.',
        },
      },
      required: ['url', 'title'],
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          method: { type: 'string' },
          result: { description: 'UniSearch search.clip canonical JSON result.' },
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
      title: 'unisearch_clip',
      rawInput: args,
    }),
    async execute(args, exec = {}) {
      const input = asObject(args, 'unisearch_clip');
      if (typeof input.url !== 'string' || input.url.trim().length === 0) {
        throw new Error('unisearch_clip requires a non-empty string "url" parameter');
      }
      if (typeof input.title !== 'string' || input.title.trim().length === 0) {
        throw new Error('unisearch_clip requires a non-empty string "title" parameter');
      }
      const params = {
        url: input.url,
        title: input.title,
      };
      if (input.excerpt !== undefined) {
        if (typeof input.excerpt !== 'string') {
          throw new Error('unisearch_clip "excerpt" must be a string');
        }
        params.excerpt = input.excerpt;
      }
      if (input.tags !== undefined) {
        if (!Array.isArray(input.tags) || input.tags.some((t) => typeof t !== 'string')) {
          throw new Error('unisearch_clip "tags" must be an array of strings');
        }
        params.tags = input.tags;
      }
      const result = await callGatewayRpc('search.clip', withAgentAttribution(params, config), {
        config,
        timeoutMs: 30_000,
        signal: exec?.signal,
      });
      return { method: 'search.clip', result };
    },
  };
}

/**
 * Build the 3 UniSearch DSH tool definitions for a given plugin config.
 *
 * @param {object} [config]
 */
export function createUniSearchTools(config = {}) {
  return [
    createWebSearchTool(config),
    createFetchTool(config),
    createClipTool(config),
  ];
}

/**
 * Cordis plugin entrypoint: mounts UniSearch tools onto `ctx.tools` and disposes
 * all registrations cleanly via `ctx.effect`.
 *
 * @param {object} ctx
 * @param {object} [config]
 */
export function apply(ctx, config = {}) {
  const registerAll = () => {
    const disposers = createUniSearchTools(config).map((tool) => ctx.tools.register(tool));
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
    return ctx.effect(registerAll, 'tool-unisearch');
  }
  return registerAll();
}

export { callGatewayRpc, resolveGatewayToken, resolveGatewayUrl } from './rpc.js';
