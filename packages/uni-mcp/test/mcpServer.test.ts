import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import * as child_process from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createGatewayRemoteClient } from '@uni/gateway-client';
import {
  UniMcpServer,
  StdioFrameDecoder,
  createUnionToolCatalog,
  type JsonRpcResponse,
} from '../dist/index.js';
import { startUniEngineServer } from '../../uniengine/dist/gateway/server.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BIN_PATH = path.resolve(__dirname, '..', 'bin', 'uni-mcp.mjs');

/** 与真实 uni-mcp 子进程通过 stdio 管道交互的轻量测试客户端 */
class StdioMcpTestClient {
  public readonly proc: child_process.ChildProcessWithoutNullStreams;
  public readonly stderrChunks: string[] = [];
  private readonly pending = new Map<
    string | number,
    { resolve: (resp: JsonRpcResponse) => void; reject: (err: Error) => void }
  >();
  private readonly decoder = new StdioFrameDecoder();
  private nextId = 1;

  constructor(args: string[], env: Record<string, string | undefined> = {}) {
    this.proc = child_process.spawn(process.execPath, [BIN_PATH, ...args], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, ...env },
    });

    this.proc.stderr.setEncoding('utf8');
    this.proc.stderr.on('data', (chunk: string) => {
      this.stderrChunks.push(chunk);
    });

    this.proc.stdout.on('data', (chunk: Buffer) => {
      const frames = this.decoder.push(chunk);
      for (const frame of frames) {
        const msg = JSON.parse(frame) as JsonRpcResponse;
        if (msg.id !== null && msg.id !== undefined) {
          const waiter = this.pending.get(msg.id);
          if (waiter) {
            this.pending.delete(msg.id);
            waiter.resolve(msg);
          }
        }
      }
    });

    this.proc.on('exit', (code) => {
      for (const [, waiter] of this.pending) {
        waiter.reject(
          new Error(
            `uni-mcp 子进程提前退出 (code=${code}), stderr:\n${this.stderrChunks.join('')}`
          )
        );
      }
      this.pending.clear();
    });
  }

  public request(
    method: string,
    params?: Record<string, unknown>,
    opts: { framing?: 'ndjson' | 'content-length'; timeoutMs?: number } = {}
  ): Promise<JsonRpcResponse> {
    const id = this.nextId++;
    const payload = JSON.stringify({
      jsonrpc: '2.0',
      id,
      method,
      ...(params !== undefined ? { params } : {}),
    });
    const timeoutMs = opts.timeoutMs ?? 15_000;

    return new Promise<JsonRpcResponse>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(
          new Error(
            `MCP 请求超时 (${method}, id=${id}), stderr:\n${this.stderrChunks.join('')}`
          )
        );
      }, timeoutMs);

      this.pending.set(id, {
        resolve: (resp) => {
          clearTimeout(timer);
          resolve(resp);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      });

      if (opts.framing === 'content-length') {
        const bytes = Buffer.byteLength(payload, 'utf8');
        this.proc.stdin.write(`Content-Length: ${bytes}\r\n\r\n${payload}`);
      } else {
        this.proc.stdin.write(`${payload}\n`);
      }
    });
  }

  public notify(method: string, params?: Record<string, unknown>): void {
    const payload = JSON.stringify({
      jsonrpc: '2.0',
      method,
      ...(params !== undefined ? { params } : {}),
    });
    this.proc.stdin.write(`${payload}\n`);
  }

  public async close(): Promise<number | null> {
    if (this.proc.exitCode !== null) return this.proc.exitCode;
    return await new Promise<number | null>((resolve) => {
      const timer = setTimeout(() => {
        try {
          this.proc.kill('SIGKILL');
        } catch {
          // ignore
        }
      }, 3000);
      this.proc.once('exit', (code) => {
        clearTimeout(timer);
        resolve(code);
      });
      this.proc.stdin.end();
    });
  }
}

function parseToolJson<T = unknown>(resp: JsonRpcResponse): { isError: boolean; data: T } {
  assert.equal(resp.error, undefined, `不应返回 JSON-RPC 协议错误: ${JSON.stringify(resp.error)}`);
  const result = resp.result as { content: Array<{ type: string; text: string }>; isError?: boolean };
  assert.ok(Array.isArray(result.content) && result.content.length >= 1);
  assert.equal(result.content[0].type, 'text');
  return {
    isError: result.isError === true,
    data: JSON.parse(result.content[0].text) as T,
  };
}

