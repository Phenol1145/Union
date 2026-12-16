import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  DshKernelAdapter,
  DshManager,
  DshSlotManager,
  SessionMetaEngine,
  SessionMetaError,
  UniGateway,
  UniGatewayClient,
  buildDshLlmEnv,
  compareVersions,
  parsePresetSection,
  parseSkillFrontmatter,
  renderPresetSection,
  satisfiesNodeRange,
  splitPatchContent,
} from '../dist/index.js';
import { mountThinClientNamespaces } from '../dist/gateway/extend.js';

async function tmp(prefix: string): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), prefix));
}

/**
 * Mock dsh binary: answers --version, records argv to <dshHome>/argv.log,
 * emulates `plugin --profile headless add|remove <pkg>` against the profile package.json,
 * succeeds on --dump-config, and emits a final NDJSON event for turns.
 */
function mockDshScript(version: string): string {
  return `
import fs from 'node:fs';
import path from 'node:path';
const argv = process.argv.slice(2);
if (argv.includes('--version')) { console.log(${JSON.stringify(version)}); process.exit(0); }
const home = process.env.DSH_HOME;
fs.appendFileSync(path.join(home, 'argv.log'), JSON.stringify({ argv, preset: process.env.UNION_DSH_AGENT_PRESET ?? null }) + '\\n');
if (argv.includes('--dump-config')) { console.log('- id: base'); process.exit(0); }
if (argv[0] === 'plugin') {
  const pkgFile = path.join(home, 'profiles', 'headless', 'package.json');
  const pkg = JSON.parse(fs.readFileSync(pkgFile, 'utf8'));
  const op = argv[3]; const name = argv[4];
  if (name === 'bad-pkg') { console.error('ERR_PNPM_FETCH_404 bad-pkg'); process.exit(1); }
  pkg.dependencies = pkg.dependencies || {};
  if (op === 'add') { pkg.dependencies[name] = '^1.0.0'; pkg.dsh.profile.bundles.push(name); console.log('+ ' + name); }
  if (op === 'remove') { delete pkg.dependencies[name]; pkg.dsh.profile.bundles = pkg.dsh.profile.bundles.filter((b) => b !== name); console.log('- ' + name); }
  fs.writeFileSync(pkgFile, JSON.stringify(pkg, null, 2));
  process.exit(0);
}
console.log(JSON.stringify({ type: 'final', sessionId: 's1', text: 'ok' }));
process.exit(0);
`;
}

async function writeSlot(dshHome: string, slot: 'slot-a' | 'slot-b', version: string, engines?: string): Promise<void> {
  const pkgDir = path.join(dshHome, 'slots', slot, 'node_modules', '@deepseek-ai', 'dsh');
  await fs.mkdir(path.join(pkgDir, 'lib'), { recursive: true });
  await fs.writeFile(
    path.join(pkgDir, 'package.json'),
    JSON.stringify({ name: '@deepseek-ai/dsh', version, type: 'module', ...(engines ? { engines: { node: engines } } : {}) })
  );
  await fs.writeFile(path.join(pkgDir, 'lib', 'bin.js'), mockDshScript(version));
}

async function writeProfile(dshHome: string): Promise<void> {
  const dir = path.join(dshHome, 'profiles', 'headless');
  await fs.mkdir(path.join(dir, 'node_modules', 'dsh-extra'), { recursive: true });
  await fs.writeFile(
    path.join(dir, 'package.json'),
    JSON.stringify({
      name: 'dsh-profile-headless',
      private: true,
      dependencies: { 'dsh-extra': '^0.3.0' },
      dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-headless'] } },
    })
  );
  await fs.writeFile(
    path.join(dir, 'node_modules', 'dsh-extra', 'package.json'),
    JSON.stringify({ name: 'dsh-extra', version: '0.3.2', description: 'Extra tools' })
  );
}

