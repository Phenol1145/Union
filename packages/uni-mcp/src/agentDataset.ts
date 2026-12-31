import { GatewayClientError, type GatewayRemoteClient } from '@uni/gateway-client';
import type { JsonSchemaObject, UniMcpToolDefinition } from './tools.js';

const category = { type: 'string', enum: ['tables', 'graphs'] };
const text = { type: 'string', minLength: 1 };
const revision = { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER };
const target = { category, id: text };
const write = { ...target, expectedRevision: revision, taskId: text };
const stream = {
  ...target, after: { ...revision, description: '上次返回的 cursor，首次可省略。' },
  limit: { type: 'integer', minimum: 1, maximum: 100, default: 50 },
  waitMs: { type: 'integer', minimum: 0, maximum: 15000, default: 0,
    description: '若无新事件，最多等候指定毫秒数。再次调用时传回 cursor。' },
};

function object(properties: Record<string, unknown>, required: string[]): JsonSchemaObject {
  return { type: 'object', properties, required, additionalProperties: false };
}

const node = { id: text, label: text, category: text, typeIds: { type: 'array', items: text, minItems: 1, uniqueItems: true } };
const edge = {
  id: text, source: text, target: text, label: { type: 'string' }, typeId: text,
  kind: { type: 'string', enum: ['prerequisite','depends','derives','references'] },
  directed: { type: 'boolean' }, weight: { type: 'number' },
};
const operation = (op: string, fields: object, required: string[] = ['id']) =>
  object({ op: { type: 'string', const: op }, ...fields }, ['op', ...required]);
const operations = {
  type: 'array', minItems: 1, maxItems: 100,
  items: { oneOf: [
    operation('setCell', {
      rowId: text, columnId: text, value: { type: ['string', 'number', 'boolean', 'null'] },
      cellType: { oneOf: [
        { type: 'null' },
        object({ kind: { const: 'formula' } }, ['kind']),
        object({ kind: { const: 'code' }, language: text }, ['kind','language']),
      ] },
    }, ['rowId','columnId','value']),
    operation('addNode', node, ['id','label']), operation('updateNode', node), operation('deleteNode', { id: text }),
    operation('addEdge', edge, ['id','source','target']), operation('updateEdge', edge), operation('deleteEdge', { id: text }),
  ] },
};

const methods = {
  whoami: ['查看服务端注册的当前 Agent、模型、软硬件所有者及任务角色。', object({}, [])],
  list: ['列出获准访问的数据集及 revision、pointerId。', object({ category }, ['category'])],
  read: ['按 ID 读取 data、revision、pointerId。修改前请读取当前版本。', object(target, ['category','id'])],
  save: ['保存完整数据集。新建传 expectedRevision=0，更新传读取时的 revision。发生 CONFLICT 请重读并合并。',
    object({ ...write, data: { type: 'object' } }, ['category','id','expectedRevision','data'])],
  patch: ['使用稳定 ID 原子修改单元格或图节点、边。单元格省略 cellType 保留格式，null 清除格式。',
    object({ ...write, operations }, ['category','id','expectedRevision','operations'])],
  changes: ['按游标订阅成功变更。传 waitMs 等待新事件，使用返回的 cursor 续订。', object(stream, ['category','id'])],
  audit: ['按游标读取授权范围内的审计记录，可用 waitMs 等待。', object(stream, ['category','id'])],
} as const;

function invalid(): never {
  throw new GatewayClientError('INVALID_PARAMS', '请检查分类、ID、版本、操作及游标参数。禁止传入身份或其他额外字段。');
}

// Clients can skip JSON Schema validation. Reject unexpected top-level fields here;
// the engine validates the actual dataset and each operation in its transaction.
function validate(schema: JsonSchemaObject, args: Record<string, unknown>): void {
  if (schema.required?.some(k => !Object.hasOwn(args, k))) invalid();
  for (const [key, value] of Object.entries(args)) {
    if (!Object.hasOwn(schema.properties, key)) invalid();
    const field = schema.properties[key] as { type: string; minimum: number; maximum: number };
    if (field.type === 'integer' && (typeof value !== 'number' || !Number.isSafeInteger(value) ||
        value < field.minimum || value > field.maximum)) invalid();
    if (field.type === 'string' && (typeof value !== 'string' || !value.trim())) invalid();
    if (field.type === 'object' && (!value || typeof value !== 'object' || Array.isArray(value))) invalid();
    if (field.type === 'array' && (!Array.isArray(value) || !value.length || value.length > 100)) invalid();
  }
  if ('category' in schema.properties && args.category !== 'tables' && args.category !== 'graphs') invalid();
}

