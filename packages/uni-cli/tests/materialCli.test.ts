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

describe('ue CLI — material 命令族端到端验证', () => {
  let stateDir = '';
  let workspaceRoot = '';
  let materialsRoot = '';
  let productRoot = '';
  let running: Awaited<ReturnType<typeof startUniEngineServer>> | null = null;
  const token = 'cli-material-token';

  before(async () => {
    stateDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ue-mat-state-'));
    workspaceRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'ue-mat-ws-'));
    materialsRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'ue-mat-root-'));
    productRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'ue-mat-out-'));

    await fs.mkdir(path.join(workspaceRoot, 'assets'), { recursive: true });
    await fs.writeFile(path.join(workspaceRoot, 'assets', 'notes.md'), '# Study Notes\n\nContent.', 'utf8');

    running = await startUniEngineServer({
      host: '127.0.0.1',
      port: 0,
      workspaceRoot,
      materialsRoot,
      productRoot,
      token,
      kernelsDbPath: ':memory:',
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
        materialsRoot,
        productRoot,
        token,
        startedAt: new Date().toISOString(),
        version: '0.2.0',
      }),
      'utf8'
    );
  });

  after(async () => {
    await running?.dispose();
    await running?.gateway.dispose();
    await fs.rm(stateDir, { recursive: true, force: true });
    await fs.rm(workspaceRoot, { recursive: true, force: true });
    await fs.rm(materialsRoot, { recursive: true, force: true });
    await fs.rm(productRoot, { recursive: true, force: true });
  });

  it('ue material info / ingest / list / search / tag-tree / import-folder / export-bib / export-annotations / migrate-legacy', async () => {
    assert.equal(EMOJI_RE.test(buildUsage('ue')), false);

    // 0. material info
    const infoRes = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
      cap(['material', 'info'])
    );
    assert.equal(infoRes.code, 0, infoRes.err);
    assert.match(infoRes.out, new RegExp(`Materials\\s*:\\s*${materialsRoot.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
    assert.match(infoRes.out, new RegExp(`Workspace\\s*:\\s*${workspaceRoot.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
    assert.match(infoRes.out, new RegExp(`Product\\s*:\\s*${productRoot.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
    assert.equal(EMOJI_RE.test(infoRes.out), false);

    const infoJsonRes = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
      cap(['material', 'info', '--json'])
    );
    assert.equal(infoJsonRes.code, 0, infoJsonRes.err);
    const infoJson = JSON.parse(infoJsonRes.out) as {
      materialsRoot: string;
      workspaceRoot: string;
      productRoot: string;
      counts: { items: number };
    };
    assert.equal(infoJson.materialsRoot, materialsRoot);
    assert.equal(infoJson.workspaceRoot, workspaceRoot);
    assert.equal(infoJson.productRoot, productRoot);

    // 1. Ingest BibTeX via CLI
    const bibPayload = `@article{cli2025test,\n  author = {Ada Lovelace},\n  title = {CLI Material Test Paper},\n  journal = {Union Conf},\n  year = {2025}\n}`;
    const ingestRes = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
      cap(['material', 'ingest', bibPayload, '--source', 'bibtex', '--tag', 'cli-tag', '--json'])
    );
    assert.equal(ingestRes.code, 0, ingestRes.err);
    const ingestJson = JSON.parse(ingestRes.out) as { item: { id: string; title: string } };
    const matId = ingestJson.item.id;
    assert.equal(ingestJson.item.title, 'CLI Material Test Paper');

    // 2. Add annotation via gateway RPC so export-annotations has content
    await running!.gateway.handle({
      id: 'cli-ann-1',
      ns: 'materials',
      method: 'annotate',
      auth: { token },
      params: {
        materialId: matId,
        quoteText: 'CLI annotation quote',
        note: 'CLI note',
        locator: { page: 1 },
      },
    });

    // 3. List & Search
    const listRes = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
      cap(['material', 'list', '--type', 'paper'])
    );
    assert.equal(listRes.code, 0, listRes.err);
    assert.match(listRes.out, /CLI Material Test Paper/);
    assert.equal(EMOJI_RE.test(listRes.out), false);

    const searchRes = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
      cap(['material', 'search', 'CLI Material', '--tag', 'cli-tag', '--include-subtags', '--json'])
    );
    assert.equal(searchRes.code, 0, searchRes.err);
    const searchJson = JSON.parse(searchRes.out) as Array<{ id: string }>;
    assert.equal(searchJson.length, 1);

    // 4. Tag Tree
    const tagTreeRes = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
      cap(['material', 'tag-tree'])
    );
    assert.equal(tagTreeRes.code, 0, tagTreeRes.err);
    assert.match(tagTreeRes.out, /cli-tag/);
    assert.equal(EMOJI_RE.test(tagTreeRes.out), false);

    // 5. Export Bib & Annotations
    const bibRes = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
      cap(['material', 'export-bib', '--format', 'bibtex', '--out', 'cli-refs.bib', '--write', '--json'])
    );
    assert.equal(bibRes.code, 0, bibRes.err);
    const bibJson = JSON.parse(bibRes.out) as { count: number; outPath: string };
    assert.equal(bibJson.count, 1);
    assert.match(await fs.readFile(bibJson.outPath, 'utf8'), /CLI Material Test Paper/);

    const annRes = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
      cap(['material', 'export-annotations', matId, '--out', 'cli-ann.md', '--json'])
    );
    assert.equal(annRes.code, 0, annRes.err);
    const annJson = JSON.parse(annRes.out) as { count: number; outPath: string };
    assert.equal(annJson.count, 1);
    assert.match(await fs.readFile(annJson.outPath, 'utf8'), /CLI annotation quote/);

    // 6. Import folder & Migrate legacy
    const importRes = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
      cap(['material', 'import-folder', 'assets', '--json'])
    );
    assert.equal(importRes.code, 0, importRes.err);
    const importJson = JSON.parse(importRes.out) as { importedCount: number };
    assert.equal(importJson.importedCount, 1);

    const migRes = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
      cap(['material', 'migrate-legacy', '--json'])
    );
    assert.equal(migRes.code, 0, migRes.err);
    const migJson = JSON.parse(migRes.out) as { migrated: number; skipped: number };
    assert.equal(migJson.migrated, 0);
  });
});
