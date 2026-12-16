import { callGatewayRpc, rpcCall } from './rpc.js';

/** Cordis plugin name. */
export const name = 'tool-unioffice';

/** Cordis services required by this plugin. */
export const inject = ['tools'];

const OFFICE_OUTPUT_FORMATS = ['pdf', 'docx', 'xlsx', 'pptx', 'odt', 'ods', 'odp', 'html', 'txt', 'csv', 'png'];

function formatJsonText(value) {
  return [{ type: 'text', text: JSON.stringify(value, null, 2) }];
}

function asObject(args, toolName) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) {
    throw new Error(`${toolName} requires an object argument`);
  }
  return args;
}

function createHealthTool(config) {
  return {
    name: 'unioffice_health',
    description: 'Check UniOffice LibreOffice backend health, binary version, UNO status, and supported formats.',
    parameters: {
      type: 'object',
      properties: {
        sofficePath: {
          type: 'string',
          description: 'Optional override path to the soffice binary.',
        },
        force: {
          type: 'boolean',
          description: 'Optional flag to bypass cached health status.',
        },
      },
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          method: { type: 'string' },
          result: { description: 'UniOffice office.health canonical JSON result.' },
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
      title: 'unioffice_health',
      rawInput: args,
    }),
    async execute(args = {}, exec = {}) {
      const input = args === undefined || args === null ? {} : asObject(args, 'unioffice_health');
      const params = {};
      if (input.sofficePath !== undefined) {
        if (typeof input.sofficePath !== 'string' || input.sofficePath.trim().length === 0) {
          throw new Error('unioffice_health "sofficePath" must be a non-empty string');
        }
        params.sofficePath = input.sofficePath;
      }
      if (input.force !== undefined) {
        if (typeof input.force !== 'boolean') {
          throw new Error('unioffice_health "force" must be a boolean');
        }
        params.force = input.force;
      }
      const result = await rpcCall('office', 'health', params, {
        config,
        timeoutMs: 30_000,
        signal: exec?.signal,
      });
      return { method: 'office.health', result };
    },
  };
}

function createInspectTool(config) {
  return {
    name: 'unioffice_inspect',
    description: 'Inspect an Office document (DOCX, XLSX, PPTX, ODT, ODS, ODP) for headings, paragraphs, sheets, or slides via office.inspect.',
    parameters: {
      type: 'object',
      properties: {
        fileName: {
          type: 'string',
          description: 'File name with extension (e.g. "report.docx", "budget.xlsx").',
        },
        path: {
          type: 'string',
          description: 'Path to the input file (provide either path or contentBase64).',
        },
        contentBase64: {
          type: 'string',
          description: 'Base64-encoded file payload (provide either path or contentBase64).',
        },
        sofficePath: {
          type: 'string',
          description: 'Optional override path to the soffice binary.',
        },
        timeoutMs: {
          type: 'integer',
          description: 'Optional inspection timeout in milliseconds.',
        },
      },
      required: ['fileName'],
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          method: { type: 'string' },
          result: { description: 'UniOffice office.inspect canonical JSON result.' },
        },
        required: ['method', 'result'],
        additionalProperties: false,
      },
      render: (_args, value) => formatJsonText(value),
    },
    timeoutMs: 60_000,
    isConcurrencySafe: () => true,
    presentCall: (args) => ({
      card: 'generic',
      title: 'unioffice_inspect',
      rawInput: args,
    }),
    async execute(args, exec = {}) {
      const input = asObject(args, 'unioffice_inspect');
      if (typeof input.fileName !== 'string' || input.fileName.trim().length === 0) {
        throw new Error('unioffice_inspect requires a non-empty string "fileName" parameter');
      }
      const hasPath = typeof input.path === 'string' && input.path.trim().length > 0;
      const hasContent = typeof input.contentBase64 === 'string' && input.contentBase64.length > 0;
      if (!hasPath && !hasContent) {
        throw new Error('unioffice_inspect requires either "path" or "contentBase64"');
      }
      const params = { fileName: input.fileName };
      if (hasPath) params.path = input.path;
      if (hasContent) params.contentBase64 = input.contentBase64;
      if (input.sofficePath !== undefined) {
        if (typeof input.sofficePath !== 'string') {
          throw new Error('unioffice_inspect "sofficePath" must be a string');
        }
        params.sofficePath = input.sofficePath;
      }
      if (input.timeoutMs !== undefined) {
        if (typeof input.timeoutMs !== 'number' || !Number.isInteger(input.timeoutMs) || input.timeoutMs <= 0) {
          throw new Error('unioffice_inspect "timeoutMs" must be a positive integer');
        }
        params.timeoutMs = input.timeoutMs;
      }
      const rpcTimeoutMs = params.timeoutMs ? Math.max(params.timeoutMs + 5_000, 30_000) : 60_000;
      const result = await rpcCall('office', 'inspect', params, {
        config,
        timeoutMs: rpcTimeoutMs,
        signal: exec?.signal,
      });
      return { method: 'office.inspect', result };
    },
  };
}

