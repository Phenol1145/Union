/**
 * ue dsh <...> 命令组测试（Mock Gateway /rpc，不依赖真实引擎）
 *
 * 覆盖：agent dsh-info 别名（含 METHOD_NOT_FOUND 回退）、status、presets add/list/edit、
 * plugins enable / 失败日志、update --check 退出码 10/0、update 失败路径、doctor 非零退出、
 * exec 本地透传（注入 spawn + 临时 dshHome）。
 */
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import type { AddressInfo } from 'node:net';
import { runCli } from '../dist/cli.js';
import type { CliIo } from '../dist/cli.js';

const EMOJI_RE = /\p{Extended_Pictographic}/u;

type Handler = (params: Record<string, unknown>) => unknown;
interface RecordedCall {
  key: string;
  params: Record<string, unknown>;
}

class RpcError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

let server: http.Server;
let baseUrl = '';
let handlers: Record<string, Handler> = {};
let calls: RecordedCall[] = [];
let stateDir = '';

function snapshot(extra: Record<string, unknown> = {}) {
  return {
    engine: 'dsh-micro-kernel',
    dshVersion: '0.9.0-beta.3',
    activeSlot: 'slot-a',
    profile: 'union-micro-kernel',
    dshHome: '/tmp/dsh-home',
    healthy: true,
    slots: {
      'slot-a': { slot: 'slot-a', healthy: true, version: '0.9.0-beta.3', probedAt: 1 },
      'slot-b': { slot: 'slot-b', healthy: false, error: 'not installed', probedAt: 1 },
    },
    lastProbeAt: 1,
    ...extra,
  };
}

async function cap(
  argv: string[],
  io: Partial<CliIo> = {},
  withUrl = true
): Promise<{ code: number; out: string; err: string }> {
  const out: string[] = [];
  const err: string[] = [];
  const saved = process.env.UNI_STATE_DIR;
  process.env.UNI_STATE_DIR = stateDir;
  try {
    const code = await runCli(withUrl ? [...argv, '--url', baseUrl] : argv, {
      stdout: (l) => out.push(l),
      stderr: (l) => err.push(l),
      progName: 'ue',
      ...io,
    });
    return { code, out: out.join('\n'), err: err.join('\n') };
  } finally {
    if (saved === undefined) delete process.env.UNI_STATE_DIR;
    else process.env.UNI_STATE_DIR = saved;
  }
}