interface PublicIdentity {
  id: string;
  typeId: string;
  type: { model: string; hardwareOwner: string; softwareOwner: string };
  createdAt: number;
  status: string;
  assignments: Array<{ issueId: string; role: string }>;
}

// Keep the public contract narrow even if an engine adds internal identity fields.
async function whoami(client: GatewayRemoteClient): Promise<PublicIdentity> {
  const { id, typeId, type, createdAt, status, assignments } =
    await client.call<PublicIdentity>('agentDataset', 'whoami', {});
  const { model, hardwareOwner, softwareOwner } = type;
  return {
    id, typeId, type: { model, hardwareOwner, softwareOwner }, createdAt, status,
    assignments: assignments.map(({ issueId, role }) => ({ issueId, role })),
  };
}

type Page = { events: unknown[]; cursor: number; revision: number };

async function poll(client: GatewayRemoteClient, method: 'changes' | 'audit',
                    args: Record<string, unknown>, signal: AbortSignal): Promise<Page> {
  const { waitMs = 0, ...params } = args;
  const deadline = performance.now() + Number(waitMs);
  let pause = 250;
  while (true) {
    signal.throwIfAborted();
    const page = await client.call<Page>('agentDataset', method, params);
    if (!Array.isArray(page?.events) || !Number.isSafeInteger(page.cursor) ||
        page.cursor < Number(params.after ?? 0) || !Number.isSafeInteger(page.revision)) {
      throw new GatewayClientError('INTERNAL', '无效的变更游标响应。');
    }
    const remaining = deadline - performance.now();
    if (page.events.length || remaining <= 1) return page;
    params.after = page.cursor;
    await new Promise<void>(resolve => {
      const finish = () => {
        clearTimeout(timer);
        signal.removeEventListener('abort', finish);
        resolve();
      };
      const timer = setTimeout(finish, Math.ceil(Math.min(pause, remaining)));
      signal.addEventListener('abort', finish, { once: true });
      if (signal.aborted) finish();
    });
    pause = Math.min(1000, pause * 2);
  }
}

/** This catalog replaces the full catalog. Never route agent requests to legacy dataset.*. */
export function agentDatasetTools(signal: AbortSignal): UniMcpToolDefinition[] {
  return Object.entries(methods).map(([method, [description, inputSchema]]) => ({
    name: method === 'whoami' ? 'union_agent_whoami' : 'union_dataset_' + method,
    namespace: 'dataset',
    access: method === 'save' || method === 'patch' ? 'write' : 'read',
    description,
    inputSchema,
    handler: async (args, client) => {
      validate(inputSchema, args);
      if (method === 'whoami') return whoami(client);
      if (method === 'changes' || method === 'audit') return poll(client, method, args, signal);
      return client.call('agentDataset', method, args);
    },
  }));
}

/** Never follow redirects or forward the credential to discovery, other namespaces or a second service. */
export function agentTransport(serverUrl: string | undefined, token: string): { serverUrl: string; fetchFn: typeof fetch } {
  if (!/^[a-zA-Z0-9_-]{32,256}$/.test(token)) throw new Error('UNION_AGENT_TOKEN 格式无效。');
  const badEndpoint = new Error('Agent 需要显式指定本机回环地址，例如 --url http://127.0.0.1:端口。');
  let endpoint: URL;
  try { endpoint = new URL(serverUrl ?? ''); } catch { throw badEndpoint; }
  if (!['http:', 'https:'].includes(endpoint.protocol) ||
      !['127.0.0.1', '[::1]', 'localhost'].includes(endpoint.hostname) ||
      endpoint.username || endpoint.password || endpoint.pathname !== '/' || endpoint.search || endpoint.hash) {
    throw badEndpoint;
  }
  if (endpoint.hostname === 'localhost') endpoint.hostname = '127.0.0.1';
  const origin = endpoint.origin;
  return {
    serverUrl: origin,
    fetchFn: async (url, init) => {
      if (url !== origin + '/rpc' || init?.method !== 'POST' || typeof init.body !== 'string') throw badEndpoint;
      const req = JSON.parse(init.body);
      if (req.ns !== 'agentDataset' || !Object.hasOwn(methods, req.method) || req.auth) throw badEndpoint;
      return fetch(url, {
        ...init, redirect: 'error',
        headers: { 'Content-Type': 'application/json', 'X-Union-Agent-Token': token },
      });
    },
  };
}
