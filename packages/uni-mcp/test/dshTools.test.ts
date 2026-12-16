/**
 * agents.dsh.* 只读 MCP 工具（Mock client.call，不依赖真实引擎）
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createUnionToolCatalog } from '../dist/index.js';

type Call = { ns: string; method: string; params: Record<string, unknown> | undefined };

function fakeClient(impl: (c: Call) => unknown) {
  const calls: Call[] = [];
  const client = {
    call: async (ns: string, method: string, params?: Record<string, unknown>) => {
      const c = { ns, method, params };
      calls.push(c);
      return impl(c);
    },
  };
  return { client: client as never, calls };
}

function tool(name: string) {
  const t = createUnionToolCatalog().find((x) => x.name === name);
  assert.ok(t, `missing tool ${name}`);
  assert.equal(t.access, 'read');
  return t;
}

describe('uni-mcp agents.dsh 只读工具', () => {
  it('status / doctor / presets list / skills list 映射到 agents.dsh.* RPC', async () => {
    const { client, calls } = fakeClient((c) => ({ echo: `${c.ns}.${c.method}` }));
    assert.deepEqual(await tool('union_agent_dsh_status').handler({ force: true }, client), { echo: 'agents.dsh.status' });
    assert.deepEqual(await tool('union_agent_dsh_doctor').handler({}, client), { echo: 'agents.dsh.doctor' });
    assert.deepEqual(await tool('union_agent_dsh_presets_list').handler({}, client), { echo: 'agents.dsh.presets.list' });
    assert.deepEqual(await tool('union_agent_dsh_skills_list').handler({ workspaceRoot: '/ws' }, client), {
      echo: 'agents.dsh.skills.list',
    });
    assert.deepEqual(
      calls.map((c) => [`${c.ns}.${c.method}`, c.params]),
      [
        ['agents.dsh.status', { force: true }],
        ['agents.dsh.doctor', {}],
        ['agents.dsh.presets.list', {}],
        ['agents.dsh.skills.list', { workspaceRoot: '/ws' }],
      ]
    );
  });

  it('status 在 METHOD_NOT_FOUND 时回退 agents.meta.dshInfo；其他错误透传', async () => {
    const { client, calls } = fakeClient((c) => {
      if (c.ns === 'agents.dsh') throw Object.assign(new Error('no method'), { code: 'METHOD_NOT_FOUND' });
      return { profile: 'union-micro-kernel' };
    });
    assert.deepEqual(await tool('union_agent_dsh_status').handler({}, client), { profile: 'union-micro-kernel' });
    assert.deepEqual(calls.map((c) => `${c.ns}.${c.method}`), ['agents.dsh.status', 'agents.meta.dshInfo']);

    const { client: bad } = fakeClient(() => {
      throw Object.assign(new Error('boom'), { code: 'INTERNAL_ERROR' });
    });
    await assert.rejects(() => tool('union_agent_dsh_status').handler({}, bad), /boom/);
  });
});
