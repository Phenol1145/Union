import { callGatewayRpc, rpcCall } from './rpc.js';

/** Cordis plugin name. */
export const name = 'tool-unimanager';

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

function copyOptionalStrings(input, target, keys, toolName) {
  for (const key of keys) {
    if (input[key] !== undefined) {
      if (typeof input[key] !== 'string') {
        throw new Error(`${toolName} "${key}" must be a string`);
      }
      target[key] = input[key];
    }
  }
}

function copyOptionalStringArrays(input, target, keys, toolName) {
  for (const key of keys) {
    if (input[key] !== undefined) {
      if (!Array.isArray(input[key]) || input[key].some((item) => typeof item !== 'string')) {
        throw new Error(`${toolName} "${key}" must be an array of strings`);
      }
      target[key] = input[key];
    }
  }
}

function createProjectListTool(config) {
  return {
    name: 'unimanager_project_list',
    description: 'List all UniManager projects in the active workspace.',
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
          result: { description: 'UniManager manager.projectList canonical JSON result.' },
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
      title: 'unimanager_project_list',
      rawInput: args,
    }),
    async execute(_args = {}, exec = {}) {
      const result = await rpcCall('manager', 'projectList', {}, {
        config,
        timeoutMs: 30_000,
        signal: exec?.signal,
      });
      return { method: 'manager.projectList', result };
    },
  };
}

function createIssueListTool(config) {
  return {
    name: 'unimanager_issue_list',
    description: 'List UniManager issues with optional project, state, priority, cycle, module, label, or search filters.',
    parameters: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Optional project ID filter.' },
        projectKey: { type: 'string', description: 'Optional project key filter (e.g. "UNI").' },
        stateGroup: { type: 'string', description: 'Optional workflow state group filter.' },
        stateName: { type: 'string', description: 'Optional workflow state name filter.' },
        priority: { type: 'string', description: 'Optional issue priority filter.' },
        issueType: { type: 'string', description: 'Optional issue type filter.' },
        assigneeRef: { type: 'string', description: 'Optional assignee reference filter.' },
        cycleId: { type: 'string', description: 'Optional cycle ID filter.' },
        moduleId: { type: 'string', description: 'Optional module ID filter.' },
        label: { type: 'string', description: 'Optional label filter.' },
        search: { type: 'string', description: 'Optional text search query.' },
        limit: { type: 'integer', description: 'Optional maximum number of issues to return.' },
        offset: { type: 'integer', description: 'Optional pagination offset.' },
      },
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          method: { type: 'string' },
          result: { description: 'UniManager manager.issueList canonical JSON result.' },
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
      title: 'unimanager_issue_list',
      rawInput: args,
    }),
    async execute(args = {}, exec = {}) {
      const input = args === undefined || args === null ? {} : asObject(args, 'unimanager_issue_list');
      const params = {};
      copyOptionalStrings(
        input,
        params,
        [
          'projectId',
          'projectKey',
          'stateGroup',
          'stateName',
          'priority',
          'issueType',
          'assigneeRef',
          'cycleId',
          'moduleId',
          'label',
          'search',
        ],
        'unimanager_issue_list',
      );
      if (input.limit !== undefined) {
        if (typeof input.limit !== 'number' || !Number.isInteger(input.limit) || input.limit <= 0) {
          throw new Error('unimanager_issue_list "limit" must be a positive integer');
        }
        params.limit = input.limit;
      }
      if (input.offset !== undefined) {
        if (typeof input.offset !== 'number' || !Number.isInteger(input.offset) || input.offset < 0) {
          throw new Error('unimanager_issue_list "offset" must be a non-negative integer');
        }
        params.offset = input.offset;
      }
      const result = await rpcCall('manager', 'issueList', params, {
        config,
        timeoutMs: 30_000,
        signal: exec?.signal,
      });
      return { method: 'manager.issueList', result };
    },
  };
}

