import * as path from 'path';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type {
  GatewayRemoteClient,
  MaterialAnnotationRecord,
  MaterialItemDetail,
  MaterialItemRecord,
} from '@uni/gateway-client';

vi.mock('vscode', () => ({
  workspace: {
    getConfiguration: vi.fn(() => ({
      get: vi.fn(() => ''),
    })),
  },
}));

import {
  AnnotationSyncService,
  MemoryRectCacheStore,
  PdfAnnotationSession,
  computeBoundingRect,
  formatAnnotationExcerptMarkdown,
  materialAnnotationToViewItem,
  viewItemToWebviewDto,
} from '../src/annotationSync.js';
import { ZoteroClient } from '../src/zoteroClient.js';

function createMockGateway() {
  const materialsRoot = '/vault/materials';
  const workspaceRoot = '/vault/workspace';
  const productRoot = '/vault/product';

  const items: MaterialItemDetail[] = [];
  const annotations: MaterialAnnotationRecord[] = [];
  let annSeq = 1;
  let itemSeq = 1;

  const calls: Array<{ method: string; params: unknown }> = [];
  let failMaterials = false;

  const materials = {
    info: async () => {
      calls.push({ method: 'info', params: undefined });
      if (failMaterials) throw new Error('NETWORK_ERROR');
      return {
        materialsRoot,
        workspaceRoot,
        productRoot,
        exists: true,
        counts: {
          items: items.length,
          attachments: 0,
          annotations: annotations.length,
          tags: 0,
          collections: 0,
          smartCollections: 0,
        },
      };
    },
    list: async () => {
      calls.push({ method: 'list', params: undefined });
      if (failMaterials) throw new Error('NETWORK_ERROR');
      return items as MaterialItemRecord[];
    },
    get: async (p: { id?: string }) => {
      calls.push({ method: 'get', params: p });
      if (failMaterials) throw new Error('NETWORK_ERROR');
      return items.find((it) => it.id === p.id) ?? null;
    },
    ingest: async (p: { sourceType: string; payload: string; title?: string; meta?: Record<string, unknown> }) => {
      calls.push({ method: 'ingest', params: p });
      if (failMaterials) throw new Error('NETWORK_ERROR');
      const id = `ptr:MAT${itemSeq++}`;
      const rel = p.payload.startsWith('materials://')
        ? p.payload.slice('materials://'.length)
        : undefined;
      const item: MaterialItemDetail = {
        pointerId: id,
        id,
        assetType: 'pdf',
        title: p.title || 'Untitled PDF',
        triageStatus: 'inbox',
        rating: 0,
        creators: [],
        materialsRelPath: rel,
        customFields: p.meta ?? {},
        tags: [],
        collectionIds: [],
        attachments: [],
        annotations: [],
        whereUsed: [],
        createdAt: 1000,
        updatedAt: 1000,
      };
      items.push(item);
      return {
        item,
        items: [item],
        created: true,
        deduplicated: false,
        clusterMatches: [],
      };
    },
    annotate: async (p: {
      materialId: string;
      targetAttachmentId?: string;
      quoteText?: string;
      note?: string;
      locator?: { page?: number; quoteText?: string; rect?: [number, number, number, number] };
      color?: string;
    }) => {
      calls.push({ method: 'annotate', params: p });
      if (failMaterials) throw new Error('NETWORK_ERROR');
      const id = `ptr:ANN${annSeq++}`;
      const rec: MaterialAnnotationRecord = {
        id,
        pointerId: id,
        materialId: p.materialId,
        targetAttachmentId: p.targetAttachmentId,
        quoteText: p.quoteText,
        note: p.note,
        locator: p.locator,
        color: p.color,
        tags: [],
        quoteExcerptId: p.quoteText ? `ptr:EX${annSeq}` : undefined,
        createdAt: 2000 + annSeq,
        updatedAt: 2000 + annSeq,
      };
      annotations.push(rec);
      const target = items.find((i) => i.id === p.materialId);
      if (target) target.annotations.push(rec);
      return rec;
    },
    listAnnotations: async (p?: { materialId?: string }) => {
      calls.push({ method: 'listAnnotations', params: p });
      if (failMaterials) throw new Error('NETWORK_ERROR');
      return p?.materialId
        ? annotations.filter((a) => a.materialId === p.materialId)
        : [...annotations];
    },
    deleteAnnotation: async (p: { annotationId?: string }) => {
      calls.push({ method: 'deleteAnnotation', params: p });
      if (failMaterials) throw new Error('NETWORK_ERROR');
      const idx = annotations.findIndex((a) => a.id === p.annotationId);
      if (idx !== -1) {
        annotations.splice(idx, 1);
      }
      return { id: p.annotationId || '', deleted: idx !== -1 };
    },
    exportAnnotationsProduct: async (p?: { materialId?: string; pdfPath?: string; format?: string }) => {
      calls.push({ method: 'exportAnnotationsProduct', params: p });
      if (failMaterials) throw new Error('NETWORK_ERROR');
      const fmt = p?.format ?? 'both';
      const count = p?.materialId
        ? annotations.filter((a) => a.materialId === p.materialId).length
        : annotations.length;
      return {
        outPath:
          fmt === 'json'
            ? path.join(productRoot, 'annotations/paper.annotations.json')
            : path.join(productRoot, 'annotations/paper.annotations.md'),
        outRelPath:
          fmt === 'json'
            ? 'annotations/paper.annotations.json'
            : 'annotations/paper.annotations.md',
        markdown: '# Annotations\n',
        ...(fmt === 'both' || fmt === 'json'
          ? {
              jsonPath: path.join(productRoot, 'annotations/paper.annotations.json'),
              jsonRelPath: 'annotations/paper.annotations.json',
            }
          : {}),
        count,
      };
    },
  };

  return {
    client: { materials } as unknown as GatewayRemoteClient,
    calls,
    items,
    annotations,
    setFailMaterials: (v: boolean) => {
      failMaterials = v;
    },
  };
}

