import * as assert from 'node:assert';
import { McpToolsRegistry } from '../src/mcp/tools';
import { McpIpcServer } from '../src/mcp/ipcServer';
import { JsonRpcRequest } from '../src/mcp/protocol';
import { CompanionEventBus } from '../src/companion/eventBus';
import { CompanionContextManager } from '../src/companion/contextManager';
import { EnvironmentConfigManager } from '../src/environment/configManager';
import { EnvironmentDiagnostics } from '../src/environment/diagnostics';
import { type PtcGatewayLike } from '../src/mcp/agentGateway';

export async function runMcpTests() {
  console.log('--- Testing MCP Tools & IPC Protocol ---');

  const bus = new CompanionEventBus();
  // Mock observer with simple deterministic getters
  const mockObserver = {
    getActiveDocumentInfo: () => ({
      uri: 'file:///workspace/test.ts',
      fileName: 'test.ts',
      relativePath: 'src/test.ts',
      languageId: 'typescript',
      isDirty: false,
      lineCount: 100,
      cursorPosition: { line: 10, character: 5 },
      selectionText: 'const x = 1;',
    }),
    getLayoutInfo: () => ({
      visibleDocuments: ['test.ts'],
      activeViewColumn: 1,
      editorCount: 1,
    }),
    getDebugInfo: () => ({
      isDebugging: false,
    }),
    getActiveTerminalInfo: () => ({
      name: 'zsh',
    }),
    getGitStatus: async () => ({
      branch: 'main',
      modifiedFiles: [],
      stagedFiles: [],
      untrackedFiles: [],
      isClean: true,
    }),
    refreshGitStatus: async () => {},
    dispose: () => {},
  } as any;

  const companion = new CompanionContextManager(mockObserver, bus);
  const configManager = new EnvironmentConfigManager();
  const diagnostics = new EnvironmentDiagnostics(configManager);
  let localRunnerInvoked = false;
  const poisonMatrixRunner = {
    execute: async () => {
      localRunnerInvoked = true;
      throw new Error('Local MatrixRunner.execute must not be called by unimcp_ptc_execute');
    },
    listJobs: () => [],
    getSessionPool: () => ({ listSessions: () => [] }),
  } as any;
  const mockPtcGateway: PtcGatewayLike = {
    currentServerUrl: 'http://127.0.0.1:47290',
    ptc: {
      execute: async (params) => ({
        ok: true,
        output: `proxied(${params.language}): ${params.code}`,
        sessionId: params.sessionId,
        durationMs: 7,
      }),
      health: async () => ({
        ok: true,
        runtimes: {
          node: { available: true, command: 'node', version: process.version },
          python: { available: true, command: 'python3', version: 'Python 3.12' },
          bash: { available: true, command: 'bash', version: 'GNU bash 5.2' },
        },
        activeSessionIds: [],
        defaultTimeoutMs: 10000,
        maxTimeoutMs: 60000,
      }),
    },
  };
  const registry = new McpToolsRegistry(
    companion,
    diagnostics,
    configManager,
    poisonMatrixRunner,
    undefined,
    undefined,
    undefined,
    mockPtcGateway
  );

  // 1. Tool definitions validation
  const tools = registry.getToolDefinitions();
  assert.strictEqual(tools.length, 12, 'Must expose 12 standard MCP tools (6 companion + 2 PTC proxy + 2 legacy companion + 2 UniAgents proxy)');
  const toolNames = tools.map((t) => t.name);
  assert.ok(toolNames.includes('unimcp_get_companion_context'));
  assert.ok(toolNames.includes('unimcp_diagnose_environment'));
  assert.ok(toolNames.includes('unimcp_tune_settings'));
  assert.ok(toolNames.includes('unimcp_apply_preset'));
  assert.ok(toolNames.includes('unimcp_execute_vscode_command'));
  assert.ok(toolNames.includes('unimcp_manage_vscode_files'));
  assert.ok(toolNames.includes('unimcp_ptc_execute'));
  assert.ok(toolNames.includes('unimcp_ptc_health'));
  assert.ok(toolNames.includes('unimcp_scheduler'));
  assert.ok(toolNames.includes('unimcp_tool_library'));
  assert.ok(toolNames.includes('uniagents_dispatch'));
  assert.ok(toolNames.includes('uniagents_status'));

  // Verify legacy companion annotations on scheduler & tool_library
  const schedulerDef = tools.find((t) => t.name === 'unimcp_scheduler');
  const toolLibDef = tools.find((t) => t.name === 'unimcp_tool_library');
  assert.ok(schedulerDef?.description.includes('[Legacy IDE-Local Companion]'));
  assert.ok(schedulerDef?.description.includes('@uni/uni-mcp'));
  assert.ok(toolLibDef?.description.includes('[Legacy IDE-Local Companion]'));
  assert.ok(toolLibDef?.description.includes('@uni/uni-mcp'));

  // 2. Call companion context tool (markdown)
  const ctxResult = await registry.callTool('unimcp_get_companion_context', { format: 'markdown' });
  assert.ok(!ctxResult.isError, 'Companion context tool should not error');
  assert.strictEqual(ctxResult.content[0].type, 'text');
  assert.ok(ctxResult.content[0].text.includes('UniMCP Companion Context Snapshot'));
  assert.ok(ctxResult.content[0].text.includes('test.ts'));

  // 3. Call companion context tool (json)
  const ctxJsonResult = await registry.callTool('unimcp_get_companion_context', { format: 'json' });
  assert.ok(!ctxJsonResult.isError);
  const parsedSnapshot = JSON.parse(ctxJsonResult.content[0].text);
  assert.strictEqual(parsedSnapshot.activeDocument.fileName, 'test.ts');
  assert.strictEqual(parsedSnapshot.git.branch, 'main');

  // 4. Test IPC Server JSON-RPC dispatcher
  const ipcServer = new McpIpcServer(registry, 48999);

  // initialize
  const initReq: JsonRpcRequest = {
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
  };
  const initRes = await ipcServer.handleJsonRpc(initReq);
  assert.strictEqual(initRes.id, 1);
  const initData = initRes.result as { serverInfo: { name: string; version: string } };
  assert.strictEqual(initData.serverInfo.name, 'unimcp');
  assert.strictEqual(initData.serverInfo.version, '0.4.2');

  // tools/list
  const listReq: JsonRpcRequest = {
    jsonrpc: '2.0',
    id: 2,
    method: 'tools/list',
  };
  const listRes = await ipcServer.handleJsonRpc(listReq);
  const listData = listRes.result as { tools: unknown[] };
  assert.strictEqual(listData.tools.length, 12, '6 companion + 2 PTC proxy + 2 legacy companion + 2 UniAgents proxy');

  // Test unimcp_ptc_execute via RPC (strictly proxied to Gateway, never local MatrixRunner)
  const ptcReq: JsonRpcRequest = {
    jsonrpc: '2.0',
    id: 4,
    method: 'tools/call',
    params: {
      name: 'unimcp_ptc_execute',
      arguments: {
        language: 'bash',
        code: 'echo "ptc rpc test"',
        stateful: false,
        batch: false,
        blocking: true
      }
    }
  };
  const ptcRes = await ipcServer.handleJsonRpc(ptcReq);
  assert.ok(ptcRes.result);
  const ptcData = ptcRes.result as { isError?: boolean; content: { text: string }[] };
  assert.ok(!ptcData.isError);
  const ptcBody = JSON.parse(ptcData.content[0].text);
  assert.strictEqual(ptcBody.ok, true);
  assert.strictEqual(ptcBody.proxiedTo, 'uniengine-gateway');
  assert.ok(ptcBody.output.includes('ptc rpc test'));
  assert.strictEqual(localRunnerInvoked, false, 'Local MatrixRunner must not be invoked');

  // Test unimcp_ptc_health via RPC
  const ptcHealthReq: JsonRpcRequest = {
    jsonrpc: '2.0',
    id: 5,
    method: 'tools/call',
    params: {
      name: 'unimcp_ptc_health',
      arguments: {}
    }
  };
  const ptcHealthRes = await ipcServer.handleJsonRpc(ptcHealthReq);
  assert.ok(ptcHealthRes.result);
  const ptcHealthData = ptcHealthRes.result as { isError?: boolean; content: { text: string }[] };
  assert.ok(!ptcHealthData.isError);
  const ptcHealthBody = JSON.parse(ptcHealthData.content[0].text);
  assert.strictEqual(ptcHealthBody.ok, true);
  assert.strictEqual(ptcHealthBody.proxiedTo, 'uniengine-gateway');
  assert.strictEqual(ptcHealthBody.runtimes.node.available, true);

  // tools/call
  const callReq: JsonRpcRequest = {
    jsonrpc: '2.0',
    id: 3,
    method: 'tools/call',
    params: {
      name: 'unimcp_get_companion_context',
      arguments: { format: 'markdown' },
    },
  };
  const callRes = await ipcServer.handleJsonRpc(callReq);
  assert.ok(callRes.result);
  const callData = callRes.result as { content: { text: string }[] };
  assert.ok(callData.content[0].text.includes('UniMCP Companion Context Snapshot'));

  // Method not found (-32601)
  const unknownReq: JsonRpcRequest = {
    jsonrpc: '2.0',
    id: 99,
    method: 'unknown/method',
  };
  const unknownRes = await ipcServer.handleJsonRpc(unknownReq);
  assert.strictEqual(unknownRes.error?.code, -32601);

  // 5. Tool call statistics (used by the dashboard MCP tools tab)
  const stats = registry.getToolCallStats();
  assert.strictEqual(stats.counts['unimcp_get_companion_context'], 3, '3 context calls made above (2 direct + 1 via RPC)');
  assert.ok(stats.totalCalls >= 3);
  const lastContextCall = stats.lastCalls['unimcp_get_companion_context'];
  assert.ok(lastContextCall, 'Last call record must exist for context tool');
  assert.strictEqual(lastContextCall.ok, true);
  assert.ok(typeof lastContextCall.durationMs === 'number');

  // Failing call must be recorded with ok=false
  const failResult = await registry.callTool('unimcp_tune_settings', { action: 'bogus' });
  assert.ok(failResult.isError);
  const statsAfterFail = registry.getToolCallStats();
  assert.strictEqual(statsAfterFail.lastCalls['unimcp_tune_settings'].ok, false);

  console.log('✅ MCP Tools and JSON-RPC Protocol tests passed.');
}