/** Mock npm: `view` prints dist-tags/versions; `install @deepseek-ai/dsh@<v> --prefix <dir>` writes a mock slot. */
async function writeMockNpm(dir: string, opts: { distTags: Record<string, string>; versions: string[]; failInstall?: boolean }): Promise<string> {
  const file = path.join(dir, 'mock-npm.mjs');
  await fs.writeFile(
    file,
    `
import fs from 'node:fs';
import path from 'node:path';
const argv = process.argv.slice(2);
if (argv[0] === 'view') { console.log(JSON.stringify({ 'dist-tags': ${JSON.stringify(opts.distTags)}, versions: ${JSON.stringify(opts.versions)} })); process.exit(0); }
if (argv[0] === 'install') {
  if (${opts.failInstall ? 'true' : 'false'}) { console.error('npm ERR! network'); process.exit(1); }
  const spec = argv[1]; const version = spec.slice(spec.lastIndexOf('@') + 1);
  const prefix = argv[argv.indexOf('--prefix') + 1];
  const pkgDir = path.join(prefix, 'node_modules', '@deepseek-ai', 'dsh');
  fs.mkdirSync(path.join(pkgDir, 'lib'), { recursive: true });
  fs.writeFileSync(path.join(pkgDir, 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh', version, type: 'module' }));
  fs.writeFileSync(path.join(pkgDir, 'lib', 'bin.js'), ${JSON.stringify(mockDshScript('__V__'))}.replace('__V__', version));
  console.log('added 1 package');
  process.exit(0);
}
process.exit(2);
`
  );
  return file;
}