describe('AnnotationSyncService & helpers', () => {
  let mockGw: ReturnType<typeof createMockGateway>;
  let rectCache: MemoryRectCacheStore;
  let excerptCalls: unknown[];
  let sync: AnnotationSyncService;

  beforeEach(() => {
    mockGw = createMockGateway();
    rectCache = new MemoryRectCacheStore();
    excerptCalls = [];
    sync = new AnnotationSyncService(
      () => mockGw.client,
      undefined,
      rectCache,
      async (input) => {
        excerptCalls.push(input);
        return {
          paper: { id: 'ptr:P', kind: 'quote.paper', created: false },
          excerpt: { id: 'ptr:E', kind: 'quote.excerpt', created: true },
        };
      }
    );
  });

  it('computes union bounding rect from multi-line PDF rects', () => {
    expect(computeBoundingRect([])).toBeUndefined();
    expect(
      computeBoundingRect([
        [72, 600, 300, 612],
        [72, 585, 250, 597],
      ])
    ).toEqual([72, 585, 300, 612]);
  });

  it('formats clean Markdown excerpt with quote, page, note, and title', () => {
    const md = formatAnnotationExcerptMarkdown(
      { quoteText: 'Line one\nline two', note: 'Key insight', page: 4 },
      { title: 'Attention Paper' }
    );
    expect(md).toBe('> "Line one line two" (p. 4) — *Attention Paper*\n> 批注: Key insight\n');

    const noteOnly = formatAnnotationExcerptMarkdown({ quoteText: '', note: 'Margin note', page: 2 });
    expect(noteOnly).toBe('- 批注 (p. 2): Margin note\n');
  });

  it('resolves materials:// and vault:// paths to absolute fsPaths', async () => {
    expect(await sync.resolvePdfFsPath('materials://papers/demo.pdf')).toBe(
      path.resolve('/vault/materials/papers/demo.pdf')
    );
    expect(await sync.resolvePdfFsPath('vault://docs/draft.pdf')).toBe(
      path.resolve('/vault/workspace/docs/draft.pdf')
    );
  });

  it('auto-ingests standalone PDF on first annotation and persists via materials.annotate', async () => {
    const session: PdfAnnotationSession = {
      uriString: 'file:///vault/materials/papers/study.pdf',
      fsPath: '/vault/materials/papers/study.pdf',
      title: 'Study Paper',
      synced: false,
      syncSource: 'local',
      annotations: [],
    };

    const created = await sync.createAnnotation(session, {
      quoteText: 'Structured graphs unify materials.',
      note: 'Important claim',
      color: '#5fb236',
      pageIndex: 2,
      rects: [
        [70, 500, 300, 512],
        [70, 485, 220, 497],
      ],
    });

    expect(session.materialId).toBe('ptr:MAT1');
    expect(created.page).toBe(3);
    expect(created.rects).toHaveLength(2);
    expect(created.rect).toEqual([70, 485, 300, 512]);
    expect(mockGw.calls.some((c) => c.method === 'ingest')).toBe(true);
    expect(mockGw.calls.some((c) => c.method === 'annotate')).toBe(true);

    // Reloading uses multi-rect cache + materials.listAnnotations
    const reloaded = await sync.loadAnnotations(session);
    expect(reloaded).toHaveLength(1);
    expect(reloaded[0]!.rects).toHaveLength(2);
    expect(viewItemToWebviewDto(reloaded[0]!).data.annotationPageLabel).toBe('3');
  });

  it('triggers QuoteSubengine fallback excerpt bridge when backend omits quoteExcerptId', async () => {
    // Override annotate to omit quoteExcerptId
    const origAnnotate = mockGw.client.materials.annotate;
    mockGw.client.materials.annotate = async (p) => {
      const rec = await origAnnotate(p);
      delete rec.quoteExcerptId;
      return rec;
    };

    const session: PdfAnnotationSession = {
      uriString: 'file:///vault/materials/papers/fallback.pdf',
      fsPath: '/vault/materials/papers/fallback.pdf',
      title: 'Fallback Paper',
      synced: false,
      syncSource: 'local',
      annotations: [],
    };

    await sync.createAnnotation(session, {
      quoteText: 'Fallback excerpt text',
      pageIndex: 0,
      rects: [[10, 20, 100, 30]],
    });

    expect(excerptCalls).toHaveLength(1);
    expect(excerptCalls[0]).toMatchObject({
      quoteText: 'Fallback excerpt text',
      page: '1',
    });
  });

  it('updates annotation color/note by creating replacement + deleting old + migrating rect cache', async () => {
    const session: PdfAnnotationSession = {
      uriString: 'file:///vault/materials/papers/edit.pdf',
      fsPath: '/vault/materials/papers/edit.pdf',
      title: 'Edit Paper',
      synced: false,
      syncSource: 'local',
      annotations: [],
    };

    const created = await sync.createAnnotation(session, {
      quoteText: 'Original quote',
      color: '#ffd400',
      pageIndex: 0,
      rects: [[10, 10, 50, 20]],
    });

    const updated = await sync.updateAnnotation(session, created.id, {
      note: 'Updated comment',
      color: '#2ea8e5',
    });

    expect(updated.id).not.toBe(created.id);
    expect(updated.note).toBe('Updated comment');
    expect(updated.color).toBe('#2ea8e5');
    expect(updated.rects).toEqual([[10, 10, 50, 20]]);
    expect(session.annotations).toHaveLength(1);
    expect(session.annotations[0]!.id).toBe(updated.id);
  });

  it('deletes annotation and exports Product artifacts (.md + .json)', async () => {
    const session: PdfAnnotationSession = {
      uriString: 'file:///vault/materials/papers/export.pdf',
      fsPath: '/vault/materials/papers/export.pdf',
      title: 'Export Paper',
      synced: false,
      syncSource: 'local',
      annotations: [],
    };

    const a1 = await sync.createAnnotation(session, {
      quoteText: 'First highlight',
      pageIndex: 0,
      rects: [[10, 10, 80, 22]],
    });
    await sync.createAnnotation(session, {
      quoteText: 'Second highlight',
      pageIndex: 1,
      rects: [[10, 10, 80, 22]],
    });

    await sync.deleteAnnotation(session, a1.id);
    expect(session.annotations).toHaveLength(1);

    const exported = await sync.exportAnnotationsProduct(session, 'both');
    expect(exported.count).toBe(1);
    expect(exported.outPath).toBe(path.join('/vault/product', 'annotations/paper.annotations.md'));
    expect(exported.jsonPath).toBe(path.join('/vault/product', 'annotations/paper.annotations.json'));
  });

  it('works without Zotero running and silently ignores Zotero offline during read-only merge', async () => {
    const fakeZotero = {
      detectAttachmentKeyFromPath: () => 'ABCD1234',
      getAttachmentAnnotationsReadOnly: async () => {
        throw new Error('ECONNREFUSED 127.0.0.1:23119');
      },
    } as unknown as ZoteroClient;

    const syncWithZotero = new AnnotationSyncService(() => mockGw.client, fakeZotero, rectCache);
    const session: PdfAnnotationSession = {
      uriString: 'file:///Users/test/Zotero/storage/ABCD1234/paper.pdf',
      fsPath: '/Users/test/Zotero/storage/ABCD1234/paper.pdf',
      title: 'Zotero Stored Paper',
      synced: false,
      syncSource: 'local',
      annotations: [],
    };

    const loaded = await syncWithZotero.loadAnnotations(session);
    expect(loaded).toEqual([]);
    expect(session.synced).toBe(true);
    expect(session.syncSource).toBe('materials');
  });

  it('merges read-only Zotero annotations when PDF is in zoteroDataDir and Zotero is reachable', async () => {
    const fakeZotero = {
      detectAttachmentKeyFromPath: () => 'ABCD1234',
      getAttachmentAnnotationsReadOnly: async () => [
        {
          key: 'ZANN1',
          version: 1,
          data: {
            key: 'ZANN1',
            version: 1,
            itemType: 'annotation',
            annotationType: 'highlight',
            annotationText: 'Legacy Zotero quote',
            annotationComment: 'Legacy note',
            annotationColor: '#ffd400',
            annotationPageLabel: '2',
            annotationPosition: JSON.stringify({ pageIndex: 1, rects: [[20, 30, 120, 42]] }),
          },
        },
      ],
    } as unknown as ZoteroClient;

    const syncWithZotero = new AnnotationSyncService(() => mockGw.client, fakeZotero, rectCache);
    const session: PdfAnnotationSession = {
      uriString: 'file:///Users/test/Zotero/storage/ABCD1234/paper.pdf',
      fsPath: '/Users/test/Zotero/storage/ABCD1234/paper.pdf',
      title: 'Zotero Stored Paper',
      synced: false,
      syncSource: 'local',
      annotations: [],
    };

    const loaded = await syncWithZotero.loadAnnotations(session);
    expect(loaded).toHaveLength(1);
    expect(loaded[0]!.source).toBe('zotero');
    expect(loaded[0]!.readOnly).toBe(true);
    expect(loaded[0]!.page).toBe(2);
  });

  it('falls back to local mode cleanly when UniEngine Gateway is offline', async () => {
    mockGw.setFailMaterials(true);
    const session: PdfAnnotationSession = {
      uriString: 'file:///tmp/offline.pdf',
      fsPath: '/tmp/offline.pdf',
      title: 'Offline PDF',
      synced: false,
      syncSource: 'local',
      annotations: [],
    };

    const loaded = await sync.loadAnnotations(session);
    expect(loaded).toEqual([]);
    expect(session.synced).toBe(false);
    expect(session.syncSource).toBe('local');
  });

  it('maps MaterialAnnotationRecord without rectCache using locator.rect fallback', () => {
    const view = materialAnnotationToViewItem({
      id: 'ptr:A9',
      pointerId: 'ptr:A9',
      materialId: 'ptr:M9',
      quoteText: 'Sample',
      locator: { page: 5, rect: [1, 2, 3, 4] },
      tags: [],
      createdAt: 100,
      updatedAt: 100,
    });
    expect(view.page).toBe(5);
    expect(view.pageIndex).toBe(4);
    expect(view.rects).toEqual([[1, 2, 3, 4]]);
  });
});

