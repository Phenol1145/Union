import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { startUniEngineServer } from '@uni/uniengine/gateway/server';
import { buildUsage, runCli } from '../dist/cli.js';

const EMOJI_RE = /\p{Extended_Pictographic}/u;

const MOCK_DDG_HTML = `<!doctype html>
<html><body>
  <a class="result__a" href="/l/?uddg=https%3A%2F%2Fexample.com%2Funisearch">UniSearch Docs</a>
  <div class="result__snippet">Observable research browser for Union.</div>
</body></html>`;

const MOCK_PAGE_HTML = `<!doctype html>
<html>
  <head><title>UniSearch Guide</title></head>
  <body><main><h1>UniSearch Guide</h1><p>Readable content for CLI fetch test.</p></main></body>
</html>`;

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

describe('ue CLI - search subcommands', () => {
  let stateDir = '';
  let workspaceRoot = '';
  let running: Awaited<ReturnType<typeof startUniEngineServer>> | null = null;
  const token = 'cli-search-token';

  before(async () => {
    stateDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ue-search-state-'));
    workspaceRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'ue-search-ws-'));

    running = await startUniEngineServer({
      host: '127.0.0.1',
      port: 0,
      workspaceRoot,
      token,
      kernelsDbPath: ':memory:',
      registryPath: path.join(workspaceRoot, '.reg.json'),
      isolated: true,
      webPolicy: {
        transport: async (url) => {
          if (url.startsWith('https://html.duckduckgo.com/html/')) {
            return new Response(MOCK_DDG_HTML, {
              status: 200,
              headers: { 'content-type': 'text/html; charset=utf-8' },
            });
          }
          return new Response(MOCK_PAGE_HTML, {
            status: 200,
            headers: { 'content-type': 'text/html; charset=utf-8' },
          });
        },
      },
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
  });

  it('usage mentions search and browser subcommands and has zero colored emojis', () => {
    const usage = buildUsage('ue');
    assert.ok(usage.includes('ue search <health|query|fetch|events|clip|cdp>'));
    assert.ok(usage.includes('ue browser <status|doctor|start|stop|restart|open <url>|screenshot|extract|help>'));
    assert.equal(EMOJI_RE.test(usage), false);
  });

  it('ue browser help/status/doctor/stop works in --json and human mode without launching a browser', async () => {
    const help = await cap(['browser', 'help']);
    assert.equal(help.code, 0, help.err);
    assert.ok(help.out.includes('ue browser status'));
    assert.ok(help.out.includes('ue browser doctor'));
    assert.equal(EMOJI_RE.test(help.out), false);

    await withEnv({ UNI_STATE_DIR: stateDir, UNI_SERVER_URL: undefined, UNI_SERVER_TOKEN: undefined }, async () => {
      const st = await cap(['browser', 'status', '--json']);
      assert.equal(st.code, 0, st.err);
      const stJson = JSON.parse(st.out) as { running: boolean; viewport: { width: number; height: number } };
      assert.equal(stJson.running, false);
      assert.ok(stJson.viewport.width >= 320);

      const doc = await cap(['browser', 'doctor', '--json']);
      assert.ok(doc.code === 0 || doc.code === 1);
      const docJson = JSON.parse(doc.out) as { ok: boolean; checks: Array<{ name: string; pass: boolean }> };
      assert.ok(Array.isArray(docJson.checks) && docJson.checks.length >= 3);

      const stop = await cap(['browser', 'stop', '--json']);
      assert.equal(stop.code, 0, stop.err);
      const stopJson = JSON.parse(stop.out) as { running: boolean };
      assert.equal(stopJson.running, false);
    });
  });

  it('ue search cdp status/stop works in --json and human mode without launching a browser', async () => {
    await withEnv({ UNI_STATE_DIR: stateDir, UNI_SERVER_URL: undefined, UNI_SERVER_TOKEN: undefined }, async () => {
      const stJsonRes = await cap(['search', 'cdp', 'status', '--json']);
      assert.equal(stJsonRes.code, 0, stJsonRes.err);
      const st = JSON.parse(stJsonRes.out) as {
        running: boolean;
        available: boolean;
        viewport: { width: number; height: number };
      };
      assert.equal(st.running, false);
      assert.equal(typeof st.available, 'boolean');
      assert.ok(st.viewport.width > 0 && st.viewport.height > 0);

      const stHuman = await cap(['search', 'cdp', 'status']);
      assert.equal(stHuman.code, 0, stHuman.err);
      assert.ok(stHuman.out.includes('Browser CDP : STOPPED'));
      assert.equal(EMOJI_RE.test(stHuman.out), false);

      const stopRes = await cap(['search', 'cdp', 'stop', '--json']);
      assert.equal(stopRes.code, 0, stopRes.err);
      assert.equal((JSON.parse(stopRes.out) as { running: boolean }).running, false);
    });
  });

  it('ue search <health|query|fetch|clip|events> works in --json and human mode', async () => {
    await withEnv({ UNI_STATE_DIR: stateDir, UNI_SERVER_URL: undefined, UNI_SERVER_TOKEN: undefined }, async () => {
      const h = await cap(['search', 'health', '--json']);
      assert.equal(h.code, 0, h.err);
      const healthJson = JSON.parse(h.out) as { ok: boolean; engine: string; provider: string };
      assert.equal(healthJson.ok, true);
      assert.equal(healthJson.engine, 'unisearch');

      const q = await cap(['search', 'query', 'unisearch', '--actor', 'agent', '--agent', 'slot-cli-1', '--json']);
      assert.equal(q.code, 0, q.err);
      const qJson = JSON.parse(q.out) as { results: Array<{ title: string; url: string }> };
      assert.equal(qJson.results.length, 1);
      assert.equal(qJson.results[0].url, 'https://example.com/unisearch');

      const f = await cap(['search', 'fetch', 'https://example.com/unisearch', '--mode', 'markdown']);
      assert.equal(f.code, 0, f.err);
      assert.ok(f.out.includes('UniSearch Guide'));
      assert.equal(EMOJI_RE.test(f.out), false);

      const c = await cap([
        'search',
        'clip',
        'https://example.com/unisearch',
        '--title',
        'UniSearch Guide',
        '--tags',
        'research,cli',
        '--actor',
        'agent',
        '--agent',
        'slot-cli-1',
        '--json',
      ]);
      assert.equal(c.code, 0, c.err);
      const cJson = JSON.parse(c.out) as { pointerId: string; title: string };
      assert.ok(cJson.pointerId.startsWith('ptr:'));
      assert.equal(cJson.title, 'UniSearch Guide');

      const ev = await cap(['search', 'events', '--actor', 'agent', '--agent', 'slot-cli-1', '--json']);
      assert.equal(ev.code, 0, ev.err);
      const evJson = JSON.parse(ev.out) as Array<{ kind: string; actor: string; agentSlotId: string }>;
      assert.equal(evJson.length, 2);
      assert.ok(evJson.every((e) => e.actor === 'agent' && e.agentSlotId === 'slot-cli-1'));

      const evHuman = await cap(['search', 'events']);
      assert.equal(evHuman.code, 0, evHuman.err);
      assert.ok(evHuman.out.includes('UniSearch Events'));
      assert.equal(EMOJI_RE.test(evHuman.out), false);
    });
  });
});
