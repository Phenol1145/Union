import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  UniAnkiArtifactStore,
  UniGateway,
  UniGatewayClient,
  UniditSidecarEngine,
  UniditTypeRegistry,
  classifyWorkspaceEntry,
  createEngineKernels,
  extractStandardTypeFromUat,
  extractStandardTypeFromUmt,
  projectTypeToUat,
  projectTypeToUmtEntry,
  resolveInstanceDirectories,
  serializeCanonicalUd,
} from '../dist/index.js';
import type {
  UniAnkiPresetArtifact,
  UniAnkiTemplateArtifact,
  UniMapNodeTypeConfig,
  UniditCanonicalTypeFile,
} from '../dist/index.js';
import { startUniEngineServer } from '../dist/gateway/server.js';
import { GatewayRemoteClient } from '../../gateway-client/dist/index.js';

const EMOJI_RE = /\p{Extended_Pictographic}/u;

function createTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

describe('Track 1: Canonical .ud/.udc IR + Bidirectional Projections + .uat/.uap/.umt Artifacts + Zones', () => {
  it('1. 静态边界断言：projection.ts / typeRegistry.ts / artifacts.ts 零裸 node:fs 且零彩色 Emoji', () => {
    const srcRoot = path.resolve(import.meta.dirname, '..', 'src');
    const filesToCheck = [
      path.join(srcRoot, 'unidit', 'projection.ts'),
      path.join(srcRoot, 'unidit', 'typeRegistry.ts'),
      path.join(srcRoot, 'cards', 'artifacts.ts'),
    ];
    for (const file of filesToCheck) {
      const content = fs.readFileSync(file, 'utf8');
      assert.equal(
        /from\s+['"]node:fs(?:\/promises)?['"]|require\(['"]node:fs/.test(content),
        false,
        `${path.basename(file)} must not import node:fs directly`
      );
      assert.equal(
        EMOJI_RE.test(content),
        false,
        `${path.basename(file)} must not contain colored Unicode emoji`
      );
    }
  });

  it('2. .ud 持久化保持严格中立（剔除插件特定字段）并随 upsert/delete 同步到 UniDit/types/<id>.ud', () => {
    const ws = createTempDir('ir-ud-persist-');
    const dbPath = path.join(ws, '.unimap', 'kernels.db');
    try {
      const kernels = createEngineKernels({ workspaceRoot: ws, dbPath });
      try {
        const reg = new UniditTypeRegistry(kernels);
        const syncedPaths = reg.syncAllUdFiles();
        assert.equal(syncedPaths.length, 4);

        // Builtin concept .ud file must strip ankiField from slots
        const conceptUdPath = path.join(ws, 'UniDit', 'types', 'concept.ud');
        assert.equal(fs.existsSync(conceptUdPath), true);
        const conceptUd = JSON.parse(fs.readFileSync(conceptUdPath, 'utf8')) as UniditCanonicalTypeFile;
        assert.equal(conceptUd.kind, 'unidit.type');
        assert.equal(conceptUd.version, 1);
        assert.equal(conceptUd.id, 'concept');
        assert.equal('ankiProjection' in (conceptUd as unknown as Record<string, unknown>), false);
        for (const slot of conceptUd.slots) {
          assert.equal('ankiField' in (slot as unknown as Record<string, unknown>), false);
          assert.equal('color' in (slot as unknown as Record<string, unknown>), false);
        }

        // Upsert custom type with ankiProjection & ankiField -> .ud must stay strictly neutral
        reg.upsertType({
          id: 'theorem',
          name: 'Theorem',
          description: 'Formal mathematical theorem',
          slots: [
            { role: 'statement', label: 'Statement', multiplicity: '1', ankiField: 'Back' },
            { role: 'proof', label: 'Proof', multiplicity: '?' },
          ],
          ankiProjection: {
            modelName: 'TheoremCard',
            frontTemplate: '{{Title}}',
            backTemplate: '{{Statement}}',
          },
        });
        const theoremUdPath = path.join(ws, 'UniDit', 'types', 'theorem.ud');
        assert.equal(fs.existsSync(theoremUdPath), true);
        const theoremUd = JSON.parse(fs.readFileSync(theoremUdPath, 'utf8')) as Record<string, unknown>;
        assert.equal(theoremUd.kind, 'unidit.type');
        assert.equal(theoremUd.version, 1);
        assert.equal(theoremUd.id, 'theorem');
        assert.equal('ankiProjection' in theoremUd, false);
        const rawSlots = theoremUd.slots as Array<Record<string, unknown>>;
        assert.equal(rawSlots.length, 2);
        assert.equal('ankiField' in rawSlots[0]!, false);

        // Pure serializeCanonicalUd check
        const clean = serializeCanonicalUd(reg.getType('theorem')!);
        assert.deepEqual(clean, {
          kind: 'unidit.type',
          version: 1,
          id: 'theorem',
          name: 'Theorem',
          description: 'Formal mathematical theorem',
          slots: [
            { role: 'statement', label: 'Statement', multiplicity: '1' },
            { role: 'proof', label: 'Proof', multiplicity: '?' },
          ],
        });

        // Delete removes .ud file
        const del = reg.deleteType('theorem');
        assert.equal(del.ok, true);
        assert.equal(fs.existsSync(theoremUdPath), false);
      } finally {
        kernels.dispose();
      }
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });

  it('3. 纯双向投影往返：projectTypeToUat <-> extractStandardTypeFromUat 与 projectTypeToUmtEntry <-> extractStandardTypeFromUmt', () => {
    const schema = {
      id: 'research-claim',
      name: 'Research Claim',
      description: 'Structured scientific claim',
      slots: [
        { role: 'hypothesis', label: 'Hypothesis', multiplicity: '1' as const },
        { role: 'evidence', label: 'Evidence', multiplicity: '*' as const },
        { role: 'counter', label: 'Counter', targetType: 'research-claim', multiplicity: '?' as const },
      ],
    };

    // --- UAT round-trip ---
    const uat = projectTypeToUat(schema, 1700000000000);
    assert.equal(uat.kind, 'unianki.template');
    assert.equal(uat.version, 1);
    assert.equal(uat.id, 'research-claim');
    assert.equal(uat.sourceTypeId, 'research-claim');
    assert.equal(uat.modelType, 'basic');
    assert.deepEqual(uat.fields, ['Title', 'Hypothesis', 'Evidence', 'Counter']);
    assert.equal(uat.templates.length, 1);
    assert.ok(uat.templates[0]!.qfmt.includes('{{Title}}'));
    assert.ok(uat.templates[0]!.afmt.includes('{{Hypothesis}}'));
    assert.ok(uat.css.includes('.card'));
    assert.equal(EMOJI_RE.test(uat.templates[0]!.qfmt + uat.templates[0]!.afmt + uat.css), false);

    const extractedFromUat = extractStandardTypeFromUat(uat);
    assert.equal(extractedFromUat.id, 'research-claim');
    assert.equal(extractedFromUat.name, 'Research Claim');
    assert.deepEqual(extractedFromUat.slots, [
      { role: 'hypothesis', label: 'Hypothesis' },
      { role: 'evidence', label: 'Evidence' },
      { role: 'counter', label: 'Counter' },
    ]);
    assert.equal('ankiProjection' in (extractedFromUat as unknown as Record<string, unknown>), false);

    // Reserved 'sorry' field name in UAT must never become raw 'sorry' role
    const sorryUat: UniAnkiTemplateArtifact = {
      ...uat,
      id: 'edge-case',
      sourceTypeId: undefined,
      fields: ['Title', 'sorry', 'Notes'],
    };
    const safeExtracted = extractStandardTypeFromUat(sorryUat);
    assert.equal(safeExtracted.slots.some((s) => s.role === 'sorry'), false);

    // --- UMT round-trip ---
    const umtEntry = projectTypeToUmtEntry(schema);
    assert.equal(umtEntry.id, 'research-claim');
    assert.equal(umtEntry.name, 'Research Claim');
    assert.ok(umtEntry.badgeColor);
    assert.equal(umtEntry.edgeStyle, 'solid');
    assert.equal(umtEntry.slots.length, 3);
    assert.ok(umtEntry.slots[0]!.color);

    const extractedFromUmt = extractStandardTypeFromUmt(umtEntry);
    assert.deepEqual(extractedFromUmt, {
      id: 'research-claim',
      name: 'Research Claim',
      description: 'Structured scientific claim',
      slots: [
        { role: 'hypothesis', label: 'Hypothesis', multiplicity: '1' },
        { role: 'evidence', label: 'Evidence', multiplicity: '*' },
        { role: 'counter', label: 'Counter', targetType: 'research-claim', multiplicity: '?' },
      ],
    });
    assert.equal('badgeColor' in (extractedFromUmt as unknown as Record<string, unknown>), false);
    assert.equal('edgeStyle' in (extractedFromUmt as unknown as Record<string, unknown>), false);
    assert.equal('color' in (extractedFromUmt.slots[0] as unknown as Record<string, unknown>), false);
  });

  it('4. Gateway RPC (Direct + RemoteClient): unidit.types.{project,extract}, unidit.umt.{get,save}, unidit.clusters.exportUdc', async () => {
    const ws = createTempDir('ir-gw-rpc-');
    const registryPath = path.join(ws, '.reg.json');
    try {
      // 1) Direct mode
      const gateway = await UniGateway.createDefault({
        workspaceRoot: ws,
        kernelsDbPath: ':memory:',
        registryPath,
      });
      const direct = UniGatewayClient.direct(gateway);
      try {
        // unidit.umt.get auto-initializes UniMap/node-types.umt from builtins
        const umtInit = await direct.unidit.umt.get();
        assert.equal(umtInit.filePath, 'UniMap/node-types.umt');
        assert.equal(umtInit.config.kind, 'unimap.types');
        assert.equal(umtInit.config.types.length, 4);
        assert.equal(fs.existsSync(path.join(ws, 'UniMap', 'node-types.umt')), true);

        // unidit.umt.save persists custom type entry
        const customUmtEntry: UniMapNodeTypeConfig = {
          id: 'decision-log',
          name: 'Decision Log',
          description: 'Architecture decision record',
          badgeColor: '#0ea5e9',
          edgeStyle: 'dashed',
          slots: [
            { role: 'context', label: 'Context', multiplicity: '1', color: '#64748b' },
            { role: 'tradeoff', label: 'Tradeoff', multiplicity: '*', color: '#f97316' },
          ],
        };
        const umtSaved = await direct.unidit.umt.save({
          config: {
            kind: 'unimap.types',
            version: 1,
            types: [...umtInit.config.types, customUmtEntry],
            updatedAt: Date.now(),
          },
        });
        assert.equal(umtSaved.config.types.length, 5);

        // unidit.types.extract from UMT with save: true -> writes UniDit/types/decision-log.ud
        const extractedUmt = await direct.unidit.types.extract({
          source: 'umt',
          typeId: 'decision-log',
          save: true,
        });
        assert.equal(extractedUmt.type.id, 'decision-log');
        assert.equal(extractedUmt.filePath, 'UniDit/types/decision-log.ud');
        assert.equal(fs.existsSync(path.join(ws, 'UniDit', 'types', 'decision-log.ud')), true);

        // unidit.types.project to UAT with writeToWorkspace: true -> writes UniAnki/templates/decision-log.uat
        const projectedUat = await direct.unidit.types.project({
          typeId: 'decision-log',
          target: 'uat',
          writeToWorkspace: true,
        });
        assert.equal(projectedUat.target, 'uat');
        assert.equal(projectedUat.filePath, 'UniAnki/templates/decision-log.uat');
        assert.equal(projectedUat.synced, true);
        assert.equal(fs.existsSync(path.join(ws, 'UniAnki', 'templates', 'decision-log.uat')), true);

        // unidit.types.extract from written UAT file (without save)
        const extractedUat = await direct.unidit.types.extract({
          source: 'uat',
          filePath: 'UniAnki/templates/decision-log.uat',
          save: false,
        });
        assert.equal(extractedUat.type.id, 'decision-log');
        assert.deepEqual(
          extractedUat.type.slots.map((s) => s.label),
          ['Context', 'Tradeoff']
        );

        // unidit.types.project to UMT with writeToWorkspace: true -> merges into UniMap/node-types.umt
        await direct.unidit.types.upsert({
          type: {
            id: 'axiom',
            name: 'Axiom',
            slots: [{ role: 'statement', label: 'Statement', multiplicity: '1' }],
          },
        });
        const projectedUmt = await direct.unidit.types.project({
          typeId: 'axiom',
          target: 'umt',
          writeToWorkspace: true,
        });
        assert.equal(projectedUmt.target, 'umt');
        assert.equal(projectedUmt.filePath, 'UniMap/node-types.umt');
        assert.equal(projectedUmt.synced, true);
        const umtAfter = await direct.unidit.umt.get();
        assert.ok(umtAfter.config.types.some((t) => t.id === 'axiom'));

        // unidit.clusters.exportUdc writes UniDit/clusters/all.udc
        const udcRes = await direct.unidit.clusters.exportUdc({});
        assert.equal(udcRes.filePath, 'UniDit/clusters/all.udc');
        assert.equal(udcRes.cluster.kind, 'unidit.cluster');
        assert.equal(udcRes.cluster.version, 1);
        assert.equal(fs.existsSync(path.join(ws, 'UniDit', 'clusters', 'all.udc')), true);
      } finally {
        await gateway.dispose();
      }
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
      fs.rmSync(resolveInstanceDirectories({ workspaceRoot: ws }).productRoot, {
        recursive: true,
        force: true,
      });
    }
  });

  it('5. cards.artifacts.{list,get,upsert,delete} (.uat/.uap 持久化、默认 FSRS 预设自举与 Anki NoteType 镜像同步)', async () => {
    const ws = createTempDir('ir-cards-artifacts-');
    const registryPath = path.join(ws, '.reg.json');
    const prevBackend = process.env.UNI_ANKI_BACKEND;
    process.env.UNI_ANKI_BACKEND = 'ts';
    try {
      const running = await startUniEngineServer({
        host: '127.0.0.1',
        port: 0,
        workspaceRoot: ws,
        kernelsDbPath: ':memory:',
        registryPath,
        isolated: true,
      });
      const client = new GatewayRemoteClient({
        serverUrl: `http://127.0.0.1:${running.port}`,
        client: 'ir-artifacts-test',
      });
      try {
        // list() auto-seeds default-fsrs.uap and mirrors built-in Anki NoteTypes into .uat
        const initial = await client.cards.artifacts.list();
        assert.ok(initial.presets.some((p) => p.id === 'default-fsrs'));
        assert.equal(fs.existsSync(path.join(ws, 'UniAnki', 'presets', 'default-fsrs.uap')), true);
        assert.ok(initial.templates.length >= 1, 'should mirror existing Anki NoteTypes into .uat');

        // Upsert custom .uat template -> writes file and syncs to Anki models
        const customUat: UniAnkiTemplateArtifact = {
          kind: 'unianki.template',
          version: 1,
          id: 'vocab-card',
          name: 'Vocab Card',
          modelType: 'basic',
          fields: ['Word', 'Meaning', 'Example'],
          templates: [
            {
              name: 'Card 1',
              qfmt: '{{Word}}',
              afmt: '{{FrontSide}}<hr id="answer">{{Meaning}}<br>{{Example}}',
            },
          ],
          css: '.card { font-size: 16px; }',
          sourceTypeId: 'concept',
          updatedAt: Date.now(),
        };
        const upsertedUat = await client.cards.artifacts.upsert({
          kind: 'uat',
          artifact: customUat,
        });
        assert.equal(upsertedUat.filePath, 'UniAnki/templates/vocab-card.uat');
        assert.equal(upsertedUat.syncedToAnki, true);
        assert.equal(fs.existsSync(path.join(ws, 'UniAnki', 'templates', 'vocab-card.uat')), true);

        // Verify synced into Anki NoteTypes
        const models = await client.cards.listModels();
        assert.ok(models.some((m) => m.id === 'vocab-card' && m.name === 'Vocab Card'));

        // Get .uat
        const gotUat = await client.cards.artifacts.get({ kind: 'uat', id: 'vocab-card' });
        assert.equal(gotUat.artifact?.id, 'vocab-card');

        // Upsert custom .uap preset
        const customUap: UniAnkiPresetArtifact = {
          kind: 'unianki.preset',
          version: 1,
          id: 'exam-sprint',
          name: 'Exam Sprint',
          description: 'High retention preset for exam week',
          defaultTemplateId: 'vocab-card',
          newCardsPerDay: 40,
          maxReviewsPerDay: 400,
          desiredRetention: 0.94,
          tags: ['exam', 'sprint'],
          updatedAt: Date.now(),
        };
        const upsertedUap = await client.cards.artifacts.upsert({
          kind: 'uap',
          artifact: customUap,
        });
        assert.equal(upsertedUap.filePath, 'UniAnki/presets/exam-sprint.uap');
        assert.equal(fs.existsSync(path.join(ws, 'UniAnki', 'presets', 'exam-sprint.uap')), true);

        const gotUap = await client.cards.artifacts.get({ kind: 'uap', id: 'exam-sprint' });
        assert.equal((gotUap.artifact as UniAnkiPresetArtifact).desiredRetention, 0.94);

        // Delete .uat and .uap
        const delUat = await client.cards.artifacts.delete({ kind: 'uat', id: 'vocab-card' });
        assert.equal(delUat.ok, true);
        assert.equal(fs.existsSync(path.join(ws, 'UniAnki', 'templates', 'vocab-card.uat')), false);

        const delUap = await client.cards.artifacts.delete({ kind: 'uap', id: 'exam-sprint' });
        assert.equal(delUap.ok, true);
        assert.equal(fs.existsSync(path.join(ws, 'UniAnki', 'presets', 'exam-sprint.uap')), false);

        // RemoteClient unidit.umt.get & unidit.types.project smoke check over HTTP/WS
        const remoteUmt = await client.unidit.umt.get();
        assert.equal(remoteUmt.config.kind, 'unimap.types');
        const remoteProj = await client.unidit.types.project({
          typeId: 'concept',
          target: 'uat',
          writeToWorkspace: false,
        });
        assert.equal(remoteProj.target, 'uat');
      } finally {
        client.dispose();
        await running.dispose();
        await running.gateway.dispose();
      }
    } finally {
      if (prevBackend === undefined) {
        delete process.env.UNI_ANKI_BACKEND;
      } else {
        process.env.UNI_ANKI_BACKEND = prevBackend;
      }
      fs.rmSync(ws, { recursive: true, force: true });
      fs.rmSync(resolveInstanceDirectories({ workspaceRoot: ws }).productRoot, {
        recursive: true,
        force: true,
      });
    }
  });

  it('6. UniStorage zones.ts 扩展名分类：.uat/.uap -> unianki, .umt -> unimap, .ud/.udc -> unidit', () => {
    const ws = createTempDir('ir-zones-classify-');
    try {
      assert.equal(classifyWorkspaceEntry(ws, 'vocab.uat', false), 'unianki');
      assert.equal(classifyWorkspaceEntry(ws, 'default-fsrs.uap', false), 'unianki');
      assert.equal(classifyWorkspaceEntry(ws, 'node-types.umt', false), 'unimap');
      assert.equal(classifyWorkspaceEntry(ws, 'concept.ud', false), 'unidit');
      assert.equal(classifyWorkspaceEntry(ws, 'all.udc', false), 'unidit');

      // Direct UniAnkiArtifactStore unit check without cardsSubengine
      const kernels = createEngineKernels({ workspaceRoot: ws, dbPath: ':memory:' });
      try {
        const store = new UniAnkiArtifactStore(kernels.vault);
        assert.ok(store);
      } finally {
        kernels.dispose();
      }
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });
});
