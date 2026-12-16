import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  CLOSURE_EXT,
  PROJECT_PROFILE_FILENAME,
  StorageMountsStore,
  UNION_PROJECT_DIR,
  USV_KIND,
  USV_VERSION,
  initProjectClosure,
  inspectProjectClosures,
  parseUsv,
  pinClosureRef,
  resolveProjectClosure,
  serializeUsv,
  unpinClosureRef,
  validateUsv,
} from '../dist/storage/index.js';
import { DbKernel } from '../dist/kernels/index.js';
import { UniGateway, UniGatewayClient } from '../dist/gateway/index.js';
import { mountThinClientNamespaces } from '../dist/gateway/extend.js';

async function makeTempDir(prefix: string): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), prefix));
}

async function writeText(filePath: string, content: string): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, content, 'utf8');
}

describe('Project Environment Closure (.union/ + .usv ro/rw pins + storage.closure.* RPCs)', () => {
  it('1. initProjectClosure creates valid .usv v1, preserves existing, and registers mount', async () => {
    const projectDir = await makeTempDir('uni-closure-init-');
    const db = new DbKernel({ path: ':memory:' });
    try {
      const mountsStore = new StorageMountsStore(db);
      const first = initProjectClosure({
        projectDir,
        plugin: 'unimap',
        name: 'Signal Systems Closure',
        mountsStore,
      });

      assert.equal(first.created, true);
      assert.equal(first.unionDir, path.join(projectDir, UNION_PROJECT_DIR));
      assert.equal(first.viewPath, path.join(projectDir, UNION_PROJECT_DIR, `unimap${CLOSURE_EXT}`));
      assert.equal(first.view.kind, USV_KIND);
      assert.equal(first.view.version, USV_VERSION);
      assert.equal(first.view.id, 'closure-unimap');
      assert.equal(first.view.name, 'Signal Systems Closure');
      assert.equal(first.view.plugin, 'unimap');
      assert.deepEqual(first.view.writableRoots, ['.']);
      assert.deepEqual(first.view.pins, []);

      // Valid under standard .usv v1 validator and round-trips through parseUsv/serializeUsv
      const validation = validateUsv(first.view);
      assert.equal(validation.ok, true, validation.errors.join('; '));
      const rawDisk = await fs.readFile(first.viewPath, 'utf8');
      const parsed = parseUsv(rawDisk);
      assert.equal(parsed.plugin, 'unimap');
      assert.deepEqual(parsed.writableRoots, ['.']);
      assert.deepEqual(parsed.pins, []);
      const reserialized = JSON.parse(serializeUsv(parsed));
      assert.equal(validateUsv(reserialized).ok, true);
      assert.equal(reserialized.plugin, 'unimap');

      // Second init preserves existing file
      const second = initProjectClosure({
        projectDir,
        plugin: 'unimap',
        name: 'Should Not Overwrite',
        mountsStore,
      });
      assert.equal(second.created, false);
      assert.equal(second.view.name, 'Signal Systems Closure');

      // Mount was best-effort registered in StorageMountsStore
      const mounts = mountsStore.listMounts(
        {
          materialsRoot: path.join(projectDir, '_materials'),
          workspaceRoot: path.join(projectDir, '_workspace'),
          productRoot: path.join(projectDir, '_product'),
        },
        'workspace'
      );
      const registered = mounts.find((m) => m.absPath === path.resolve(projectDir));
      assert.ok(registered, 'projectDir should be registered in StorageMountsStore');
      assert.equal(registered.ownerPlugin, 'unimap');
    } finally {
      db.close();
      await fs.rm(projectDir, { recursive: true, force: true });
    }
  });

  it('2. resolveProjectClosure scans writableRoots and skips .git, node_modules, .union, .unimap, dist, out', async () => {
    const projectDir = await makeTempDir('uni-closure-scan-');
    try {
      initProjectClosure({ projectDir, plugin: 'unimap' });

      // Matching files inside writableRoots
      await writeText(path.join(projectDir, 'root.um'), 'root map');
      await writeText(path.join(projectDir, 'docs', 'arch.mmd'), 'graph TD; A-->B;');
      await writeText(path.join(projectDir, 'docs', 'flow.mermaid'), 'flowchart LR; X-->Y;');
      await writeText(path.join(projectDir, 'legacy.olook'), '{}');

      // Non-matching extension for unimap
      await writeText(path.join(projectDir, 'notes.md'), '# Notes');
      await writeText(path.join(projectDir, 'paper.pdf'), '%PDF-1.4');

      // Ignored directories
      await writeText(path.join(projectDir, '.git', 'hidden.um'), 'skip');
      await writeText(path.join(projectDir, 'node_modules', 'pkg', 'dep.um'), 'skip');
      await writeText(path.join(projectDir, '.union', 'internal.um'), 'skip');
      await writeText(path.join(projectDir, '.unimap', 'cache.um'), 'skip');
      await writeText(path.join(projectDir, 'dist', 'built.um'), 'skip');
      await writeText(path.join(projectDir, 'out', 'bundle.um'), 'skip');

      // Beyond max depth 6 (depth 7)
      await writeText(
        path.join(projectDir, 'd1', 'd2', 'd3', 'd4', 'd5', 'd6', 'd7', 'too-deep.um'),
        'skip deep'
      );

      const resolved = resolveProjectClosure({ projectDir, plugin: 'unimap' });
      assert.equal(resolved.exists, true);
      assert.equal(resolved.plugin, 'unimap');
      assert.deepEqual(
        resolved.writableFiles.map((f) => f.relPath),
        ['docs/arch.mmd', 'docs/flow.mermaid', 'legacy.olook', 'root.um']
      );
      for (const f of resolved.writableFiles) {
        assert.equal(f.access, 'rw');
        assert.equal(f.exists, true);
        assert.ok(f.physicalId.startsWith('workspace://'));
      }

      // Missing plugin closure returns exists: false
      const missing = resolveProjectClosure({ projectDir, plugin: 'unianki' });
      assert.equal(missing.exists, false);
      assert.equal(missing.view, null);
      assert.deepEqual(missing.writableFiles, []);
      assert.deepEqual(missing.readonlyRefs, []);
    } finally {
      await fs.rm(projectDir, { recursive: true, force: true });
    }
  });

  it('3. pinClosureRef (ro default, dedup, storageRoots resolution) and unpinClosureRef', async () => {
    const base = await makeTempDir('uni-closure-pins-');
    const projectDir = path.join(base, 'project');
    const materialsRoot = path.join(base, 'Materials');
    const workspaceRoot = path.join(base, 'Workspace');
    const productRoot = path.join(base, 'Product');
    const storageRoots = { materialsRoot, workspaceRoot, productRoot };

    try {
      await fs.mkdir(projectDir, { recursive: true });
      const paperAbs = path.join(materialsRoot, 'Papers', 'fourier.pdf');
      const sharedMapAbs = path.join(workspaceRoot, 'Shared', 'atlas.um');
      const reportAbs = path.join(productRoot, 'Reports', 'summary.pdf');
      await writeText(paperAbs, '%PDF-1.4');
      await writeText(sharedMapAbs, 'atlas');
      await writeText(reportAbs, '%PDF-1.4');

      // Auto-initializes .union/unimap.usv if missing and defaults access to 'ro'
      const afterPin1 = pinClosureRef({
        projectDir,
        plugin: 'unimap',
        physicalId: 'materials://Papers/fourier.pdf',
        label: 'Fourier Paper',
        storageRoots,
      });
      assert.equal(afterPin1.exists, true);
      assert.equal(afterPin1.readonlyRefs.length, 1);
      assert.equal(afterPin1.readonlyRefs[0].physicalId, 'materials://Papers/fourier.pdf');
      assert.equal(afterPin1.readonlyRefs[0].access, 'ro');
      assert.equal(afterPin1.readonlyRefs[0].exists, true);
      assert.equal(afterPin1.readonlyRefs[0].absPath, paperAbs);
      assert.equal(afterPin1.readonlyRefs[0].name, 'Fourier Paper');

      // Dedup by physicalId: re-pinning upgrades access to 'rw' without duplicating
      const afterDedup = pinClosureRef({
        projectDir,
        plugin: 'unimap',
        physicalId: 'materials://Papers/fourier.pdf',
        label: 'Fourier Paper v2',
        access: 'rw',
        storageRoots,
      });
      assert.equal(afterDedup.readonlyRefs.length, 1);
      assert.equal(afterDedup.readonlyRefs[0].access, 'rw');
      assert.equal(afterDedup.readonlyRefs[0].name, 'Fourier Paper v2');

      // Pin workspace://, product://, and a missing file
      pinClosureRef({
        projectDir,
        plugin: 'unimap',
        physicalId: 'workspace://Shared/atlas.um',
        relPath: 'Shared/atlas.um',
        storageRoots,
      });
      pinClosureRef({
        projectDir,
        plugin: 'unimap',
        physicalId: 'product://Reports/summary.pdf',
        storageRoots,
      });
      const afterAllPins = pinClosureRef({
        projectDir,
        plugin: 'unimap',
        physicalId: 'materials://Papers/ghost.pdf',
        storageRoots,
      });

      assert.equal(afterAllPins.readonlyRefs.length, 4);
      const wsRef = afterAllPins.readonlyRefs.find((r) => r.physicalId === 'workspace://Shared/atlas.um');
      assert.equal(wsRef?.absPath, sharedMapAbs);
      assert.equal(wsRef?.exists, true);
      assert.equal(wsRef?.access, 'ro');

      const prodRef = afterAllPins.readonlyRefs.find((r) => r.physicalId === 'product://Reports/summary.pdf');
      assert.equal(prodRef?.absPath, reportAbs);
      assert.equal(prodRef?.exists, true);

      const ghostRef = afterAllPins.readonlyRefs.find((r) => r.physicalId === 'materials://Papers/ghost.pdf');
      assert.equal(ghostRef?.exists, false);

      // Unpin removes target without affecting other pins
      const afterUnpin = unpinClosureRef({
        projectDir,
        plugin: 'unimap',
        physicalId: 'materials://Papers/ghost.pdf',
        storageRoots,
      });
      assert.equal(afterUnpin.readonlyRefs.length, 3);
      assert.equal(
        afterUnpin.readonlyRefs.some((r) => r.physicalId === 'materials://Papers/ghost.pdf'),
        false
      );
    } finally {
      await fs.rm(base, { recursive: true, force: true });
    }
  });

  it('4. inspectProjectClosures discovers multiple .union/*.usv files and project.umpp', async () => {
    const projectDir = await makeTempDir('uni-closure-inspect-');
    try {
      const before = inspectProjectClosures({ projectDir });
      assert.equal(before.hasClosure, false);
      assert.equal(before.projectProfilePath, null);
      assert.deepEqual(before.closures, []);

      await writeText(path.join(projectDir, 'map1.um'), 'map');
      await writeText(path.join(projectDir, 'paper1.pdf'), '%PDF');
      await writeText(path.join(projectDir, 'notes.md'), '# Notes');
      await writeText(path.join(projectDir, UNION_PROJECT_DIR, PROJECT_PROFILE_FILENAME), '{}');

      initProjectClosure({ projectDir, plugin: 'unimap', name: 'Maps' });
      initProjectClosure({ projectDir, plugin: 'unipapers', name: 'Papers' });
      pinClosureRef({
        projectDir,
        plugin: 'unipapers',
        physicalId: 'materials://Papers/ext.pdf',
      });

      const inspected = inspectProjectClosures({ projectDir });
      assert.equal(inspected.hasClosure, true);
      assert.equal(
        inspected.projectProfilePath,
        path.join(projectDir, UNION_PROJECT_DIR, PROJECT_PROFILE_FILENAME)
      );
      assert.equal(inspected.closures.length, 2);

      const unimapClosure = inspected.closures.find((c) => c.plugin === 'unimap');
      assert.ok(unimapClosure);
      assert.equal(unimapClosure.name, 'Maps');
      assert.equal(unimapClosure.writableCount, 1);
      assert.equal(unimapClosure.readonlyCount, 0);

      const papersClosure = inspected.closures.find((c) => c.plugin === 'unipapers');
      assert.ok(papersClosure);
      assert.equal(papersClosure.name, 'Papers');
      assert.equal(papersClosure.writableCount, 2); // paper1.pdf + notes.md
      assert.equal(papersClosure.readonlyCount, 1);
    } finally {
      await fs.rm(projectDir, { recursive: true, force: true });
    }
  });

  it('5. storage.closure.* Gateway RPCs work end-to-end via UniGatewayClient and thin client namespaces', async () => {
    const base = await makeTempDir('uni-closure-rpc-');
    const vaultRoot = path.join(base, 'Vault');
    const materialsRoot = path.join(base, 'Materials');
    const productRoot = path.join(base, 'Product');
    const projectDir = path.join(base, 'ExternalProject');

    await fs.mkdir(vaultRoot, { recursive: true });
    await fs.mkdir(projectDir, { recursive: true });
    await writeText(path.join(projectDir, 'overview.um'), 'overview');
    const extPdf = path.join(materialsRoot, 'Papers', 'ref.pdf');
    await writeText(extPdf, '%PDF-1.4');

    const gateway = await UniGateway.createDefault({
      vaultRoot,
      materialsRoot,
      productRoot,
      kernelsDbPath: ':memory:',
      registryPath: path.join(base, '.reg.json'),
    });
    mountThinClientNamespaces(gateway);
    const client = UniGatewayClient.direct(gateway);

    try {
      // init
      const initRes = await client.storage.closure.init({
        projectDir,
        plugin: 'unimap',
        name: 'External Project Maps',
      });
      assert.equal(initRes.created, true);
      assert.equal(initRes.view.plugin, 'unimap');

      // resolve
      const resolved = await client.storage.closure.resolve({
        projectDir,
        plugin: 'unimap',
      });
      assert.equal(resolved.exists, true);
      assert.equal(resolved.writableFiles.length, 1);
      assert.equal(resolved.writableFiles[0].name, 'overview.um');

      // pin
      const pinned = await client.storage.closure.pin({
        projectDir,
        plugin: 'unimap',
        physicalId: 'materials://Papers/ref.pdf',
        label: 'Reference PDF',
      });
      assert.equal(pinned.readonlyRefs.length, 1);
      assert.equal(pinned.readonlyRefs[0].exists, true);
      assert.equal(pinned.readonlyRefs[0].absPath, extPdf);
      assert.equal(pinned.readonlyRefs[0].access, 'ro');

      // inspect
      const inspected = await client.storage.closure.inspect({ projectDir });
      assert.equal(inspected.hasClosure, true);
      assert.equal(inspected.closures.length, 1);
      assert.equal(inspected.closures[0].writableCount, 1);
      assert.equal(inspected.closures[0].readonlyCount, 1);

      // unpin
      const unpinned = await client.storage.closure.unpin({
        projectDir,
        plugin: 'unimap',
        physicalId: 'materials://Papers/ref.pdf',
      });
      assert.equal(unpinned.readonlyRefs.length, 0);
    } finally {
      await gateway.dispose();
      await fs.rm(base, { recursive: true, force: true });
    }
  });
});
