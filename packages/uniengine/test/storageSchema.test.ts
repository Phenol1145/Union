import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  BUILTIN_APPENDABLE_FIELDS,
  BUILTIN_READONLY_FIELDS,
  StorageEntriesMetaStore,
  StorageFieldSchemaStore,
  isBuiltinAppendableFieldKey,
  isReadonlyFieldKey,
  normalizeCustomAppendableFieldKey,
} from '../dist/storage/index.js';
import { DbKernel } from '../dist/kernels/index.js';
import { GatewayClientError, UniGateway, UniGatewayClient } from '../dist/gateway/index.js';
import { mountThinClientNamespaces } from '../dist/gateway/extend.js';

const EMOJI_RE = /\p{Extended_Pictographic}/u;

async function makeTempBase(prefix: string): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), prefix));
}

describe('UniStorage Global File Table Field Schema — 只读字段 vs 追加字段与单元格 Patch', () => {
  it('1. 内置只读字段与内置追加字段边界清晰且零彩色 Emoji', () => {
    const readonlyKeys = BUILTIN_READONLY_FIELDS.map((f) => f.key);
    assert.deepEqual(readonlyKeys, [
      'physicalId',
      'file.name',
      'file.space',
      'file.zone',
      'file.ext',
      'file.size',
      'file.mtime',
      'file.relPath',
    ]);
    for (const f of BUILTIN_READONLY_FIELDS) {
      assert.equal(f.mutability, 'readonly');
      assert.equal(f.builtin, true);
      assert.equal(isReadonlyFieldKey(f.key), true);
      assert.equal(isBuiltinAppendableFieldKey(f.key), false);
      assert.equal(EMOJI_RE.test(f.label), false);
      assert.equal(EMOJI_RE.test(f.description ?? ''), false);
    }

    const appendableKeys = BUILTIN_APPENDABLE_FIELDS.map((f) => f.key);
    assert.deepEqual(appendableKeys, ['tags', 'note', 'status', 'rating']);
    for (const f of BUILTIN_APPENDABLE_FIELDS) {
      assert.equal(f.mutability, 'appendable');
      assert.equal(f.builtin, true);
      assert.equal(isReadonlyFieldKey(f.key), false);
      assert.equal(isBuiltinAppendableFieldKey(f.key), true);
      assert.equal(EMOJI_RE.test(f.label), false);
      assert.equal(EMOJI_RE.test(f.description ?? ''), false);
    }

    const statusDef = BUILTIN_APPENDABLE_FIELDS.find((f) => f.key === 'status');
    assert.deepEqual(statusDef?.options, ['inbox', 'active', 'done', 'archived']);

    assert.equal(isReadonlyFieldKey('file.customDerived'), true);
    assert.equal(isReadonlyFieldKey('prop.priority'), false);
    assert.equal(normalizeCustomAppendableFieldKey('priority'), 'prop.priority');
    assert.equal(normalizeCustomAppendableFieldKey('prop.priority'), 'prop.priority');
  });

  it('2. StorageFieldSchemaStore: 自定义追加字段 CRUD、只读保护与 storage_entries 自动发现', () => {
    const db = new DbKernel({ path: ':memory:' });
    try {
      const schemaStore = new StorageFieldSchemaStore(db);
      const metaStore = new StorageEntriesMetaStore(db);

      // 初始 Schema 仅包含内置只读 + 内置追加字段
      const initial = schemaStore.getSchema();
      assert.equal(initial.readonlyFields.length, BUILTIN_READONLY_FIELDS.length);
      assert.equal(initial.appendableFields.length, BUILTIN_APPENDABLE_FIELDS.length);

      // 拒绝覆盖任何只读字段或内置追加字段
      assert.throws(
        () => schemaStore.upsertAppendableField({ key: 'file.name', label: '非法覆盖' }),
        /只读字段/
      );
      assert.throws(
        () => schemaStore.upsertAppendableField({ key: 'physicalId', label: '非法覆盖' }),
        /只读字段/
      );
      assert.throws(
        () => schemaStore.upsertAppendableField({ key: 'tags', label: '覆盖标签' }),
        /内置追加字段/
      );

      // 创建自定义追加字段（裸 slug 自动归一化为 prop.<slug>）
      const created = schemaStore.upsertAppendableField({
        key: 'priority',
        label: '优先级',
        valueType: 'select',
        options: ['P0', 'P1', 'P2', 'p1'],
        description: '任务或阅读优先级',
      });
      assert.equal(created.key, 'prop.priority');
      assert.equal(created.label, '优先级');
      assert.equal(created.mutability, 'appendable');
      assert.equal(created.valueType, 'select');
      assert.equal(created.builtin, false);
      assert.deepEqual(created.options, ['P0', 'P1', 'P2']);

      // 使用 prop.priority 再次 upsert 应更新而非重复
      const updated = schemaStore.upsertAppendableField({
        key: 'prop.priority',
        label: '阅读优先级',
        valueType: 'select',
        options: ['High', 'Medium', 'Low'],
      });
      assert.equal(updated.key, 'prop.priority');
      assert.equal(updated.label, '阅读优先级');
      assert.deepEqual(updated.options, ['High', 'Medium', 'Low']);

      // 在 storage_entries 中写入未显式定义的自定义属性，应被 getSchema 自动发现
      metaStore.upsertMeta({
        physicalId: 'materials://papers/attention.pdf',
        properties: {
          priority: 'High',
          reviewed: true,
          citations: 120000,
          topics: ['nlp', 'transformer'],
        },
      });

      const discovered = schemaStore.getSchema();
      const appendableByKey = new Map(discovered.appendableFields.map((f) => [f.key, f]));
      assert.equal(appendableByKey.get('prop.priority')?.label, '阅读优先级');
      assert.equal(appendableByKey.get('prop.reviewed')?.valueType, 'boolean');
      assert.equal(appendableByKey.get('prop.citations')?.valueType, 'number');
      assert.equal(appendableByKey.get('prop.topics')?.valueType, 'tags');
      // 不应重复出现 prop.priority
      assert.equal(
        discovered.appendableFields.filter((f) => f.key === 'prop.priority').length,
        1
      );

      // 拒绝删除内置字段
      assert.throws(() => schemaStore.deleteAppendableField('file.name'), /内置字段/);
      assert.throws(() => schemaStore.deleteAppendableField('physicalId'), /内置字段/);
      assert.throws(() => schemaStore.deleteAppendableField('tags'), /内置字段/);
      assert.throws(() => schemaStore.deleteAppendableField('note'), /内置字段/);

      // 删除自定义字段（支持裸 slug 与 prop. 前缀）
      const delRes = schemaStore.deleteAppendableField('priority');
      assert.deepEqual(delRes, { ok: true, key: 'prop.priority' });
      const delAgain = schemaStore.deleteAppendableField('prop.priority');
      assert.deepEqual(delAgain, { ok: false, key: 'prop.priority' });
    } finally {
      db.close();
    }
  });

  it('3. StorageEntriesMetaStore.patchEntryField: 单元格更新与只读字段拦截', () => {
    const db = new DbKernel({ path: ':memory:' });
    try {
      const metaStore = new StorageEntriesMetaStore(db);
      const pid = 'materials://papers/scaling-laws.pdf';

      // 拒绝写入任何只读字段
      for (const roKey of ['physicalId', 'file.name', 'file.size', 'file.mtime', 'file.relPath']) {
        assert.throws(
          () => metaStore.patchEntryField({ physicalId: pid, field: roKey, value: 'hacked' }),
          /只读字段不允许修改/
        );
      }

      // tags 支持逗号分隔字符串（含中英文逗号）与字符串数组
      let meta = metaStore.patchEntryField({
        physicalId: pid,
        field: 'tags',
        value: 'scaling, llm，核心精读, LLM',
      });
      assert.deepEqual(meta.tags, ['scaling', 'llm', '核心精读']);

      meta = metaStore.patchEntryField({
        physicalId: pid,
        field: 'tags',
        value: ['foundation', 'theory'],
      });
      assert.deepEqual(meta.tags, ['foundation', 'theory']);

      // note / status / rating
      meta = metaStore.patchEntryField({
        physicalId: pid,
        field: 'note',
        value: '重点关注 compute-optimal 曲线',
      });
      assert.equal(meta.note, '重点关注 compute-optimal 曲线');

      meta = metaStore.patchEntryField({
        physicalId: pid,
        field: 'status',
        value: 'active',
      });
      assert.equal(meta.status, 'active');

      meta = metaStore.patchEntryField({
        physicalId: pid,
        field: 'rating',
        value: 5,
      });
      assert.equal(meta.rating, 5);

      meta = metaStore.patchEntryField({
        physicalId: pid,
        field: 'rating',
        value: '4.5',
      });
      assert.equal(meta.rating, 4.5);

      // prop.* 自定义字段写入与删除（保留其它字段不受影响）
      meta = metaStore.patchEntryField({
        physicalId: pid,
        field: 'prop.priority',
        value: 'P0',
      });
      assert.equal(meta.properties.priority, 'P0');
      assert.equal(meta.note, '重点关注 compute-optimal 曲线');

      meta = metaStore.patchEntryField({
        physicalId: pid,
        field: 'prop.verified',
        value: true,
      });
      assert.equal(meta.properties.verified, true);
      assert.equal(meta.properties.priority, 'P0');

      // 传 null 或空字符串移除对应属性
      meta = metaStore.patchEntryField({
        physicalId: pid,
        field: 'prop.priority',
        value: null,
      });
      assert.equal('priority' in meta.properties, false);
      assert.equal(meta.properties.verified, true);

      meta = metaStore.patchEntryField({
        physicalId: pid,
        field: 'prop.verified',
        value: '',
      });
      assert.equal('verified' in meta.properties, false);

      // 清空 note 与 tags
      meta = metaStore.patchEntryField({ physicalId: pid, field: 'note', value: '' });
      assert.equal(meta.note, undefined);
      meta = metaStore.patchEntryField({ physicalId: pid, field: 'tags', value: null });
      assert.equal(meta.tags, undefined);
    } finally {
      db.close();
    }
  });

  it('4. Gateway RPC (core UniGateway & thin-client extend): storage.schema.* 与 storage.meta.patchField', async () => {
    const base = await makeTempBase('unistorage-schema-gw-');
    const vaultRoot = path.join(base, 'Workspace');
    const materialsRoot = path.join(base, 'Materials');
    const productRoot = path.join(base, 'Product');
    await fs.mkdir(vaultRoot, { recursive: true });
    await fs.mkdir(materialsRoot, { recursive: true });
    await fs.mkdir(productRoot, { recursive: true });

    const gateway = await UniGateway.createDefault({
      vaultRoot,
      materialsRoot,
      productRoot,
      kernelsDbPath: ':memory:',
      registryPath: path.join(base, '.reg.json'),
    });
    const extGateway = await UniGateway.createDefault({
      vaultRoot,
      materialsRoot,
      productRoot,
      kernelsDbPath: ':memory:',
      registryPath: path.join(base, '.reg-ext.json'),
    });
    mountThinClientNamespaces(extGateway);

    try {
      // 4a. Core UniGateway (gateway/index.ts)
      const client = UniGatewayClient.direct(gateway);

      const schema1 = await client.storage.schema.get();
      assert.equal(schema1.readonlyFields.length, BUILTIN_READONLY_FIELDS.length);
      assert.equal(schema1.appendableFields.length, BUILTIN_APPENDABLE_FIELDS.length);

      const upserted = await client.storage.schema.upsertField({
        field: {
          key: 'reviewer',
          label: '审阅人',
          valueType: 'text',
          description: '负责批注该文件的人员',
        },
      });
      assert.equal(upserted.field.key, 'prop.reviewer');
      assert.equal(upserted.field.label, '审阅人');

      // 拒绝覆盖只读字段并返回 INVALID_PARAMS
      await assert.rejects(
        () =>
          client.storage.schema.upsertField({
            field: { key: 'file.name', label: 'bad' },
          }),
        (err: unknown) => err instanceof GatewayClientError && err.code === 'INVALID_PARAMS'
      );

      // patchField 成功写入追加字段
      const pid = 'workspace://unimap/roadmap.um';
      const patched1 = await client.storage.meta.patchField({
        physicalId: pid,
        field: 'tags',
        value: 'q4, architecture',
      });
      assert.deepEqual(patched1.meta.tags, ['q4', 'architecture']);

      const patched2 = await client.storage.meta.patchField({
        physicalId: pid,
        field: 'prop.reviewer',
        value: 'alice',
      });
      assert.equal(patched2.meta.properties.reviewer, 'alice');
      assert.deepEqual(patched2.meta.tags, ['q4', 'architecture']);

      // patchField 拒绝只读字段并返回 INVALID_PARAMS
      await assert.rejects(
        () =>
          client.storage.meta.patchField({
            physicalId: pid,
            field: 'file.name',
            value: 'renamed.um',
          }),
        (err: unknown) => err instanceof GatewayClientError && err.code === 'INVALID_PARAMS'
      );
      await assert.rejects(
        () =>
          client.storage.meta.patchField({
            physicalId: pid,
            field: 'physicalId',
            value: 'workspace://other.um',
          }),
        (err: unknown) => err instanceof GatewayClientError && err.code === 'INVALID_PARAMS'
      );

      const deleted = await client.storage.schema.deleteField({ key: 'prop.reviewer' });
      assert.deepEqual(deleted, { ok: true, key: 'prop.reviewer' });

      // 4b. Thin-client extend.ts 挂载路径
      const extClient = UniGatewayClient.direct(extGateway);

      const extUpsert = await extClient.storage.schema.upsertField({
        field: {
          key: 'prop.stage',
          label: '阶段',
          valueType: 'select',
          options: ['draft', 'review', 'final'],
        },
      });
      assert.equal(extUpsert.field.key, 'prop.stage');

      const extSchema = await extClient.storage.schema.get();
      assert.ok(extSchema.appendableFields.some((f) => f.key === 'prop.stage'));

      const extPatch = await extClient.storage.meta.patchField({
        physicalId: 'product://unioffice/report.md',
        field: 'prop.stage',
        value: 'review',
      });
      assert.equal(extPatch.meta.properties.stage, 'review');

      await assert.rejects(
        () =>
          extClient.storage.meta.patchField({
            physicalId: 'product://unioffice/report.md',
            field: 'file.name',
            value: 'illegal.md',
          }),
        (err: unknown) => err instanceof GatewayClientError && err.code === 'INVALID_PARAMS'
      );
    } finally {
      await gateway.dispose();
      await extGateway.dispose();
      await fs.rm(base, { recursive: true, force: true });
    }
  });
});
