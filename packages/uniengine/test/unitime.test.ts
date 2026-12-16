import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  CLOSURE_PLUGIN_EXTENSIONS,
  DbKernel,
  GatewayClientError,
  PointerKernel,
  TimeSubengine,
  TimeSubengineError,
  UNITIME_ISSUES_DIR,
  UNITIME_PLANS_DIR,
  UniGateway,
  UniGatewayClient,
  VaultKernel,
  initProjectClosure,
  resolveProjectClosure,
  type UniTimeIssueFileV1,
  type UniTimePlanFileV1,
} from '../dist/index.js';

function createClock(startMs = Date.UTC(2026, 5, 1, 9, 0, 0)) {
  let now = startMs;
  return {
    now: () => now,
    advanceSec: (sec: number) => {
      now += sec * 1000;
      return now;
    },
    set: (ms: number) => {
      now = ms;
    },
  };
}

describe('UniTime TimeSubengine', () => {
  it('seeds 3 built-in TimeTables and starter activity tree once without resurrecting deleted builtins', () => {
    const db = new DbKernel({ path: ':memory:' });
    const clock = createClock();
    const engine1 = new TimeSubengine({ db, now: clock.now });

    const { timetables } = engine1.listTimeTables();
    assert.equal(timetables.length, 3);
    const ids = timetables.map((t) => t.id).sort();
    assert.deepEqual(ids, ['classic-pomodoro', 'deep-work-90', 'study-flow']);

    const pomo = timetables.find((t) => t.id === 'classic-pomodoro')!;
    assert.equal(pomo.segments.length, 8);
    assert.equal(pomo.builtin, true);

    const { tree } = engine1.getActivityTree();
    assert.equal(tree.length, 1);
    assert.equal(tree[0].name, '学习');
    assert.equal(tree[0].children.length, 3);
    const defaultBucket = tree[0].children.find((c) => c.isDefaultBucket);
    assert.ok(defaultBucket);
    assert.equal(defaultBucket.name, '非归类');
    assert.equal(tree[0].defaultChildId, defaultBucket.id);

    // Delete a builtin timetable and re-instantiate engine on the same DB
    engine1.deleteTimeTable('deep-work-90');
    const engine2 = new TimeSubengine({ db, now: clock.now });
    const afterRestart = engine2.listTimeTables().timetables.map((t) => t.id).sort();
    assert.deepEqual(afterRestart, ['classic-pomodoro', 'study-flow']);

    db.close();
  });

  it('Invariant A: creating first child under a leaf auto-creates 非归类 bucket and migrates existing entries + active session', () => {
    const db = new DbKernel({ path: ':memory:' });
    const clock = createClock();
    const engine = new TimeSubengine({ db, now: clock.now });

    // Create a brand new leaf activity
    const { activity: writing, createdDefaultBucket: b0 } = engine.createActivity({
      name: '写作',
      color: '#10b981',
    });
    assert.equal(b0, null);
    assert.equal(writing.defaultChildId, null);

    // Log a completed entry directly on the leaf
    engine.clockStart({ mode: 'free', activityId: writing.id, note: '草稿一' });
    clock.advanceSec(120);
    const stopRes = engine.clockStop();
    assert.ok(stopRes.entry);
    assert.equal(stopRes.entry.activityId, writing.id);
    assert.equal(stopRes.entry.durationSec, 120);

    // Start another active session directly on the leaf
    engine.clockStart({ mode: 'free', activityId: writing.id });
    clock.advanceSec(30);

    // Now add the FIRST explicit child under '写作'
    const { activity: paper, createdDefaultBucket: bucket } = engine.createActivity({
      name: '论文',
      parentId: writing.id,
    });
    assert.ok(bucket);
    assert.equal(bucket.name, '非归类');
    assert.equal(bucket.isDefaultBucket, true);
    assert.equal(bucket.sortOrder, 0);
    assert.equal(paper.sortOrder, 1);
    assert.equal(paper.isDefaultBucket, false);

    // Verify existing entry was migrated from '写作' to '非归类'
    const { entries } = engine.listEntries({ activityId: bucket.id });
    assert.equal(entries.length, 1);
    assert.equal(entries[0].activityId, bucket.id);
    assert.equal(entries[0].durationSec, 120);

    // Verify active session's resolvedActivityId was also migrated to '非归类'
    const { active } = engine.clockStatus();
    assert.ok(active);
    assert.equal(active.requestedActivityId, writing.id);
    assert.equal(active.resolvedActivityId, bucket.id);
    assert.deepEqual(active.resolvedPathNames, ['写作', '非归类']);

    // Adding a second child does NOT create another default bucket
    const { activity: blog, createdDefaultBucket: b2 } = engine.createActivity({
      name: '博客',
      parentId: writing.id,
    });
    assert.equal(b2, null);
    assert.equal(blog.sortOrder, 2);

    db.close();
  });

  it('Invariant B: recursive parent timing routing & bottom-up tree aggregation', () => {
    const db = new DbKernel({ path: ':memory:' });
    const clock = createClock();
    const engine = new TimeSubengine({ db, now: clock.now });

    // Build 3-level hierarchy: 科研 -> [非归类(default), 实验] -> 实验 has [非归类(default), 消融]
    const { activity: research } = engine.createActivity({ name: '科研' });
    const { activity: exp, createdDefaultBucket: researchBucket } = engine.createActivity({
      name: '实验',
      parentId: research.id,
    });
    assert.ok(researchBucket);

    // Rebind 科研's default child to 实验
    engine.setDefaultChild(research.id, exp.id);

    // Add child under 实验 -> auto-creates 实验/非归类 as default
    const { activity: ablation, createdDefaultBucket: expBucket } = engine.createActivity({
      name: '消融',
      parentId: exp.id,
    });
    assert.ok(expBucket);

    // Start timing on top-level 科研 -> should recursively route to 科研 -> 实验 -> 非归类
    const started = engine.clockStart({ mode: 'free', activityId: research.id });
    assert.equal(started.active.requestedActivityId, research.id);
    assert.equal(started.active.resolvedActivityId, expBucket.id);
    assert.deepEqual(started.active.resolvedPathNames, ['科研', '实验', '非归类']);
    clock.advanceSec(60);
    const stopped1 = engine.clockStop();
    assert.equal(stopped1.entry?.activityId, expBucket.id);

    // Time directly on 消融
    engine.clockStart({ mode: 'free', activityId: ablation.id });
    clock.advanceSec(40);
    engine.clockStop();

    // Time on 科研/非归类
    engine.clockStart({ mode: 'free', activityId: researchBucket.id });
    clock.advanceSec(20);
    engine.clockStop();

    // Verify bottom-up aggregation
    const { tree } = engine.getActivityTree();
    const resNode = tree.find((n) => n.id === research.id)!;
    assert.equal(resNode.ownTotalSec, 0);
    assert.equal(resNode.totalSec, 120);
    assert.equal(resNode.todaySec, 120);
    assert.equal(resNode.sessionCount, 3);

    const expNode = resNode.children.find((c) => c.id === exp.id)!;
    assert.equal(expNode.ownTotalSec, 0);
    assert.equal(expNode.totalSec, 100);
    assert.equal(expNode.sessionCount, 2);

    const expBucketNode = expNode.children.find((c) => c.id === expBucket.id)!;
    assert.equal(expBucketNode.ownTotalSec, 60);
    assert.equal(expBucketNode.totalSec, 60);

    const ablationNode = expNode.children.find((c) => c.id === ablation.id)!;
    assert.equal(ablationNode.ownTotalSec, 40);

    db.close();
  });

  it('Invariant C: default bucket is renamable, protected from deletion until rebound, and cascade delete clears active clock', () => {
    const db = new DbKernel({ path: ':memory:' });
    const clock = createClock();
    const engine = new TimeSubengine({ db, now: clock.now });

    const { activity: proj } = engine.createActivity({ name: '工程' });
    const { activity: backend, createdDefaultBucket: bucket } = engine.createActivity({
      name: '后端',
      parentId: proj.id,
    });
    assert.ok(bucket);

    // Rename default bucket
    const { activity: renamed } = engine.updateActivity({
      id: bucket.id,
      name: '杂项开发',
    });
    assert.equal(renamed.name, '杂项开发');
    assert.equal(renamed.isDefaultBucket, true);

    // Deleting current default child MUST throw the exact conflict error
    assert.throws(
      () => engine.deleteActivity(bucket.id),
      (err: unknown) =>
        err instanceof TimeSubengineError &&
        err.kind === 'conflict' &&
        err.message.includes('该子事项是父事项的默认计时落点，请先改绑默认子事项后再删除')
    );

    // Rebind default child to '后端'
    const rebound = engine.setDefaultChild(proj.id, backend.id);
    assert.equal(rebound.parent.defaultChildId, backend.id);
    assert.equal(rebound.defaultChild.isDefaultBucket, true);

    // Start clock on old bucket, then delete old bucket -> active clock should be cleared
    engine.clockStart({ mode: 'free', activityId: bucket.id });
    clock.advanceSec(15);
    const delRes = engine.deleteActivity(bucket.id);
    assert.equal(delRes.ok, true);
    assert.deepEqual(delRes.deletedIds, [bucket.id]);
    assert.equal(engine.clockStatus().active, null);

    db.close();
  });

  it('Free mode pause/resume/discard and session switch auto-commit', () => {
    const db = new DbKernel({ path: ':memory:' });
    const clock = createClock();
    const engine = new TimeSubengine({ db, now: clock.now });

    const { activity: a1 } = engine.createActivity({ name: '任务A' });
    const { activity: a2 } = engine.createActivity({ name: '任务B' });

    engine.clockStart({ mode: 'free', activityId: a1.id });
    clock.advanceSec(50);
    const paused = engine.clockPause();
    assert.equal(paused.active?.status, 'paused');
    assert.equal(paused.active?.elapsedSec, 50);

    // Time passes while paused -> elapsed stays 50
    clock.advanceSec(300);
    assert.equal(engine.clockStatus().active?.elapsedSec, 50);

    engine.clockResume();
    clock.advanceSec(25);
    assert.equal(engine.clockStatus().active?.elapsedSec, 75);

    // Starting a2 while a1 is running commits a1 cleanly as previousEntry
    const switched = engine.clockStart({ mode: 'free', activityId: a2.id });
    assert.ok(switched.previousEntry);
    assert.equal(switched.previousEntry.activityId, a1.id);
    assert.equal(switched.previousEntry.durationSec, 75);
    assert.equal(switched.active.resolvedActivityId, a2.id);

    // Discard a2
    clock.advanceSec(40);
    const discarded = engine.clockStop({ discard: true });
    assert.equal(discarded.active, null);
    assert.equal(discarded.entry, null);
    assert.equal(engine.listEntries({ activityId: a2.id }).entries.length, 0);

    db.close();
  });

  it('Plan mode TimeTable execution: repeatCount, segment activityId binding, break skipping, overtime & completion', () => {
    const db = new DbKernel({ path: ':memory:' });
    const clock = createClock();
    const engine = new TimeSubengine({ db, now: clock.now });

    const { activity: fallbackAct } = engine.createActivity({ name: '默认学习' });
    const { activity: specialAct } = engine.createActivity({ name: '专项刷题' });

    const { timetable } = engine.upsertTimeTable({
      name: '短循环测试表',
      repeatCount: 2,
      segments: [
        { id: 's1', title: '专注段', kind: 'focus', durationSec: 100, activityId: specialAct.id },
        { id: 's2', title: '休息段', kind: 'break', durationSec: 30 },
      ],
    });
    assert.equal(timetable.repeatCount, 2);

    // Start plan mode -> slot 0/4, bound to specialAct
    const s0 = engine.clockStart({
      mode: 'plan',
      activityId: fallbackAct.id,
      timetableId: timetable.id,
    });
    assert.equal(s0.active.mode, 'plan');
    assert.equal(s0.active.slotIndex, 0);
    assert.equal(s0.active.totalSlots, 4);
    assert.equal(s0.active.resolvedActivityId, specialAct.id);
    assert.equal(s0.active.remainingSec, 100);
    assert.equal(s0.active.isSegmentComplete, false);

    // Advance past duration -> overtime
    clock.advanceSec(115);
    const st = engine.clockStatus().active!;
    assert.equal(st.elapsedSec, 115);
    assert.equal(st.remainingSec, 0);
    assert.equal(st.overtimeSec, 15);
    assert.equal(st.isSegmentComplete, true);

    // Next segment -> writes focus entry (115s on specialAct), moves to break (slot 1)
    const n1 = engine.clockNextSegment();
    assert.equal(n1.finished, false);
    assert.ok(n1.entry);
    assert.equal(n1.entry.activityId, specialAct.id);
    assert.equal(n1.entry.durationSec, 115);
    assert.equal(n1.entry.segmentTitle, '专注段');
    assert.equal(n1.active?.slotIndex, 1);
    assert.equal(n1.active?.currentSegment?.kind, 'break');

    // Advance break 30s and move to slot 2 -> break should NOT write an entry
    clock.advanceSec(30);
    const n2 = engine.clockNextSegment();
    assert.equal(n2.finished, false);
    assert.equal(n2.entry, null);
    assert.equal(n2.active?.slotIndex, 2);
    assert.equal(n2.active?.currentSegment?.kind, 'focus');

    // Finish slot 2 (focus) -> slot 3 (break) -> finish
    clock.advanceSec(100);
    const n3 = engine.clockNextSegment();
    assert.equal(n3.finished, false);
    assert.equal(n3.entry?.durationSec, 100);
    assert.equal(n3.active?.slotIndex, 3);

    clock.advanceSec(20);
    const n4 = engine.clockNextSegment();
    assert.equal(n4.finished, true);
    assert.equal(n4.active, null);
    assert.equal(n4.entry, null);

    const summary = engine.statsSummary();
    assert.equal(summary.todayTotalSec, 215);
    assert.equal(summary.allTimeTotalSec, 215);
    assert.equal(summary.todaySessionCount, 2);

    db.close();
  });
});