function createIssueCreateTool(config) {
  return {
    name: 'unimanager_issue_create',
    description: 'Create a new issue in a UniManager project.',
    parameters: {
      type: 'object',
      properties: {
        projectIdOrKey: { type: 'string', description: 'Target project ID or key.' },
        title: { type: 'string', description: 'Issue title.' },
        descriptionMd: { type: 'string', description: 'Optional Markdown description.' },
        stateGroup: { type: 'string', description: 'Optional workflow state group.' },
        stateName: { type: 'string', description: 'Optional workflow state name.' },
        priority: { type: 'string', description: 'Optional issue priority.' },
        issueType: { type: 'string', description: 'Optional issue type.' },
        labels: { type: 'array', items: { type: 'string' }, description: 'Optional labels.' },
        assigneeRefs: { type: 'array', items: { type: 'string' }, description: 'Optional assignee references.' },
        cycleId: { type: 'string', description: 'Optional cycle ID.' },
        moduleId: { type: 'string', description: 'Optional module ID.' },
        dueDate: { type: 'string', description: 'Optional ISO due date.' },
      },
      required: ['projectIdOrKey', 'title'],
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          method: { type: 'string' },
          result: { description: 'UniManager manager.issueCreate canonical JSON result.' },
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
      title: 'unimanager_issue_create',
      rawInput: args,
    }),
    async execute(args, exec = {}) {
      const input = asObject(args, 'unimanager_issue_create');
      if (typeof input.projectIdOrKey !== 'string' || input.projectIdOrKey.trim().length === 0) {
        throw new Error('unimanager_issue_create requires a non-empty string "projectIdOrKey" parameter');
      }
      if (typeof input.title !== 'string' || input.title.trim().length === 0) {
        throw new Error('unimanager_issue_create requires a non-empty string "title" parameter');
      }
      const params = {
        projectIdOrKey: input.projectIdOrKey,
        title: input.title,
      };
      copyOptionalStrings(
        input,
        params,
        ['descriptionMd', 'stateGroup', 'stateName', 'priority', 'issueType', 'cycleId', 'moduleId', 'dueDate'],
        'unimanager_issue_create',
      );
      copyOptionalStringArrays(input, params, ['labels', 'assigneeRefs'], 'unimanager_issue_create');
      const result = await rpcCall('manager', 'issueCreate', params, {
        config,
        timeoutMs: 30_000,
        signal: exec?.signal,
      });
      return { method: 'manager.issueCreate', result };
    },
  };
}

function createIssueUpdateTool(config) {
  return {
    name: 'unimanager_issue_update',
    description: 'Update an existing UniManager issue by ID or identifier (e.g. "UNI-42").',
    parameters: {
      type: 'object',
      properties: {
        idOrIdentifier: { type: 'string', description: 'Issue ID or human-readable identifier.' },
        title: { type: 'string', description: 'Optional updated title.' },
        descriptionMd: { type: 'string', description: 'Optional updated Markdown description.' },
        stateGroup: { type: 'string', description: 'Optional updated workflow state group.' },
        stateName: { type: 'string', description: 'Optional updated workflow state name.' },
        priority: { type: 'string', description: 'Optional updated priority.' },
        issueType: { type: 'string', description: 'Optional updated issue type.' },
        labels: { type: 'array', items: { type: 'string' }, description: 'Optional updated labels.' },
        assigneeRefs: { type: 'array', items: { type: 'string' }, description: 'Optional updated assignee references.' },
        cycleId: { type: 'string', description: 'Optional updated cycle ID.' },
        moduleId: { type: 'string', description: 'Optional updated module ID.' },
        dueDate: { type: 'string', description: 'Optional updated ISO due date.' },
      },
      required: ['idOrIdentifier'],
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          method: { type: 'string' },
          result: { description: 'UniManager manager.issueUpdate canonical JSON result.' },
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
      title: 'unimanager_issue_update',
      rawInput: args,
    }),
    async execute(args, exec = {}) {
      const input = asObject(args, 'unimanager_issue_update');
      if (typeof input.idOrIdentifier !== 'string' || input.idOrIdentifier.trim().length === 0) {
        throw new Error('unimanager_issue_update requires a non-empty string "idOrIdentifier" parameter');
      }
      const params = { idOrIdentifier: input.idOrIdentifier };
      copyOptionalStrings(
        input,
        params,
        ['title', 'descriptionMd', 'stateGroup', 'stateName', 'priority', 'issueType', 'cycleId', 'moduleId', 'dueDate'],
        'unimanager_issue_update',
      );
      copyOptionalStringArrays(input, params, ['labels', 'assigneeRefs'], 'unimanager_issue_update');
      const result = await rpcCall('manager', 'issueUpdate', params, {
        config,
        timeoutMs: 30_000,
        signal: exec?.signal,
      });
      return { method: 'manager.issueUpdate', result };
    },
  };
}