describe('@uni/uni-mcp — 独立纯协议 MCP 前端端到端自证', () => {
  let vaultRoot = '';
  let registryPath = '';
  let running: Awaited<ReturnType<typeof startUniEngineServer>> | null = null;
  let gatewayUrl = '';
  const authToken = 'phase2-mcp-secret';

  before(async () => {
    vaultRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'uni-mcp-e2e-vault-'));
    registryPath = path.join(vaultRoot, '.registry.json');
    await fs.writeFile(
      path.join(vaultRoot, 'readme.md'),
      '# Union Phase 2\nMCP pure protocol frontend test fixture.\n',
      'utf8'
    );
    await fs.mkdir(path.join(vaultRoot, 'notes'), { recursive: true });
    await fs.writeFile(
      path.join(vaultRoot, 'notes', 'arch.md'),
      '# Architecture\nGateway + Pointer Kernel.\n',
      'utf8'
    );
    await fs.mkdir(path.join(vaultRoot, 'reports'), { recursive: true });
    await fs.writeFile(
      path.join(vaultRoot, 'reports', 'metrics.csv'),
      'quarter,revenue,growth\nQ1,120,15%\nQ2,148,23%\n',
      'utf8'
    );

    running = await startUniEngineServer({
      host: '127.0.0.1',
      port: 0,
      vaultRoot,
      token: authToken,
      kernelsDbPath: ':memory:',
      registryPath,
      isolated: true,
    });
    gatewayUrl = `http://127.0.0.1:${running.port}`;
  });

  after(async () => {
    await running?.dispose();
    await running?.gateway.dispose();
    await fs.rm(vaultRoot, { recursive: true, force: true });
  });

  describe('1. 协议解码与进程内 UniMcpServer 完整工具链验证', () => {
    it('StdioFrameDecoder 同时支持 NDJSON 逐行帧与 Content-Length 帧头（含分片 UTF-8）', () => {
      const decoder = new StdioFrameDecoder();
      const line1 = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' });
      const body2 = JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'ping', params: { msg: '中文测试' } });
      const header2 = `Content-Length: ${Buffer.byteLength(body2, 'utf8')}\r\n\r\n`;
      const combined = Buffer.concat([
        Buffer.from(`${line1}\n`, 'utf8'),
        Buffer.from(header2, 'utf8'),
        Buffer.from(body2, 'utf8'),
      ]);

      // 模拟 TCP/pipe 任意字节边界分片
      const out: string[] = [];
      out.push(...decoder.push(combined.subarray(0, 12)));
      out.push(...decoder.push(combined.subarray(12, 48)));
      out.push(...decoder.push(combined.subarray(48)));
      assert.equal(out.length, 2);
      assert.equal(JSON.parse(out[0]).id, 1);
      assert.equal(JSON.parse(out[1]).params.msg, '中文测试');
    });

    it('进程内全链路：initialize → tools/list → resources → vault/pointer/dataset/cards/agents/ptc', async () => {
      const gwClient = createGatewayRemoteClient({
        serverUrl: gatewayUrl,
        token: authToken,
        client: 'uni-mcp-inproc',
      });
      const mcp = new UniMcpServer({ client: gwClient });

      try {
        // 1. initialize + notifications/initialized + ping
        const initResp = await mcp.handleRequest({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: { protocolVersion: '2024-11-05', clientInfo: { name: 'test-agent', version: '1.0' } },
        });
        assert.ok(initResp && !initResp.error);
        const initRes = initResp.result as {
          protocolVersion: string;
          serverInfo: { name: string };
          capabilities: { tools?: unknown; resources?: unknown };
        };
        assert.equal(initRes.protocolVersion, '2024-11-05');
        assert.equal(initRes.serverInfo.name, '@uni/uni-mcp');
        assert.ok(initRes.capabilities.tools);
        assert.ok(initRes.capabilities.resources);

        const notifResp = await mcp.handleRequest({
          jsonrpc: '2.0',
          method: 'notifications/initialized',
        });
        assert.equal(notifResp, null, 'notification 不应返回响应');
        assert.equal(mcp.isInitialized(), true);

        const pingResp = await mcp.handleRequest({ jsonrpc: '2.0', id: 2, method: 'ping' });
        assert.deepEqual(pingResp?.result, {});

        // 2. tools/list 验证全部工具具备合法 JSON Schema
        const listResp = await mcp.handleRequest({ jsonrpc: '2.0', id: 3, method: 'tools/list' });
        const listedTools = (listResp?.result as { tools: Array<{ name: string; inputSchema: { type: string } }> }).tools;
        const catalogNames = createUnionToolCatalog().map((t) => t.name);
        assert.equal(listedTools.length, catalogNames.length);
        for (const tool of listedTools) {
          assert.equal(tool.inputSchema.type, 'object');
        }

        // 3. resources/list & resources/read
        const resListResp = await mcp.handleRequest({ jsonrpc: '2.0', id: 4, method: 'resources/list' });
        const resources = (resListResp?.result as { resources: Array<{ uri: string }> }).resources;
        const uris = resources.map((r) => r.uri);
        assert.ok(uris.includes('union://vault/health'));
        assert.ok(uris.includes('union://vault/maps'));
        assert.ok(uris.includes('union://cards/decks'));

        const healthResResp = await mcp.handleRequest({
          jsonrpc: '2.0',
          id: 5,
          method: 'resources/read',
          params: { uri: 'union://vault/health' },
        });
        const healthContents = (healthResResp?.result as { contents: Array<{ text: string }> }).contents;
        const parsedHealth = JSON.parse(healthContents[0].text) as {
          health: { ok: boolean };
          vault: { root: string };
        };
        assert.equal(parsedHealth.health.ok, true);
        assert.equal(path.resolve(parsedHealth.vault.root), path.resolve(vaultRoot));

        // 4. vault_write + vault_read + vault_list + vault_sync_pointers
        const writeMap = parseToolJson<{ file: string; hash: string }>(
          (await mcp.handleRequest({
            jsonrpc: '2.0',
            id: 6,
            method: 'tools/call',
            params: {
              name: 'union_vault_write',
              arguments: {
                file: 'demo.um',
                document: {
                  version: '1.0.0',
                  app: 'Unimap',
                  document: {
                    id: 'mcp-doc-1',
                    name: 'MCP Demo',
                    root: { id: 'r1', text: 'Root', children: [] },
                    layout: 'mind',
                  },
                },
              },
            },
          }))!
        );
        assert.equal(writeMap.isError, false);
        assert.equal(writeMap.data.file, 'demo.um');

        const mapList = parseToolJson<string[]>(
          (await mcp.handleRequest({
            jsonrpc: '2.0',
            id: 7,
            method: 'tools/call',
            params: { name: 'union_vault_list', arguments: {} },
          }))!
        );
        assert.ok(mapList.data.includes('demo.um'));

        const readMap = parseToolJson<{ document?: { name?: string } }>(
          (await mcp.handleRequest({
            jsonrpc: '2.0',
            id: 8,
            method: 'tools/call',
            params: { name: 'union_vault_read', arguments: { file: 'demo.um' } },
          }))!
        );
        assert.equal(readMap.data.document?.name, 'MCP Demo');

        // 5. dataset_save + dataset_read + dataset_list
        const saveDs = parseToolJson<{ id: string }>(
          (await mcp.handleRequest({
            jsonrpc: '2.0',
            id: 9,
            method: 'tools/call',
            params: {
              name: 'union_dataset_save',
              arguments: {
                category: 'tables',
                id: 'mcp_tbl',
                data: { id: 'mcp_tbl', title: 'MCP Table', count: 3 },
              },
            },
          }))!
        );
        assert.equal(saveDs.data.id, 'mcp_tbl');

        const readDs = parseToolJson<{ id: string; title: string; count: number }>(
          (await mcp.handleRequest({
            jsonrpc: '2.0',
            id: 10,
            method: 'tools/call',
            params: { name: 'union_dataset_read', arguments: { category: 'tables', id: 'mcp_tbl' } },
          }))!
        );
        assert.equal(readDs.data.title, 'MCP Table');
        assert.equal(readDs.data.count, 3);

        // 6. agents memory write & query + dispatch & status
        const memWrite = parseToolJson<{ id: string }>(
          (await mcp.handleRequest({
            jsonrpc: '2.0',
            id: 11,
            method: 'tools/call',
            params: {
              name: 'union_agents_memory_write',
              arguments: {
                senderId: 'external-mcp-agent',
                topic: 'phase2-check',
                content: 'Pointer kernel synchronized via MCP',
                visibility: 'public',
              },
            },
          }))!
        );
        assert.equal(memWrite.isError, false);
        assert.ok(memWrite.data.id);

        const memQuery = parseToolJson<Array<{ topic: string }>>(
          (await mcp.handleRequest({
            jsonrpc: '2.0',
            id: 12,
            method: 'tools/call',
            params: {
              name: 'union_agents_memory_query',
              arguments: { textSearch: 'Pointer kernel' },
            },
          }))!
        );
        assert.ok(memQuery.data.some((m) => m.topic === 'phase2-check'));

        const dispatched = parseToolJson<{ agentId: string; status: string }>(
          (await mcp.handleRequest({
            jsonrpc: '2.0',
            id: 13,
            method: 'tools/call',
            params: {
              name: 'union_agents_dispatch',
              arguments: { typeName: 'UnionAgent', objective: 'MCP E2E check' },
            },
          }))!
        );
        assert.equal(dispatched.data.status, 'BUSY');

        const agentStatus = parseToolJson<{ exists: boolean; status: string }>(
          (await mcp.handleRequest({
            jsonrpc: '2.0',
            id: 14,
            method: 'tools/call',
            params: { name: 'union_agents_status', arguments: { agentId: dispatched.data.agentId } },
          }))!
        );
        assert.equal(agentStatus.data.exists, true);

        // 6b. Session Meta-Operations MCP 工具全链路验证（spawn → deliver → stop → transform → fork → list → pid0_status）
        const metaSpawned = parseToolJson<{ slot: { slotId: string; name: string }; epoch: { epochId: string } }>(
          (await mcp.handleRequest({
            jsonrpc: '2.0',
            id: 1401,
            method: 'tools/call',
            params: {
              name: 'union_agents_meta_spawn',
              arguments: {
                name: 'MCP Root Slot',
                spec: { model: { provider: 'deepseek', modelId: 'deepseek-chat', thinking: 'medium' } },
              },
            },
          }))!
        );
        assert.equal(metaSpawned.isError, false);
        assert.equal(metaSpawned.data.slot.name, 'MCP Root Slot');

        const metaDelivered = parseToolJson<{ disposition: string; activeEpoch: { messages: unknown[] } }>(
          (await mcp.handleRequest({
            jsonrpc: '2.0',
            id: 1402,
            method: 'tools/call',
            params: {
              name: 'union_agents_meta_deliver',
              arguments: {
                slotId: metaSpawned.data.slot.slotId,
                content: '验证 MCP 元操作投递',
                urgency: 'turn',
                stepDelayMs: 15,
                awaitRun: true,
              },
            },
          }))!
        );
        assert.equal(metaDelivered.isError, false);
        assert.equal(metaDelivered.data.disposition, 'started');
        assert.ok(metaDelivered.data.activeEpoch.messages.length >= 4);

        const metaStopped = parseToolJson<{ status: string }>(
          (await mcp.handleRequest({
            jsonrpc: '2.0',
            id: 1403,
            method: 'tools/call',
            params: {
              name: 'union_agents_meta_stop',
              arguments: { slotId: metaSpawned.data.slot.slotId, urgency: 'step' },
            },
          }))!
        );
        assert.equal(metaStopped.isError, false);
        assert.equal(metaStopped.data.status, 'IDLE');

        const metaTransformed = parseToolJson<{
          activeEpoch: { epochNumber: number; spec: { model: { modelId: string } }; preservedPointers?: string[] };
          previousEpoch: { epochId: string; archived: boolean };
        }>(
          (await mcp.handleRequest({
            jsonrpc: '2.0',
            id: 1404,
            method: 'tools/call',
            params: {
              name: 'union_agents_meta_transform',
              arguments: {
                slotId: metaSpawned.data.slot.slotId,
                specPatch: { model: { modelId: 'deepseek-reasoner', thinking: 'high' } },
                compactStrategy: 'pointer_fold',
              },
            },
          }))!
        );
        assert.equal(metaTransformed.isError, false);
        assert.equal(metaTransformed.data.activeEpoch.epochNumber, 2);
        assert.equal(metaTransformed.data.activeEpoch.spec.model.modelId, 'deepseek-reasoner');
        assert.equal(metaTransformed.data.previousEpoch.archived, true);
        assert.ok((metaTransformed.data.activeEpoch.preservedPointers?.length ?? 0) >= 1);

        const metaForked = parseToolJson<{ slot: { slotId: string; name: string }; sourceEpochId: string }>(
          (await mcp.handleRequest({
            jsonrpc: '2.0',
            id: 1405,
            method: 'tools/call',
            params: {
              name: 'union_agents_meta_fork',
              arguments: {
                sourceId: metaTransformed.data.previousEpoch.epochId,
                name: 'MCP Historical Fork',
                parentSlotId: metaSpawned.data.slot.slotId,
                compactStrategy: 'identity',
              },
            },
          }))!
        );
        assert.equal(metaForked.isError, false);
        assert.equal(metaForked.data.sourceEpochId, metaTransformed.data.previousEpoch.epochId);

        const metaList = parseToolJson<{ slots: Array<{ slot: { slotId: string } }> }>(
          (await mcp.handleRequest({
            jsonrpc: '2.0',
            id: 1406,
            method: 'tools/call',
            params: { name: 'union_agents_meta_list', arguments: {} },
          }))!
        );
        assert.equal(metaList.isError, false);
        assert.ok(metaList.data.slots.length >= 2);

        const pid0 = parseToolJson<{ healthy: boolean; totalSlots: number; crashedSlots: number }>(
          (await mcp.handleRequest({
            jsonrpc: '2.0',
            id: 1407,
            method: 'tools/call',
            params: { name: 'union_agents_meta_pid0_status', arguments: {} },
          }))!
        );
        assert.equal(pid0.isError, false);
        assert.equal(pid0.data.healthy, true);
        assert.ok(pid0.data.totalSlots >= 2);
        assert.equal(pid0.data.crashedSlots, 0);

        const dshInfoTool = parseToolJson<{
          engine: string;
          activeSlot: string;
          profile: string;
          slots: Record<string, { healthy: boolean }>;
        }>(
          (await mcp.handleRequest({
            jsonrpc: '2.0',
            id: 1408,
            method: 'tools/call',
            params: { name: 'union_agent_dsh_info', arguments: {} },
          }))!
        );
        assert.equal(dshInfoTool.isError, false);
        assert.equal(dshInfoTool.data.profile, 'union-micro-kernel');
        assert.ok(['dsh-micro-kernel', 'builtin-fallback'].includes(dshInfoTool.data.engine));

        // union_agent_dsh_status：agents.dsh.status（旧引擎 METHOD_NOT_FOUND 时回退 agents.meta.dshInfo）
        const dshStatusTool = parseToolJson<{ engine: string; profile: string; activeSlot: string }>(
          (await mcp.handleRequest({
            jsonrpc: '2.0',
            id: 14081,
            method: 'tools/call',
            params: { name: 'union_agent_dsh_status', arguments: {} },
          }))!
        );
        assert.equal(dshStatusTool.isError, false);
        assert.equal(dshStatusTool.data.profile, 'union-micro-kernel');
        assert.ok(['slot-a', 'slot-b'].includes(dshStatusTool.data.activeSlot));

        const treeUmTool = parseToolJson<{ umText: string; slotCount: number }>(
          (await mcp.handleRequest({
            jsonrpc: '2.0',
            id: 1409,
            method: 'tools/call',
            params: { name: 'union_agent_tree_um', arguments: {} },
          }))!
        );
        assert.equal(treeUmTool.isError, false);
        assert.ok(treeUmTool.data.slotCount >= 2);
        assert.ok(treeUmTool.data.umText.includes('MCP Root Slot'));

        // 7. office_health + ptc_health + union_pointer_sql 只读 SQL 守卫
        const officeHealth = parseToolJson<{ available: boolean; supportedInputFormats: string[] }>(
          (await mcp.handleRequest({
            jsonrpc: '2.0',
            id: 15,
            method: 'tools/call',
            params: { name: 'union_office_health', arguments: {} },
          }))!
        );
        assert.equal(officeHealth.isError, false);
        assert.ok(Array.isArray(officeHealth.data.supportedInputFormats));

        const ptcHealth = parseToolJson<{ ok: boolean; runtimes: { node: { available: boolean } } }>(
          (await mcp.handleRequest({
            jsonrpc: '2.0',
            id: 16,
            method: 'tools/call',
            params: { name: 'union_ptc_health', arguments: {} },
          }))!
        );
        assert.equal(ptcHealth.data.ok, true);
        assert.equal(ptcHealth.data.runtimes.node.available, true);

        const dangerousSql = parseToolJson<{ error: string; message: string }>(
          (await mcp.handleRequest({
            jsonrpc: '2.0',
            id: 17,
            method: 'tools/call',
            params: { name: 'union_pointer_sql', arguments: { sql: 'DELETE FROM nodes' } },
          }))!
        );
        assert.equal(dangerousSql.isError, true);
        assert.match(dangerousSql.data.message, /只读/);
      } finally {
        gwClient.dispose();
      }
    });
  });

  describe('2. 真实子进程 `node bin/uni-mcp.mjs` stdio 端到端全链路测试', () => {
    it('完整覆盖 initialize → tools/list → resources → vault_sync_pointers → pointer 全原语 → cards_add_note → ptc_execute', async () => {
      const client = new StdioMcpTestClient([
        '--url',
        gatewayUrl,
        '--token',
        authToken,
        '--client',
        'e2e-stdio-agent',
      ]);

      try {
        // 1. initialize（验证 NDJSON）
        const initResp = await client.request('initialize', {
          protocolVersion: '2025-03-26',
          clientInfo: { name: 'stdio-e2e', version: '0.1.0' },
        });
        assert.equal((initResp.result as { protocolVersion: string }).protocolVersion, '2025-03-26');
        client.notify('notifications/initialized');

        // 2. tools/list（验证 Content-Length 帧头兼容！）
        const toolsResp = await client.request('tools/list', {}, { framing: 'content-length' });
        const tools = (toolsResp.result as { tools: Array<{ name: string }> }).tools;
        const toolNames = new Set(tools.map((t) => t.name));
        for (const required of [
          'union_vault_sync_pointers',
          'union_pointer_create_atom',
          'union_pointer_resolve',
          'union_pointer_compose',
          'union_pointer_decompose',
          'union_pointer_where_used',
          'union_pointer_ancestors',
          'union_pointer_link',
          'union_pointer_cypher',
          'union_pointer_sql',
          'union_pointer_canonicalize',
          'union_pointer_find_equivalent',
          'union_vault_categorize_file',
          'union_cards_add_note',
          'union_ptc_execute',
          'union_ptc_health',
          'union_quote_resolve_doi',
          'union_quote_resolve_arxiv',
          'union_quote_format_citation',
          'union_quote_create_excerpt',
          'union_quote_get_paper',
          'union_quote_list_excerpts',
          'union_quote_export_bibtex',
          'union_office_parse',
          'union_office_index_pointers',
        ]) {
          assert.ok(toolNames.has(required), `tools/list 应包含 ${required}`);
        }

        // 3. resources/list & resources/read
        const resList = await client.request('resources/list');
        const resUris = (resList.result as { resources: Array<{ uri: string }> }).resources.map((r) => r.uri);
        assert.ok(resUris.includes('union://vault/maps'));
        assert.ok(resUris.includes('union://cards/decks'));

        const mapsResource = await client.request('resources/read', { uri: 'union://vault/maps' });
        const mapsPayload = JSON.parse(
          (mapsResource.result as { contents: Array<{ text: string }> }).contents[0].text
        ) as { count: number; maps: string[] };
        assert.ok(mapsPayload.maps.includes('demo.um'));

        // 4. union_vault_sync_pointers
        const syncRes = parseToolJson<{ rootPointerId: string; filesSynced: number; dirsSynced: number }>(
          await client.request('tools/call', {
            name: 'union_vault_sync_pointers',
            arguments: {},
          })
        );
        assert.equal(syncRes.isError, false);
        assert.ok(syncRes.data.rootPointerId.startsWith('ptr:'));
        assert.ok(syncRes.data.filesSynced >= 2);

        // 解析同步后的文件节点
        const readmeNode = parseToolJson<{ id: string; kind: string; label: string }>(
          await client.request('tools/call', {
            name: 'union_pointer_resolve',
            arguments: { idOrAlias: 'vault://readme.md' },
          })
        );
        assert.equal(readmeNode.isError, false);
        assert.equal(readmeNode.data.kind, 'vault.file');
        assert.equal(readmeNode.data.label, 'readme.md');

        // 5. union_pointer_create_atom
        const atomA = parseToolJson<{ id: string; kind: string; label: string }>(
          await client.request('tools/call', {
            name: 'union_pointer_create_atom',
            arguments: {
              kind: 'concept.atom',
              label: 'MCP Protocol Atom',
              props: { phase: 2 },
              alias: 'concept://mcp-atom',
            },
          })
        );
        assert.equal(atomA.isError, false);
        assert.ok(atomA.data.id.startsWith('ptr:'));

        // 6. union_pointer_compose（将 atomA 与 vault://readme.md 组合为复合节点）
        const bundle = parseToolJson<{ id: string; kind: string; label: string }>(
          await client.request('tools/call', {
            name: 'union_pointer_compose',
            arguments: {
              kind: 'workspace.bundle',
              label: 'Phase 2 Knowledge Bundle',
              members: [atomA.data.id, readmeNode.data.id],
              internalEdges: [
                { src: atomA.data.id, dst: readmeNode.data.id, relType: 'ANNOTATES' },
              ],
            },
          })
        );
        assert.equal(bundle.isError, false);
        assert.ok(bundle.data.id.startsWith('ptr:'));

        // 7. union_pointer_decompose
        const decomp = parseToolJson<{
          root: { id: string };
          members: Array<{ node: { id: string } }>;
          internalEdges: Array<{ relType: string }>;
        }>(
          await client.request('tools/call', {
            name: 'union_pointer_decompose',
            arguments: { idOrAlias: bundle.data.id, depth: 'full' },
          })
        );
        assert.equal(decomp.isError, false);
        assert.equal(decomp.data.root.id, bundle.data.id);
        assert.equal(decomp.data.members.length, 2);
        assert.equal(decomp.data.internalEdges.length, 1);
        assert.equal(decomp.data.internalEdges[0].relType, 'ANNOTATES');

        // 8. union_pointer_where_used + union_pointer_ancestors + union_pointer_link
        const used = parseToolJson<Array<{ id: string }>>(
          await client.request('tools/call', {
            name: 'union_pointer_where_used',
            arguments: { idOrAlias: atomA.data.id },
          })
        );
        assert.equal(used.isError, false);
        assert.equal(used.data.length, 1);
        assert.equal(used.data[0].id, bundle.data.id);

        const ancestors = parseToolJson<Array<{ id: string }>>(
          await client.request('tools/call', {
            name: 'union_pointer_ancestors',
            arguments: { idOrAlias: atomA.data.id, maxDepth: 4 },
          })
        );
        assert.equal(ancestors.isError, false);
        assert.ok(ancestors.data.some((n) => n.id === bundle.data.id));

        const linked = parseToolJson<{ id: string; relType: string }>(
          await client.request('tools/call', {
            name: 'union_pointer_link',
            arguments: {
              src: readmeNode.data.id,
              dst: atomA.data.id,
              relType: 'CITED_BY',
            },
          })
        );
        assert.equal(linked.isError, false);
        assert.equal(linked.data.relType, 'CITED_BY');

        // 9. union_pointer_cypher（图范式检索）
        const cypherRes = parseToolJson<Array<{ dstLabel: string }>>(
          await client.request('tools/call', {
            name: 'union_pointer_cypher',
            arguments: {
              query: 'MATCH (a {id: $id})-[:ANNOTATES]->(f) RETURN f.label AS dstLabel',
              params: { id: atomA.data.id },
            },
          })
        );
        assert.equal(cypherRes.isError, false);
        assert.equal(cypherRes.data.length, 1);
        assert.equal(cypherRes.data[0].dstLabel, 'readme.md');

        // 10. union_pointer_sql（关系范式检索）
        const sqlRes = parseToolJson<Array<{ id: string; kind: string }>>(
          await client.request('tools/call', {
            name: 'union_pointer_sql',
            arguments: {
              sql: 'SELECT id, kind FROM nodes WHERE kind = ? ORDER BY created_at ASC',
              params: ['concept.atom'],
            },
          })
        );
        assert.equal(sqlRes.isError, false);
        assert.equal(sqlRes.data.length, 1);
        assert.equal(sqlRes.data[0].id, atomA.data.id);

        // 11. union_cards_add_note（自动创建牌组 + 建卡 + 查队列 + 评分 + 读资源）
        const addedNote = parseToolJson<{
          note: { id: string; deckId: string };
          cards: Array<{ id: string }>;
        }>(
          await client.request('tools/call', {
            name: 'union_cards_add_note',
            arguments: {
              deckName: 'Union::Phase2',
              modelId: 'basic',
              fields: { Front: 'What is compose/decompose?', Back: 'Subgraph <-> Node abstraction' },
              tags: ['mcp', 'phase2'],
              sourcePointer: bundle.data.id,
            },
          })
        );
        assert.equal(addedNote.isError, false);
        assert.equal(addedNote.data.cards.length, 1);

        const decksResource = await client.request('resources/read', { uri: 'union://cards/decks' });
        const decksData = JSON.parse(
          (decksResource.result as { contents: Array<{ text: string }> }).contents[0].text
        ) as { count: number; decks: Array<{ name: string }> };
        assert.ok(decksData.decks.some((d) => d.name === 'Union::Phase2'));

        const dueRes = parseToolJson<Array<{ card: { id: string } }>>(
          await client.request('tools/call', {
            name: 'union_cards_due',
            arguments: { deckId: addedNote.data.note.deckId },
          })
        );
        assert.ok(dueRes.data.some((item) => item.card.id === addedNote.data.cards[0].id));

        const answered = parseToolJson<{ card: { reps: number } }>(
          await client.request('tools/call', {
            name: 'union_cards_answer',
            arguments: { cardId: addedNote.data.cards[0].id, rating: 3, elapsedMs: 1200 },
          })
        );
        assert.equal(answered.isError, false);
        assert.equal(answered.data.card.reps, 1);

        const cardStats = parseToolJson<{ todayReviewed: number }>(
          await client.request('tools/call', {
            name: 'union_cards_stats',
            arguments: {},
          })
        );
        assert.ok(cardStats.data.todayReviewed >= 1);

        // 11b. UniAnki M:N Lectures & Custom Models MCP tools
        const lecUpsert = parseToolJson<{ id: string; name: string }>(
          await client.request('tools/call', {
            name: 'union_anki_lecture_upsert',
            arguments: { name: 'MCP::Lecture1', description: 'MCP Lecture test' },
          })
        );
        assert.equal(lecUpsert.isError, false);
        assert.equal(lecUpsert.data.name, 'MCP::Lecture1');

        const lecList = parseToolJson<Array<{ id: string; name: string }>>(
          await client.request('tools/call', {
            name: 'union_anki_lecture_list',
            arguments: {},
          })
        );
        assert.equal(lecList.isError, false);
        assert.ok(lecList.data.some((l) => l.id === lecUpsert.data.id));

        const modelUpsert = parseToolJson<{ id: string; name: string; fields: string[] }>(
          await client.request('tools/call', {
            name: 'union_anki_model_upsert',
            arguments: {
              id: 'mcp-triple',
              name: 'MCP Triple',
              fields: ['A', 'B', 'C'],
              templates: [{ name: 'Card 1', front: '{{A}}', back: '{{FrontSide}}<hr>{{B}}<br>{{C}}' }],
            },
          })
        );
        assert.equal(modelUpsert.isError, false);
        assert.equal(modelUpsert.data.id, 'mcp-triple');

        const modelList = parseToolJson<Array<{ id: string }>>(
          await client.request('tools/call', {
            name: 'union_anki_model_list',
            arguments: {},
          })
        );
        assert.equal(modelList.isError, false);
        assert.ok(modelList.data.some((m) => m.id === 'mcp-triple'));

        const lecNote = parseToolJson<{ note: { id: string }; cards: Array<{ id: string }> }>(
          await client.request('tools/call', {
            name: 'union_cards_add_note',
            arguments: {
              modelId: 'mcp-triple',
              lectureIds: [lecUpsert.data.id],
              fields: { A: 'Q-MCP', B: 'Ans-MCP', C: 'Extra-MCP' },
            },
          })
        );
        assert.equal(lecNote.isError, false);
        assert.equal(lecNote.data.cards.length, 1);

        const lecSearch = parseToolJson<Array<{ card: { id: string }; lectureIds: string[] }>>(
          await client.request('tools/call', {
            name: 'union_cards_search',
            arguments: { lectureId: lecUpsert.data.id },
          })
        );
        assert.equal(lecSearch.isError, false);
        assert.equal(lecSearch.data.length, 1);
        assert.ok(lecSearch.data[0].lectureIds.includes(lecUpsert.data.id));

        // 12. union_ptc_execute
        const ptcRes = parseToolJson<{ ok: boolean; output: string }>(
          await client.request('tools/call', {
            name: 'union_ptc_execute',
            arguments: {
              language: 'node',
              code: 'console.log(JSON.stringify({ answer: 6 * 7 }))',
              timeoutMs: 5000,
            },
          })
        );
        assert.equal(ptcRes.isError,true);
        assert.match(JSON.stringify(ptcRes.data),/UniFlowEngine/);

        // 13. Phase 3A Quote Subengine 端到端全链路：
        //     union_quote_create_excerpt → union_quote_get_paper → union_quote_list_excerpts
        //     → union_quote_format_citation → union_quote_export_bibtex
        //     → union_pointer_decompose / union_pointer_compose / union_pointer_where_used
        const createdExcerpt1 = parseToolJson<{
          paper: { id: string; aliases: string[]; paper: { citeKey: string } };
          excerpt: { id: string; paperId: string; quoteText: string; page?: string };
        }>(
          await client.request('tools/call', {
            name: 'union_quote_create_excerpt',
            arguments: {
              paper: {
                title: 'Attention Is All You Need',
                authors: ['Ashish Vaswani', 'Noam Shazeer', 'Niki Parmar'],
                year: 2017,
                venue: 'Advances in Neural Information Processing Systems',
                itemType: 'conferencePaper',
                doi: '10.5555/3295222.3295349',
                arxivId: '1706.03762',
                sourceKey: 'ZOT_ATTN',
              },
              quoteText: 'We propose a new simple network architecture, the Transformer, based solely on attention mechanisms.',
              note: '核心架构论断',
              page: '1',
              color: '#ffd400',
              tags: ['transformer', 'attention'],
            },
          })
        );
        assert.equal(createdExcerpt1.isError, false);
        assert.ok(createdExcerpt1.data.paper.id.startsWith('ptr:'));
        assert.ok(createdExcerpt1.data.excerpt.id.startsWith('ptr:'));
        assert.ok(createdExcerpt1.data.paper.aliases.includes('doi:10.5555/3295222.3295349'));
        assert.ok(createdExcerpt1.data.paper.aliases.includes('arxiv:1706.03762'));
        assert.ok(createdExcerpt1.data.paper.aliases.includes('unipapers://ZOT_ATTN'));

        // 通过别名向同一论文追加第二条摘录（验证幂等不裂变 + compose 增量追加）
        const createdExcerpt2 = parseToolJson<{
          paper: { id: string };
          excerpt: { id: string; quoteText: string };
        }>(
          await client.request('tools/call', {
            name: 'union_quote_create_excerpt',
            arguments: {
              paperIdOrAlias: 'arxiv:1706.03762',
              quoteText: 'Multi-head attention allows the model to jointly attend to information from different representation subspaces.',
              page: '5',
              tags: ['multi-head'],
            },
          })
        );
        assert.equal(createdExcerpt2.isError, false);
        assert.equal(createdExcerpt2.data.paper.id, createdExcerpt1.data.paper.id);

        const paperDetail = parseToolJson<{
          id: string;
          excerptCount: number;
          excerpts: Array<{ id: string; quoteText: string }>;
        }>(
          await client.request('tools/call', {
            name: 'union_quote_get_paper',
            arguments: { idOrAlias: 'doi:10.5555/3295222.3295349' },
          })
        );
        assert.equal(paperDetail.isError, false);
        assert.equal(paperDetail.data.id, createdExcerpt1.data.paper.id);
        assert.equal(paperDetail.data.excerptCount, 2);
        assert.equal(paperDetail.data.excerpts.length, 2);

        const listedExcerpts = parseToolJson<Array<{ id: string; quoteText: string }>>(
          await client.request('tools/call', {
            name: 'union_quote_list_excerpts',
            arguments: { paperIdOrAlias: 'unipapers://ZOT_ATTN', query: 'Multi-head', limit: 10 },
          })
        );
        assert.equal(listedExcerpts.isError, false);
        assert.equal(listedExcerpts.data.length, 1);
        assert.equal(listedExcerpts.data[0].id, createdExcerpt2.data.excerpt.id);

        const apaCite = parseToolJson<{ style: string; citeKey: string; text: string }>(
          await client.request('tools/call', {
            name: 'union_quote_format_citation',
            arguments: { paperIdOrAlias: createdExcerpt1.data.paper.id, style: 'apa' },
          })
        );
        assert.equal(apaCite.isError, false);
        assert.equal(apaCite.data.style, 'apa');
        assert.ok(apaCite.data.text.includes('Vaswani, A.'));
        assert.ok(apaCite.data.text.includes('(2017)'));

        const gbtCite = parseToolJson<{ style: string; text: string }>(
          await client.request('tools/call', {
            name: 'union_quote_format_citation',
            arguments: { paperIdOrAlias: 'arxiv:1706.03762', style: 'gbt7714' },
          })
        );
        assert.equal(gbtCite.isError, false);
        assert.ok(gbtCite.data.text.includes('VASWANI A'));
        assert.ok(gbtCite.data.text.includes('[C]'));

        const exportedBib = parseToolJson<{ bibtex: string; count: number; writtenPath?: string }>(
          await client.request('tools/call', {
            name: 'union_quote_export_bibtex',
            arguments: { targetVaultPath: 'bib/mcp-refs.bib' },
          })
        );
        assert.equal(exportedBib.isError, false);
        assert.equal(exportedBib.data.count, 1);
        assert.equal(exportedBib.data.writtenPath, 'bib/mcp-refs.bib');
        assert.ok(exportedBib.data.bibtex.includes('@inproceedings{'));
        const bibOnDisk = await fs.readFile(path.join(vaultRoot, 'bib', 'mcp-refs.bib'), 'utf8');
        assert.equal(bibOnDisk, exportedBib.data.bibtex);

        // 跨 Pointer Kernel 协同验证：decompose 论文节点直接展开两条 quote.excerpt
        const paperDecomp = parseToolJson<{
          root: { id: string; kind: string };
          members: Array<{ node: { id: string; kind: string } }>;
        }>(
          await client.request('tools/call', {
            name: 'union_pointer_decompose',
            arguments: { idOrAlias: createdExcerpt1.data.paper.id, depth: 1 },
          })
        );
        assert.equal(paperDecomp.isError, false);
        assert.equal(paperDecomp.data.root.kind, 'quote.paper');
        assert.equal(paperDecomp.data.members.length, 2);
        assert.ok(paperDecomp.data.members.every((m) => m.node.kind === 'quote.excerpt'));

        // 将第一条摘录跨结构复用到 map 复合节点，再验证 union_pointer_where_used 双重溯源
        const mapNode = parseToolJson<{ id: string; kind: string }>(
          await client.request('tools/call', {
            name: 'union_pointer_compose',
            arguments: {
              kind: 'map.concept',
              label: 'Transformer Architecture Map Node',
              members: [createdExcerpt1.data.excerpt.id],
            },
          })
        );
        assert.equal(mapNode.isError, false);

        const excerptUsed = parseToolJson<Array<{ id: string; kind: string }>>(
          await client.request('tools/call', {
            name: 'union_pointer_where_used',
            arguments: { idOrAlias: createdExcerpt1.data.excerpt.id },
          })
        );
        assert.equal(excerptUsed.isError, false);
        const parentIds = excerptUsed.data.map((n) => n.id);
        assert.ok(parentIds.includes(createdExcerpt1.data.paper.id), 'whereUsed 应溯源到原论文节点');
        assert.ok(parentIds.includes(mapNode.data.id), 'whereUsed 应溯源到复用该摘录的 map 节点');

        // 14. Phase 3C Office Subengine 端到端全链路：
        //     union_office_parse → union_office_index_pointers → union_pointer_decompose
        const parsedOffice = parseToolJson<{
          ok: boolean;
          kind: string;
          fileName: string;
          sheets: Array<{ name: string; rows: string[][] }>;
          summary: string;
        }>(
          await client.request('tools/call', {
            name: 'union_office_parse',
            arguments: { filePath: 'reports/metrics.csv' },
          })
        );
        assert.equal(parsedOffice.isError, false);
        assert.equal(parsedOffice.data.ok, true);
        assert.equal(parsedOffice.data.kind, 'csv');
        assert.equal(parsedOffice.data.fileName, 'metrics.csv');
        assert.equal(parsedOffice.data.sheets.length, 1);
        assert.deepEqual(parsedOffice.data.sheets[0].rows[0], ['quarter', 'revenue', 'growth']);
        assert.ok(parsedOffice.data.summary.includes('148'));

        const indexedOffice = parseToolJson<{
          ok: boolean;
          docPointerId: string;
          docNode: { kind: string };
          aliases: string[];
          childKind: string;
          childCount: number;
        }>(
          await client.request('tools/call', {
            name: 'union_office_index_pointers',
            arguments: { filePath: 'reports/metrics.csv' },
          })
        );
        assert.equal(indexedOffice.isError, false);
        assert.ok(indexedOffice.data.docPointerId.startsWith('ptr:'));
        assert.equal(indexedOffice.data.docNode.kind, 'office.doc');
        assert.ok(indexedOffice.data.aliases.includes('unidoc://reports/metrics.csv'));
        assert.ok(indexedOffice.data.aliases.includes('vault://reports/metrics.csv'));
        assert.equal(indexedOffice.data.childKind, 'office.sheet');
        assert.equal(indexedOffice.data.childCount, 1);

        const officeDecomp = parseToolJson<{
          root: { id: string; kind: string };
          members: Array<{ node: { kind: string; label: string } }>;
        }>(
          await client.request('tools/call', {
            name: 'union_pointer_decompose',
            arguments: { idOrAlias: 'unidoc://reports/metrics.csv', depth: 1 },
          })
        );
        assert.equal(officeDecomp.isError, false);
        assert.equal(officeDecomp.data.root.id, indexedOffice.data.docPointerId);
        assert.equal(officeDecomp.data.members.length, 1);
        assert.equal(officeDecomp.data.members[0].node.kind, 'office.sheet');
        assert.equal(officeDecomp.data.members[0].node.label, 'metrics');

        // 15. Stage 2 Canonical Category 工具全链路：
        //     union_vault_categorize_file -> union_pointer_canonicalize -> union_pointer_find_equivalent
        const categorizedMd = parseToolJson<{
          relPath: string;
          filePointerId: string;
          canonical: { kind: string; level: string; canonicalHash: string };
          nodeCount: number;
        }>(
          await client.request('tools/call', {
            name: 'union_vault_categorize_file',
            arguments: { relPath: 'notes/arch.md' },
          })
        );
        assert.equal(categorizedMd.isError, false);
        assert.equal(categorizedMd.data.relPath, 'notes/arch.md');
        assert.equal(categorizedMd.data.canonical.kind, 'markdown');
        assert.ok(categorizedMd.data.nodeCount >= 2);

        const canonAltMd = parseToolJson<{ canonicalHash: string }>(
          await client.request('tools/call', {
            name: 'union_pointer_canonicalize',
            arguments: {
              kind: 'markdown',
              content: 'Architecture\n============\n\nGateway + Pointer Kernel.\n',
            },
          })
        );
        assert.equal(canonAltMd.isError, false);
        assert.equal(canonAltMd.data.canonicalHash, categorizedMd.data.canonical.canonicalHash);

        const foundEq = parseToolJson<{
          canonicalHash: string;
          count: number;
          matches: Array<{ id: string; label: string }>;
        }>(
          await client.request('tools/call', {
            name: 'union_pointer_find_equivalent',
            arguments: { canonicalHash: canonAltMd.data.canonicalHash },
          })
        );
        assert.equal(foundEq.isError, false);
        assert.equal(foundEq.data.count, 1);
        assert.equal(foundEq.data.matches[0].id, categorizedMd.data.filePointerId);

        // 验证日志仅输出到 stderr（未破坏 stdout JSON-RPC 帧流）
        assert.ok(client.stderrChunks.join('').includes('[uni-mcp] listening on stdio'));
      } finally {
        const exitCode = await client.close();
        assert.equal(exitCode, 0);
      }
    });

    it('--read-only 模式下写/执行工具被策略拦截（isError: true），只读工具仍正常放行', async () => {
      const client = new StdioMcpTestClient([
        '--url',
        gatewayUrl,
        '--token',
        authToken,
        '--read-only',
      ]);

      try {
        await client.request('initialize', { protocolVersion: '2025-03-26' });

        // tools/list 仅暴露只读工具（不包含 write / execute）
        const listResp = await client.request('tools/list');
        const tools = (listResp.result as { tools: Array<{ name: string; annotations?: { readOnlyHint?: boolean } }> }).tools;
        assert.ok(tools.length > 0);
        assert.ok(tools.every((t) => t.annotations?.readOnlyHint === true));
        assert.ok(!tools.some((t) => t.name === 'union_pointer_create_atom'));
        assert.ok(!tools.some((t) => t.name === 'union_ptc_execute'));
        assert.ok(!tools.some((t) => t.name === 'union_quote_create_excerpt'));
        assert.ok(!tools.some((t) => t.name === 'union_quote_export_bibtex'));
        assert.ok(!tools.some((t) => t.name === 'union_office_index_pointers'));
        assert.ok(!tools.some((t) => t.name === 'union_agents_meta_transform'));
        assert.ok(!tools.some((t) => t.name === 'union_agents_meta_spawn'));
        assert.ok(!tools.some((t) => t.name === 'union_product_bake'));
        assert.ok(!tools.some((t) => t.name === 'union_unidit_bind'));
        assert.ok(!tools.some((t) => t.name === 'union_unidit_sync'));
        assert.ok(!tools.some((t) => t.name === 'union_unidit_push_back'));
        assert.ok(!tools.some((t) => t.name === 'union_unidit_detach'));
        assert.ok(!tools.some((t) => t.name === 'union_unidit_propagate_unimap'));
        assert.ok(!tools.some((t) => t.name === 'union_unidit_stage_shelf'));
        assert.ok(!tools.some((t) => t.name === 'union_unidit_pin_shelf'));
        assert.ok(!tools.some((t) => t.name === 'union_unidit_remove_shelf'));
        assert.ok(tools.some((t) => t.name === 'union_office_parse'));
        assert.ok(tools.some((t) => t.name === 'union_quote_get_paper'));
        assert.ok(tools.some((t) => t.name === 'union_quote_format_citation'));
        assert.ok(tools.some((t) => t.name === 'union_agents_meta_list'));
        assert.ok(tools.some((t) => t.name === 'union_agents_meta_pid0_status'));
        assert.ok(tools.some((t) => t.name === 'union_pointer_list_projections'));
        assert.ok(tools.some((t) => t.name === 'union_pointer_project'));
        assert.ok(tools.some((t) => t.name === 'union_product_info'));
        assert.ok(tools.some((t) => t.name === 'union_product_list'));
        assert.ok(tools.some((t) => t.name === 'union_unidit_extract'));
        assert.ok(tools.some((t) => t.name === 'union_unidit_list_bindings'));
        assert.ok(tools.some((t) => t.name === 'union_unidit_check_stale'));
        assert.ok(tools.some((t) => t.name === 'union_unidit_export_sidecar'));
        assert.ok(tools.some((t) => t.name === 'union_unidit_list_clusters'));
        assert.ok(tools.some((t) => t.name === 'union_unidit_list_shelf'));
        assert.ok(tools.some((t) => t.name === 'union_anki_lecture_list'));
        assert.ok(tools.some((t) => t.name === 'union_anki_model_list'));
        assert.ok(!tools.some((t) => t.name === 'union_anki_lecture_upsert'));
        assert.ok(!tools.some((t) => t.name === 'union_anki_model_upsert'));

        // 直接调用 unidit_bind / unidit_sync 写工具 → 只读策略拦截并返回 isError: true
        const blockedUniditBind = parseToolJson<{ error: string; access: string }>(
          await client.request('tools/call', {
            name: 'union_unidit_bind',
            arguments: { srcVaultRelPath: 'demo.um', dstRelPath: 'out.md' },
          })
        );
        assert.equal(blockedUniditBind.isError, true);
        assert.equal(blockedUniditBind.data.error, 'READ_ONLY_VIOLATION');
        assert.equal(blockedUniditBind.data.access, 'write');

        const blockedAnkiImport = parseToolJson<{ error: string; access: string }>(
          await client.request('tools/call', {
            name: 'union_anki_import_apkg',
            arguments: { filePath: 'demo.apkg' },
          })
        );
        assert.equal(blockedAnkiImport.isError, true);
        assert.equal(blockedAnkiImport.data.error, 'READ_ONLY_VIOLATION');
        assert.equal(blockedAnkiImport.data.access, 'write');

        const blockedAnkiExport = parseToolJson<{ error: string; access: string }>(
          await client.request('tools/call', {
            name: 'union_anki_export_apkg',
            arguments: { outPath: 'demo.apkg' },
          })
        );
        assert.equal(blockedAnkiExport.isError, true);
        assert.equal(blockedAnkiExport.data.error, 'READ_ONLY_VIOLATION');
        assert.equal(blockedAnkiExport.data.access, 'write');

        const allowedAnkiInfo = parseToolJson<{ engine: string; fsrsEnabled: boolean }>(
          await client.request('tools/call', {
            name: 'union_anki_info',
            arguments: {},
          })
        );
        assert.equal(allowedAnkiInfo.isError, false);
        assert.equal(allowedAnkiInfo.data.engine, 'anki-native');

        const blockedLectureUpsert = parseToolJson<{ error: string; access: string }>(
          await client.request('tools/call', {
            name: 'union_anki_lecture_upsert',
            arguments: { name: 'RO::Blocked' },
          })
        );
        assert.equal(blockedLectureUpsert.isError, true);
        assert.equal(blockedLectureUpsert.data.error, 'READ_ONLY_VIOLATION');
        assert.equal(blockedLectureUpsert.data.access, 'write');

        const blockedModelUpsert = parseToolJson<{ error: string; access: string }>(
          await client.request('tools/call', {
            name: 'union_anki_model_upsert',
            arguments: { name: 'ROModel', fields: ['F1'], templates: [{ front: '{{F1}}', back: '{{F1}}' }] },
          })
        );
        assert.equal(blockedModelUpsert.isError, true);
        assert.equal(blockedModelUpsert.data.error, 'READ_ONLY_VIOLATION');
        assert.equal(blockedModelUpsert.data.access, 'write');

        const allowedLectureList = parseToolJson<unknown[]>(
          await client.request('tools/call', {
            name: 'union_anki_lecture_list',
            arguments: {},
          })
        );
        assert.equal(allowedLectureList.isError, false);

        const allowedModelList = parseToolJson<unknown[]>(
          await client.request('tools/call', {
            name: 'union_anki_model_list',
            arguments: {},
          })
        );
        assert.equal(allowedModelList.isError, false);

        const blockedUniditSync = parseToolJson<{ error: string; access: string }>(
          await client.request('tools/call', {
            name: 'union_unidit_sync',
            arguments: { dstRelPath: 'out.md' },
          })
        );
        assert.equal(blockedUniditSync.isError, true);
        assert.equal(blockedUniditSync.data.error, 'READ_ONLY_VIOLATION');
        assert.equal(blockedUniditSync.data.access, 'write');

        const blockedUniditPinShelf = parseToolJson<{ error: string; access: string }>(
          await client.request('tools/call', {
            name: 'union_unidit_pin_shelf',
            arguments: { id: 'shelf_1', pinned: true },
          })
        );
        assert.equal(blockedUniditPinShelf.isError, true);
        assert.equal(blockedUniditPinShelf.data.error, 'READ_ONLY_VIOLATION');
        assert.equal(blockedUniditPinShelf.data.access, 'write');

        // 直接调用 product_bake 写工具 → 只读策略拦截并返回 isError: true
        const blockedBake = parseToolJson<{ error: string; access: string }>(
          await client.request('tools/call', {
            name: 'union_product_bake',
            arguments: { targetType: 'pointer', idOrAlias: 'vault://readme.md' },
          })
        );
        assert.equal(blockedBake.isError, true);
        assert.equal(blockedBake.data.error, 'READ_ONLY_VIOLATION');
        assert.equal(blockedBake.data.access, 'write');

        // 直接调用写工具 → 策略拦截并返回 isError: true
        const blockedWrite = parseToolJson<{ error: string; message: string; access: string }>(
          await client.request('tools/call', {
            name: 'union_pointer_create_atom',
            arguments: { kind: 'note', label: 'Should Be Blocked' },
          })
        );
        assert.equal(blockedWrite.isError, true);
        assert.equal(blockedWrite.data.error, 'READ_ONLY_VIOLATION');
        assert.equal(blockedWrite.data.access, 'write');

        // 直接调用执行工具 → 策略拦截并返回 isError: true
        const blockedExec = parseToolJson<{ error: string; message: string; access: string }>(
          await client.request('tools/call', {
            name: 'union_ptc_execute',
            arguments: { language: 'node', code: 'console.log(1)' },
          })
        );
        assert.equal(blockedExec.isError, true);
        assert.equal(blockedExec.data.error, 'READ_ONLY_VIOLATION');
        assert.equal(blockedExec.data.access, 'execute');

        // 只读工具仍然放行并正常返回数据
        const allowedRead = parseToolJson<Array<{ kind: string }>>(
          await client.request('tools/call', {
            name: 'union_pointer_sql',
            arguments: { sql: 'SELECT kind FROM nodes LIMIT 5' },
          })
        );
        assert.equal(allowedRead.isError, false);
        assert.ok(allowedRead.data.length > 0);

        const allowedPtcHealth = parseToolJson<{ ok: boolean }>(
          await client.request('tools/call', {
            name: 'union_ptc_health',
            arguments: {},
          })
        );
        assert.equal(allowedPtcHealth.isError, false);
        assert.equal(allowedPtcHealth.data.ok, true);
      } finally {
        const exitCode = await client.close();
        assert.equal(exitCode, 0);
      }
    });

    it('--allow 白名单与未指定 --url 时经 discoverActiveServer() 自动发现 active-server.json', async () => {
      const stateDir = await fs.mkdtemp(path.join(os.tmpdir(), 'uni-mcp-discovery-state-'));
      try {
        await fs.writeFile(
          path.join(stateDir, 'active-server.json'),
          JSON.stringify({
            serverUrl: gatewayUrl,
            token: authToken,
            vaultRoot,
            startedAt: new Date().toISOString(),
          }),
          'utf8'
        );

        // 不传 --url 与 --token，验证自动发现 + token 继承 + --allow vault,pointer
        const client = new StdioMcpTestClient(
          ['--allow', 'vault,pointer'],
          {
            UNI_STATE_DIR: stateDir,
            UNION_GATEWAY_URL: '',
            UNI_SERVER_URL: '',
            UNION_GATEWAY_TOKEN: '',
          }
        );

        try {
          await client.request('initialize', { protocolVersion: '2025-03-26' });

          // 白名单内命名空间正常放行
          const vaultList = parseToolJson<string[]>(
            await client.request('tools/call', {
              name: 'union_vault_list',
              arguments: {},
            })
          );
          assert.equal(vaultList.isError, false);
          assert.ok(vaultList.data.includes('demo.um'));

          // 白名单外命名空间被拦截（isError: true）
          const blockedCards = parseToolJson<{ error: string }>(
            await client.request('tools/call', {
              name: 'union_cards_list_decks',
              arguments: {},
            })
          );
          assert.equal(blockedCards.isError, true);
          assert.equal(blockedCards.data.error, 'NAMESPACE_NOT_ALLOWED');

          // 验证启动日志显示来源为 active-server
          assert.ok(client.stderrChunks.join('').includes('source=active-server'));
        } finally {
          const exitCode = await client.close();
          assert.equal(exitCode, 0);
        }
      } finally {
        await fs.rm(stateDir, { recursive: true, force: true });
      }
    });

    it('pointer 多态投影与 product 固化导出 MCP 工具端到端可用', async () => {
      const gwClient = createGatewayRemoteClient({
        serverUrl: gatewayUrl,
        token: authToken,
        client: 'uni-mcp-product-test',
      });
      const mcp = new UniMcpServer({ client: gwClient });

      try {
        await mcp.handleRequest({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: { protocolVersion: '2024-11-05', clientInfo: { name: 'test-agent', version: '1.0' } },
        });

        const atomResp = parseToolJson<{ id: string }>(
          (await mcp.handleRequest({
            jsonrpc: '2.0',
            id: 2,
            method: 'tools/call',
            params: {
              name: 'union_pointer_create_atom',
              arguments: {
                kind: 'quote.excerpt',
                label: 'MCP Excerpt',
                props: { quoteText: 'MCP polymorphic projection works.', page: '7' },
              },
            },
          }))!
        );
        assert.equal(atomResp.isError, false);
        const pointerId = atomResp.data.id;

        const availResp = parseToolJson<{ defaultProjection: string; available: string[] }>(
          (await mcp.handleRequest({
            jsonrpc: '2.0',
            id: 3,
            method: 'tools/call',
            params: {
              name: 'union_pointer_list_projections',
              arguments: { idOrAlias: pointerId },
            },
          }))!
        );
        assert.equal(availResp.isError, false);
        assert.equal(availResp.data.defaultProjection, 'citation');

        const projResp = parseToolJson<{ projection: string; markdown: string }>(
          (await mcp.handleRequest({
            jsonrpc: '2.0',
            id: 4,
            method: 'tools/call',
            params: {
              name: 'union_pointer_project',
              arguments: { idOrAlias: pointerId, projection: 'citation' },
            },
          }))!
        );
        assert.equal(projResp.isError, false);
        assert.match(projResp.data.markdown, /MCP polymorphic projection works\./);

        const bakeResp = parseToolJson<{ outRelPath: string; manifest: { resolvedRefsCount: number } }>(
          (await mcp.handleRequest({
            jsonrpc: '2.0',
            id: 5,
            method: 'tools/call',
            params: {
              name: 'union_product_bake',
              arguments: {
                targetType: 'pointer',
                idOrAlias: pointerId,
                format: 'markdown',
                outRelPath: 'mcp-excerpt.md',
                writeManifest: true,
              },
            },
          }))!
        );
        assert.equal(bakeResp.isError, false);
        assert.equal(bakeResp.data.outRelPath, 'mcp-excerpt.md');
        assert.equal(bakeResp.data.manifest.resolvedRefsCount, 1);

        const infoResp = parseToolJson<{ exists: boolean; artifactCount: number }>(
          (await mcp.handleRequest({
            jsonrpc: '2.0',
            id: 6,
            method: 'tools/call',
            params: { name: 'union_product_info', arguments: {} },
          }))!
        );
        assert.equal(infoResp.isError, false);
        assert.equal(infoResp.data.exists, true);
        assert.ok(infoResp.data.artifactCount >= 2);

        const listResp = parseToolJson<Array<{ relPath: string }>>(
          (await mcp.handleRequest({
            jsonrpc: '2.0',
            id: 7,
            method: 'tools/call',
            params: { name: 'union_product_list', arguments: {} },
          }))!
        );
        assert.equal(listResp.isError, false);
        assert.ok(listResp.data.some((e) => e.relPath === 'mcp-excerpt.md'));

        // Unidit MCP 工具端到端：bind -> list_bindings -> check_stale -> export_sidecar -> bake workspace_file -> detach
        const uniditBindResp = parseToolJson<{ binding: { id: string; status: string }; applied: boolean }>(
          (await mcp.handleRequest({
            jsonrpc: '2.0',
            id: 8,
            method: 'tools/call',
            params: {
              name: 'union_unidit_bind',
              arguments: {
                srcIdOrAlias: pointerId,
                dstRelPath: 'notes/mcp-bound.md',
                anchorMode: 'slot',
                policy: 'one-way-manual',
                slotId: 'mcp-slot-1',
              },
            },
          }))!
        );
        assert.equal(uniditBindResp.isError, false);
        assert.equal(uniditBindResp.data.applied, true);
        assert.equal(uniditBindResp.data.binding.status, 'clean');

        const uniditListResp = parseToolJson<Array<{ id: string }>>(
          (await mcp.handleRequest({
            jsonrpc: '2.0',
            id: 9,
            method: 'tools/call',
            params: {
              name: 'union_unidit_list_bindings',
              arguments: { dstRelPath: 'notes/mcp-bound.md' },
            },
          }))!
        );
        assert.equal(uniditListResp.isError, false);
        assert.equal(uniditListResp.data.length, 1);

        const bakeWsResp = parseToolJson<{ content: string; manifest: { strippedMarkersCount: number } }>(
          (await mcp.handleRequest({
            jsonrpc: '2.0',
            id: 10,
            method: 'tools/call',
            params: {
              name: 'union_product_bake',
              arguments: {
                targetType: 'workspace_file',
                file: 'notes/mcp-bound.md',
                outRelPath: 'mcp-bound-clean.md',
              },
            },
          }))!
        );
        assert.equal(bakeWsResp.isError, false);
        assert.equal(bakeWsResp.data.content.includes('unidit:slot'), false);
        assert.equal(bakeWsResp.data.manifest.strippedMarkersCount, 2);

        const detachResp = parseToolJson<{ binding: { status: string }; strippedMarkersCount: number }>(
          (await mcp.handleRequest({
            jsonrpc: '2.0',
            id: 11,
            method: 'tools/call',
            params: {
              name: 'union_unidit_detach',
              arguments: { bindingId: uniditBindResp.data.binding.id },
            },
          }))!
        );
        assert.equal(detachResp.isError, false);
        assert.equal(detachResp.data.binding.status, 'detached');
        assert.equal(detachResp.data.strippedMarkersCount, 2);

        // Unidit Shelf MCP 工具端到端：stage_shelf -> list_shelf -> pin_shelf -> remove_shelf
        const stageShelfResp = parseToolJson<{
          item: { id: string; tier: string; label: string };
          created: boolean;
        }>(
          (await mcp.handleRequest({
            jsonrpc: '2.0',
            id: 12,
            method: 'tools/call',
            params: {
              name: 'union_unidit_stage_shelf',
              arguments: {
                kind: 'quote.excerpt',
                label: 'MCP Staged Excerpt',
                pointerId,
                previewText: 'MCP polymorphic projection works.',
              },
            },
          }))!
        );
        assert.equal(stageShelfResp.isError, false);
        assert.equal(stageShelfResp.data.created, true);
        assert.equal(stageShelfResp.data.item.tier, 'current');
        const shelfId = stageShelfResp.data.item.id;

        const pinShelfResp = parseToolJson<{ item: { id: string; tier: string } }>(
          (await mcp.handleRequest({
            jsonrpc: '2.0',
            id: 13,
            method: 'tools/call',
            params: {
              name: 'union_unidit_pin_shelf',
              arguments: { id: shelfId, pinned: true },
            },
          }))!
        );
        assert.equal(pinShelfResp.isError, false);
        assert.equal(pinShelfResp.data.item.tier, 'pinned');

        const listShelfResp = parseToolJson<Array<{ id: string; tier: string }>>(
          (await mcp.handleRequest({
            jsonrpc: '2.0',
            id: 14,
            method: 'tools/call',
            params: {
              name: 'union_unidit_list_shelf',
              arguments: { tier: 'pinned' },
            },
          }))!
        );
        assert.equal(listShelfResp.isError, false);
        assert.ok(listShelfResp.data.some((s) => s.id === shelfId && s.tier === 'pinned'));

        const removeShelfResp = parseToolJson<{ removed: boolean; id: string }>(
          (await mcp.handleRequest({
            jsonrpc: '2.0',
            id: 15,
            method: 'tools/call',
            params: {
              name: 'union_unidit_remove_shelf',
              arguments: { id: shelfId },
            },
          }))!
        );
        assert.equal(removeShelfResp.isError, false);
        assert.equal(removeShelfResp.data.removed, true);

        // Anki MCP 工具端到端：info -> list_decks -> add note -> export_apkg -> import_apkg
        const ankiInfoResp = parseToolJson<{ engine: string; fsrsEnabled: boolean }>(
          (await mcp.handleRequest({
            jsonrpc: '2.0',
            id: 16,
            method: 'tools/call',
            params: { name: 'union_anki_info', arguments: {} },
          }))!
        );
        assert.equal(ankiInfoResp.isError, false);
        assert.equal(ankiInfoResp.data.engine, 'anki-native');
        assert.equal(ankiInfoResp.data.fsrsEnabled, true);

        await mcp.handleRequest({
          jsonrpc: '2.0',
          id: 17,
          method: 'tools/call',
          params: {
            name: 'union_cards_add_note',
            arguments: {
              deckName: 'MCP::Anki',
              fields: { Front: 'MCP Anki Q', Back: 'MCP Anki A' },
            },
          },
        });

        const ankiDecksResp = parseToolJson<Array<{ id: string; name: string }>>(
          (await mcp.handleRequest({
            jsonrpc: '2.0',
            id: 18,
            method: 'tools/call',
            params: { name: 'union_anki_list_decks', arguments: {} },
          }))!
        );
        assert.equal(ankiDecksResp.isError, false);
        const mcpDeck = ankiDecksResp.data.find((d) => d.name === 'MCP::Anki');
        assert.ok(mcpDeck);

        const ankiExportResp = parseToolJson<{ outPath: string; sizeBytes: number }>(
          (await mcp.handleRequest({
            jsonrpc: '2.0',
            id: 19,
            method: 'tools/call',
            params: {
              name: 'union_anki_export_apkg',
              arguments: { deckId: mcpDeck.id, outPath: 'mcp-anki.apkg' },
            },
          }))!
        );
        assert.equal(ankiExportResp.isError, false);
        assert.ok(ankiExportResp.data.sizeBytes > 1000);

        const ankiImportResp = parseToolJson<{ notesFound: number; totalNotes: number }>(
          (await mcp.handleRequest({
            jsonrpc: '2.0',
            id: 20,
            method: 'tools/call',
            params: {
              name: 'union_anki_import_apkg',
              arguments: { filePath: ankiExportResp.data.outPath },
            },
          }))!
        );
        assert.equal(ankiImportResp.isError, false);
        assert.ok(ankiImportResp.data.notesFound >= 1);

        // UniMaterials MCP 工具端到端 + --read-only 门控验证
        const matIngestResp = parseToolJson<{
          item: { id: string; assetType: string; title: string };
          created: boolean;
        }>(
          (await mcp.handleRequest({
            jsonrpc: '2.0',
            id: 21,
            method: 'tools/call',
            params: {
              name: 'union_material_ingest',
              arguments: {
                sourceType: 'bibtex',
                payload: `@article{mcp2025mat,\n  author = {Grace Hopper},\n  title = {MCP Materials Bridge},\n  journal = {Systems},\n  year = {2025}\n}`,
                tags: ['mcp-mat'],
              },
            },
          }))!
        );
        assert.equal(matIngestResp.isError, false);
        assert.equal(matIngestResp.data.created, true);
        const matId = matIngestResp.data.item.id;

        const matAssignResp = parseToolJson<{ tags: Array<{ slug: string }> }>(
          (await mcp.handleRequest({
            jsonrpc: '2.0',
            id: 22,
            method: 'tools/call',
            params: {
              name: 'union_material_tag_assign',
              arguments: { itemId: matId, tagIdsOrSlugs: ['ai-systems'] },
            },
          }))!
        );
        assert.equal(matAssignResp.isError, false);
        assert.ok(matAssignResp.data.tags.some((t) => t.slug === 'ai-systems'));

        const matAnnResp = parseToolJson<{ id: string; quoteExcerptId?: string }>(
          (await mcp.handleRequest({
            jsonrpc: '2.0',
            id: 23,
            method: 'tools/call',
            params: {
              name: 'union_material_annotate',
              arguments: {
                materialId: matId,
                quoteText: 'Materials unify papers and media.',
                note: 'MCP note',
                locator: { page: 3 },
              },
            },
          }))!
        );
        assert.equal(matAnnResp.isError, false);
        assert.ok(matAnnResp.data.quoteExcerptId);

        const colCreated = await gwClient.materials.collectionCreate({ name: 'MCP Reading' });
        const matColAddResp = parseToolJson<{ itemIds: string[] }>(
          (await mcp.handleRequest({
            jsonrpc: '2.0',
            id: 24,
            method: 'tools/call',
            params: {
              name: 'union_material_collection_add',
              arguments: { collectionId: colCreated.id, itemIds: [matId] },
            },
          }))!
        );
        assert.equal(matColAddResp.isError, false);
        assert.ok(matColAddResp.data.itemIds.includes(matId));

        const matSearchResp = parseToolJson<Array<{ id: string }>>(
          (await mcp.handleRequest({
            jsonrpc: '2.0',
            id: 25,
            method: 'tools/call',
            params: {
              name: 'union_material_search',
              arguments: { query: 'MCP Materials Bridge', tagSlugs: ['ai-systems'] },
            },
          }))!
        );
        assert.equal(matSearchResp.isError, false);
        assert.ok(matSearchResp.data.some((it) => it.id === matId));

        const matGetResp = parseToolJson<{ id: string; annotations: unknown[] }>(
          (await mcp.handleRequest({
            jsonrpc: '2.0',
            id: 26,
            method: 'tools/call',
            params: { name: 'union_material_get', arguments: { id: matId } },
          }))!
        );
        assert.equal(matGetResp.isError, false);
        assert.equal(matGetResp.data.annotations.length, 1);

        const matTagTreeResp = parseToolJson<Array<{ slug: string }>>(
          (await mcp.handleRequest({
            jsonrpc: '2.0',
            id: 27,
            method: 'tools/call',
            params: { name: 'union_material_tag_tree', arguments: {} },
          }))!
        );
        assert.equal(matTagTreeResp.isError, false);
        assert.ok(matTagTreeResp.data.some((t) => t.slug === 'ai-systems'));

        const matBibResp = parseToolJson<{ count: number; outRelPath?: string }>(
          (await mcp.handleRequest({
            jsonrpc: '2.0',
            id: 28,
            method: 'tools/call',
            params: {
              name: 'union_material_export_bib',
              arguments: { itemIds: [matId], format: 'bibtex', outRelPath: 'mcp-bib.bib', writeToProduct: true },
            },
          }))!
        );
        assert.equal(matBibResp.isError, false);
        assert.equal(matBibResp.data.count, 1);
        assert.equal(matBibResp.data.outRelPath, 'mcp-bib.bib');

        const matExportAnnResp = parseToolJson<{ count: number; outRelPath: string }>(
          (await mcp.handleRequest({
            jsonrpc: '2.0',
            id: 29,
            method: 'tools/call',
            params: {
              name: 'union_material_export_annotations',
              arguments: { materialId: matId, format: 'markdown', outRelPath: 'mcp-ann.md' },
            },
          }))!
        );
        assert.equal(matExportAnnResp.isError, false);
        assert.equal(matExportAnnResp.data.count, 1);

        // 只读 MCP 会话允许 read 工具并拦截 6 个 write 工具
        const roMcp = new UniMcpServer({ client: gwClient, policy: { readOnly: true } });
        const roSearch = parseToolJson<Array<{ id: string }>>(
          (await roMcp.handleRequest({
            jsonrpc: '2.0',
            id: 30,
            method: 'tools/call',
            params: { name: 'union_material_search', arguments: { query: 'MCP' } },
          }))!
        );
        assert.equal(roSearch.isError, false);
        for (const writeTool of [
          'union_material_ingest',
          'union_material_annotate',
          'union_material_tag_assign',
          'union_material_collection_add',
          'union_material_export_bib',
          'union_material_export_annotations',
        ]) {
          const denied = parseToolJson<{ error: string }>(
            (await roMcp.handleRequest({
              jsonrpc: '2.0',
              id: 31,
              method: 'tools/call',
              params: { name: writeTool, arguments: {} },
            }))!
          );
          assert.equal(denied.isError, true, `${writeTool} must be denied in readOnly mode`);
          assert.equal(denied.data.error, 'READ_ONLY_VIOLATION');
        }

        // Lab MCP 工具端到端 + --read-only 门控验证
        const labExecResp = parseToolJson<{
          ok: boolean;
          sessionId: string;
          output: string;
          relPath?: string;
        }>(
          (await mcp.handleRequest({
            jsonrpc: '2.0',
            id: 32,
            method: 'tools/call',
            params: {
              name: 'union_lab_execute_cell',
              arguments: {
                relPath: 'mcp-lab.ipynb',
                sessionId: 'mcp-lab-session',
                code: 'lab_val = 21 * 2\nprint(lab_val)',
                language: 'python',
              },
            },
          }))!
        );
        assert.equal(labExecResp.isError,true);
        assert.match(JSON.stringify(labExecResp.data),/UniFlowEngine/);
        // An existing user-approved result can still be inspected and exported.
        running!.gateway.services.lab!.store.recordTrace({
          source:'notebook',toolName:'saved-cell',sessionId:'mcp-lab-session',ok:true,durationMs:1,
          outputPreview:'42',
        });

        const labTracesResp = parseToolJson<{
          traces: Array<{ source: string; toolName: string; sessionId?: string }>;
          total: number;
        }>(
          (await mcp.handleRequest({
            jsonrpc: '2.0',
            id: 33,
            method: 'tools/call',
            params: {
              name: 'union_lab_traces',
              arguments: { sessionId: 'mcp-lab-session' },
            },
          }))!
        );
        assert.equal(labTracesResp.isError, false);
        assert.ok(labTracesResp.data.total >= 1);
        assert.ok(labTracesResp.data.traces.some((t) => t.source === 'notebook'));

        const labAnalyticsResp = parseToolJson<{
          totalCalls: number;
          successCalls: number;
          successRate: number;
        }>(
          (await mcp.handleRequest({
            jsonrpc: '2.0',
            id: 34,
            method: 'tools/call',
            params: {
              name: 'union_lab_analytics',
              arguments: { sessionId: 'mcp-lab-session' },
            },
          }))!
        );
        assert.equal(labAnalyticsResp.isError, false);
        assert.ok(labAnalyticsResp.data.totalCalls >= 1);
        assert.equal(labAnalyticsResp.data.successRate, 1);

        const labExportResp = parseToolJson<{
          target: string;
          outRelPath: string;
          traceCount: number;
          cellCount: number;
        }>(
          (await mcp.handleRequest({
            jsonrpc: '2.0',
            id: 35,
            method: 'tools/call',
            params: {
              name: 'union_lab_export_notebook',
              arguments: {
                sessionId: 'mcp-lab-session',
                target: 'product',
                outRelPath: 'mcp-lab-traces.ipynb',
                title: 'MCP Lab Export',
              },
            },
          }))!
        );
        assert.equal(labExportResp.isError, false);
        assert.equal(labExportResp.data.target, 'product');
        assert.equal(labExportResp.data.outRelPath, 'mcp-lab-traces.ipynb');
        assert.ok(labExportResp.data.traceCount >= 1);
        assert.ok(labExportResp.data.cellCount >= 2);

        const roLabTraces = parseToolJson<{ total: number }>(
          (await roMcp.handleRequest({
            jsonrpc: '2.0',
            id: 36,
            method: 'tools/call',
            params: { name: 'union_lab_traces', arguments: {} },
          }))!
        );
        assert.equal(roLabTraces.isError, false);
        const roLabAnalytics = parseToolJson<{ totalCalls: number }>(
          (await roMcp.handleRequest({
            jsonrpc: '2.0',
            id: 37,
            method: 'tools/call',
            params: { name: 'union_lab_analytics', arguments: {} },
          }))!
        );
        assert.equal(roLabAnalytics.isError, false);

        for (const blockedLabTool of ['union_lab_export_notebook', 'union_lab_execute_cell']) {
          const denied = parseToolJson<{ error: string }>(
            (await roMcp.handleRequest({
              jsonrpc: '2.0',
              id: 38,
              method: 'tools/call',
              params: {
                name: blockedLabTool,
                arguments: blockedLabTool === 'union_lab_execute_cell' ? { code: '1+1' } : {},
              },
            }))!
          );
          assert.equal(denied.isError, true, `${blockedLabTool} must be denied in readOnly mode`);
          assert.equal(denied.data.error, 'READ_ONLY_VIOLATION');
        }

        // UniDesign MCP tools end-to-end + readOnly gating
        const designFile = await gwClient.design.fileCreate({ id: 'mcp-df-1', name: 'MCP Design' });
        const designPage = await gwClient.design.pageUpsert({
          id: 'mcp-dp-1',
          fileId: designFile.id,
          name: 'Page 1',
        });

        const tokSetResp = parseToolJson<{ id: string; slug: string }>(
          (await mcp.handleRequest({
            jsonrpc: '2.0',
            id: 39,
            method: 'tools/call',
            params: {
              name: 'union_design_tokens_set',
              arguments: {
                fileId: designFile.id,
                slug: 'base',
                name: 'Base Tokens',
                tokens: {
                  color: {
                    bg: { $value: '#FFFFFF', $type: 'color' },
                    fg: { $value: '#0F172A', $type: 'color' },
                  },
                },
              },
            },
          }))!
        );
        assert.equal(tokSetResp.isError, false);
        assert.equal(tokSetResp.data.slug, 'base');

        const cmpUpsertResp = parseToolJson<{ id: string; pointerId: string }>(
          (await mcp.handleRequest({
            jsonrpc: '2.0',
            id: 40,
            method: 'tools/call',
            params: {
              name: 'union_design_component_upsert',
              arguments: {
                id: 'mcp-cmp-1',
                fileId: designFile.id,
                name: 'PillBadge',
                nodes: [
                  { id: 'bg', name: 'Bg', type: 'rect', x: 0, y: 0, width: 80, height: 24, fill: '#0F172A' },
                ],
              },
            },
          }))!
        );
        assert.equal(cmpUpsertResp.isError, false);

        const boardUpsertResp = parseToolJson<{ id: string; pointerId: string }>(
          (await mcp.handleRequest({
            jsonrpc: '2.0',
            id: 41,
            method: 'tools/call',
            params: {
              name: 'union_design_board_upsert',
              arguments: {
                id: 'mcp-board-1',
                fileId: designFile.id,
                pageId: designPage.id,
                name: 'Overview Board',
                width: 640,
                height: 480,
                tokenSetId: tokSetResp.data.id,
                nodes: [
                  {
                    id: 'inst-1',
                    name: 'Badge Instance',
                    type: 'component_instance',
                    x: 16,
                    y: 16,
                    width: 80,
                    height: 24,
                    componentId: cmpUpsertResp.data.id,
                  },
                ],
              },
            },
          }))!
        );
        assert.equal(boardUpsertResp.isError, false);

        const designListResp = parseToolJson<Array<{ id: string }>>(
          (await roMcp.handleRequest({
            jsonrpc: '2.0',
            id: 42,
            method: 'tools/call',
            params: { name: 'union_design_list', arguments: {} },
          }))!
        );
        assert.equal(designListResp.isError, false);
        assert.ok(designListResp.data.some((f) => f.id === designFile.id));

        const designInspectResp = parseToolJson<{ board: { id: string }; svg: string }>(
          (await roMcp.handleRequest({
            jsonrpc: '2.0',
            id: 43,
            method: 'tools/call',
            params: { name: 'union_design_inspect', arguments: { boardId: boardUpsertResp.data.id } },
          }))!
        );
        assert.equal(designInspectResp.isError, false);
        assert.match(designInspectResp.data.svg, /<svg/);

        const tokGetResp = parseToolJson<{ tokenSet: { slug: string }; resolved: { flatValues: Record<string, unknown> } }>(
          (await roMcp.handleRequest({
            jsonrpc: '2.0',
            id: 44,
            method: 'tools/call',
            params: { name: 'union_design_tokens_get', arguments: { tokenSetIdOrSlug: 'base', fileId: designFile.id } },
          }))!
        );
        assert.equal(tokGetResp.isError, false);
        assert.equal(tokGetResp.data.resolved.flatValues['color.fg'], '#0F172A');

        const whereUsedResp = parseToolJson<{ usages: Array<{ pointerId: string }> }>(
          (await roMcp.handleRequest({
            jsonrpc: '2.0',
            id: 45,
            method: 'tools/call',
            params: { name: 'union_design_where_used', arguments: { ptrOrId: cmpUpsertResp.data.pointerId } },
          }))!
        );
        assert.equal(whereUsedResp.isError, false);
        assert.ok(whereUsedResp.data.usages.some((u) => u.pointerId === boardUpsertResp.data.pointerId));

        const designBakeResp = parseToolJson<{ fileId: string; artifacts: Array<{ relPath: string }> }>(
          (await mcp.handleRequest({
            jsonrpc: '2.0',
            id: 46,
            method: 'tools/call',
            params: {
              name: 'union_design_bake',
              arguments: { fileId: designFile.id, outDirRelPath: 'mcp-design-bake', targets: ['svg', 'tokens-css'] },
            },
          }))!
        );
        assert.equal(designBakeResp.isError, false);
        assert.ok(designBakeResp.data.artifacts.length >= 2);

        for (const blockedDesignTool of [
          'union_design_board_upsert',
          'union_design_component_upsert',
          'union_design_tokens_set',
          'union_design_bake',
        ]) {
          const denied = parseToolJson<{ error: string }>(
            (await roMcp.handleRequest({
              jsonrpc: '2.0',
              id: 47,
              method: 'tools/call',
              params: { name: blockedDesignTool, arguments: {} },
            }))!
          );
          assert.equal(denied.isError, true, `${blockedDesignTool} must be denied in readOnly mode`);
          assert.equal(denied.data.error, 'READ_ONLY_VIOLATION');
        }

        // UniManager MCP tools end-to-end + readOnly gating
        const mgrProj = await gwClient.manager.projectCreate({ key: 'MCPM', name: 'MCP Manager' });
        const mgrCycle = await gwClient.manager.cycleCreate({
          projectIdOrKey: 'MCPM',
          name: 'Cycle 1',
          startDate: '2026-11-01',
          endDate: '2026-11-07',
          status: 'active',
        });

        const issCreate1 = parseToolJson<{ id: string; identifier: string }>(
          (await mcp.handleRequest({
            jsonrpc: '2.0',
            id: 48,
            method: 'tools/call',
            params: {
              name: 'union_manager_issue_create',
              arguments: {
                projectIdOrKey: 'MCPM',
                title: 'MCP Blocker',
                priority: 'high',
                estimatePoints: 3,
                cycleId: mgrCycle.id,
              },
            },
          }))!
        );
        assert.equal(issCreate1.isError, false);

        const issCreate2 = parseToolJson<{ id: string; identifier: string }>(
          (await mcp.handleRequest({
            jsonrpc: '2.0',
            id: 49,
            method: 'tools/call',
            params: {
              name: 'union_manager_issue_create',
              arguments: {
                projectIdOrKey: 'MCPM',
                title: 'MCP Feature',
                estimatePoints: 5,
                cycleId: mgrCycle.id,
              },
            },
          }))!
        );
        assert.equal(issCreate2.isError, false);

        const issUpdateResp = parseToolJson<{ stateGroup: string }>(
          (await mcp.handleRequest({
            jsonrpc: '2.0',
            id: 50,
            method: 'tools/call',
            params: {
              name: 'union_manager_issue_update',
              arguments: {
                idOrIdentifier: issCreate2.data.identifier,
                stateGroup: 'completed',
                stateName: 'Done',
              },
            },
          }))!
        );
        assert.equal(issUpdateResp.isError, false);
        assert.equal(issUpdateResp.data.stateGroup, 'completed');

        const linkAddResp = parseToolJson<{ relType: string }>(
          (await mcp.handleRequest({
            jsonrpc: '2.0',
            id: 51,
            method: 'tools/call',
            params: {
              name: 'union_manager_link_add',
              arguments: {
                srcIdOrAlias: issCreate1.data.identifier,
                dstIdOrAlias: issCreate2.data.identifier,
                relType: 'BLOCKS',
              },
            },
          }))!
        );
        assert.equal(linkAddResp.isError, false);

        const dispatchResp = parseToolJson<{ ok: boolean; dispatched: boolean; sessionSlotId?: string }>(
          (await mcp.handleRequest({
            jsonrpc: '2.0',
            id: 52,
            method: 'tools/call',
            params: {
              name: 'union_manager_dispatch_agent',
              arguments: { issueIdOrIdentifier: issCreate1.data.identifier, agentRef: 'agent:CodingWorker' },
            },
          }))!
        );
        assert.equal(dispatchResp.isError, false);
        assert.equal(dispatchResp.data.dispatched, true);
        assert.ok(dispatchResp.data.sessionSlotId);

        const mgrBakeResp = parseToolJson<{ projectKey: string; files: Array<{ outRelPath: string }> }>(
          (await mcp.handleRequest({
            jsonrpc: '2.0',
            id: 53,
            method: 'tools/call',
            params: {
              name: 'union_manager_bake',
              arguments: { projectIdOrKey: 'MCPM', kind: 'report', outDir: 'mcp-mgr-bake' },
            },
          }))!
        );
        assert.equal(mgrBakeResp.isError, false);
        assert.equal(mgrBakeResp.data.projectKey, mgrProj.key);

        const roProjList = parseToolJson<Array<{ key: string }>>(
          (await roMcp.handleRequest({
            jsonrpc: '2.0',
            id: 54,
            method: 'tools/call',
            params: { name: 'union_manager_project_list', arguments: {} },
          }))!
        );
        assert.equal(roProjList.isError, false);
        assert.ok(roProjList.data.some((p) => p.key === 'MCPM'));

        const roIssList = parseToolJson<Array<{ identifier: string }>>(
          (await roMcp.handleRequest({
            jsonrpc: '2.0',
            id: 55,
            method: 'tools/call',
            params: { name: 'union_manager_issue_list', arguments: { projectKey: 'MCPM' } },
          }))!
        );
        assert.equal(roIssList.isError, false);
        assert.equal(roIssList.data.length, 2);

        const roIssGet = parseToolJson<{ issue: { identifier: string } }>(
          (await roMcp.handleRequest({
            jsonrpc: '2.0',
            id: 56,
            method: 'tools/call',
            params: { name: 'union_manager_issue_get', arguments: { idOrIdentifier: issCreate1.data.identifier } },
          }))!
        );
        assert.equal(roIssGet.isError, false);
        assert.equal(roIssGet.data.issue.identifier, issCreate1.data.identifier);

        const roCycleSum = parseToolJson<{ completedPoints: number }>(
          (await roMcp.handleRequest({
            jsonrpc: '2.0',
            id: 57,
            method: 'tools/call',
            params: { name: 'union_manager_cycle_summary', arguments: { cycleId: mgrCycle.id } },
          }))!
        );
        assert.equal(roCycleSum.isError, false);
        assert.equal(roCycleSum.data.completedPoints, 5);

        const roTraceLinks = parseToolJson<{ blockingChain: { upstreamBlockers: unknown[] } }>(
          (await roMcp.handleRequest({
            jsonrpc: '2.0',
            id: 58,
            method: 'tools/call',
            params: { name: 'union_manager_trace_links', arguments: { idOrPtr: issCreate2.data.identifier } },
          }))!
        );
        assert.equal(roTraceLinks.isError, false);
        assert.equal(roTraceLinks.data.blockingChain.upstreamBlockers.length, 1);

        for (const blockedMgrTool of [
          'union_manager_issue_create',
          'union_manager_issue_update',
          'union_manager_link_add',
          'union_manager_dispatch_agent',
          'union_manager_bake',
        ]) {
          const denied = parseToolJson<{ error: string }>(
            (await roMcp.handleRequest({
              jsonrpc: '2.0',
              id: 59,
              method: 'tools/call',
              params: { name: blockedMgrTool, arguments: {} },
            }))!
          );
          assert.equal(denied.isError, true, `${blockedMgrTool} must be denied in readOnly mode`);
          assert.equal(denied.data.error, 'READ_ONLY_VIOLATION');
        }
      } finally {
        gwClient.dispose();
        const productDir = running?.gateway.services.productRoot;
        if (productDir) {
          await fs.rm(productDir, { recursive: true, force: true });
        }
      }
    });
  });
});
