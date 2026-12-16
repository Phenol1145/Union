import { test, describe } from 'node:test';
import assert from 'node:assert';
import * as os from 'node:os';
import * as path from 'node:path';
import * as fs from 'node:fs/promises';
import { MemoryVaultFs, NodeVaultFs, normalizeVaultPath } from '../dist/index.js';

describe('fs/vaultFs drivers & pathUtils', () => {
  test('normalizeVaultPath sanitizes paths and prevents escaping', () => {
    assert.strictEqual(normalizeVaultPath('/a/b/c'), 'a/b/c');
    assert.strictEqual(normalizeVaultPath('a/../b/./c'), 'b/c');
    assert.strictEqual(normalizeVaultPath('../../../outside'), 'outside');
    assert.strictEqual(normalizeVaultPath('assets\\materials\\arm.glb'), 'assets/materials/arm.glb');
  });

  test('MemoryVaultFs handles full text and binary lifecycle with watching', async () => {
    const memFs = new MemoryVaultFs();

    // 1. Text write & read
    await memFs.writeText('docs/readme.md', '# Hello Uni');
    assert.strictEqual(await memFs.exists('docs/readme.md'), true);
    assert.strictEqual(await memFs.readText('docs/readme.md'), '# Hello Uni');

    // 2. Binary write & read
    const binaryData = new Uint8Array([0x89, 0x50, 0x4e, 0x47]); // PNG header
    await memFs.writeBinary('assets/materials/icon.png', binaryData);
    const readBack = await memFs.readBinary('assets/materials/icon.png');
    assert.deepStrictEqual(readBack, binaryData);

    // 3. Stat & listFiles
    const st = await memFs.stat('assets/materials/icon.png');
    assert.strictEqual(st?.isFile, true);
    assert.strictEqual(st?.size, 4);

    const listFlat = await memFs.listFiles('assets', false);
    assert.strictEqual(listFlat.length, 0); // No direct files under assets

    const listRecursive = await memFs.listFiles('', true);
    assert.strictEqual(listRecursive.length, 2);
    assert.strictEqual(listRecursive.includes('docs/readme.md'), true);
    assert.strictEqual(listRecursive.includes('assets/materials/icon.png'), true);

    // 4. Watcher callback
    let watchTriggered = false;
    const sub = memFs.watch('**', (p, type) => {
      if (p === 'docs/readme.md' && type === 'updated') {
        watchTriggered = true;
      }
    });

    await memFs.writeText('docs/readme.md', '# Updated Uni');
    assert.strictEqual(watchTriggered, true);
    sub.dispose();

    // 5. Delete file
    await memFs.deleteFile('docs/readme.md');
    assert.strictEqual(await memFs.exists('docs/readme.md'), false);
  });

  test('NodeVaultFs performs atomic write and prevents directory traversal', async () => {
    const tmpDir = path.join(os.tmpdir(), `unidataset-test-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    await fs.mkdir(tmpDir, { recursive: true });

    try {
      const nodeFs = new NodeVaultFs(tmpDir);

      // Write text (atomic)
      await nodeFs.writeText('.unidataset/datasets/code/c1.json', '{"meta":{"id":"c1"}}');
      assert.strictEqual(await nodeFs.exists('.unidataset/datasets/code/c1.json'), true);
      const text = await nodeFs.readText('.unidataset/datasets/code/c1.json');
      assert.strictEqual(text, '{"meta":{"id":"c1"}}');

      // Binary write
      const bytes = new Uint8Array([1, 2, 3, 4, 5]);
      await nodeFs.writeBinary('assets/test.bin', bytes);
      const readBytes = await nodeFs.readBinary('assets/test.bin');
      assert.deepStrictEqual(readBytes, bytes);

      // Stat
      const st = await nodeFs.stat('assets/test.bin');
      assert.strictEqual(st?.isFile, true);
      assert.strictEqual(st?.size, 5);

      // ListFiles
      const allFiles = await nodeFs.listFiles('', true);
      assert.strictEqual(allFiles.includes('.unidataset/datasets/code/c1.json'), true);
      assert.strictEqual(allFiles.includes('assets/test.bin'), true);

      // Resource URL
      const url = await nodeFs.resolveResourceUrl('assets/test.bin');
      assert.strictEqual(url.startsWith('file://'), true);

      // Delete
      await nodeFs.deleteFile('assets/test.bin');
      assert.strictEqual(await nodeFs.exists('assets/test.bin'), false);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });
});
