import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  CANONICAL_MATERIAL_TYPE_ZONES,
  CANONICAL_PLUGIN_ZONES,
  classifyWorkspaceEntry,
  ensureAllZones,
  listZones,
} from '../dist/storage/index.js';
import { UniGateway, UniGatewayClient } from '../dist/gateway/index.js';
import { mountThinClientNamespaces } from '../dist/gateway/extend.js';

const EMOJI_RE = /\p{Extended_Pictographic}/u;

async function makeTempBase(prefix: string): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), prefix));
}

describe('UniStorage Zones — 分区注册表、目录补齐与 Gateway RPC', () => {
  it('1. 规范注册表完整（Materials 8 类型 + Workspace/Product 11 插件）且零彩色 Emoji', () => {
    assert.equal(CANONICAL_MATERIAL_TYPE_ZONES.length, 8);
    assert.equal(CANONICAL_PLUGIN_ZONES.length, 11);

    assert.deepEqual(
      CANONICAL_MATERIAL_TYPE_ZONES.map((z) => z.name),
      ['Papers', 'Books', 'Documents', 'Datasets', 'Media', 'Web', 'Code', 'Other']
    );
    assert.deepEqual(
      CANONICAL_PLUGIN_ZONES.map((z) => z.name),
      [
        'UniMap',
        'UniData',
        'UniOffice',
        'UniPapers',
        'UniAnki',
        'UniLab',
        'UniDesign',
        'UniManager',
        'UniAgents',
        'UniDit',
        'UniMaterials',
      ]
    );

    for (const def of [...CANONICAL_MATERIAL_TYPE_ZONES, ...CANONICAL_PLUGIN_ZONES]) {
      assert.equal(EMOJI_RE.test(def.name), false, `${def.name} 不得含彩色 Emoji`);
      assert.equal(EMOJI_RE.test(def.label), false, `${def.label} 不得含彩色 Emoji`);
    }
  });

  it('2. ensureAllZones 幂等创建 30 个目录、保留既有文件并准确统计文件与子目录', async () => {
    const base = await makeTempBase('uni-storage-zones-');
    const dirs = {
      materialsRoot: path.join(base, 'Materials'),
      workspaceRoot: path.join(base, 'Workspace'),
      productRoot: path.join(base, 'Product'),
    };

    try {
      // 只读 listZones 不应创建目录
      const before = listZones(dirs);
      assert.equal(before.zones.length, 30);
      assert.equal(before.zones.every((z) => !z.exists && z.fileCount === 0 && z.dirCount === 0), true);
      await assert.rejects(() => fs.access(dirs.materialsRoot));

      // 预先在 Papers 与 UniMap 中写入既有文件，确保非破坏性
      await fs.mkdir(path.join(dirs.materialsRoot, 'Papers', 'sub-a'), { recursive: true });
      await fs.writeFile(path.join(dirs.materialsRoot, 'Papers', 'existing.pdf'), 'pdf-data', 'utf8');
      await fs.writeFile(
        path.join(dirs.materialsRoot, 'Papers', 'sub-a', 'nested.txt'),
        'nested-data',
        'utf8'
      );
      await fs.writeFile(path.join(dirs.materialsRoot, 'Papers', '.hidden'), 'ignored', 'utf8');
      await fs.mkdir(path.join(dirs.materialsRoot, 'Papers', '.dotdir'), { recursive: true });
      await fs.writeFile(
        path.join(dirs.materialsRoot, 'Papers', '.dotdir', 'secret.txt'),
        'ignored',
        'utf8'
      );

      await fs.mkdir(path.join(dirs.workspaceRoot, 'UniMap'), { recursive: true });
      await fs.writeFile(path.join(dirs.workspaceRoot, 'UniMap', 'roadmap.um'), 'root\n', 'utf8');

      // 首次 ensureAllZones
      const snap1 = ensureAllZones(dirs);
      assert.equal(snap1.zones.length, 30);
      assert.equal(snap1.materialTypes.length, 8);
      assert.equal(snap1.plugins.length, 11);
      assert.equal(snap1.zones.every((z) => z.exists), true);

      // 核对划分方式
      const matZones = snap1.zones.filter((z) => z.space === 'materials');
      const wsZones = snap1.zones.filter((z) => z.space === 'workspace');
      const prodZones = snap1.zones.filter((z) => z.space === 'product');
      assert.equal(matZones.length, 8);
      assert.equal(wsZones.length, 11);
      assert.equal(prodZones.length, 11);
      assert.equal(matZones.every((z) => z.partitionBy === 'type' && z.plugin === z.name), true);
      assert.equal(wsZones.every((z) => z.partitionBy === 'plugin' && z.plugin === z.name), true);
      assert.equal(prodZones.every((z) => z.partitionBy === 'plugin' && z.plugin === z.name), true);

      // 核对统计结果：忽略点文件与点目录
      const papersZone = matZones.find((z) => z.slug === 'papers');
      assert.ok(papersZone);
      assert.equal(papersZone.fileCount, 2);
      assert.equal(papersZone.dirCount, 1);

      const unimapWs = wsZones.find((z) => z.slug === 'unimap');
      assert.ok(unimapWs);
      assert.equal(unimapWs.fileCount, 1);
      assert.equal(unimapWs.dirCount, 0);

      // 既有文件内容丝毫未改
      assert.equal(
        await fs.readFile(path.join(dirs.materialsRoot, 'Papers', 'existing.pdf'), 'utf8'),
        'pdf-data'
      );
      assert.equal(
        await fs.readFile(path.join(dirs.workspaceRoot, 'UniMap', 'roadmap.um'), 'utf8'),
        'root\n'
      );

      // 二次调用完全幂等
      const snap2 = ensureAllZones(dirs);
      assert.equal(snap2.zones.length, 30);
      assert.equal(snap2.zones.every((z) => z.exists), true);

      // space 过滤
      const onlyMat = listZones(dirs, 'materials');
      assert.equal(onlyMat.zones.length, 8);
      assert.equal(onlyMat.zones.every((z) => z.space === 'materials' && z.partitionBy === 'type'), true);

      const onlyProd = listZones(dirs, 'product');
      assert.equal(onlyProd.zones.length, 11);
      assert.equal(onlyProd.zones.every((z) => z.space === 'product' && z.partitionBy === 'plugin'), true);
    } finally {
      await fs.rm(base, { recursive: true, force: true });
    }
  });

  it('3. UniGateway 启动自动建齐 30 目录，storage.zones.* RPC 与 switchVault 联动正常', async () => {
    const base = await makeTempBase('uni-storage-gw-');
    const materialsRoot = path.join(base, 'vault1-materials');
    const workspaceRoot = path.join(base, 'vault1-ws');
    const productRoot = path.join(base, 'vault1-product');
    const vault2Base = path.join(base, 'vault2-ws');
    const vault2Materials = path.join(base, 'vault2-materials');
    const vault2Product = path.join(base, 'vault2-product');

    let gateway: UniGateway | null = null;
    try {
      gateway = await UniGateway.createDefault({
        materialsRoot,
        workspaceRoot,
        productRoot,
        kernelsDbPath: ':memory:',
        registryPath: path.join(base, 'registry.json'),
      });
      mountThinClientNamespaces(gateway);

      const client = UniGatewayClient.direct(gateway);

      // 启动后 30 个目录已全部落位
      const listed = await client.storage.zones.list();
      assert.equal(listed.zones.length, 30);
      assert.equal(listed.zones.every((z) => z.exists), true);
      assert.equal(listed.roots.materialsRoot, path.resolve(materialsRoot));
      assert.equal(listed.roots.workspaceRoot, path.resolve(workspaceRoot));
      assert.equal(listed.roots.productRoot, path.resolve(productRoot));

      // 手动删掉一个目录，再通过 storage.zones.ensure 恢复
      const targetDir = path.join(productRoot, 'UniOffice');
      await fs.rm(targetDir, { recursive: true, force: true });
      const afterDelete = await client.storage.zones.list({ space: 'product' });
      assert.equal(afterDelete.zones.length, 11);
      assert.equal(afterDelete.zones.find((z) => z.slug === 'unioffice')?.exists, false);

      const afterEnsure = await client.storage.zones.ensure({ space: 'product' });
      assert.equal(afterEnsure.zones.length, 11);
      assert.equal(afterEnsure.zones.find((z) => z.slug === 'unioffice')?.exists, true);

      // 非法 space 参数返回 INVALID_PARAMS
      const badResp = await gateway.handle({
        ns: 'storage.zones',
        method: 'list',
        params: { space: 'invalid-space' },
      });
      assert.equal(badResp.ok, false);
      assert.equal(badResp.error?.code, 'INVALID_PARAMS');

      // vault.switchVault 后自动在新 Vault 三大空间建齐 30 目录
      const switchResp = await gateway.handle({
        ns: 'vault',
        method: 'switchVault',
        params: {
          root: vault2Base,
          materialsRoot: vault2Materials,
          productRoot: vault2Product,
        },
      });
      assert.equal(switchResp.ok, true, JSON.stringify(switchResp));

      const afterSwitch = await client.storage.zones.list();
      assert.equal(afterSwitch.roots.materialsRoot, path.resolve(vault2Materials));
      assert.equal(afterSwitch.roots.workspaceRoot, path.resolve(vault2Base));
      assert.equal(afterSwitch.roots.productRoot, path.resolve(vault2Product));
      assert.equal(afterSwitch.zones.length, 30);
      assert.equal(afterSwitch.zones.every((z) => z.exists), true);
    } finally {
      await gateway?.dispose();
      await fs.rm(base, { recursive: true, force: true });
    }
  });

  it('4. Workspace 根目录智能分类：.um 文件与导图目录归入 UniMap，.ipynb 归入 UniLab，未知条目保持未分类', async () => {
    const base = await makeTempBase('uni-storage-classify-');
    const dirs = {
      materialsRoot: path.join(base, 'Materials'),
      workspaceRoot: path.join(base, 'Workspace'),
      productRoot: path.join(base, 'Product'),
    };

    try {
      await fs.mkdir(path.join(dirs.workspaceRoot, 'UniMap'), { recursive: true });
      await fs.writeFile(path.join(dirs.workspaceRoot, 'UniMap', 'canonical.um'), 'root\n', 'utf8');

      // 根目录 .um 文件与含 .um / .mmd 的非规范目录
      await fs.writeFile(path.join(dirs.workspaceRoot, 'test.um'), 'root\n', 'utf8');
      await fs.writeFile(path.join(dirs.workspaceRoot, '未命名导图.um'), 'root\n', 'utf8');
      await fs.mkdir(path.join(dirs.workspaceRoot, 'Experience', 'nested'), { recursive: true });
      await fs.writeFile(path.join(dirs.workspaceRoot, 'Experience', 'career.um'), 'root\n', 'utf8');
      await fs.writeFile(
        path.join(dirs.workspaceRoot, 'Experience', 'nested', 'flow.mmd'),
        'graph TD\n',
        'utf8'
      );
      await fs.mkdir(path.join(dirs.workspaceRoot, 'Schedule'), { recursive: true });
      await fs.writeFile(path.join(dirs.workspaceRoot, 'Schedule', 'week.olook'), 'root\n', 'utf8');

      // 根目录 .ipynb 与其他扩展名
      await fs.writeFile(path.join(dirs.workspaceRoot, 'test.ipynb'), '{}', 'utf8');
      await fs.writeFile(path.join(dirs.workspaceRoot, 'brand.tokens.json'), '{}', 'utf8');
      await fs.writeFile(path.join(dirs.workspaceRoot, 'metrics.csv'), 'a,b\n1,2\n', 'utf8');
      await fs.writeFile(path.join(dirs.workspaceRoot, 'research.usv'), '{}', 'utf8');
      await fs.writeFile(path.join(dirs.workspaceRoot, 'papers.ubase.json'), '{}', 'utf8');
      await fs.writeFile(path.join(dirs.workspaceRoot, 'reading.base'), '', 'utf8');

      // 未知根文件与未知目录
      await fs.writeFile(path.join(dirs.workspaceRoot, 'mystery.xyz'), 'unknown', 'utf8');
      await fs.mkdir(path.join(dirs.workspaceRoot, 'MiscEmpty'), { recursive: true });

      // 直接验证纯分类器
      assert.equal(classifyWorkspaceEntry(dirs.workspaceRoot, 'UniMap', true), 'unimap');
      assert.equal(classifyWorkspaceEntry(dirs.workspaceRoot, 'UniMaterials', true), 'unimaterials');
      assert.equal(classifyWorkspaceEntry(dirs.workspaceRoot, 'Experience', true), 'unimap');
      assert.equal(classifyWorkspaceEntry(dirs.workspaceRoot, 'Schedule', true), 'unimap');
      assert.equal(classifyWorkspaceEntry(dirs.workspaceRoot, 'test.um', false), 'unimap');
      assert.equal(classifyWorkspaceEntry(dirs.workspaceRoot, '未命名导图.um', false), 'unimap');
      assert.equal(classifyWorkspaceEntry(dirs.workspaceRoot, 'test.ipynb', false), 'unilab');
      assert.equal(classifyWorkspaceEntry(dirs.workspaceRoot, 'brand.tokens.json', false), 'unidesign');
      assert.equal(classifyWorkspaceEntry(dirs.workspaceRoot, 'metrics.csv', false), 'unidata');
      assert.equal(classifyWorkspaceEntry(dirs.workspaceRoot, 'research.usv', false), 'unimaterials');
      assert.equal(classifyWorkspaceEntry(dirs.workspaceRoot, 'papers.ubase.json', false), 'unimaterials');
      assert.equal(classifyWorkspaceEntry(dirs.workspaceRoot, 'reading.base', false), 'unimaterials');
      assert.equal(classifyWorkspaceEntry(dirs.workspaceRoot, 'mystery.xyz', false), null);
      assert.equal(classifyWorkspaceEntry(dirs.workspaceRoot, 'MiscEmpty', true), null);

      const snap = ensureAllZones(dirs, 'workspace');
      const unimap = snap.zones.find((z) => z.slug === 'unimap');
      assert.ok(unimap);
      assert.deepEqual(
        unimap.extraRelPaths,
        ['Experience', 'Schedule', 'test.um', '未命名导图.um'].sort((a, b) => a.localeCompare(b))
      );
      // UniMap/canonical.um (1) + test.um (1) + 未命名导图.um (1) + Experience/* (2) + Schedule/* (1) = 6
      assert.equal(unimap.fileCount, 6);
      // Experience + Schedule = 2
      assert.equal(unimap.dirCount, 2);

      const unilab = snap.zones.find((z) => z.slug === 'unilab');
      assert.ok(unilab);
      assert.deepEqual(unilab.extraRelPaths, ['test.ipynb']);
      assert.equal(unilab.fileCount, 1);
      assert.equal(unilab.dirCount, 0);

      const unidesign = snap.zones.find((z) => z.slug === 'unidesign');
      assert.ok(unidesign);
      assert.deepEqual(unidesign.extraRelPaths, ['brand.tokens.json']);
      assert.equal(unidesign.fileCount, 1);

      const unidata = snap.zones.find((z) => z.slug === 'unidata');
      assert.ok(unidata);
      assert.deepEqual(unidata.extraRelPaths, ['metrics.csv']);
      assert.equal(unidata.fileCount, 1);

      const unimaterials = snap.zones.find((z) => z.slug === 'unimaterials');
      assert.ok(unimaterials);
      assert.deepEqual(
        unimaterials.extraRelPaths,
        ['papers.ubase.json', 'reading.base', 'research.usv']
      );
      assert.equal(unimaterials.fileCount, 3);

      // 未知条目不应出现在任何分区的 extraRelPaths 中，且根目录原文件未被移动
      for (const z of snap.zones) {
        assert.equal(z.extraRelPaths?.includes('mystery.xyz') ?? false, false);
        assert.equal(z.extraRelPaths?.includes('MiscEmpty') ?? false, false);
      }
      assert.equal(await fs.readFile(path.join(dirs.workspaceRoot, 'test.um'), 'utf8'), 'root\n');
      assert.equal(await fs.readFile(path.join(dirs.workspaceRoot, 'test.ipynb'), 'utf8'), '{}');
    } finally {
      await fs.rm(base, { recursive: true, force: true });
    }
  });

  it('5. Zotero 文献数据非破坏性链接至 Workspace/UniPapers/zotero/papers.json 并计入 UniPapers 分区', async () => {
    const base = await makeTempBase('uni-storage-zotero-');
    const dirs = {
      materialsRoot: path.join(base, 'Materials'),
      workspaceRoot: path.join(base, 'Workspace'),
      productRoot: path.join(base, 'Product'),
    };

    try {
      const legacyDir = path.join(dirs.workspaceRoot, '.unidataset', 'datasets', 'literature');
      const legacyFile = path.join(legacyDir, 'papers.json');
      const payload = JSON.stringify({ id: 'papers', items: [{ title: 'Attention Is All You Need' }] });
      await fs.mkdir(legacyDir, { recursive: true });
      await fs.writeFile(legacyFile, payload, 'utf8');

      const snap = ensureAllZones(dirs, 'workspace');
      const linkedFile = path.join(dirs.workspaceRoot, 'UniPapers', 'zotero', 'papers.json');

      // 目标文件可读且内容一致
      assert.equal(await fs.readFile(linkedFile, 'utf8'), payload);
      // 源 legacy 文件保持完整未动
      assert.equal(await fs.readFile(legacyFile, 'utf8'), payload);

      // 若创建了符号链接，应为相对路径 ../../.unidataset/datasets/literature/papers.json
      const lstat = await fs.lstat(linkedFile);
      if (lstat.isSymbolicLink()) {
        assert.equal(
          await fs.readlink(linkedFile),
          path.join('..', '..', '.unidataset', 'datasets', 'literature', 'papers.json')
        );
      }

      // listZones / ensureAllZones 将其计入 Workspace -> UniPapers
      const unipapers = snap.zones.find((z) => z.slug === 'unipapers');
      assert.ok(unipapers);
      assert.equal(unipapers.fileCount, 1);
      assert.equal(unipapers.dirCount, 1);

      // 再次调用完全幂等
      const snap2 = ensureAllZones(dirs, 'workspace');
      const unipapers2 = snap2.zones.find((z) => z.slug === 'unipapers');
      assert.ok(unipapers2);
      assert.equal(unipapers2.fileCount, 1);
      assert.equal(unipapers2.dirCount, 1);
    } finally {
      await fs.rm(base, { recursive: true, force: true });
    }
  });
});
