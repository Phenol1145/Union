import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  SESSION_RESTORE_FILENAME,
  UniGateway,
  UniGatewayClient,
  type PrepareShutdownResult,
  type SessionRestoreSnapshot,
  type SystemProtocolInfo,
} from '../dist/gateway/index.js';
import { startUniEngineServer } from '../dist/gateway/server.js';

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function removeDirQuiet(dir: string): void {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    // ignore cleanup failure
  }
}

describe('UniEngine system.* graceful shutdown, auto-save flush & session restore', () => {
  it('registers, deduplicates (by id and viewType+key), and unregisters pages with atomic persistence', async () => {
    const tmpRoot = makeTempDir('uni-sys-pages-');
    const stateDir = path.join(tmpRoot, 'state');
    const vaultRoot = path.join(tmpRoot, 'vault');
    const prevStateDir = process.env.UNI_STATE_DIR;
    process.env.UNI_STATE_DIR = stateDir;

    const gateway = await UniGateway.createDefault({
      vaultRoot,
      kernelsDbPath: ':memory:',
      registryPath: path.join(tmpRoot, 'vaults.json'),
    });
    const client = UniGatewayClient.direct(gateway);

    try {
      const first = await client.system.registerPage({
        id: 'page-1',
        plugin: 'unimap',
        viewType: 'unimap.editor',
        command: 'unimap.openMap',
        args: ['intro.um'],
        title: 'Intro Map',
        key: 'intro.um',
        updatedAt: 1000,
      });
      assert.equal(first.ok, true);
      assert.equal(first.pageCount, 1);
      assert.equal(first.page.id, 'page-1');

      // Re-registering with the same id updates in place without duplicating
      const updated = await client.system.registerPage({
        page: {
          id: 'page-1',
          plugin: 'unimap',
          viewType: 'unimap.editor',
          command: 'unimap.openMap',
          args: ['intro.um'],
          title: 'Intro Map Updated',
          key: 'intro.um',
          updatedAt: 1500,
        },
      });
      assert.equal(updated.pageCount, 1);
      assert.equal(updated.page.title, 'Intro Map Updated');

      // Registering a different id with the same (viewType + key) deduplicates the old entry
      const deduped = await client.system.registerPage({
        id: 'page-1-reopened',
        plugin: 'unimap',
        viewType: 'unimap.editor',
        command: 'unimap.openMap',
        args: ['intro.um'],
        title: 'Intro Map Reopened',
        key: 'intro.um',
        updatedAt: 2000,
      });
      assert.equal(deduped.pageCount, 1);
      assert.equal(deduped.snapshot.pages.length, 1);
      assert.equal(deduped.snapshot.pages[0]?.id, 'page-1-reopened');

      // Register a second distinct page
      const second = await client.system.registerPage({
        id: 'page-2',
        plugin: 'unimanager',
        viewType: 'unimanager.board',
        command: 'unimanager.openBoard',
        title: 'Manager Board',
        key: 'board:main',
        updatedAt: 2500,
      });
      assert.equal(second.pageCount, 2);

      // Verify atomic file exists on disk and no leftover .tmp files remain
      const snapshotFile = path.join(stateDir, SESSION_RESTORE_FILENAME);
      assert.equal(fs.existsSync(snapshotFile), true);
      const stateEntries = fs.readdirSync(stateDir);
      assert.equal(
        stateEntries.some((name) => name.includes('.tmp.')),
        false,
        'no leftover temporary atomic write files'
      );
      const diskSnapshot = JSON.parse(fs.readFileSync(snapshotFile, 'utf8')) as SessionRestoreSnapshot;
      assert.equal(diskSnapshot.version, 1);
      assert.equal(diskSnapshot.pages.length, 2);
      assert.equal(diskSnapshot.pendingRestore, false);

      // Unregister page-2
      const removed = await client.system.unregisterPage({ id: 'page-2' });
      assert.equal(removed.ok, true);
      assert.equal(removed.removed, true);
      assert.equal(removed.pageCount, 1);
      assert.equal(removed.snapshot.pages.length, 1);
      assert.equal(removed.snapshot.pages[0]?.id, 'page-1-reopened');

      // Unregistering a non-existent id is idempotent
      const missing = await client.system.unregisterPage({ id: 'does-not-exist' });
      assert.equal(missing.ok, true);
      assert.equal(missing.removed, false);
      assert.equal(missing.pageCount, 1);
    } finally {
      await gateway.dispose();
      if (prevStateDir === undefined) {
        delete process.env.UNI_STATE_DIR;
      } else {
        process.env.UNI_STATE_DIR = prevStateDir;
      }
      removeDirQuiet(tmpRoot);
    }
  });

  it('executes system.prepareShutdown flush, persists pendingRestore=true, broadcasts WS event, and toggles pendingRestore=false on ack', async () => {
    const tmpRoot = makeTempDir('uni-sys-shutdown-');
    const stateDir = path.join(tmpRoot, 'state');
    const vaultRoot = path.join(tmpRoot, 'vault');
    const dbPath = path.join(tmpRoot, 'kernels.db');
    const prevStateDir = process.env.UNI_STATE_DIR;
    process.env.UNI_STATE_DIR = stateDir;

    const gateway = await UniGateway.createDefault({
      vaultRoot,
      kernelsDbPath: dbPath,
      registryPath: path.join(tmpRoot, 'vaults.json'),
    });
    const client = UniGatewayClient.direct(gateway);

    const events: Record<string, unknown>[] = [];
    const off = gateway.onGatewayEvent((ev) => {
      events.push(ev);
    });

    try {
      await client.system.registerPage({
        id: 'console-1',
        plugin: 'uniconsole',
        viewType: 'uniconsole.panel',
        command: 'uniconsole.open',
        title: 'UniConsole',
      });

      const prep: PrepareShutdownResult = await client.system.prepareShutdown({
        reason: 'unit-test-restart',
      });

      assert.equal(prep.ok, true);
      assert.equal(typeof prep.savedAt, 'string');
      assert.equal(prep.flushed.profilesSynced, true);
      assert.equal(prep.flushed.dbFilesSynced, true);
      assert.equal(prep.flushed.walCheckpointed, true);
      assert.equal(prep.snapshot.version, 1);
      assert.equal(prep.snapshot.reason, 'unit-test-restart');
      assert.equal(prep.snapshot.pendingRestore, true);
      assert.equal(prep.snapshot.pages.length, 1);
      assert.equal(prep.snapshot.pages[0]?.id, 'console-1');

      // Verify broadcast event
      const shutdownEvent = events.find((e) => e.type === 'system.shutdown-prepare');
      assert.ok(shutdownEvent, 'expected system.shutdown-prepare broadcast event');
      assert.equal(shutdownEvent.reason, 'unit-test-restart');
      assert.equal(shutdownEvent.savedAt, prep.savedAt);
      assert.equal(shutdownEvent.pageCount, 1);

      // Verify getSessionSnapshot returns pendingRestore: true
      const beforeAck = await client.system.getSessionSnapshot();
      assert.ok(beforeAck.snapshot);
      assert.equal(beforeAck.snapshot.pendingRestore, true);
      assert.equal(beforeAck.pages.length, 1);

      // Acknowledge restore -> pendingRestore flips to false on disk
      const ack = await client.system.ackSessionRestore();
      assert.equal(ack.ok, true);
      assert.equal(ack.pendingRestore, false);
      assert.ok(ack.snapshot);
      assert.equal(ack.snapshot.pendingRestore, false);

      const afterAck = await client.system.getSessionSnapshot();
      assert.ok(afterAck.snapshot);
      assert.equal(afterAck.snapshot.pendingRestore, false);
    } finally {
      off();
      await gateway.dispose();
      if (prevStateDir === undefined) {
        delete process.env.UNI_STATE_DIR;
      } else {
        process.env.UNI_STATE_DIR = prevStateDir;
      }
      removeDirQuiet(tmpRoot);
    }
  });

  it('returns complete structured protocol metadata from system.protocolInfo over live HTTP server', async () => {
    const tmpRoot = makeTempDir('uni-sys-protocol-');
    const stateDir = path.join(tmpRoot, 'state');
    const vaultRoot = path.join(tmpRoot, 'vault');
    const prevStateDir = process.env.UNI_STATE_DIR;
    process.env.UNI_STATE_DIR = stateDir;

    const running = await startUniEngineServer({
      host: '127.0.0.1',
      port: 0,
      vaultRoot,
      kernelsDbPath: ':memory:',
      registryPath: path.join(tmpRoot, 'vaults.json'),
      isolated: true,
    });

    try {
      const client = UniGatewayClient.direct(running.gateway);
      const info: SystemProtocolInfo = await client.system.protocolInfo();

      assert.equal(info.service, 'uniengine-gateway');
      assert.equal(info.serverUrl, `http://127.0.0.1:${running.port}`);
      assert.equal(info.wsUrl, `ws://127.0.0.1:${running.port}/ws`);
      assert.equal(info.healthUrl, `http://127.0.0.1:${running.port}/health`);
      assert.equal(info.rpcUrl, `http://127.0.0.1:${running.port}/rpc`);
      assert.ok(info.methodCount > 0);
      assert.equal(info.vaultRoot, vaultRoot);
      assert.equal(info.stateDir, stateDir);
      assert.equal(info.sessionRestorePath, path.join(stateDir, SESSION_RESTORE_FILENAME));
      assert.ok(Array.isArray(info.discoveryOrder) && info.discoveryOrder.length >= 3);

      const requiredExts = [
        '.um',
        '.umt',
        '.ud',
        '.udc',
        '.umpp',
        '.usv',
        '.ustd',
        '.usgd',
        '.uswl',
        '.uat',
        '.uap',
      ];
      for (const ext of requiredExts) {
        assert.equal(
          info.supportedExtensions.includes(ext),
          true,
          `expected supportedExtensions to include ${ext}`
        );
        assert.equal(
          info.fileFormats.some((f) => f.ext === ext),
          true,
          `expected fileFormats to include ${ext}`
        );
      }
    } finally {
      await running.dispose();
      await running.gateway.dispose();
      if (prevStateDir === undefined) {
        delete process.env.UNI_STATE_DIR;
      } else {
        process.env.UNI_STATE_DIR = prevStateDir;
      }
      removeDirQuiet(tmpRoot);
    }
  });
});
