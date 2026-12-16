import { callGatewayRpc, rpcCall } from './rpc.js';

/** Cordis plugin name. */
export const name = 'tool-unianki';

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

function createListDecksTool(config) {
  return {
    name: 'unianki_list_decks',
    description: 'List all UniAnki / UniCards decks and their scheduling counters via cards.listDecks.',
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
          result: { description: 'UniAnki cards.listDecks canonical JSON result.' },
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
      title: 'unianki_list_decks',
      rawInput: args,
    }),
    async execute(_args = {}, exec = {}) {
      const result = await rpcCall('cards', 'listDecks', {}, {
        config,
        timeoutMs: 30_000,
        signal: exec?.signal,
      });
      return { method: 'cards.listDecks', result };
    },
  };
}

function createGetQueueTool(config) {
  return {
    name: 'unianki_get_queue',
    description: 'Fetch due and new study queue cards from UniAnki via cards.getQueue.',
    parameters: {
      type: 'object',
      properties: {
        deckId: {
          type: 'string',
          description: 'Optional deck ID to filter due cards.',
        },
        lectureId: {
          type: 'string',
          description: 'Optional lecture ID to filter due cards.',
        },
        limit: {
          type: 'integer',
          description: 'Optional maximum number of due cards to return.',
        },
      },
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          method: { type: 'string' },
          result: { description: 'UniAnki cards.getQueue canonical JSON result.' },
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
      title: 'unianki_get_queue',
      rawInput: args,
    }),
    async execute(args = {}, exec = {}) {
      const input = args === undefined || args === null ? {} : asObject(args, 'unianki_get_queue');
      const params = {};
      if (input.deckId !== undefined) {
        if (typeof input.deckId !== 'string' || input.deckId.trim().length === 0) {
          throw new Error('unianki_get_queue "deckId" must be a non-empty string');
        }
        params.deckId = input.deckId;
      }
      if (input.lectureId !== undefined) {
        if (typeof input.lectureId !== 'string' || input.lectureId.trim().length === 0) {
          throw new Error('unianki_get_queue "lectureId" must be a non-empty string');
        }
        params.lectureId = input.lectureId;
      }
      if (input.limit !== undefined) {
        if (typeof input.limit !== 'number' || !Number.isInteger(input.limit) || input.limit <= 0) {
          throw new Error('unianki_get_queue "limit" must be a positive integer');
        }
        params.limit = input.limit;
      }
      const result = await rpcCall('cards', 'getQueue', params, {
        config,
        timeoutMs: 30_000,
        signal: exec?.signal,
      });
      return { method: 'cards.getQueue', result };
    },
  };
}

function createUpsertNoteTool(config) {
  return {
    name: 'unianki_upsert_note',
    description: 'Create or update a flashcard note in UniAnki via cards.upsertNote.',
    parameters: {
      type: 'object',
      properties: {
        id: {
          type: 'string',
          description: 'Optional existing note ID to update; omit to create a new note.',
        },
        modelId: {
          type: 'string',
          description: 'Note model identifier (e.g. "basic", "basic-reversed", "cloze", or custom model ID).',
        },
        deckId: {
          type: 'string',
          description: 'Optional target deck ID.',
        },
        fields: {
          type: 'object',
          additionalProperties: true,
          description: 'Field name to string content mapping (e.g. { "Front": "...", "Back": "..." }).',
        },
        tags: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional tags attached to the note.',
        },
        lectureIds: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional lecture IDs associated with the note.',
        },
        sourcePointer: {
          type: 'string',
          description: 'Optional UniPointer URI referencing the note source.',
        },
      },
      required: ['modelId', 'fields'],
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          method: { type: 'string' },
          result: { description: 'UniAnki cards.upsertNote canonical JSON result.' },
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
      title: 'unianki_upsert_note',
      rawInput: args,
    }),
    async execute(args, exec = {}) {
      const input = asObject(args, 'unianki_upsert_note');
      if (typeof input.modelId !== 'string' || input.modelId.trim().length === 0) {
        throw new Error('unianki_upsert_note requires a non-empty string "modelId" parameter');
      }
      if (!input.fields || typeof input.fields !== 'object' || Array.isArray(input.fields)) {
        throw new Error('unianki_upsert_note requires an object "fields" parameter');
      }
      const params = {
        modelId: input.modelId,
        fields: input.fields,
      };
      if (input.id !== undefined) {
        if (typeof input.id !== 'string' || input.id.trim().length === 0) {
          throw new Error('unianki_upsert_note "id" must be a non-empty string');
        }
        params.id = input.id;
      }
      if (input.deckId !== undefined) {
        if (typeof input.deckId !== 'string' || input.deckId.trim().length === 0) {
          throw new Error('unianki_upsert_note "deckId" must be a non-empty string');
        }
        params.deckId = input.deckId;
      }
      if (input.tags !== undefined) {
        if (!Array.isArray(input.tags) || input.tags.some((t) => typeof t !== 'string')) {
          throw new Error('unianki_upsert_note "tags" must be an array of strings');
        }
        params.tags = input.tags;
      }
      if (input.lectureIds !== undefined) {
        if (!Array.isArray(input.lectureIds) || input.lectureIds.some((id) => typeof id !== 'string')) {
          throw new Error('unianki_upsert_note "lectureIds" must be an array of strings');
        }
        params.lectureIds = input.lectureIds;
      }
      if (input.sourcePointer !== undefined) {
        if (typeof input.sourcePointer !== 'string') {
          throw new Error('unianki_upsert_note "sourcePointer" must be a string');
        }
        params.sourcePointer = input.sourcePointer;
      }
      const result = await rpcCall('cards', 'upsertNote', params, {
        config,
        timeoutMs: 30_000,
        signal: exec?.signal,
      });
      return { method: 'cards.upsertNote', result };
    },
  };
}

/**
 * Build the 3 UniAnki DSH tool definitions for a given plugin config.
 *
 * @param {object} [config]
 */
export function createUniAnkiTools(config = {}) {
  return [
    createListDecksTool(config),
    createGetQueueTool(config),
    createUpsertNoteTool(config),
  ];
}

/**
 * Cordis plugin entrypoint: mounts UniAnki tools onto `ctx.tools` and disposes
 * all registrations cleanly via `ctx.effect`.
 *
 * @param {object} ctx
 * @param {object} [config]
 */
export function apply(ctx, config = {}) {
  const registerAll = () => {
    const disposers = createUniAnkiTools(config).map((tool) => ctx.tools.register(tool));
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
    return ctx.effect(registerAll, 'tool-unianki');
  }
  return registerAll();
}

export { callGatewayRpc, rpcCall, resolveGatewayToken, resolveGatewayUrl } from './rpc.js';