before(async () => {
  stateDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ue-dsh-state-'));
  server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const parsed = JSON.parse(body) as { id: string; ns: string; method: string; params: Record<string, unknown> };
      const key = `${parsed.ns}.${parsed.method}`;
      calls.push({ key, params: parsed.params ?? {} });
      const handler = handlers[key];
      res.writeHead(200, { 'content-type': 'application/json' });
      if (!handler) {
        res.end(JSON.stringify({ id: parsed.id, ok: false, error: { code: 'METHOD_NOT_FOUND', message: `no ${key}` } }));
        return;
      }
      try {
        const result = handler(parsed.params ?? {});
        res.end(JSON.stringify({ id: parsed.id, ok: true, result, durationMs: 1 }));
      } catch (e) {
        const code = e instanceof RpcError ? e.code : 'INTERNAL';
        res.end(JSON.stringify({ id: parsed.id, ok: false, error: { code, message: (e as Error).message } }));
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await fs.rm(stateDir, { recursive: true, force: true });
});

beforeEach(() => {
  handlers = {};
  calls = [];
});

describe('ue dsh status / agent dsh-info', () => {
  it('agent dsh-info 为 dsh status 别名；旧引擎 METHOD_NOT_FOUND 回退 agents.meta.dshInfo', async () => {
    handlers['agents.meta.dshInfo'] = () => snapshot();
    const r = await cap(['agent', 'dsh-info']);
    assert.equal(r.code, 0, r.err);
    assert.deepEqual(calls.map((c) => c.key), ['agents.dsh.status', 'agents.meta.dshInfo']);
    assert.match(r.out, /Engine\s*:\s*dsh-micro-kernel/);
    assert.match(r.out, /Profile\s*:\s*union-micro-kernel/);
    assert.match(r.out, /Patch Path\s*:\s*\/tmp\/dsh-home\/profiles\/union-micro-kernel\.cordis\.patch\.yml/);
    assert.equal(EMOJI_RE.test(r.out), false);
  });

  it('dsh status 使用 agents.dsh.status，展示 patchPath 与双槽探测，--json 原样输出', async () => {
    handlers['agents.dsh.status'] = (p) => snapshot({ patchPath: '/x/patch.yml', echoForce: p.force ?? null });
    const r = await cap(['dsh', 'status', '--force']);
    assert.equal(r.code, 0, r.err);
    assert.deepEqual(calls[0], { key: 'agents.dsh.status', params: { force: true } });
    assert.match(r.out, /Patch Path\s*:\s*\/x\/patch\.yml/);
    assert.match(r.out, /\* slot-a\s+healthy\s+0\.9\.0-beta\.3/);
    assert.match(r.out, /slot-b\s+unhealthy\s+not installed/);

    const j = await cap(['dsh', 'status', '--json']);
    assert.equal(j.code, 0, j.err);
    assert.equal(JSON.parse(j.out).patchPath, '/x/patch.yml');
  });

  it('dsh help / ue help / agent help 文案包含 dsh 命令组', async () => {
    const h = await cap(['dsh', 'help'], {}, false);
    assert.equal(h.code, 0);
    for (const s of ['dsh status', 'dsh update', 'dsh exec', 'dsh presets', 'dsh plugins', 'dsh skills', 'dsh doctor']) {
      assert.ok(h.out.includes(s), `dsh help 缺少 ${s}`);
    }
    assert.equal(EMOJI_RE.test(h.out), false);
    const top = await cap(['help'], {}, false);
    assert.match(top.out, /ue dsh </);
    const agent = await cap(['agent', 'help'], {}, false);
    assert.match(agent.out, /ue dsh help/);
  });
});

describe('ue dsh presets / plugins / skills', () => {
  it('presets add 透传字段，list 渲染表格并标记默认', async () => {
    const store: Record<string, unknown>[] = [];
    handlers['agents.dsh.presets.upsert'] = (p) => {
      store.push(p.preset as Record<string, unknown>);
      return { preset: p.preset };
    };
    handlers['agents.dsh.presets.list'] = () => ({ presets: store, defaultId: 'coder', patchPath: '/x/patch.yml' });

    const add = await cap([
      'dsh', 'presets', 'add', '--id', 'coder', '--name', 'Coder', '--model', 'deepseek-chat',
      '--skills', 'a,b', '--plugins', 'p1', '--mcp', 'm1,m2', '--tools', 'read,write',
    ]);
    assert.equal(add.code, 0, add.err);
    assert.deepEqual(calls[0]!.params, {
      preset: {
        id: 'coder', name: 'Coder', model: 'deepseek-chat',
        skills: ['a', 'b'], plugins: ['p1'], mcpServers: ['m1', 'm2'], tools: ['read', 'write'],
      },
    });

    const list = await cap(['dsh', 'presets', 'list']);
    assert.equal(list.code, 0, list.err);
    assert.match(list.out, /DEFAULT\s+ID\s+NAME/);
    assert.match(list.out, /\*\s+coder\s+Coder\s+deepseek-chat\s+a,b\s+p1/);
  });

  it('presets edit 与现有值合并；不存在则失败', async () => {
    handlers['agents.dsh.presets.list'] = () => ({
      presets: [{ id: 'coder', name: 'Coder', model: 'm0', skills: ['a'] }],
      patchPath: '/x',
    });
    handlers['agents.dsh.presets.upsert'] = (p) => ({ preset: p.preset });
    const r = await cap(['dsh', 'presets', 'edit', 'coder', '--model', 'm1']);
    assert.equal(r.code, 0, r.err);
    assert.deepEqual(calls[1]!.params, { preset: { id: 'coder', name: 'Coder', model: 'm1', skills: ['a'] } });

    const missing = await cap(['dsh', 'presets', 'edit', 'nope', '--model', 'm1']);
    assert.equal(missing.code, 1);
    assert.match(missing.err, /nope/);
  });

  it('presets default <id> / --clear 调用 setDefault', async () => {
    handlers['agents.dsh.presets.setDefault'] = () => ({ ok: true });
    assert.equal((await cap(['dsh', 'presets', 'default', 'coder'])).code, 0);
    assert.equal((await cap(['dsh', 'presets', 'default', '--clear'])).code, 0);
    assert.deepEqual(calls.map((c) => c.params), [{ id: 'coder' }, { id: '' }]);
  });

  it('plugins enable 调用 setEnabled；失败时输出 log 并返回非零', async () => {
    handlers['agents.dsh.plugins.setEnabled'] = () => ({ ok: true, log: 'enabled ok' });
    const ok = await cap(['dsh', 'plugins', 'enable', 'web-search']);
    assert.equal(ok.code, 0, ok.err);
    assert.deepEqual(calls[0], { key: 'agents.dsh.plugins.setEnabled', params: { name: 'web-search', enabled: true } });
    assert.doesNotMatch(ok.out, /enabled ok/);

    const verbose = await cap(['dsh', 'plugins', 'disable', 'web-search', '--verbose']);
    assert.equal(verbose.code, 0);
    assert.deepEqual(calls[1]!.params, { name: 'web-search', enabled: false });
    assert.match(verbose.out, /enabled ok/);

    handlers['agents.dsh.plugins.install'] = () => ({ ok: false, error: 'npm failed', log: 'E404 not found' });
    const bad = await cap(['dsh', 'plugins', 'install', 'bad-plugin']);
    assert.equal(bad.code, 1);
    assert.match(bad.err, /npm failed/);
    assert.match(bad.err, /E404 not found/);
  });

  it('plugins list / skills list', async () => {
    handlers['agents.dsh.plugins.list'] = () => ({
      profile: 'headless',
      profileDir: '/x/headless',
      plugins: [{ name: 'web-search', version: '1.0.0', enabled: true, source: 'package' }],
    });
    handlers['agents.dsh.skills.list'] = () => ({ skills: [{ name: 'tdd', source: 'workspace', description: 'Test first' }] });
    const p = await cap(['dsh', 'plugins', 'list']);
    assert.equal(p.code, 0, p.err);
    assert.match(p.out, /web-search\s+1\.0\.0\s+yes\s+package/);
    const s = await cap(['dsh', 'skills', 'list', '--workspace', '/ws']);
    assert.equal(s.code, 0, s.err);
    assert.deepEqual(calls[1], { key: 'agents.dsh.skills.list', params: { workspaceRoot: '/ws' } });
    assert.match(s.out, /tdd\s+workspace\s+Test first/);
  });
});

describe('ue dsh update / doctor', () => {
  const plan = (extra: Record<string, unknown>) => ({
    ok: true,
    currentVersion: '0.9.0-beta.3',
    targetVersion: '0.9.0-beta.4',
    channel: 'next',
    upToDate: false,
    updateAvailable: true,
    checkOnly: true,
    slot: 'slot-b',
    installed: false,
    activated: false,
    rollbackHint: 'ue dsh rollback',
    ...extra,
  });

  it('update --check 有更新时退出码 10，已是最新时退出码 0', async () => {
    handlers['agents.dsh.update'] = () => plan({});
    const avail = await cap(['dsh', 'update', '--check']);
    assert.equal(avail.code, 10, avail.err);
    assert.deepEqual(calls[0]!.params, { checkOnly: true });
    assert.match(avail.out, /0\.9\.0-beta\.3 -> 0\.9\.0-beta\.4/);

    const availJson = await cap(['dsh', 'update', '--check', '--json', '--tag', 'next']);
    assert.equal(availJson.code, 10);
    assert.equal(JSON.parse(availJson.out).targetVersion, '0.9.0-beta.4');
    assert.deepEqual(calls[1]!.params, { tag: 'next', checkOnly: true });

    handlers['agents.dsh.update'] = () => plan({ upToDate: true, updateAvailable: false, targetVersion: '0.9.0-beta.3' });
    const latest = await cap(['dsh', 'update', '--check']);
    assert.equal(latest.code, 0, latest.err);
    assert.match(latest.out, /已是最新/);

    const latestFull = await cap(['dsh', 'update', '--yes']);
    assert.equal(latestFull.code, 0);
    assert.match(latestFull.out, /已是最新/);
    assert.equal(calls.filter((c) => !c.params.checkOnly).length, 0, '已是最新时不得发起安装');
  });

  it('update --version 作为取值标志；--yes 激活成功并打印回滚提示', async () => {
    handlers['agents.dsh.update'] = (p) =>
      p.checkOnly ? plan({}) : plan({ checkOnly: false, installed: true, activated: p.activate === true });
    const r = await cap(['dsh', 'update', '--version', '0.9.0-beta.4', '--yes']);
    assert.equal(r.code, 0, r.err);
    assert.deepEqual(calls.map((c) => c.params), [
      { version: '0.9.0-beta.4', checkOnly: true },
      { version: '0.9.0-beta.4', activate: true },
    ]);
    assert.match(r.out, /已激活/);
    assert.match(r.out, /ue dsh rollback/);
  });

  it('update 非 TTY 且未带 --yes：仅安装不激活；TTY 下走 confirm', async () => {
    handlers['agents.dsh.update'] = (p) =>
      p.checkOnly ? plan({}) : plan({ checkOnly: false, installed: true, activated: p.activate === true });
    const r = await cap(['dsh', 'update'], { isTTY: false });
    assert.equal(r.code, 0, r.err);
    assert.equal(calls[1]!.params.activate, false);
    assert.match(r.out, /不激活/);

    calls = [];
    const questions: string[] = [];
    const t = await cap(['dsh', 'update'], {
      isTTY: true,
      confirm: async (q) => {
        questions.push(q);
        return true;
      },
    });
    assert.equal(t.code, 0, t.err);
    assert.equal(questions.length, 1);
    assert.equal(calls[1]!.params.activate, true);
  });

  it('update 失败路径：报告 failedStep，非零退出，仍打印回滚提示', async () => {
    handlers['agents.dsh.update'] = (p) =>
      p.checkOnly
        ? plan({})
        : plan({
            ok: false,
            checkOnly: false,
            installed: true,
            failedStep: 'doctor',
            error: 'doctor checks failed',
            doctor: { ok: false, checks: [{ name: 'profile-load', ok: false, detail: 'bad yaml' }] },
            log: 'npm i done',
          });
    const r = await cap(['dsh', 'update', '--yes']);
    assert.equal(r.code, 1);
    assert.match(r.err, /failedStep=doctor/);
    assert.match(r.err, /\[FAIL\] profile-load\s+bad yaml/);
    assert.match(r.out, /ue dsh rollback/);

    handlers['agents.dsh.update'] = () =>
      plan({ ok: false, upToDate: false, updateAvailable: false, failedStep: 'resolve', error: 'npm view failed' });
    const resolveFail = await cap(['dsh', 'update', '--check']);
    assert.equal(resolveFail.code, 1);
    assert.match(resolveFail.err, /failedStep=resolve/);
  });

  it('doctor 任一检查失败返回非零；全部通过返回 0', async () => {
    handlers['agents.dsh.doctor'] = () => ({
      ok: false,
      checks: [
        { name: 'binary', ok: true },
        { name: 'patch', ok: false, detail: 'missing' },
      ],
    });
    const bad = await cap(['dsh', 'doctor']);
    assert.equal(bad.code, 1);
    assert.match(bad.out, /\[PASS\] binary/);
    assert.match(bad.out, /\[FAIL\] patch\s+missing/);

    handlers['agents.dsh.doctor'] = () => ({ ok: true, checks: [{ name: 'binary', ok: true }] });
    const good = await cap(['dsh', 'doctor', '--json']);
    assert.equal(good.code, 0);
    assert.equal(JSON.parse(good.out).ok, true);
  });

  it('switch / rollback / install / patch 映射', async () => {
    const sw = { ok: true, rolledBack: false, activeSlot: 'slot-b', targetSlot: 'slot-b' };
    handlers['agents.dsh.switchSlot'] = () => sw;
    handlers['agents.dsh.rollback'] = () => ({ ...sw, ok: false, activeSlot: 'slot-a', error: 'other slot unhealthy' });
    handlers['agents.dsh.install'] = (p) => ({
      ok: true, slot: 'slot-b', version: p.version, installedVersion: '1.2.3', activated: false,
      probe: { healthy: true, version: '1.2.3' },
    });
    handlers['agents.dsh.patch.get'] = () => ({ path: '/x/patch.yml', content: 'a: 1\n', hasPresets: true });
    handlers['agents.dsh.patch.reset'] = (p) => ({ path: '/x/patch.yml', content: '', presetsKept: !p.all });

    assert.equal((await cap(['dsh', 'switch', 'slot-b'])).code, 0);
    assert.equal((await cap(['dsh', 'switch', 'slot-c'])).code, 1);
    const rb = await cap(['dsh', 'rollback']);
    assert.equal(rb.code, 1);
    assert.match(rb.err, /other slot unhealthy/);
    const inst = await cap(['dsh', 'install', '1.2.3', '--activate', '--slot', 'slot-b']);
    assert.equal(inst.code, 0, inst.err);
    assert.match(inst.out, /ue dsh rollback/);
    const p = await cap(['dsh', 'patch', 'path']);
    assert.equal(p.out, '/x/patch.yml');
    const reset = await cap(['dsh', 'patch', 'reset', '--all']);
    assert.match(reset.out, /预设已清除/);
    assert.deepEqual(
      calls.filter((c) => c.key !== 'agents.dsh.patch.get').map((c) => [c.key, c.params]),
      [
        ['agents.dsh.switchSlot', { targetSlot: 'slot-b' }],
        ['agents.dsh.rollback', {}],
        ['agents.dsh.install', { version: '1.2.3', slot: 'slot-b', activate: true }],
        ['agents.dsh.patch.reset', { all: true }],
      ]
    );
  });
});

describe('ue dsh exec（本地透传）', () => {
  let dshHome = '';
  before(async () => {
    dshHome = await fs.mkdtemp(path.join(os.tmpdir(), 'ue-dsh-home-'));
    const bin = path.join(dshHome, 'slots', 'slot-b', 'node_modules', '@deepseek-ai', 'dsh', 'lib');
    await fs.mkdir(bin, { recursive: true });
    await fs.writeFile(path.join(bin, 'bin.js'), '// stub\n');
    await fs.writeFile(path.join(dshHome, 'active-slot.json'), JSON.stringify({ activeSlot: 'slot-b' }));
  });
  after(async () => {
    await fs.rm(dshHome, { recursive: true, force: true });
  });

  async function runExec(argv: string[], exitCode: number) {
    const spawned: Array<{ command: string; args: string[]; env: NodeJS.ProcessEnv; stdio: string }> = [];
    const saved = process.env.UNI_DSH_HOME;
    process.env.UNI_DSH_HOME = dshHome;
    try {
      const r = await cap(argv, {
        dshSpawn: async (command, args, options) => {
          spawned.push({ command, args, env: options.env, stdio: options.stdio });
          return exitCode;
        },
      }, false);
      return { ...r, spawned };
    } finally {
      if (saved === undefined) delete process.env.UNI_DSH_HOME;
      else process.env.UNI_DSH_HOME = saved;
    }
  }

  it('前置 --profile headless --patch，设置 DSH_HOME，透传退出码', async () => {
    const r = await runExec(['dsh', 'exec', '--', 'run', '--version', '-p', 'hi'], 3);
    assert.equal(r.code, 3);
    assert.equal(r.spawned.length, 1);
    const s = r.spawned[0]!;
    assert.equal(s.command, process.execPath);
    assert.equal(s.stdio, 'inherit');
    assert.equal(s.env.DSH_HOME, dshHome);
    assert.deepEqual(s.args, [
      path.join(dshHome, 'slots', 'slot-b', 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js'),
      '--profile', 'headless',
      '--patch', path.join(dshHome, 'profiles', 'union-micro-kernel.cordis.patch.yml'),
      'run', '--version', '-p', 'hi',
    ]);
  });

  it('用户显式 --profile 时不再前置；缺失二进制返回 127 且不 spawn', async () => {
    const r = await runExec(['dsh', 'exec', '--profile', 'custom', 'run'], 0);
    assert.equal(r.code, 0);
    assert.deepEqual(r.spawned[0]!.args.slice(1), ['--profile', 'custom', 'run']);

    await fs.writeFile(path.join(dshHome, 'active-slot.json'), JSON.stringify({ activeSlot: 'slot-a' }));
    const missing = await runExec(['dsh', 'exec', '--', 'run'], 0);
    assert.equal(missing.code, 127);
    assert.equal(missing.spawned.length, 0);
    assert.match(missing.err, /未找到 dsh 二进制/);
  });
});