function createCycleListTool(config) {
  return {
    name: 'unimanager_cycle_list',
    description: 'List UniManager cycles, optionally scoped to a specific project.',
    parameters: {
      type: 'object',
      properties: {
        projectIdOrKey: {
          type: 'string',
          description: 'Optional project ID or key to filter cycles.',
        },
      },
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          method: { type: 'string' },
          result: { description: 'UniManager manager.cycleList canonical JSON result.' },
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
      title: 'unimanager_cycle_list',
      rawInput: args,
    }),
    async execute(args = {}, exec = {}) {
      const input = args === undefined || args === null ? {} : asObject(args, 'unimanager_cycle_list');
      const params = {};
      copyOptionalStrings(input, params, ['projectIdOrKey'], 'unimanager_cycle_list');
      const result = await rpcCall('manager', 'cycleList', params, {
        config,
        timeoutMs: 30_000,
        signal: exec?.signal,
      });
      return { method: 'manager.cycleList', result };
    },
  };
}

function createModuleListTool(config) {
  return {
    name: 'unimanager_module_list',
    description: 'List UniManager modules, optionally scoped to a specific project.',
    parameters: {
      type: 'object',
      properties: {
        projectIdOrKey: {
          type: 'string',
          description: 'Optional project ID or key to filter modules.',
        },
      },
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          method: { type: 'string' },
          result: { description: 'UniManager manager.moduleList canonical JSON result.' },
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
      title: 'unimanager_module_list',
      rawInput: args,
    }),
    async execute(args = {}, exec = {}) {
      const input = args === undefined || args === null ? {} : asObject(args, 'unimanager_module_list');
      const params = {};
      copyOptionalStrings(input, params, ['projectIdOrKey'], 'unimanager_module_list');
      const result = await rpcCall('manager', 'moduleList', params, {
        config,
        timeoutMs: 30_000,
        signal: exec?.signal,
      });
      return { method: 'manager.moduleList', result };
    },
  };
}

/**
 * Build the 6 UniManager DSH tool definitions for a given plugin config.
 *
 * @param {object} [config]
 */
export function createUniManagerTools(config = {}) {
  return [
    createProjectListTool(config),
    createIssueListTool(config),
    createIssueCreateTool(config),
    createIssueUpdateTool(config),
    createCycleListTool(config),
    createModuleListTool(config),
  ];
}

/**
 * Cordis plugin entrypoint: mounts UniManager tools onto `ctx.tools` and disposes
 * all registrations cleanly via `ctx.effect`.
 *
 * @param {object} ctx
 * @param {object} [config]
 */
export function apply(ctx, config = {}) {
  const registerAll = () => {
    const disposers = createUniManagerTools(config).map((tool) => ctx.tools.register(tool));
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
    return ctx.effect(registerAll, 'tool-unimanager');
  }
  return registerAll();
}

export { callGatewayRpc, rpcCall, resolveGatewayToken, resolveGatewayUrl } from './rpc.js';
