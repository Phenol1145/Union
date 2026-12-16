import assert from 'node:assert';
import { McpToolsRegistry } from '../src/mcp/tools';
import { AgentCoordinator } from '@uni/uniagents';

export async function runUniagentsMcpTests(): Promise<void> {
  console.log('--- Testing UniAgents Integration & Dispatch ---');

  // 薄客户端自证：注入本地协调器（运行时默认远端代理，不依赖网络）
  const reg = new McpToolsRegistry({} as any, {} as any, {} as any, undefined, undefined, undefined, new AgentCoordinator() as never);
  const tools = reg.getToolDefinitions();
  assert.strictEqual(tools.length, 12, 'Must expose 12 tools (including unimcp_ptc_health, uniagents_dispatch & uniagents_status)');
  const names = tools.map(t => t.name);
  assert.ok(names.includes('uniagents_dispatch'));
  assert.ok(names.includes('uniagents_status'));

  // Dispatch a synchronous design task
  const dispatchRes = await reg.callTool('uniagents_dispatch', {
    worker: 'design',
    objective: 'Survey literature for Union architecture',
    blocking: true
  });

  assert.ok(!dispatchRes.isError);
  const data = JSON.parse(dispatchRes.content[0].text);
  assert.ok(data.taskPointer.startsWith('unisess://agent_task/'));
  assert.strictEqual(data.status, 'COMPLETED');
  assert.ok(Array.isArray(data.outputPointers) && data.outputPointers.length > 0);

  // Query status via pointer
  const statusRes = await reg.callTool('uniagents_status', {
    taskPointer: data.taskPointer
  });
  assert.ok(!statusRes.isError);
  const statusData = JSON.parse(statusRes.content[0].text);
  assert.strictEqual(statusData.status, 'COMPLETED');

  console.log('[OK] UniAgents Integration and MCP Tools tests passed.');
}