describe('Zotero read-only gateway boundary', () => {
  it('sends only the validated attachment key through the gateway and preserves annotation ordering', async () => {
    const call = vi.fn().mockResolvedValue([
      {key:'B',data:{annotationSortIndex:'2'}},
      {key:'A',data:{annotationSortIndex:'1'}},
    ]);
    const client = new ZoteroClient({
      baseUrl:'disabled://no-direct-endpoint',
      getGateway:()=>({call}),
    });
    const items = await client.getAttachmentAnnotationsReadOnly('Z1234567');
    expect(items.map(row=>row.key)).toEqual(['A','B']);
    expect(call).toHaveBeenCalledExactlyOnceWith('dataset','zoteroAnnotations',{attachmentKey:'Z1234567'});
    await expect(client.getAttachmentAnnotationsReadOnly('../path')).rejects.toThrow();
    expect(call).toHaveBeenCalledTimes(1);
  });

  it('a missing gateway action does not call a configured URL or prevent local key detection', async () => {
    const call = vi.fn().mockRejectedValue(new Error('METHOD_NOT_FOUND'));
    const client = new ZoteroClient({
      baseUrl:'disabled://no-direct-endpoint',zoteroDataDir:'/example',getGateway:()=>({call}),
    });
    expect(client.detectAttachmentKeyFromPath('/example/storage/Z1234567/test.pdf')).toBe('Z1234567');
    await expect(client.getAttachmentAnnotationsReadOnly('Z1234567')).rejects.toThrow(/不可用/);
    expect(call).toHaveBeenCalledTimes(1);
  });
});