describe('DSH preset / plugin / skill / kernel management', () => {
  it('1. preset section round-trips through the official agent-preset row schema', () => {
    const section = renderPresetSection({
      presets: [
        { id: 'review', name: 'Review', model: 'deepseek-reasoner', plugins: ['@deepseek-ai/dsh-tool-bash'], skills: ['dsh-doc'] },
        { id: 'quick', name: 'Quick' },
      ],
      defaultId: 'review',
    });
    assert.ok(section);
    assert.match(section!, /name: '@deepseek-ai\/dsh-agent-preset'/);
    assert.match(section!, /name: '@deepseek-ai\/dsh-agent-preset-registry'/);
    assert.match(section!, /"plugins":\[\{"id":"dsh-tool-bash-1","name":"@deepseek-ai\/dsh-tool-bash"\}\]/);
    const state = parsePresetSection(section);
    assert.equal(state.defaultId, 'review');
    assert.deepEqual(state.presets.map((p) => p.id), ['review', 'quick']);
    assert.equal(state.presets[0]?.model, 'deepseek-reasoner');
    assert.deepEqual(state.presets[0]?.skills, ['dsh-doc']);
    const content = `${DshSlotManager.BASE_PATCH_YML}\n${section}`;
    const split = splitPatchContent(content);
    assert.equal(split.base, DshSlotManager.BASE_PATCH_YML);
    assert.equal(split.section, section);
    assert.equal(renderPresetSection({ presets: [] }), null);
    assert.ok(compareVersions('0.2.2-rc.10', '0.2.2-rc.9') > 0);
    assert.ok(compareVersions('0.2.2', '0.2.2-rc.9') > 0);
    assert.equal(satisfiesNodeRange('v24.14.1', '>=24.9.0'), true);
    assert.equal(satisfiesNodeRange('v22.1.0', '>=24.9.0'), false);
  });

  it('1b. SKILL.md frontmatter: block scalars, quoted and plain descriptions', async () => {
    const fm = (body: string) => parseSkillFrontmatter(`---\n${body}\n---\n# Title\nbody\n`);
    assert.deepEqual(fm('name: folded\ndescription: >\n  First line\n  continues here.\n\n  Second para.\nlicense: MIT'), {
      name: 'folded',
      description: 'First line continues here. Second para.',
    });
    assert.equal(fm('description: >-\n  Strip chomp\n  folded text.\nname: x').description, 'Strip chomp folded text.');
    assert.equal(fm('description: |\n  Literal one\n  Literal two\n').description, 'Literal one Literal two');
    assert.equal(fm('description: |-\n    deep indent\n    kept\nname: y').description, 'deep indent kept');
    assert.equal(fm('description: "Quoted: with colon # not comment"').description, 'Quoted: with colon # not comment');
    assert.equal(fm('description: \'It\'\'s single\'').description, "It's single");
    assert.equal(fm('description: "multi\n  line quoted"').description, 'multi line quoted');
    assert.equal(fm('name: plain\ndescription: Plain text value').description, 'Plain text value');
    assert.equal(fm('description: Plain wrapped\n  onto next line\nname: z').description, 'Plain wrapped onto next line');
    assert.equal(fm('description: >\nname: empty').description, undefined);
    assert.deepEqual(parseSkillFrontmatter('no frontmatter'), {});

    const agentsHome = await tmp('uni-dshm-fm-');
    const write = async (name: string, desc: string) => {
      await fs.mkdir(path.join(agentsHome, 'skills', name), { recursive: true });
      await fs.writeFile(path.join(agentsHome, 'skills', name, 'SKILL.md'), `---\nname: ${name}\n${desc}\n---\nbody\n`);
    };
    await write('fold', 'description: >\n  Folded skill\n  description.');
    await write('strip', 'description: >-\n  Stripped skill.');
    await write('lit', 'description: |\n  Literal skill\n  text.');
    await write('quoted', 'description: "Quoted skill"');
    await write('plain', 'description: Plain skill');
    const mgr = new DshManager(new DshSlotManager({ dshHome: await tmp('uni-dshm-fmhome-') }), { agentsHome });
    const byName = Object.fromEntries(mgr.listSkills().skills.map((s) => [s.name, s.description]));
    assert.equal(byName.fold, 'Folded skill description.');
    assert.equal(byName.strip, 'Stripped skill.');
    assert.equal(byName.lit, 'Literal skill text.');
    assert.equal(byName.quoted, 'Quoted skill');
    assert.equal(byName.plain, 'Plain skill');
  });

  it('2. Gateway agents.dsh.presets/plugins/skills RPCs over an isolated dshHome', async () => {
    const vaultRoot = await tmp('uni-dshm-vault-');
    const dshHome = await tmp('uni-dshm-home-');
    const agentsHome = await tmp('uni-dshm-agents-');
    const savedAgents = process.env.DSH_AGENTS_HOME;
    process.env.DSH_AGENTS_HOME = agentsHome;
    await writeSlot(dshHome, 'slot-a', '0.2.2-rc.5');
    await writeProfile(dshHome);
    await fs.mkdir(path.join(agentsHome, 'skills', 'paper-reader'), { recursive: true });
    await fs.writeFile(
      path.join(agentsHome, 'skills', 'paper-reader', 'SKILL.md'),
      '---\nname: paper-reader\ndescription: "Read papers"\n---\nbody\n'
    );
    const gateway = await UniGateway.createDefault({ vaultRoot, kernelsDbPath: ':memory:' });
    const engine = new SessionMetaEngine(gateway.services.kernels!, {
      defaultStepDelayMs: 10,
      dshSlotManager: new DshSlotManager({ dshHome }),
    });
    gateway.services.sessionMeta = engine;
    mountThinClientNamespaces(gateway);
    const client = new UniGatewayClient((req) => gateway.handle(req));
    const call = <T>(ns: string, method: string, params: Record<string, unknown> = {}) =>
      client.call<T>(ns, method, params);
    try {
      // presets CRUD (default-union built-in fallback is always present)
      const empty = await call<{ presets: Array<{ id: string; builtin?: boolean }>; defaultId?: string }>(
        'agents.dsh.presets',
        'list'
      );
      assert.deepEqual(empty.presets.map((p) => p.id), ['default-union']);
      assert.equal(empty.presets[0]?.builtin, true);
      assert.equal(empty.defaultId, 'default-union');

      const up = await call<{ preset: { id: string; name: string; plugins?: string[] } }>('agents.dsh.presets', 'upsert', {
        preset: { id: 'review', name: 'Review', model: 'deepseek-reasoner', plugins: 'dsh-extra, dsh-extra', skills: ['paper-reader'] },
      });
      assert.deepEqual(up.preset.plugins, ['dsh-extra']);
      await call('agents.dsh.presets', 'upsert', { preset: { id: 'quick', name: 'Quick' } });
      await assert.rejects(
        () => call('agents.dsh.presets', 'upsert', { preset: { id: 'Bad Id' } }),
        (e: unknown) => (e as { code?: string }).code === 'INVALID_PARAMS'
      );
      await call('agents.dsh.presets', 'setDefault', { id: 'review' });
      await assert.rejects(
        () => call('agents.dsh.presets', 'setDefault', { id: 'missing' }),
        (e: unknown) => (e as { code?: string }).code === 'NOT_FOUND'
      );
      const listed = await call<{ presets: Array<{ id: string }>; defaultId?: string; patchPath: string }>(
        'agents.dsh.presets',
        'list'
      );
      assert.deepEqual(listed.presets.map((p) => p.id), ['default-union', 'review', 'quick']);
      assert.equal(listed.defaultId, 'review');
      const patchText = await fs.readFile(listed.patchPath, 'utf8');
      assert.ok(patchText.startsWith(DshSlotManager.BASE_PATCH_YML), 'whitelist base preserved');
      assert.match(patchText, /- id: preset-review/);

      // getStatus/ensureUnionProfilePatch must not wipe presets
      engine.getDshStatus();
      const again = await call<{ presets: unknown[] }>('agents.dsh.presets', 'list');
      assert.equal(again.presets.length, 3);

      // patch get/reset
      const patch = await call<{ hasPresets: boolean }>('agents.dsh.patch', 'get');
      assert.equal(patch.hasPresets, true);
      const reset = await call<{ presetsKept: boolean }>('agents.dsh.patch', 'reset', {});
      assert.equal(reset.presetsKept, true);

      // presetId flows into session creation (explicit + default)
      const { epoch: e1 } = engine.spawnSlot({ name: 'With default' });
      assert.equal(e1.spec.presetId, 'review');
      assert.equal(e1.spec.model.modelId, 'deepseek-reasoner');
      assert.deepEqual(e1.spec.env.skills, ['paper-reader']);
      const spawned = await call<{ epoch: { spec: { presetId?: string } } }>('agents', 'metaSpawnSlot', {
        name: 'Quick one',
        presetId: 'quick',
      });
      assert.equal(spawned.epoch.spec.presetId, 'quick');
      assert.throws(
        () => engine.spawnSlot({ name: 'x', presetId: 'nope' }),
        (e: unknown) => e instanceof SessionMetaError && e.code === 'INVALID_PARAMS'
      );

      // delete clears custom default -> falls back to default-union
      await call('agents.dsh.presets', 'delete', { id: 'review' });
      const afterDel = await call<{ presets: Array<{ id: string }>; defaultId?: string }>(
        'agents.dsh.presets',
        'list'
      );
      assert.deepEqual(afterDel.presets.map((p) => p.id), ['default-union', 'quick']);
      assert.equal(afterDel.defaultId, 'default-union');
      const { epoch: e2 } = engine.spawnSlot({ name: 'Fallback default' });
      assert.equal(e2.spec.presetId, 'default-union');
      // default-union cannot be deleted
      await assert.rejects(
        () => call('agents.dsh.presets', 'delete', { id: 'default-union' }),
        (e: unknown) => (e as { code?: string }).code === 'INVALID_PARAMS'
      );

      // plugins
      const plugins = await call<{ profile: string; plugins: Array<{ name: string; enabled: boolean; source: string; version?: string; description?: string }> }>(
        'agents.dsh.plugins',
        'list'
      );
      assert.equal(plugins.profile, 'headless');
      const extra = plugins.plugins.find((p) => p.name === 'dsh-extra');
      assert.deepEqual(
        { enabled: extra?.enabled, source: extra?.source, version: extra?.version, description: extra?.description },
        { enabled: false, source: 'package', version: '0.3.2', description: 'Extra tools' }
      );
      assert.equal(plugins.plugins.find((p) => p.name === '@deepseek-ai/dsh-base')?.source, 'bundle');

      const en = await call<{ ok: boolean }>('agents.dsh.plugins', 'setEnabled', { name: 'dsh-extra', enabled: true });
      assert.equal(en.ok, true);
      const pkg = JSON.parse(await fs.readFile(path.join(dshHome, 'profiles', 'headless', 'package.json'), 'utf8'));
      assert.deepEqual(pkg.dsh.profile.bundles, ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-headless', 'dsh-extra']);
      await assert.rejects(
        () => call('agents.dsh.plugins', 'setEnabled', { name: '@deepseek-ai/dsh-base', enabled: false }),
        (e: unknown) => (e as { code?: string }).code === 'INVALID_PARAMS'
      );

      const inst = await call<{ ok: boolean; log?: string }>('agents.dsh.plugins', 'install', { spec: 'dsh-new@1.0.0' });
      assert.equal(inst.ok, true);
      assert.match(inst.log ?? '', /\+ dsh-new@1.0.0/);
      const argvLog = await fs.readFile(path.join(dshHome, 'argv.log'), 'utf8');
      assert.match(argvLog, /"plugin","--profile","headless","add","dsh-new@1.0.0"/);
      const bad = await call<{ ok: boolean; log?: string; error?: string }>('agents.dsh.plugins', 'install', { spec: 'bad-pkg' });
      assert.equal(bad.ok, false);
      assert.match(bad.log ?? '', /ERR_PNPM_FETCH_404/);
      await assert.rejects(
        () => call('agents.dsh.plugins', 'install', { spec: '--registry=evil' }),
        (e: unknown) => (e as { code?: string }).code === 'INVALID_PARAMS'
      );
      const rm = await call<{ ok: boolean }>('agents.dsh.plugins', 'remove', { name: 'dsh-new@1.0.0' });
      assert.equal(rm.ok, true);

      // skills
      const skills = await call<{ skills: Array<{ name: string; description?: string; source: string }> }>(
        'agents.dsh.skills',
        'list'
      );
      const reader = skills.skills.find((s) => s.name === 'paper-reader');
      assert.equal(reader?.description, 'Read papers');
      assert.equal(reader?.source, 'agents');

      // status / doctor
      const status = await call<{ activeSlot: string; patchPath: string }>('agents.dsh', 'status');
      assert.equal(status.activeSlot, 'slot-a');
      assert.ok(status.patchPath.endsWith('union-micro-kernel.cordis.patch.yml'));
      const doc = await call<{ ok: boolean; checks: Array<{ name: string; ok: boolean }> }>('agents.dsh', 'doctor');
      assert.equal(doc.ok, true, JSON.stringify(doc.checks));
      assert.ok(doc.checks.some((c) => c.name === 'dump-config' && c.ok));
    } finally {
      if (savedAgents === undefined) delete process.env.DSH_AGENTS_HOME;
      else process.env.DSH_AGENTS_HOME = savedAgents;
      await engine.dispose();
      await gateway.dispose();
      await fs.rm(vaultRoot, { recursive: true, force: true });
      await fs.rm(dshHome, { recursive: true, force: true });
      await fs.rm(agentsHome, { recursive: true, force: true });
    }
  });

  it('3. executeTurn applies the preset plugin overlay patch and identity', async () => {
    const dshHome = await tmp('uni-dshm-turn-');
    try {
      await writeSlot(dshHome, 'slot-a', '0.2.2-rc.5');
      const slots = new DshSlotManager({ dshHome });
      new DshManager(slots).upsertPreset({ id: 'review', name: 'Review', plugins: ['@deepseek-ai/dsh-tool-bash'] });
      const adapter = new DshKernelAdapter(slots);
      const res = await adapter.executeTurn({
        prompt: 'hi',
        presetId: 'review',
        spec: { model: { provider: 'deepseek', modelId: 'deepseek-chat' } },
      });
      assert.equal(res.text, 'ok');
      const lines = (await fs.readFile(path.join(dshHome, 'argv.log'), 'utf8')).trim().split('\n');
      const last = JSON.parse(lines[lines.length - 1]!) as { argv: string[]; preset: string | null };
      assert.equal(last.preset, 'review');
      const patches = last.argv.flatMap((a, i) => (a === '--patch' ? [last.argv[i + 1]] : []));
      assert.equal(patches.length, 2);
      const overlay = await fs.readFile(patches[1]!, 'utf8');
      assert.match(overlay, /- id: union-preset-review-dsh-tool-bash-1\n\s+name: "@deepseek-ai\/dsh-tool-bash"/);
      await assert.rejects(
        () => adapter.executeTurn({ prompt: 'x', presetId: 'missing', spec: { model: { provider: 'd', modelId: 'm' } } }),
        /preset not found/
      );
    } finally {
      await fs.rm(dshHome, { recursive: true, force: true });
    }
  });

  it('4. install / update / rollback with mocked npm (inactive slot only)', async () => {
    const dshHome = await tmp('uni-dshm-upd-');
    const saved = process.env.UNI_DSH_NPM_BIN;
    try {
      await writeSlot(dshHome, 'slot-a', '0.2.2-rc.5');
      await writeProfile(dshHome);
      const slots = new DshSlotManager({ dshHome });
      const npm = await writeMockNpm(dshHome, {
        distTags: { latest: '0.2.1', next: '0.2.2-rc.7' },
        versions: ['0.2.1', '0.2.2-rc.5', '0.2.2-rc.6', '0.2.2-rc.7'],
      });
      process.env.UNI_DSH_NPM_BIN = npm;
      const mgr = new DshManager(slots);

      await assert.rejects(() => mgr.install({ version: '0.2.2-rc.6', slot: 'slot-a' }), /活跃槽位/);

      const check = await mgr.update({ checkOnly: true });
      assert.equal(check.ok, true);
      assert.equal(check.channel, 'next');
      assert.equal(check.targetVersion, '0.2.2-rc.7');
      assert.equal(check.updateAvailable, true);
      assert.equal(check.installed, false);
      assert.equal(slots.readActiveSlotId(), 'slot-a');

      const upd = await mgr.update({ activate: true });
      assert.equal(upd.ok, true, JSON.stringify({ step: upd.failedStep, err: upd.error, doctor: upd.doctor }));
      assert.equal(upd.slot, 'slot-b');
      assert.equal(upd.activated, true);
      assert.equal(slots.readActiveSlotId(), 'slot-b');
      assert.equal(upd.rollbackHint, 'ue dsh rollback');

      const same = await mgr.update({});
      assert.equal(same.upToDate, true);
      assert.equal(same.installed, false);

      const rb = mgr.rollback();
      assert.equal(rb.ok, true);
      assert.equal(slots.readActiveSlotId(), 'slot-a');

      // install failure keeps the active slot untouched
      process.env.UNI_DSH_NPM_BIN = await writeMockNpm(path.join(dshHome, 'slots'), {
        distTags: { latest: '0.3.0' },
        versions: ['0.3.0'],
        failInstall: true,
      });
      const fail = await mgr.update({ tag: 'latest', activate: true });
      assert.equal(fail.ok, false);
      assert.equal(fail.failedStep, 'install');
      assert.equal(slots.readActiveSlotId(), 'slot-a');
      const missingTag = await mgr.update({ tag: 'beta' });
      assert.equal(missingTag.failedStep, 'resolve');
    } finally {
      if (saved === undefined) delete process.env.UNI_DSH_NPM_BIN;
      else process.env.UNI_DSH_NPM_BIN = saved;
      await fs.rm(dshHome, { recursive: true, force: true });
    }
  });

  it('5. official @deepseek-ai/dsh-llm* adapter discovery, llmEnv forwarding without leaking secrets, and SessionMetaEngine DSH/WebKernel fallback', async () => {
    const dshHome = await tmp('uni-dshm-llm-');
    const brokenDshHome = await tmp('uni-dshm-broken-');
    const vaultRoot = await tmp('uni-dshm-llm-vault-');
    try {
      await writeSlot(dshHome, 'slot-a', '0.2.2-rc.5');
      await writeProfile(dshHome);

      // Provision official DSH LLM adapter packages in active slot
      const scopeDir = path.join(dshHome, 'slots', 'slot-a', 'node_modules', '@deepseek-ai');
      const officialPkgs: Array<{ dir: string; description: string }> = [
        { dir: 'dsh-llm', description: 'Provider-neutral LLM service interface' },
        { dir: 'dsh-llm-deepseek', description: 'DeepSeek Messages adapter' },
        { dir: 'dsh-llm-deepseek-api-key', description: 'DeepSeek API key provider' },
        { dir: 'dsh-llm-deepseek-account', description: 'DeepSeek account provider' },
        { dir: 'dsh-llm-pi-ai', description: 'Pi-AI multi-provider LLM adapter' },
        { dir: 'dsh-llm-retry', description: 'Provider-routed LLM request retry policy' },
        { dir: 'dsh-llm-mock-server', description: 'Test mock server (excluded)' },
      ];
      for (const p of officialPkgs) {
        const dir = path.join(scopeDir, p.dir);
        await fs.mkdir(dir, { recursive: true });
        await fs.writeFile(
          path.join(dir, 'package.json'),
          JSON.stringify({ name: `@deepseek-ai/${p.dir}`, version: '0.2.2-rc.5', description: p.description })
        );
      }

      const slots = new DshSlotManager({ dshHome });
      slots.ensureUnionProfilePatch();
      const mgr = new DshManager(slots);
      const listed = mgr.listPlugins();

      const base = listed.plugins.find((p) => p.name === '@deepseek-ai/dsh-base');
      assert.equal(base?.official, true);
      assert.equal(base?.category, 'core');
      assert.ok(base?.children?.includes('@deepseek-ai/dsh-llm-deepseek-api-key'));
      assert.ok(base?.children?.includes('@deepseek-ai/dsh-llm-pi-ai'));

      for (const activeName of [
        '@deepseek-ai/dsh-llm',
        '@deepseek-ai/dsh-llm-deepseek',
        '@deepseek-ai/dsh-llm-deepseek-api-key',
        '@deepseek-ai/dsh-llm-pi-ai',
        '@deepseek-ai/dsh-llm-retry',
      ]) {
        const entry = listed.plugins.find((p) => p.name === activeName);
        assert.ok(entry, `expected ${activeName} in listPlugins()`);
        assert.equal(entry!.enabled, true);
        assert.equal(entry!.official, true);
        assert.equal(entry!.category, 'llm-adapter');
        assert.equal(entry!.source, 'bundle');
        assert.equal(entry!.version, '0.2.2-rc.5');
      }

      // dsh-llm-deepseek-account is disabled by union-micro-kernel patch (`deepseek-account: disabled`)
      const acct = listed.plugins.find((p) => p.name === '@deepseek-ai/dsh-llm-deepseek-account');
      assert.ok(acct);
      assert.equal(acct!.enabled, false);
      assert.equal(acct!.official, true);
      assert.equal(acct!.category, 'llm-adapter');

      // test mock package is excluded
      assert.equal(listed.plugins.find((p) => p.name === '@deepseek-ai/dsh-llm-mock-server'), undefined);

      // buildDshLlmEnv maps provider credentials + base URLs + explicit llmEnv cleanly
      assert.deepEqual(
        buildDshLlmEnv({
          provider: 'anthropic',
          modelId: 'claude-3-7-sonnet',
          baseUrl: 'https://proxy.anthropic.local',
          apiKey: 'sk-ant-secret-1234',
        }),
        {
          ANTHROPIC_API_KEY: 'sk-ant-secret-1234',
          ANTHROPIC_BASE_URL: 'https://proxy.anthropic.local',
          DSH_MODEL: 'anthropic/claude-3-7-sonnet',
        }
      );

      // Custom mock dsh binary that checks env vars (without printing raw secrets) and tests secret redaction on error
      const binFile = path.join(scopeDir, 'dsh', 'lib', 'bin.js');
      await fs.writeFile(
        binFile,
        `
const argv = process.argv.slice(2);
if (argv.includes('--version')) { console.log('0.2.2-rc.5'); process.exit(0); }
const prompt = argv[argv.length - 1] || '';
if (prompt.includes('FORCE_FAIL_WITH_SECRET')) {
  console.error('upstream auth error for key ' + (process.env.OPENAI_API_KEY || ''));
  process.exit(1);
}
const summary = {
  hasDeepSeekKey: process.env.DEEPSEEK_API_KEY === 'sk-ds-test-9999',
  hasOpenAiKey: process.env.OPENAI_API_KEY === 'sk-oai-test-8888',
  openaiBase: process.env.OPENAI_BASE_URL || null,
  anthropicBase: process.env.ANTHROPIC_BASE_URL || null,
  dshModel: process.env.DSH_MODEL || null,
};
console.log(JSON.stringify({ type: 'final', sessionId: 'sess-llm-1', text: 'env:' + JSON.stringify(summary) }));
process.exit(0);
`
      );

      const adapter = new DshKernelAdapter(slots);
      const turn = await adapter.executeTurn({
        prompt: 'hello official llm adapters',
        spec: { model: { provider: 'openai', modelId: 'gpt-4o' } },
        llmConfig: {
          provider: 'openai',
          model: 'gpt-4o',
          baseUrl: 'https://api.openai.example/v1',
          apiKey: 'sk-oai-test-8888',
        },
        llmEnv: {
          DEEPSEEK_API_KEY: 'sk-ds-test-9999',
          ANTHROPIC_BASE_URL: 'https://api.anthropic.example',
        },
      });
      assert.ok(turn.text.startsWith('env:'));
      const parsedSummary = JSON.parse(turn.text.slice(4)) as Record<string, unknown>;
      assert.deepEqual(parsedSummary, {
        hasDeepSeekKey: true,
        hasOpenAiKey: true,
        openaiBase: 'https://api.openai.example/v1',
        anthropicBase: 'https://api.anthropic.example',
        dshModel: 'openai/gpt-4o',
      });

      // Secret redaction: even if subprocess stderr echoes API key, error must not leak it
      await assert.rejects(
        () =>
          adapter.executeTurn({
            prompt: 'FORCE_FAIL_WITH_SECRET',
            spec: { model: { provider: 'openai', modelId: 'gpt-4o' } },
            llmConfig: {
              provider: 'openai',
              apiKey: 'sk-oai-super-secret-7777',
            },
          }),
        (err: unknown) => {
          const msg = err instanceof Error ? err.message : String(err);
          assert.ok(msg.includes('[REDACTED]'), `expected redacted error, got: ${msg}`);
          assert.ok(!msg.includes('sk-oai-super-secret-7777'), 'raw API key must not leak in error');
          return true;
        }
      );

      // SessionMetaEngine: healthy dshAdapter handles turn natively with resolved llmEnv
      const gateway = await UniGateway.createDefault({ vaultRoot, kernelsDbPath: ':memory:' });
      let healthyEngine: SessionMetaEngine | undefined;
      let fallbackEngine: SessionMetaEngine | undefined;
      try {
        healthyEngine = new SessionMetaEngine(gateway.services.kernels!, {
          mockMode: false,
          dshSlotManager: slots,
          dshAdapter: adapter,
        });
        const { slot: sHealthy } = healthyEngine.spawnSlot({
          name: 'DSH Native',
          spec: { model: { provider: 'openai', modelId: 'gpt-4o' } },
        });
        const resHealthy = await healthyEngine.deliver(sHealthy.slotId, {
          content: 'run via dsh',
          awaitRun: true,
          llmConfig: {
            provider: 'openai',
            model: 'gpt-4o',
            baseUrl: 'https://api.openai.example/v1',
            apiKey: 'sk-oai-test-8888',
          },
        });
        const lastHealthyMsg = resHealthy.activeEpoch.messages.find((m) => m.role === 'assistant');
        assert.ok(lastHealthyMsg?.content.includes('"hasOpenAiKey":true'), `got: ${lastHealthyMsg?.content}`);
        assert.ok(lastHealthyMsg?.content.includes('"dshModel":"openai/gpt-4o"'), `got: ${lastHealthyMsg?.content}`);

        // SessionMetaEngine: unhealthy dshAdapter falls back to WebKernel direct HTTP LLM
        const brokenSlots = new DshSlotManager({ dshHome: brokenDshHome });
        const brokenAdapter = new DshKernelAdapter(brokenSlots);
        let webKernelCalls = 0;
        fallbackEngine = new SessionMetaEngine(gateway.services.kernels!, {
          mockMode: false,
          dshSlotManager: brokenSlots,
          dshAdapter: brokenAdapter,
          llmTransport: async () => {
            webKernelCalls += 1;
            return new Response(
              JSON.stringify({
                choices: [{ message: { content: 'fallback from WebKernel' } }],
              }),
              {
                status: 200,
                headers: { 'content-type': 'application/json' },
              }
            );
          },
        });
        const { slot: sFallback } = fallbackEngine.spawnSlot({
          name: 'WebKernel Fallback',
          spec: { model: { provider: 'openai', modelId: 'gpt-4o' } },
        });
        const resFallback = await fallbackEngine.deliver(sFallback.slotId, {
          content: 'run via fallback',
          awaitRun: true,
          llmConfig: {
            provider: 'openai',
            model: 'gpt-4o',
            baseUrl: 'https://api.openai.example/v1',
            apiKey: 'sk-oai-test-8888',
          },
        });
        assert.equal(webKernelCalls, 1);
        const lastFallbackMsg = resFallback.activeEpoch.messages.find((m) => m.role === 'assistant');
        assert.equal(lastFallbackMsg?.content, 'fallback from WebKernel');
      } finally {
        await healthyEngine?.dispose();
        await fallbackEngine?.dispose();
        await gateway.dispose();
      }
    } finally {
      await fs.rm(dshHome, { recursive: true, force: true });
      await fs.rm(brokenDshHome, { recursive: true, force: true });
      await fs.rm(vaultRoot, { recursive: true, force: true });
    }
  });
});
