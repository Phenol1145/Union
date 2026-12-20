import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  GatewayClientError,
  UniGateway,
  UniGatewayClient,
  UniditSidecarEngine,
  UniditTypeRegistry,
  createEngineKernels,
  resolveInstanceDirectories,
} from '../dist/index.js';
import { startUniEngineServer } from '../dist/gateway/server.js';
import { GatewayRemoteClient } from '../../gateway-client/dist/index.js';

const EMOJI_RE = /\p{Extended_Pictographic}/u;

function createTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

describe('UniDit Type & Template Registry + Gateway RPC + RemoteClient', () => {
  it('首次初始化幂等注入 4 套内置模板、支持查询/Upsert/校验/全量删除与 SQLite 重启持久化', () => {
    const ws = createTempDir('unidit-types-ws-');
    const dbPath = path.join(ws, '.unimap', 'kernels.db');
    try {
      const k1 = createEngineKernels({ workspaceRoot: ws, dbPath });
      try {
        const reg = new UniditTypeRegistry(k1);
        const list = reg.listTypes();
        assert.equal(list.length, 4);
        assert.deepEqual(
          list.map((t) => t.id).sort(),
          ['argument', 'concept', 'paper-note', 'task']
        );

        // 零彩色 emoji 校验
        for (const item of list) {
          assert.equal(EMOJI_RE.test(item.name), false);
          assert.equal(EMOJI_RE.test(item.description ?? ''), false);
          for (const slot of item.slots) {
            assert.equal(EMOJI_RE.test(slot.label), false);
          }
        }

        const concept = reg.getType('concept');
        assert.ok(concept);
        assert.equal(concept.name, '概念');
        assert.equal(concept.builtin, true);
        assert.deepEqual(
          concept.slots.map((s) => ({
            role: s.role,
            label: s.label,
            targetType: s.targetType,
            ankiField: s.ankiField,
          })),
          [
            { role: 'definition', label: '定义', targetType: undefined, ankiField: 'Back' },
            { role: 'example', label: '例子', targetType: undefined, ankiField: 'Example' },
            { role: 'counterexample', label: '反例', targetType: undefined, ankiField: undefined },
            { role: 'prerequisite', label: '前置概念', targetType: 'concept', ankiField: undefined },
          ]
        );

        // 模糊查询
        assert.equal(reg.listTypes('论证').length, 1);
        assert.equal(reg.listTypes('subtask')[0]?.id, 'task');
        assert.equal(reg.listTypes('paper-note')[0]?.id, 'paper-note');

        // 拒绝显式声明 sorry 槽位
        assert.throws(
          () =>
            reg.upsertType({
              id: 'bad-sorry',
              name: '非法模板',
              slots: [{ role: 'sorry', label: '逃生' }],
            }),
          /sorry/i
        );

        // 拒绝非法 ID
        assert.throws(
          () =>
            reg.upsertType({
              id: 'Invalid_ID',
              name: '非法ID',
              slots: [],
            }),
          /无效的类型 id/
        );

        // 拒绝重复槽位 role
        assert.throws(
          () =>
            reg.upsertType({
              id: 'dup-slot',
              name: '重复槽位',
              slots: [
                { role: 'a', label: 'A' },
                { role: 'a', label: 'A2' },
              ],
            }),
          /重复/
        );

        // 创建并更新自定义模板
        const created = reg.upsertType({
          id: 'experiment',
          name: '实验记录',
          description: '对照实验结构',
          slots: [
            { role: 'hypothesis', label: '假设', multiplicity: '1' },
            { role: 'metric', label: '指标', multiplicity: '+' },
          ],
          ankiProjection: {
            modelName: 'ExperimentCard',
            frontTemplate: '{{Title}}',
            backTemplate: '{{hypothesis}}',
          },
        });
        assert.equal(created.builtin, false);
        assert.equal(created.slots.length, 2);
        assert.equal(created.ankiProjection?.modelName, 'ExperimentCard');

        const updated = reg.upsertType({
          id: 'experiment',
          name: '实验记录 v2',
          slots: [
            { role: 'hypothesis', label: '假设', multiplicity: '1' },
            { role: 'metric', label: '指标', multiplicity: '+' },
            { role: 'conclusion', label: '结论', multiplicity: '?' },
          ],
        });
        assert.equal(updated.createdAt, created.createdAt);
        assert.equal(updated.slots.length, 3);
        assert.equal(fs.existsSync(path.join(ws, 'UniDit', 'types', 'experiment.ud')), true);

        // 先同步写出内置模板 .ud 文件，再编辑 argument 并删除内置模板 concept
        reg.syncAllUdFiles();
        assert.equal(fs.existsSync(path.join(ws, 'UniDit', 'types', 'concept.ud')), true);

        reg.upsertType({
          id: 'argument',
          name: '自定义论证',
          description: '用户编辑过的内置论证模板',
          slots: [
            { role: 'claim', label: '核心主张', multiplicity: '1' },
            { role: 'evidence', label: '实证依据', multiplicity: '+' },
          ],
        });

        const delBuiltinRes = reg.deleteType('concept');
        assert.deepEqual(delBuiltinRes, { ok: true, id: 'concept' });
        assert.equal(reg.getType('concept'), null);
        assert.equal(fs.existsSync(path.join(ws, 'UniDit', 'types', 'concept.ud')), false);
      } finally {
        k1.dispose();
      }

      // 重启后重新打开同一 SQLite：验证自定义模板保留，且已删除的内置模板 concept 不会复活
      const k2 = createEngineKernels({ workspaceRoot: ws, dbPath });
      try {
        const reg2 = new UniditTypeRegistry(k2);
        assert.equal(reg2.getType('concept'), null);
        assert.equal(reg2.listTypes().length, 4);

        const unidit2 = new UniditSidecarEngine(k2);
        const all = unidit2.listTypes().types;
        assert.equal(all.length, 4);
        assert.equal(unidit2.getType({ id: 'concept' }).type, null);
        const exp = unidit2.getType({ id: 'experiment' }).type;
        assert.ok(exp);
        assert.equal(exp.name, '实验记录 v2');
        assert.equal(exp.slots.length, 3);

        // 恢复缺失的内置模板：应恢复 concept 并写出 .ud，但不覆盖已被用户编辑的 argument
        const resetRes = unidit2.resetBuiltinTypes();
        assert.deepEqual(
          resetRes.restored.map((t) => t.id),
          ['concept']
        );
        assert.equal(resetRes.total, 5);
        assert.ok(unidit2.getType({ id: 'concept' }).type);
        assert.equal(fs.existsSync(path.join(ws, 'UniDit', 'types', 'concept.ud')), true);
        const editedArg = unidit2.getType({ id: 'argument' }).type;
        assert.equal(editedArg?.name, '自定义论证');
        assert.equal(editedArg?.slots.length, 2);

        // 再次恢复应幂等返回空 restored
        const resetAgain = unidit2.resetBuiltinTypes();
        assert.equal(resetAgain.restored.length, 0);
        assert.equal(resetAgain.total, 5);

        // 删除自定义模板及其 .ud 文件
        const delRes = unidit2.deleteType({ id: 'experiment' });
        assert.deepEqual(delRes, { ok: true, id: 'experiment' });
        assert.equal(unidit2.getType({ id: 'experiment' }).type, null);
        assert.equal(fs.existsSync(path.join(ws, 'UniDit', 'types', 'experiment.ud')), false);
        assert.deepEqual(unidit2.deleteType({ id: 'nonexistent' }), { ok: false, id: 'nonexistent' });
      } finally {
        k2.dispose();
      }
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });

  it('Gateway RPC (direct + HTTP/WS GatewayRemoteClient) 完整覆盖 unidit.types.{list,get,upsert,delete,resetBuiltins}', async () => {
    const ws = createTempDir('unidit-types-gw-');
    const registryPath = path.join(ws, '.reg.json');
    try {
      // 1) Direct 模式
      const gateway = await UniGateway.createDefault({
        workspaceRoot: ws,
        kernelsDbPath: ':memory:',
        registryPath,
      });
      const direct = UniGatewayClient.direct(gateway);
      try {
        const listed = await direct.unidit.types.list();
        assert.equal(listed.types.length, 4);

        const got = await direct.unidit.types.get({ id: 'paper-note' });
        assert.equal(got.type?.name, '文献笔记');

        await assert.rejects(
          () => direct.unidit.types.upsert({ type: {
            id: 'invalid-value-type', name: '错误示例',
            slots: [{ role: 'def', label: '定义', valueType: 'concept' as never }],
          } }),
          (err: unknown) => err instanceof GatewayClientError && err.code === 'INVALID_PARAMS'
        );

        // 删除内置类型 task 并通过 resetBuiltins 恢复
        const delTask = await direct.unidit.types.delete({ id: 'task' });
        assert.deepEqual(delTask, { ok: true, id: 'task' });
        assert.equal((await direct.unidit.types.get({ id: 'task' })).type, null);

        const resetRes = await direct.unidit.types.resetBuiltins();
        assert.deepEqual(
          resetRes.restored.map((t) => t.id),
          ['task']
        );
        assert.equal(resetRes.total, 4);
        assert.ok((await direct.unidit.types.get({ id: 'task' })).type);

        // 非法空 id 仍返回 INVALID_PARAMS
        await assert.rejects(
          () => direct.unidit.types.delete({ id: '' }),
          (err: unknown) => err instanceof GatewayClientError && err.code === 'INVALID_PARAMS'
        );
      } finally {
        await gateway.dispose();
      }

      // 2) HTTP + WS RemoteClient 模式
      const running = await startUniEngineServer({
        host: '127.0.0.1',
        port: 0,
        workspaceRoot: ws,
        kernelsDbPath: ':memory:',
        registryPath,
        isolated: true,
      });
      const client = new GatewayRemoteClient({
        serverUrl: `http://127.0.0.1:${running.port}`,
        client: 'unidit-types-test',
      });
      const events: Array<{ action: string; typeId: string }> = [];
      const off = client.onEvent((ev) => {
        if (ev.type === 'unidit.types.updated') {
          events.push(ev.payload);
        }
      });

      try {
        await new Promise((r) => setTimeout(r, 80));

        const listRes = await client.unidit.types.list({ query: '概念' });
        assert.equal(listRes.types.length, 1);
        assert.equal(listRes.types[0]?.id, 'concept');

        const upserted = await client.unidit.types.upsert({
          type: {
            id: 'reading-card',
            name: '读书卡片',
            slots: [
              { role: 'quote', label: '摘录', multiplicity: '+', valueType: 'text' },
              { role: 'thought', label: '思考', multiplicity: '*' },
            ],
          },
        });
        assert.equal(upserted.type.id, 'reading-card');

        const fetched = await client.unidit.types.get({ id: 'reading-card' });
        assert.equal(fetched.type?.name, '读书卡片');
        assert.equal(fetched.type?.slots[0]?.valueType, 'text');
        assert.equal(fetched.type?.slots[1]?.valueType, undefined);

        const deleted = await client.unidit.types.delete({ id: 'reading-card' });
        assert.deepEqual(deleted, { ok: true, id: 'reading-card' });

        // 远程删除内置类型并通过 unidit.types.resetBuiltins 恢复
        const deletedBuiltin = await client.unidit.types.delete({ id: 'concept' });
        assert.deepEqual(deletedBuiltin, { ok: true, id: 'concept' });

        const remoteReset = await client.call<{ restored: Array<{ id: string }>; total: number }>(
          'unidit.types',
          'resetBuiltins',
          {}
        );
        assert.deepEqual(
          remoteReset.restored.map((t) => t.id),
          ['concept']
        );
        assert.equal(remoteReset.total, 4);

        await new Promise((r) => setTimeout(r, 80));
        assert.ok(events.some((e) => e.action === 'upsert' && e.typeId === 'reading-card'));
        assert.ok(events.some((e) => e.action === 'delete' && e.typeId === 'reading-card'));
        assert.ok(events.some((e) => e.action === 'delete' && e.typeId === 'concept'));
        assert.ok(events.some((e) => e.action === 'upsert' && e.typeId === 'concept'));
      } finally {
        off();
        client.dispose();
        await running.dispose();
        await running.gateway.dispose();
      }
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
      fs.rmSync(resolveInstanceDirectories({ workspaceRoot: ws }).productRoot, {
        recursive: true,
        force: true,
      });
    }
  });

  it('slot multiplicity 支持规范值 1/?/*/+，兼容旧别名 one/many 归一化，并拒绝非法值', () => {
    const ws = createTempDir('unidit-types-mult-');
    const dbPath = path.join(ws, '.unimap', 'kernels.db');
    try {
      const k = createEngineKernels({ workspaceRoot: ws, dbPath });
      try {
        const reg = new UniditTypeRegistry(k);

        const saved = reg.upsertType({
          id: 'mult-compat',
          name: '多重度兼容测试',
          slots: [
            { role: 'exact', label: '唯一', multiplicity: '1' },
            { role: 'opt', label: '可选', multiplicity: '?' },
            { role: 'any', label: '任意', multiplicity: '*' },
            { role: 'nonempty', label: '至少一个', multiplicity: '+' },
            { role: 'legacy-one', label: '旧单值', multiplicity: ' one ' as unknown as '1' },
            { role: 'legacy-one-upper', label: '旧单值大写', multiplicity: 'ONE' as unknown as '1' },
            { role: 'legacy-many', label: '旧多值', multiplicity: ' Many ' as unknown as '*' },
          ],
        });

        assert.deepEqual(
          saved.slots.map((s) => [s.role, s.multiplicity]),
          [
            ['exact', '1'],
            ['opt', '?'],
            ['any', '*'],
            ['nonempty', '+'],
            ['legacy-one', '1'],
            ['legacy-one-upper', '1'],
            ['legacy-many', '*'],
          ]
        );

        const persisted = reg.getType('mult-compat');
        assert.ok(persisted);
        assert.deepEqual(
          persisted.slots.map((s) => s.multiplicity),
          ['1', '?', '*', '+', '1', '1', '*']
        );

        // 拒绝非法字符串 multiplicity
        assert.throws(
          () =>
            reg.upsertType({
              id: 'mult-invalid',
              name: '非法多重度',
              slots: [{ role: 'bad', label: '非法', multiplicity: 'foo' as unknown as '1' }],
            }),
          /无效的 multiplicity "foo"/
        );

        // 拒绝非字符串 multiplicity
        assert.throws(
          () =>
            reg.upsertType({
              id: 'mult-non-string',
              name: '非字符串多重度',
              slots: [{ role: 'bad', label: '非法', multiplicity: 2 as unknown as '1' }],
            }),
          /无效的 multiplicity "2"/
        );
      } finally {
        k.dispose();
      }
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });
});
