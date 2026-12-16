import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { startUniEngineServer } from '@uni/uniengine/gateway/server';
import { buildUsage, runCli } from '../dist/cli.js';
import { createServerRegistry } from '../dist/registry.js';
import { startDaemonServer, stopServerInstances } from '../dist/serverManager.js';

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

describe('ue CLI — --workspace/--materials/--product 与 project/bake/products/switch 命令', () => {
  let stateDir = '';
  let workspaceRoot = '';
  let materialsRoot = '';
  let productRoot = '';
  let running: Awaited<ReturnType<typeof startUniEngineServer>> | null = null;
  const token = 'cli-product-token';

  before(async () => {
    stateDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ue-prod-state-'));
    workspaceRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'ue-prod-ws-'));
    materialsRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'ue-prod-mat-'));
    productRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'ue-prod-out-'));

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
    await fs.rm(materialsRoot, { recursive: true, force: true });
    await fs.rm(productRoot, { recursive: true, force: true });
  });

  it('ue health 展示 Materials / Workspace / Product，且不含彩色 Emoji', async () => {
    const res = await withEnv({ UNI_STATE_DIR: stateDir }, () => cap(['health']));
    assert.equal(res.code, 0, res.err);
    assert.match(res.out, new RegExp(`Materials\\s*:\\s*${materialsRoot.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
    assert.match(res.out, new RegExp(`Workspace\\s*:\\s*${workspaceRoot.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
    assert.match(res.out, new RegExp(`Product\\s*:\\s*${productRoot.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
    assert.equal(EMOJI_RE.test(res.out), false);
    assert.equal(EMOJI_RE.test(buildUsage('ue')), false);
  });

  it('ue project / ue bake / ue products 完整端到端链路', async () => {
    const atom = running!.gateway.services.kernels!.pointer.createAtom({
      kind: 'code.ts',
      label: 'cliSample',
      alias: 'code://cli-sample',
      props: {
        language: 'ts',
        code: 'export const answer = 42;\n',
      },
    });

    const projRes = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
      cap(['project', atom.id, 'code'])
    );
    assert.equal(projRes.code, 0, projRes.err);
    assert.match(projRes.out, /Projection\s*:\s*code/);
    assert.match(projRes.out, /export const answer = 42;/);
    assert.equal(EMOJI_RE.test(projRes.out), false);

    const projJson = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
      cap(['project', 'code://cli-sample', 'badge', '--json'])
    );
    assert.equal(projJson.code, 0, projJson.err);
    const parsedProj = JSON.parse(projJson.out) as { pointerId: string; projection: string };
    assert.equal(parsedProj.pointerId, atom.id);
    assert.equal(parsedProj.projection, 'badge');

    const bakeRes = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
      cap([
        'bake',
        'code://cli-sample',
        '--type',
        'pointer',
        '--format',
        'markdown',
        '--out',
        'cli-sample.md',
        '--manifest',
      ])
    );
    assert.equal(bakeRes.code, 0, bakeRes.err);
    assert.match(bakeRes.out, /Baked\s*:\s*cli-sample\.md/);
    assert.equal(EMOJI_RE.test(bakeRes.out), false);

    const prodInfo = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
      cap(['products', 'info', '--json'])
    );
    assert.equal(prodInfo.code, 0, prodInfo.err);
    const infoObj = JSON.parse(prodInfo.out) as { productRoot: string; artifactCount: number };
    assert.equal(infoObj.productRoot, productRoot);
    assert.equal(infoObj.artifactCount, 2);

    const prodList = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
      cap(['products', 'list'])
    );
    assert.equal(prodList.code, 0, prodList.err);
    assert.match(prodList.out, /cli-sample\.md/);
    assert.equal(EMOJI_RE.test(prodList.out), false);
  });

  it('start 拒绝冲突的 --workspace 与 --vault 参数', async () => {
    const res = await withEnv({ UNI_STATE_DIR: stateDir }, () =>
      cap(['start', '--workspace', '/tmp/a', '--vault', '/tmp/b'])
    );
    assert.equal(res.code, 1);
    assert.match(res.err, /冲突/);
  });

  it('daemon 模式透传 --workspace / --materials / --product 并持久化于实例元数据，ue switch 支持三目录切换', async () => {
    const dState = await fs.mkdtemp(path.join(os.tmpdir(), 'ue-daemon-prod-state-'));
    const dWs = await fs.mkdtemp(path.join(os.tmpdir(), 'ue-daemon-ws-'));
    const dMat = await fs.mkdtemp(path.join(os.tmpdir(), 'ue-daemon-mat-'));
    const dProd = await fs.mkdtemp(path.join(os.tmpdir(), 'ue-daemon-out-'));
    const dWs2 = await fs.mkdtemp(path.join(os.tmpdir(), 'ue-daemon-ws2-'));
    const dMat2 = await fs.mkdtemp(path.join(os.tmpdir(), 'ue-daemon-mat2-'));
    const dProd2 = await fs.mkdtemp(path.join(os.tmpdir(), 'ue-daemon-out2-'));
    const registry = createServerRegistry({ stateDir: dState });

    try {
      const handle = await startDaemonServer({
        host: '127.0.0.1',
        port: 0,
        workspaceRoot: dWs,
        materialsRoot: dMat,
        productRoot: dProd,
        registry,
      });
      assert.equal(handle.meta.workspaceRoot, dWs);
      assert.equal(handle.meta.materialsRoot, dMat);
      assert.equal(handle.meta.productRoot, dProd);

      const statusRes = await withEnv({ UNI_STATE_DIR: dState }, () => cap(['status']));
      assert.equal(statusRes.code, 0, statusRes.err);
      assert.match(statusRes.out, new RegExp(`Materials\\s*:\\s*${dMat.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
      assert.match(statusRes.out, new RegExp(`Product\\s*:\\s*${dProd.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
      assert.equal(EMOJI_RE.test(statusRes.out), false);

      const switchRes = await withEnv({ UNI_STATE_DIR: dState }, () =>
        cap(['switch', dWs2, '--materials', dMat2, '--product', dProd2])
      );
      assert.equal(switchRes.code, 0, switchRes.err);
      assert.match(switchRes.out, new RegExp(`Materials\\s*:\\s*${dMat2.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
      assert.match(switchRes.out, new RegExp(`Workspace\\s*:\\s*${dWs2.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
      assert.match(switchRes.out, new RegExp(`Product\\s*:\\s*${dProd2.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
      assert.equal(EMOJI_RE.test(switchRes.out), false);
    } finally {
      await stopServerInstances('all', registry);
      await fs.rm(dState, { recursive: true, force: true });
      await fs.rm(dWs, { recursive: true, force: true });
      await fs.rm(dMat, { recursive: true, force: true });
      await fs.rm(dProd, { recursive: true, force: true });
      await fs.rm(dWs2, { recursive: true, force: true });
      await fs.rm(dMat2, { recursive: true, force: true });
      await fs.rm(dProd2, { recursive: true, force: true });
    }
  });
});
