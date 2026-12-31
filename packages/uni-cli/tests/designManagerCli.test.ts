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

describe('ue CLI - design & manager subcommands', () => {
  let stateDir = '';
  let workspaceRoot = '';
  let productRoot = '';
  let running: Awaited<ReturnType<typeof startUniEngineServer>> | null = null;
  const token = 'cli-dm-token';

  before(async () => {
    stateDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ue-dm-state-'));
    workspaceRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'ue-dm-ws-'));
    productRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'ue-dm-prod-'));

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

  it('lets the authenticated owner register model and instance identities through uni rpc', async () => {
    const admin = async (method: string, input: object) => {
      const res = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
        cap(['rpc', 'manager.agents.' + method, JSON.stringify(input), '--json']));
      assert.equal(res.code, 0, res.err);
      assert.ok(!res.out.includes(token));
      return JSON.parse(res.out);
    };
    const type = {model:'local-model', hardwareOwner:'lab', softwareOwner:'platform'};
    const {typeId} = await admin('registerType', type);
    const entry = await admin('registerInstance', {id:'test-reader', typeId});
    assert.deepEqual(entry.type, type);
    assert.equal((await admin('setStatus', {id:entry.id,status:'paused'})).status, 'paused');
    assert.equal((await admin('get', {id:entry.id})).status, 'paused');
  });

  it('ue design <health|init|list|tokens|penpot|bake> works in --json and human mode without colored emojis', async () => {
    const usage = buildUsage('ue');
    assert.equal(EMOJI_RE.test(usage), false);
    assert.match(usage, /ue design/);
    assert.match(usage, /ue manager/);

    const healthJson = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
      cap(['design', 'health', '--json'])
    );
    assert.equal(healthJson.code, 0, healthJson.err);
    assert.equal((JSON.parse(healthJson.out) as { ok: boolean }).ok, true);

    const healthHuman = await withEnv({ UNI_STATE_DIR: stateDir }, () => cap(['design', 'health']));
    assert.equal(healthHuman.code, 0, healthHuman.err);
    assert.match(healthHuman.out, /Design Health/);
    assert.equal(EMOJI_RE.test(healthHuman.out), false);

    const initJson = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
      cap(['design', 'init', 'CLI Design System', '--id', 'cli-df-1', '--json'])
    );
    assert.equal(initJson.code, 0, initJson.err);
    const initParsed = JSON.parse(initJson.out) as { file: { id: string }; page: { id: string } };
    assert.equal(initParsed.file.id, 'cli-df-1');

    const initHuman = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
      cap(['design', 'init', 'Secondary Design', '--id', 'cli-df-2'])
    );
    assert.equal(initHuman.code, 0, initHuman.err);
    assert.match(initHuman.out, /DesignFile/);
    assert.equal(EMOJI_RE.test(initHuman.out), false);

    const listJson = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
      cap(['design', 'list', '--json'])
    );
    assert.equal(listJson.code, 0, listJson.err);
    assert.ok((JSON.parse(listJson.out) as Array<{ id: string }>).some((f) => f.id === 'cli-df-1'));

    const listHuman = await withEnv({ UNI_STATE_DIR: stateDir }, () => cap(['design', 'list']));
    assert.equal(listHuman.code, 0, listHuman.err);
    assert.match(listHuman.out, /cli-df-1/);
    assert.equal(EMOJI_RE.test(listHuman.out), false);

    const tokSet = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
      cap([
        'design',
        'tokens',
        'set',
        'cli-df-1',
        'Base',
        JSON.stringify({ color: { bg: { $value: '#FFFFFF', $type: 'color' }, fg: { $value: '#0F172A', $type: 'color' } } }),
        '--slug',
        'base',
        '--json',
      ])
    );
    assert.equal(tokSet.code, 0, tokSet.err);

    const tokGet = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
      cap(['design', 'tokens', 'get', '--file', 'cli-df-1', '--set', 'base', '--resolve', '--json'])
    );
    assert.equal(tokGet.code, 0, tokGet.err);
    assert.equal((JSON.parse(tokGet.out) as { slug: string }).slug, 'base');

    const tokProj = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
      cap(['design', 'tokens', 'project', 'base', '--file', 'cli-df-1', '--format', 'css'])
    );
    assert.equal(tokProj.code, 0, tokProj.err);
    assert.match(tokProj.out, /--color-fg/);
    assert.equal(EMOJI_RE.test(tokProj.out), false);

    const penpotStatus = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
      cap(['design', 'penpot', 'status', '--json'])
    );
    assert.equal(penpotStatus.code, 0, penpotStatus.err);
    assert.equal((JSON.parse(penpotStatus.out) as { configured: boolean }).configured, false);

    const penpotHuman = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
      cap(['design', 'penpot', 'status'])
    );
    assert.equal(penpotHuman.code, 0, penpotHuman.err);
    assert.match(penpotHuman.out, /Penpot/);
    assert.equal(EMOJI_RE.test(penpotHuman.out), false);

    const bakeJson = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
      cap([
        'design',
        'bake',
        'cli-df-1',
        '--tokens',
        'base',
        '--out',
        'cli-design-out',
        '--targets',
        'tokens-css,html',
        '--json',
      ])
    );
    assert.equal(bakeJson.code, 0, bakeJson.err);
    const bakeParsed = JSON.parse(bakeJson.out) as { artifacts: Array<{ relPath: string }> };
    assert.ok(bakeParsed.artifacts.length >= 2);
  });

  it('ue manager <health|project|issue|cycle|module|milestone|link|plane|bake> works in --json and human mode without colored emojis', async () => {
    const healthJson = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
      cap(['manager', 'health', '--json'])
    );
    assert.equal(healthJson.code, 0, healthJson.err);
    assert.equal((JSON.parse(healthJson.out) as { ok: boolean }).ok, true);

    const projCreate = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
      cap(['manager', 'project', 'create', 'CLI', 'CLI Project', '--json'])
    );
    assert.equal(projCreate.code, 0, projCreate.err);
    assert.equal((JSON.parse(projCreate.out) as { key: string }).key, 'CLI');

    const projListHuman = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
      cap(['manager', 'project', 'list'])
    );
    assert.equal(projListHuman.code, 0, projListHuman.err);
    assert.match(projListHuman.out, /CLI Project/);
    assert.equal(EMOJI_RE.test(projListHuman.out), false);

    const cycleCreate = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
      cap([
        'manager',
        'cycle',
        'create',
        'CLI',
        'Sprint 1',
        '--start',
        '2026-11-01',
        '--end',
        '2026-11-07',
        '--status',
        'active',
        '--json',
      ])
    );
    assert.equal(cycleCreate.code, 0, cycleCreate.err);
    const cycleId = (JSON.parse(cycleCreate.out) as { id: string }).id;

    const modCreate = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
      cap(['manager', 'module', 'create', 'CLI', 'CLI Module', '--json'])
    );
    assert.equal(modCreate.code, 0, modCreate.err);
    const modId = (JSON.parse(modCreate.out) as { id: string }).id;

    const msCreate = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
      cap(['manager', 'milestone', 'create', 'CLI', 'M1', '--target', '2026-11-10', '--json'])
    );
    assert.equal(msCreate.code, 0, msCreate.err);

    const iss1 = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
      cap([
        'manager',
        'issue',
        'create',
        'CLI',
        'First CLI Issue',
        '--priority',
        'high',
        '--points',
        '3',
        '--cycle',
        cycleId,
        '--module',
        modId,
        '--json',
      ])
    );
    assert.equal(iss1.code, 0, iss1.err);
    assert.equal((JSON.parse(iss1.out) as { identifier: string }).identifier, 'CLI-1');

    const iss2 = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
      cap([
        'manager',
        'issue',
        'create',
        'CLI',
        'Second CLI Issue',
        '--points',
        '5',
        '--cycle',
        cycleId,
        '--module',
        modId,
        '--json',
      ])
    );
    assert.equal(iss2.code, 0, iss2.err);

    const issListHuman = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
      cap(['manager', 'issue', 'list', '--project', 'CLI'])
    );
    assert.equal(issListHuman.code, 0, issListHuman.err);
    assert.match(issListHuman.out, /CLI-1/);
    assert.equal(EMOJI_RE.test(issListHuman.out), false);

    const issUpd = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
      cap(['manager', 'issue', 'update', 'CLI-2', '--state', 'completed', '--state-name', 'Done'])
    );
    assert.equal(issUpd.code, 0, issUpd.err);
    assert.match(issUpd.out, /Issue updated/);
    assert.equal(EMOJI_RE.test(issUpd.out), false);

    const linkAdd = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
      cap(['manager', 'link', 'add', 'CLI-1', 'CLI-2', 'BLOCKS', '--json'])
    );
    assert.equal(linkAdd.code, 0, linkAdd.err);

    const linkBlocking = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
      cap(['manager', 'link', 'blocking', 'CLI-2'])
    );
    assert.equal(linkBlocking.code, 0, linkBlocking.err);
    assert.match(linkBlocking.out, /upstream=1/);
    assert.equal(EMOJI_RE.test(linkBlocking.out), false);

    const cycleBurndown = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
      cap(['manager', 'cycle', 'burndown', cycleId])
    );
    assert.equal(cycleBurndown.code, 0, cycleBurndown.err);
    assert.match(cycleBurndown.out, /points=5\/8/);

    const modSum = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
      cap(['manager', 'module', 'summary', modId])
    );
    assert.equal(modSum.code, 0, modSum.err);
    assert.match(modSum.out, /completed=1\/2/);

    const msList = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
      cap(['manager', 'milestone', 'list', '--project', 'CLI'])
    );
    assert.equal(msList.code, 0, msList.err);
    assert.match(msList.out, /M1/);

    const planeStatus = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
      cap(['manager', 'plane', 'status'])
    );
    assert.equal(planeStatus.code, 0, planeStatus.err);
    assert.match(planeStatus.out, /Plane Status/);

    const mgrBake = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
      cap(['manager', 'bake', 'CLI', '--kind', 'report', '--out', 'cli-mgr-out', '--json'])
    );
    assert.equal(mgrBake.code, 0, mgrBake.err);
    const bakeData = JSON.parse(mgrBake.out) as { projectKey: string; files: Array<{ outRelPath: string }> };
    assert.equal(bakeData.projectKey, 'CLI');
    assert.ok(bakeData.files.length >= 1);
  });
});
