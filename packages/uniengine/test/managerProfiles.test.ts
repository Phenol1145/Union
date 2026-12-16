/**
 * UniManager `.umpp` Project Profile Persistence & UniStorage Workspace Folder Reference Tests
 */
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createEngineKernels, type EngineKernels } from '../dist/kernels/index.js';
import {
  MANAGER_PROFILE_KIND,
  MANAGER_PROFILE_VERSION,
  ManagerSubengine,
  type UniManagerProjectProfile,
} from '../dist/manager/index.js';
import { UniGateway } from '../dist/index.js';
import { mountThinClientNamespaces } from '../dist/gateway/extend.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MANAGER_SRC_DIR = path.resolve(__dirname, '..', 'src', 'manager');
const THIS_TEST_FILE = path.resolve(__dirname, 'managerProfiles.test.ts');
const EMOJI_RE = /\p{Extended_Pictographic}/u;

describe('UniManager .umpp Project Profile Persistence & Workspace Folder Refs', () => {
  let wsRoot = '';
  let kernels: EngineKernels;
  let manager: ManagerSubengine;

  beforeEach(async () => {
    wsRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'unimgr-umpp-'));
    kernels = createEngineKernels({
      dbPath: ':memory:',
      workspaceRoot: wsRoot,
    });
    manager = new ManagerSubengine({
      kernels,
      workspaceRoot: wsRoot,
    });
  });

  afterEach(async () => {
    kernels.dispose();
    await fs.rm(wsRoot, { recursive: true, force: true });
  });

  it('0. static boundary check: zero bare node:fs, zero bare fetch, zero colored Unicode emojis', async () => {
    const files = await fs.readdir(MANAGER_SRC_DIR);
    assert.ok(files.includes('profile.ts'), 'profile.ts must exist in src/manager');
    for (const f of files) {
      if (!f.endsWith('.ts')) continue;
      const src = await fs.readFile(path.join(MANAGER_SRC_DIR, f), 'utf8');
      assert.equal(
        /from\s+['"]node:fs(?:\/promises)?['"]|require\(['"]node:fs/.test(src),
        false,
        `${f} must not import node:fs`
      );
      assert.equal(/\bfetch\s*\(/.test(src), false, `${f} must not call bare fetch`);
      assert.equal(EMOJI_RE.test(src), false, `${f} must not contain colored Unicode emojis`);
    }
    const testSrc = await fs.readFile(THIS_TEST_FILE, 'utf8');
    assert.equal(EMOJI_RE.test(testSrc), false, 'test file must not contain colored Unicode emojis');
  });

  it('1. creates UniManager/<identifier>.umpp on project create and auto-syncs on issue/cycle/module/milestone mutations', async () => {
    const proj = manager.createProject({
      key: 'UNION',
      name: 'Union Core',
      description: 'Unified workspace project',
    });

    const umppAbs = path.join(wsRoot, 'UniManager', 'UNION.umpp');
    const rawInitial = await fs.readFile(umppAbs, 'utf8');
    assert.ok(rawInitial.includes('\n  "kind": "unimanager.project-profile"'), 'must be pretty-printed JSON');

    const initial = JSON.parse(rawInitial) as UniManagerProjectProfile;
    assert.equal(initial.kind, MANAGER_PROFILE_KIND);
    assert.equal(initial.version, MANAGER_PROFILE_VERSION);
    assert.equal(initial.projectId, proj.id);
    assert.equal(initial.identifier, 'UNION');
    assert.equal(initial.name, 'Union Core');
    assert.equal(initial.description, 'Unified workspace project');
    assert.equal(initial.filePath, 'UniManager/UNION.umpp');
    assert.deepEqual(initial.workspaceFolders, []);
    assert.ok(initial.states.length >= 6);
    assert.deepEqual(initial.cycles, []);
    assert.deepEqual(initial.modules, []);
    assert.deepEqual(initial.milestones, []);
    assert.deepEqual(initial.issues, []);

    const cycle = manager.createCycle({
      projectIdOrKey: 'UNION',
      name: 'Sprint 1',
      startDate: '2026-12-01',
      endDate: '2026-12-14',
      status: 'active',
    });
    const mod = manager.createModule({
      projectIdOrKey: 'UNION',
      name: 'Storage Kernel',
      status: 'in-progress',
    });
    const milestone = manager.createMilestone({
      projectIdOrKey: 'UNION',
      name: 'Alpha Freeze',
      targetDate: '2026-12-20',
      status: 'in-progress',
    });
    const issue = manager.createIssue({
      projectIdOrKey: 'UNION',
      title: 'Wire .umpp profile sync',
      stateName: 'In Progress',
      stateGroup: 'started',
      priority: 'high',
      issueType: 'story',
      labels: ['engine', 'profile'],
      assigneeRefs: ['agent:codex'],
      cycleId: cycle.id,
      moduleId: mod.id,
      milestoneId: milestone.id,
    });

    const synced = JSON.parse(await fs.readFile(umppAbs, 'utf8')) as UniManagerProjectProfile;
    assert.equal(synced.cycles.length, 1);
    assert.equal(synced.cycles[0]!.id, cycle.id);
    assert.equal(synced.cycles[0]!.startDate, '2026-12-01');
    assert.equal(synced.cycles[0]!.endDate, '2026-12-14');

    assert.equal(synced.modules.length, 1);
    assert.equal(synced.modules[0]!.name, 'Storage Kernel');

    assert.equal(synced.milestones.length, 1);
    assert.equal(synced.milestones[0]!.title, 'Alpha Freeze');
    assert.equal(synced.milestones[0]!.dueDate, '2026-12-20');

    assert.equal(synced.issues.length, 1);
    assert.equal(synced.issues[0]!.id, issue.id);
    assert.equal(synced.issues[0]!.sequenceId, 1);
    assert.equal(synced.issues[0]!.key, 'UNION-1');
    assert.equal(synced.issues[0]!.stateId, 'in_progress');
    assert.equal(synced.issues[0]!.priority, 'high');
    assert.equal(synced.issues[0]!.issueType, 'story');
    assert.deepEqual(synced.issues[0]!.labels, ['engine', 'profile']);
    assert.deepEqual(synced.issues[0]!.assignees, ['agent:codex']);
    assert.equal(synced.issues[0]!.cycleId, cycle.id);
    assert.equal(synced.issues[0]!.moduleId, mod.id);

    // Bulk update also auto-syncs .umpp
    manager.bulkUpdateIssues({
      issueIdsOrIdentifiers: [issue.identifier],
      patch: { stateName: 'Done', stateGroup: 'completed', issueType: 'bug' },
    });
    const afterBulk = JSON.parse(await fs.readFile(umppAbs, 'utf8')) as UniManagerProjectProfile;
    assert.equal(afterBulk.issues[0]!.stateId, 'done');
    assert.equal(afterBulk.issues[0]!.issueType, 'bug');

    // Deleting issue auto-syncs .umpp
    manager.deleteIssue(issue.identifier);
    const afterDelete = JSON.parse(await fs.readFile(umppAbs, 'utf8')) as UniManagerProjectProfile;
    assert.equal(afterDelete.issues.length, 0);
  });

  it('2. links and unlinks UniStorage workspace:// folder refs in SQLite and syncs .umpp', async () => {
    const proj = manager.createProject({ key: 'STOR', name: 'Storage Ref Project' });

    const linked1 = manager.linkWorkspaceFolder({
      projectId: proj.id,
      physicalId: 'workspace://UniMap',
      absPath: path.join(wsRoot, 'UniMap'),
    });
    assert.equal(linked1.workspaceFolders.length, 1);
    assert.equal(linked1.workspaceFolders[0]!.physicalId, 'workspace://UniMap');
    assert.equal(linked1.workspaceFolders[0]!.label, 'UniMap');

    const linked2 = manager.linkWorkspaceFolder({
      projectId: 'STOR',
      physicalId: 'workspace://mount/ext-1/packages/uniengine',
      absPath: '/tmp/ext-1/packages/uniengine',
      label: 'UniEngine Source',
      mountId: 'ext-1',
      relPath: 'packages/uniengine',
    });
    assert.equal(linked2.workspaceFolders.length, 2);

    // Upserting same physicalId updates metadata without duplicating
    const updated = manager.linkWorkspaceFolder({
      projectId: proj.id,
      physicalId: 'workspace://UniMap',
      label: 'UniMap Workspace',
    });
    assert.equal(updated.workspaceFolders.length, 2);
    assert.equal(
      updated.workspaceFolders.find((f) => f.physicalId === 'workspace://UniMap')?.label,
      'UniMap Workspace'
    );

    // Verify SQLite table rows
    const dbRows = kernels.db.sqlQuery<{ physical_id: string; mount_id: string | null }>(
      'SELECT physical_id, mount_id FROM manager_project_folders WHERE project_id = ? ORDER BY physical_id ASC;',
      [proj.id]
    );
    assert.equal(dbRows.length, 2);
    assert.equal(dbRows[1]!.mount_id, 'ext-1');

    // Verify `.umpp` file on disk matches
    const umppAbs = path.join(wsRoot, 'UniManager', 'STOR.umpp');
    const diskProfile = JSON.parse(await fs.readFile(umppAbs, 'utf8')) as UniManagerProjectProfile;
    assert.equal(diskProfile.workspaceFolders.length, 2);
    assert.equal(diskProfile.workspaceFolders[1]!.relPath, 'packages/uniengine');

    // Unlink one folder
    const unlinked = manager.unlinkWorkspaceFolder({
      projectId: proj.id,
      physicalId: 'workspace://UniMap',
    });
    assert.equal(unlinked.workspaceFolders.length, 1);
    assert.equal(unlinked.workspaceFolders[0]!.physicalId, 'workspace://mount/ext-1/packages/uniengine');

    const diskAfterUnlink = JSON.parse(await fs.readFile(umppAbs, 'utf8')) as UniManagerProjectProfile;
    assert.equal(diskAfterUnlink.workspaceFolders.length, 1);

    // Delete project removes `.umpp` and cascades `manager_project_folders`
    manager.deleteProject(proj.id);
    await assert.rejects(() => fs.access(umppAbs));
    const remainingRows = kernels.db.sqlQuery<{ physical_id: string }>(
      'SELECT physical_id FROM manager_project_folders WHERE project_id = ?;',
      [proj.id]
    );
    assert.equal(remainingRows.length, 0);
  });

  it('3. listProfiles and getProfile include in-store projects and external .umpp files, and mutations stay non-blocking if vault fails', async () => {
    const proj = manager.createProject({ key: 'ALPHA', name: 'Alpha' });

    // Place an external `.umpp` file directly in UniManager/
    const externalProfile: UniManagerProjectProfile = {
      kind: 'unimanager.project-profile',
      version: 1,
      projectId: 'ext-proj-99',
      identifier: 'EXT',
      name: 'External Imported Profile',
      filePath: 'UniManager/EXT.umpp',
      workspaceFolders: [
        {
          physicalId: 'workspace://Docs',
          label: 'Docs',
          addedAt: 1700000000000,
        },
      ],
      states: [],
      cycles: [],
      modules: [],
      milestones: [],
      issues: [],
      updatedAt: 1700000000000,
    };
    kernels.vault.writeTextAtomic('UniManager/EXT.umpp', JSON.stringify(externalProfile, null, 2));

    const listed = manager.listProfiles();
    assert.equal(listed.profiles.length, 2);
    assert.deepEqual(
      listed.profiles.map((p) => p.identifier),
      ['ALPHA', 'EXT']
    );

    const gotAlpha = manager.getProfile(proj.id);
    assert.equal(gotAlpha.filePath, 'UniManager/ALPHA.umpp');
    assert.equal(gotAlpha.profile.identifier, 'ALPHA');

    const gotExt = manager.getProfile('EXT');
    assert.equal(gotExt.filePath, 'UniManager/EXT.umpp');
    assert.equal(gotExt.profile.name, 'External Imported Profile');

    assert.throws(() => manager.getProfile('NONEXISTENT'), /not found/i);

    // Simulate transient vault write failure: mutations must still succeed non-blockingly
    const origWrite = kernels.vault.writeTextAtomic.bind(kernels.vault);
    kernels.vault.writeTextAtomic = () => {
      throw new Error('EACCES simulated vault unavailable');
    };
    try {
      const issue = manager.createIssue({
        projectIdOrKey: 'ALPHA',
        title: 'Created while vault unavailable',
      });
      assert.equal(issue.identifier, 'ALPHA-1');
    } finally {
      kernels.vault.writeTextAtomic = origWrite;
    }
  });

  it('4. Gateway RPCs manager.profiles.* (list, get, sync, linkFolder, unlinkFolder) and WS events', async () => {
    const gwVault = await fs.mkdtemp(path.join(os.tmpdir(), 'unimgr-umpp-gw-'));
    const registryPath = path.join(gwVault, '.reg.json');
    const gateway = await UniGateway.createDefault({
      vaultRoot: gwVault,
      registryPath,
    });
    mountThinClientNamespaces(gateway);

    const events: Array<Record<string, unknown>> = [];
    gateway.onGatewayEvent((ev) => {
      events.push(ev as unknown as Record<string, unknown>);
    });

    const rpc = async <T>(ns: string, method: string, params: Record<string, unknown> = {}): Promise<T> => {
      const res = await gateway.handle({ ns, method, params });
      assert.equal(res.ok, true, `RPC ${ns}.${method} failed: ${JSON.stringify(res.error)}`);
      return res.result as T;
    };

    try {
      const proj = await rpc<{ id: string; key: string }>('manager', 'projectCreate', {
        key: 'GWPRO',
        name: 'Gateway Profile Project',
      });

      const listRes = await rpc<{ profiles: UniManagerProjectProfile[] }>('manager.profiles', 'list', {});
      assert.equal(listRes.profiles.length, 1);
      assert.equal(listRes.profiles[0]!.identifier, 'GWPRO');

      const getRes = await rpc<{ profile: UniManagerProjectProfile; filePath: string }>(
        'manager.profiles',
        'get',
        { identifier: 'GWPRO' }
      );
      assert.equal(getRes.filePath, 'UniManager/GWPRO.umpp');
      assert.equal(getRes.profile.projectId, proj.id);

      const linkRes = await rpc<{
        profile: UniManagerProjectProfile;
        workspaceFolders: UniManagerProjectProfile['workspaceFolders'];
      }>('manager.profiles', 'linkFolder', {
        projectId: proj.id,
        physicalId: 'workspace://UniMap',
        absPath: path.join(gwVault, 'UniMap'),
        label: 'UniMap',
      });
      assert.equal(linkRes.workspaceFolders.length, 1);
      assert.equal(linkRes.profile.workspaceFolders[0]!.physicalId, 'workspace://UniMap');

      const syncRes = await rpc<{ synced: UniManagerProjectProfile[] }>('manager.profiles', 'sync', {
        projectId: proj.id,
      });
      assert.equal(syncRes.synced.length, 1);
      assert.equal(syncRes.synced[0]!.identifier, 'GWPRO');

      const unlinkRes = await rpc<{
        profile: UniManagerProjectProfile;
        workspaceFolders: UniManagerProjectProfile['workspaceFolders'];
      }>('manager.profiles', 'unlinkFolder', {
        projectId: proj.id,
        physicalId: 'workspace://UniMap',
      });
      assert.equal(unlinkRes.workspaceFolders.length, 0);

      // Verify `.umpp` exists in gateway vault
      const diskProfile = JSON.parse(
        await fs.readFile(path.join(gwVault, 'UniManager', 'GWPRO.umpp'), 'utf8')
      ) as UniManagerProjectProfile;
      assert.equal(diskProfile.identifier, 'GWPRO');
      assert.equal(diskProfile.workspaceFolders.length, 0);

      assert.ok(events.some((e) => e.type === 'manager.updated' && e.action === 'profile.folder_linked'));
      assert.ok(events.some((e) => e.type === 'manager.updated' && e.action === 'profile.folder_unlinked'));
      assert.ok(events.some((e) => e.type === 'manager.updated' && e.action === 'profile.synced'));
    } finally {
      await gateway.dispose();
      await fs.rm(gwVault, { recursive: true, force: true });
    }
  });
});