function createConvertTool(config) {
  return {
    name: 'unioffice_convert',
    description: 'Convert an Office document to a target format (pdf, docx, xlsx, pptx, odt, ods, odp, html, txt, csv, png) via office.convert.',
    parameters: {
      type: 'object',
      properties: {
        fileName: {
          type: 'string',
          description: 'Input file name with extension.',
        },
        targetFormat: {
          type: 'string',
          enum: OFFICE_OUTPUT_FORMATS,
          description: 'Target output format.',
        },
        path: {
          type: 'string',
          description: 'Path to the input file (provide either path or contentBase64).',
        },
        contentBase64: {
          type: 'string',
          description: 'Base64-encoded file payload (provide either path or contentBase64).',
        },
        sofficePath: {
          type: 'string',
          description: 'Optional override path to the soffice binary.',
        },
        timeoutMs: {
          type: 'integer',
          description: 'Optional conversion timeout in milliseconds.',
        },
      },
      required: ['fileName', 'targetFormat'],
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          method: { type: 'string' },
          result: { description: 'UniOffice office.convert canonical JSON result.' },
        },
        required: ['method', 'result'],
        additionalProperties: false,
      },
      render: (_args, value) => formatJsonText(value),
    },
    timeoutMs: 90_000,
    isConcurrencySafe: () => false,
    presentCall: (args) => ({
      card: 'generic',
      title: 'unioffice_convert',
      rawInput: args,
    }),
    async execute(args, exec = {}) {
      const input = asObject(args, 'unioffice_convert');
      if (typeof input.fileName !== 'string' || input.fileName.trim().length === 0) {
        throw new Error('unioffice_convert requires a non-empty string "fileName" parameter');
      }
      if (typeof input.targetFormat !== 'string' || !OFFICE_OUTPUT_FORMATS.includes(input.targetFormat)) {
        throw new Error(`unioffice_convert "targetFormat" must be one of: ${OFFICE_OUTPUT_FORMATS.join(', ')}`);
      }
      const hasPath = typeof input.path === 'string' && input.path.trim().length > 0;
      const hasContent = typeof input.contentBase64 === 'string' && input.contentBase64.length > 0;
      if (!hasPath && !hasContent) {
        throw new Error('unioffice_convert requires either "path" or "contentBase64"');
      }
      const params = {
        fileName: input.fileName,
        targetFormat: input.targetFormat,
      };
      if (hasPath) params.path = input.path;
      if (hasContent) params.contentBase64 = input.contentBase64;
      if (input.sofficePath !== undefined) {
        if (typeof input.sofficePath !== 'string') {
          throw new Error('unioffice_convert "sofficePath" must be a string');
        }
        params.sofficePath = input.sofficePath;
      }
      if (input.timeoutMs !== undefined) {
        if (typeof input.timeoutMs !== 'number' || !Number.isInteger(input.timeoutMs) || input.timeoutMs <= 0) {
          throw new Error('unioffice_convert "timeoutMs" must be a positive integer');
        }
        params.timeoutMs = input.timeoutMs;
      }
      const rpcTimeoutMs = params.timeoutMs ? Math.max(params.timeoutMs + 5_000, 30_000) : 90_000;
      const result = await rpcCall('office', 'convert', params, {
        config,
        timeoutMs: rpcTimeoutMs,
        signal: exec?.signal,
      });
      return { method: 'office.convert', result };
    },
  };
}

/**
 * Build the 3 UniOffice DSH tool definitions for a given plugin config.
 *
 * @param {object} [config]
 */
export function createUniOfficeTools(config = {}) {
  return [
    createHealthTool(config),
    createInspectTool(config),
    createConvertTool(config),
  ];
}

/**
 * Cordis plugin entrypoint: mounts UniOffice tools onto `ctx.tools` and disposes
 * all registrations cleanly via `ctx.effect`.
 *
 * @param {object} ctx
 * @param {object} [config]
 */
export function apply(ctx, config = {}) {
  const registerAll = () => {
    const disposers = createUniOfficeTools(config).map((tool) => ctx.tools.register(tool));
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
    return ctx.effect(registerAll, 'tool-unioffice');
  }
  return registerAll();
}

export { callGatewayRpc, rpcCall, resolveGatewayToken, resolveGatewayUrl } from './rpc.js';