describe('UniTime Gateway RPC integration', () => {
  it('exposes all time.* RPC endpoints via UniGateway and UniGatewayClient', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'unitime-gw-'));
    try {
      const clock = createClock();
      const gateway = await UniGateway.createDefault({
        vaultRoot: tmpRoot,
        kernelsDbPath: ':memory:',
      });
      // Replace time service with deterministic clock backed by the same kernels.db
      gateway.services.time = new TimeSubengine({
        db: gateway.services.kernels!.db,
        now: clock.now,
      });

      const client = UniGatewayClient.direct(gateway);

      // 1. Activities tree & create
      const initial = await client.time.activities.tree();
      assert.equal(initial.tree.length, 1);
      const study = initial.tree[0];

      const { activity: customRoot } = await client.time.activities.create({
        name: '产品研发',
        color: '#6366f1',
      });
      const { activity: sub, createdDefaultBucket } = await client.time.activities.create({
        name: '前端实现',
        parentId: customRoot.id,
      });
      assert.ok(createdDefaultBucket);

      // 2. Update & setDefaultChild & delete conflict check
      await client.time.activities.update({ id: sub.id, description: 'Webview UI' });
      await assert.rejects(
        () => client.time.activities.delete({ id: createdDefaultBucket.id }),
        (err: unknown) => err instanceof GatewayClientError && err.code === 'CONFLICT'
      );
      await client.time.activities.setDefaultChild({
        parentId: customRoot.id,
        childId: sub.id,
      });
      const delOldBucket = await client.time.activities.delete({ id: createdDefaultBucket.id });
      assert.equal(delOldBucket.ok, true);

      // 3. TimeTables list / upsert / delete
      const ttList = await client.time.timetables.list();
      assert.equal(ttList.timetables.length, 3);
      const { timetable: customTt } = await client.time.timetables.upsert({
        name: '冲刺 15/5',
        segments: [
          { id: 'f1', title: '冲刺', kind: 'focus', durationSec: 900 },
          { id: 'b1', title: '休息', kind: 'break', durationSec: 300 },
        ],
      });
      assert.equal(customTt.name, '冲刺 15/5');

      // 4. Clock lifecycle via RPC
      const idle = await client.time.clock.status();
      assert.equal(idle.active, null);

      const started = await client.time.clock.start({
        mode: 'plan',
        activityId: study.id,
        timetableId: customTt.id,
      });
      assert.equal(started.active.mode, 'plan');
      assert.equal(started.active.resolvedActivityName, '非归类');

      clock.advanceSec(60);
      await client.time.clock.pause();
      clock.advanceSec(100);
      await client.time.clock.resume();
      clock.advanceSec(30);

      const next = await client.time.clock.nextSegment();
      assert.equal(next.finished, false);
      assert.equal(next.entry?.durationSec, 90);

      const stopped = await client.time.clock.stop();
      assert.equal(stopped.active, null);

      // 5. Entries list, stats summary, entry delete, timetable delete
      const { entries } = await client.time.entries.list({ activityId: study.id });
      assert.equal(entries.length, 1);
      assert.equal(entries[0].durationSec, 90);

      const summary = await client.time.stats.summary();
      assert.equal(summary.todayTotalSec, 90);
      assert.equal(summary.todaySessionCount, 1);

      const delEntry = await client.time.entries.delete({ id: entries[0].id });
      assert.equal(delEntry.ok, true);

      const delTt = await client.time.timetables.delete({ id: customTt.id });
      assert.equal(delTt.ok, true);

      await gateway.dispose();
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('persists .uti and .utp files via VaultKernel on startup, mutations, and time.files.sync RPC', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'unitime-vault-'));
    try {
      const db = new DbKernel({ path: ':memory:' });
      const pointer = new PointerKernel(db);
      const vault = new VaultKernel({ vaultRoot: tmpRoot, pointer });
      const clock = createClock();
      const engine = new TimeSubengine({ db, vault, now: clock.now });

      // 1. Starter files written on initialization with valid schemas
      const studyRel = `${UNITIME_ISSUES_DIR}/act_study.uti`;
      const pomoRel = `${UNITIME_PLANS_DIR}/classic-pomodoro.utp`;
      assert.equal(vault.exists(studyRel), true);
      assert.equal(vault.exists(pomoRel), true);

      const studyDoc = JSON.parse(vault.readText(studyRel)) as UniTimeIssueFileV1;
      assert.equal(studyDoc.kind, 'unitime.issue');
      assert.equal(studyDoc.schemaVersion, 1);
      assert.equal(studyDoc.id, 'act_study');
      assert.equal(studyDoc.name, '学习');
      assert.equal(studyDoc.children.length, 3);

      const pomoDoc = JSON.parse(vault.readText(pomoRel)) as UniTimePlanFileV1;
      assert.equal(pomoDoc.kind, 'unitime.plan');
      assert.equal(pomoDoc.schemaVersion, 1);
      assert.equal(pomoDoc.id, 'classic-pomodoro');
      assert.equal(pomoDoc.builtin, true);
      assert.equal(pomoDoc.segments.length, 8);

      // Verify filePath exposed on ActivityTreeNode and TimeTable
      const { tree } = engine.getActivityTree();
      assert.equal(tree[0].filePath, studyRel);
      assert.equal(tree[0].children[0].filePath, studyRel);
      const { timetables } = engine.listTimeTables();
      assert.equal(
        timetables.find((t) => t.id === 'classic-pomodoro')?.filePath,
        pomoRel
      );

      // 2. Creating, renaming, and rebinding children updates the root .uti file
      const { activity: customRoot } = engine.createActivity({
        name: '科研项目',
        color: '#8b5cf6',
      });
      const rootRel = `${UNITIME_ISSUES_DIR}/${customRoot.id}.uti`;
      assert.equal(vault.exists(rootRel), true);

      const { activity: childA, createdDefaultBucket: bucket } = engine.createActivity({
        name: '实验设计',
        parentId: customRoot.id,
      });
      assert.ok(bucket);

      engine.updateActivity({ id: childA.id, name: '消融实验' });
      engine.setDefaultChild(customRoot.id, childA.id);

      const updatedRootDoc = JSON.parse(vault.readText(rootRel)) as UniTimeIssueFileV1;
      assert.equal(updatedRootDoc.defaultChildId, childA.id);
      const childASnap = updatedRootDoc.children.find((c) => c.id === childA.id);
      assert.ok(childASnap);
      assert.equal(childASnap.name, '消融实验');
      assert.equal(childASnap.isDefaultBucket, true);

      // Deleting a child updates the root .uti file
      engine.deleteActivity(bucket.id);
      const afterChildDel = JSON.parse(vault.readText(rootRel)) as UniTimeIssueFileV1;
      assert.equal(afterChildDel.children.length, 1);
      assert.equal(afterChildDel.children[0].id, childA.id);

      // 3. Deleting a root activity removes its .uti file
      engine.deleteActivity(customRoot.id);
      assert.equal(vault.exists(rootRel), false);

      // 4. Upserting and deleting a TimeTable creates/updates/removes its .utp file
      const { timetable: customPlan } = engine.upsertTimeTable({
        name: '极速冲刺',
        repeatCount: 2,
        segments: [
          { id: 's1', title: '专注', kind: 'focus', durationSec: 600 },
          { id: 's2', title: '休息', kind: 'break', durationSec: 120 },
        ],
      });
      const customPlanRel = `${UNITIME_PLANS_DIR}/${customPlan.id}.utp`;
      assert.equal(vault.exists(customPlanRel), true);
      const customPlanDoc = JSON.parse(vault.readText(customPlanRel)) as UniTimePlanFileV1;
      assert.equal(customPlanDoc.kind, 'unitime.plan');
      assert.equal(customPlanDoc.schemaVersion, 1);
      assert.equal(customPlanDoc.name, '极速冲刺');
      assert.equal(customPlanDoc.repeatCount, 2);

      engine.deleteTimeTable(customPlan.id);
      assert.equal(vault.exists(customPlanRel), false);

      // 5. Project closure recognizes unitime .uti and .utp extensions
      assert.deepEqual(CLOSURE_PLUGIN_EXTENSIONS.unitime, ['.uti', '.utp']);
      initProjectClosure({ projectDir: tmpRoot, plugin: 'unitime' });
      const resolvedClosure = resolveProjectClosure({ projectDir: tmpRoot, plugin: 'unitime' });
      assert.equal(resolvedClosure.exists, true);
      const closureRels = resolvedClosure.writableFiles.map((f) => f.relPath);
      assert.ok(closureRels.includes(studyRel));
      assert.ok(closureRels.includes(pomoRel));

      db.close();

      // 6. End-to-end time.files.sync RPC via UniGateway + UniGatewayClient
      const gwRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'unitime-sync-rpc-'));
      try {
        const gateway = await UniGateway.createDefault({
          vaultRoot: gwRoot,
          kernelsDbPath: ':memory:',
        });
        const client = UniGatewayClient.direct(gateway);

        // Remove starter files manually to prove files.sync restores them
        const gwVault = gateway.services.kernels!.vault;
        assert.equal(gwVault.exists(studyRel), true);
        gwVault.deleteIfExists(studyRel);
        gwVault.deleteIfExists(pomoRel);
        assert.equal(gwVault.exists(studyRel), false);
        assert.equal(gwVault.exists(pomoRel), false);

        const syncRes = await client.time.files.sync();
        assert.ok(syncRes.issuesWritten.includes(studyRel));
        assert.ok(syncRes.plansWritten.includes(pomoRel));
        assert.equal(gwVault.exists(studyRel), true);
        assert.equal(gwVault.exists(pomoRel), true);

        await gateway.dispose();
      } finally {
        fs.rmSync(gwRoot, { recursive: true, force: true });
      }
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
