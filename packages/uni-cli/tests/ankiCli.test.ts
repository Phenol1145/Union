import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { startUniEngineServer } from '@uni/uniengine/gateway/server';
import { buildUsage, runCli } from '../dist/cli.js';

const EMOJI_RE = /\p{Extended_Pictographic}/u;

async function cap(argv: string[]): Promise<{ code: number; out: string; err: string }> {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runCli(argv, {
    stdout: (l) => out.push(l),
    stderr: (l) => err.push(l),
    progName: 'ue',
  });
  return { code, out: out.join('\n'), err: err.join('\n') };
}

async function withEnv<T>(patch: Record<string, string | undefined>, fn: () => Promise<T>): Promise<T> {
  const saved: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(patch)) {
    saved[k] = process.env[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  try {
    return await fn();
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

describe('ue CLI — anki <info|decks|export|import>', () => {
  let stateDir = '';
  let workspaceRoot = '';
  let productRoot = '';
  let running: Awaited<ReturnType<typeof startUniEngineServer>> | null = null;
  const token = 'cli-anki-token';

  before(async () => {
    stateDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ue-anki-state-'));
    workspaceRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'ue-anki-ws-'));
    productRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'ue-anki-prod-'));

    running = await startUniEngineServer({
      host: '127.0.0.1',
      port: 0,
      workspaceRoot,
      productRoot,
      token,
      kernelsDbPath: path.join(workspaceRoot, '.unimap', 'kernels.db'),
      registryPath: path.join(workspaceRoot, '.reg.json'),
      isolated: true,
    });

    await fs.writeFile(
      path.join(stateDir, 'active-server.json'),
      JSON.stringify({
        id: `inst_${running.port}_${process.pid}`,
        pid: process.pid,
        host: '127.0.0.1',
        port: running.port,
        serverUrl: `http://127.0.0.1:${running.port}`,
        wsUrl: `ws://127.0.0.1:${running.port}/ws`,
        vaultRoot: workspaceRoot,
        workspaceRoot,
        productRoot,
        token,
        startedAt: new Date().toISOString(),
        version: '0.1.0',
      }),
      'utf8'
    );
  });

  after(async () => {
    await running?.dispose();
    await running?.gateway.dispose();
    await fs.rm(stateDir, { recursive: true, force: true });
    await fs.rm(workspaceRoot, { recursive: true, force: true });
    await fs.rm(productRoot, { recursive: true, force: true });
  });

  it('ue anki info / decks / export / import 全链路（无彩色 Emoji）', async () => {
    assert.equal(EMOJI_RE.test(buildUsage('ue')), false);

    // 1. info
    const infoRes = await withEnv({ UNI_STATE_DIR: stateDir }, () => cap(['anki', 'info', '--json']));
    assert.equal(infoRes.code, 0, infoRes.err);
    const info = JSON.parse(infoRes.out) as { engine: string; fsrsEnabled: boolean };
    assert.equal(info.engine, 'anki-native');
    assert.equal(info.fsrsEnabled, true);

    const infoHuman = await withEnv({ UNI_STATE_DIR: stateDir }, () => cap(['anki', 'info']));
    assert.equal(infoHuman.code, 0, infoHuman.err);
    assert.match(infoHuman.out, /Engine\s*:\s*anki-native/);
    assert.equal(EMOJI_RE.test(infoHuman.out), false);

    // 2. 通过 rpc 建牌组并加一张卡，再用 ue anki decks 查看
    const deckRes = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
      cap(['rpc', 'anki.upsertDeck', '{"name":"CLI::AnkiDeck"}', '--json'])
    );
    assert.equal(deckRes.code, 0, deckRes.err);
    const deck = JSON.parse(deckRes.out) as { id: string };

    const noteRes = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
      cap([
        'rpc',
        'anki.upsertNote',
        JSON.stringify({
          modelId: 'basic',
          deckId: deck.id,
          fields: { Front: 'CLI Q', Back: 'CLI A' },
        }),
        '--json',
      ])
    );
    assert.equal(noteRes.code, 0, noteRes.err);

    const decksRes = await withEnv({ UNI_STATE_DIR: stateDir }, () => cap(['anki', 'decks']));
    assert.equal(decksRes.code, 0, decksRes.err);
    assert.match(decksRes.out, /CLI::AnkiDeck/);
    assert.equal(EMOJI_RE.test(decksRes.out), false);

    // 2b. lectures & models 子命令（人类可读 + --json + 零 Emoji）
    const lecRes = await withEnv({ UNI_STATE_DIR: stateDir }, () => cap(['anki', 'lectures']));
    assert.equal(lecRes.code, 0, lecRes.err);
    assert.match(lecRes.out, /CLI::AnkiDeck/);
    assert.equal(EMOJI_RE.test(lecRes.out), false);

    const lecJsonRes = await withEnv({ UNI_STATE_DIR: stateDir }, () => cap(['anki', 'lectures', '--json']));
    assert.equal(lecJsonRes.code, 0, lecJsonRes.err);
    const parsedLecs = JSON.parse(lecJsonRes.out) as Array<{ name: string; noteCount: number }>;
    assert.ok(parsedLecs.some((l) => l.name === 'CLI::AnkiDeck' && l.noteCount >= 1));

    const modelsRes = await withEnv({ UNI_STATE_DIR: stateDir }, () => cap(['anki', 'models']));
    assert.equal(modelsRes.code, 0, modelsRes.err);
    assert.match(modelsRes.out, /basic/);
    assert.equal(EMOJI_RE.test(modelsRes.out), false);

    const modelsJsonRes = await withEnv({ UNI_STATE_DIR: stateDir }, () => cap(['anki', 'models', '--json']));
    assert.equal(modelsJsonRes.code, 0, modelsJsonRes.err);
    const parsedModels = JSON.parse(modelsJsonRes.out) as Array<{ id: string }>;
    assert.ok(parsedModels.some((m) => m.id === 'basic'));

    // 3. export -> import
    const exportRes = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
      cap(['anki', 'export', '--deck', deck.id, '--out', 'cli-deck.apkg', '--json'])
    );
    assert.equal(exportRes.code, 0, exportRes.err);
    const exported = JSON.parse(exportRes.out) as { outPath: string; sizeBytes: number };
    assert.equal(exported.outPath, path.join(productRoot, 'cli-deck.apkg'));
    assert.ok(exported.sizeBytes > 1000);

    const importRes = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
      cap(['anki', 'import', exported.outPath])
    );
    assert.equal(importRes.code, 0, importRes.err);
    assert.match(importRes.out, /Imported\s*:/);
    assert.equal(EMOJI_RE.test(importRes.out), false);
  });
});
