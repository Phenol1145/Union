import * as fs from 'fs';
import * as path from 'path';
import { describe, it, expect, vi } from 'vitest';

vi.mock('vscode', () => {
  class TreeItem {
    public id?: string;
    public contextValue?: string;
    public iconPath?: unknown;
    public description?: string;
    public tooltip?: unknown;
    public command?: unknown;
    constructor(
      public label: string,
      public collapsibleState?: number
    ) {}
  }
  class EventEmitter {
    event = vi.fn();
    fire = vi.fn();
    dispose = vi.fn();
  }
  class ThemeIcon {
    constructor(public id: string) {}
  }
  class MarkdownString {
    public value = '';
    appendMarkdown(s: string) {
      this.value += s;
      return this;
    }
  }
  return {
    TreeItem,
    EventEmitter,
    ThemeIcon,
    MarkdownString,
    TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
  };
});

import { AnnotationsTreeProvider } from '../src/views/annotationsTreeProvider.js';
import type { PdfAnnotationSession } from '../src/annotationSync.js';
import {
  buildExternalMountRegisterPayload,
  buildFolderMountModeItems,
  buildManagedFolderCandidates,
  discoverUniStorageAvailability,
  isUniStorageInstalled,
  registerWorkingDirMount,
  resolveUniStorageMountQuery,
} from '../src/folderMountHelper.js';

const pkgRoot = path.resolve(__dirname, '..');

describe('Purified UniPapers extension contract', () => {
  it('package.json exposes purified version, view, and commands without library management', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(pkgRoot, 'package.json'), 'utf8')) as {
      version: string;
      description: string;
      contributes: {
        views: { unipapers: Array<{ id: string; name: string }> };
        commands: Array<{ command: string; icon?: string }>;
        menus: { 'view/title': Array<{ command: string; when: string }> };
        configuration: { properties: Record<string, { type: string; default: unknown }> };
        customEditors: Array<{ viewType: string; priority: string }>;
      };
    };

    expect(pkg.version).toBe('2.0.0');
    expect(pkg.description).toContain('UniMaterials');

    const viewIds = pkg.contributes.views.unipapers.map((v) => v.id);
    expect(viewIds).toEqual(['unipapers.annotationsView']);
    expect(viewIds).not.toContain('unipapers.libraryTree');
    expect(viewIds).not.toContain('unipapers.inspectorView');

    expect(pkg.contributes.customEditors[0]).toMatchObject({
      viewType: 'unipapers.pdfViewer',
      priority: 'default',
    });

    const cmds = pkg.contributes.commands.map((c) => c.command);
    expect(cmds).toEqual([
      'unipapers.openPdfForAnnotation',
      'unipapers.exportAnnotationsProduct',
      'unipapers.refreshAnnotations',
      'unipapers.jumpToAnnotation',
      'unipapers.deleteAnnotation',
      'unipapers.insertExcerptToEditor',
      'unipapers.openUniMaterials',
      'unipapers.selectWorkingDir',
    ]);

    expect(pkg.contributes.configuration.properties['unipapers.workingDir']).toMatchObject({
      type: 'string',
      default: '',
    });
    expect(
      pkg.contributes.menus['view/title'].some(
        (m) => m.command === 'unipapers.selectWorkingDir' && m.when === 'view == unipapers.annotationsView'
      )
    ).toBe(true);

    const forbidden = [
      'libraryTree',
      'inspectorView',
      'addByIdentifier',
      'importLocalPdf',
      'createCollection',
      'renameCollection',
      'deleteCollection',
      'searchLibrary',
      'filterByTag',
      'copyBibtex',
      'insertCitation',
      'syncLibraryToPapersDataset',
      'zoteroStudio',
    ];
    const pkgText = JSON.stringify(pkg);
    for (const f of forbidden) {
      expect(pkgText).not.toContain(f);
    }
  });

  it('AnnotationsTreeProvider shows guidance when idle and page-grouped annotations when active', () => {
    const provider = new AnnotationsTreeProvider();

    const idleNodes = provider.getChildren();
    expect(idleNodes).toHaveLength(2);
    expect(idleNodes[0]!.label).toContain('打开 PDF');
    expect(idleNodes[1]!.label).toContain('UniMaterials');

    const emptySession: PdfAnnotationSession = {
      uriString: 'file:///tmp/empty.pdf',
      fsPath: '/tmp/empty.pdf',
      title: 'Empty Paper',
      pageCount: 10,
      synced: true,
      syncSource: 'materials',
      annotations: [],
    };
    provider.setActiveSession(emptySession);
    const emptyNodes = provider.getChildren();
    expect(emptyNodes).toHaveLength(2);
    expect(emptyNodes[0]!.kind).toBe('session');
    expect(emptyNodes[1]!.kind).toBe('empty');

    const activeSession: PdfAnnotationSession = {
      uriString: 'file:///tmp/paper.pdf',
      fsPath: '/tmp/paper.pdf',
      title: 'Graph Paper',
      materialId: 'ptr:MAT1',
      pageCount: 12,
      synced: true,
      syncSource: 'materials',
      annotations: [
        {
          id: 'ptr:A2',
          materialId: 'ptr:MAT1',
          quoteText: 'Page 3 quote',
          note: 'Note 3',
          color: '#ffd400',
          page: 3,
          pageIndex: 2,
          rects: [],
          sortIndex: '00002|000000|00010',
          source: 'materials',
          readOnly: false,
          createdAt: 2,
          updatedAt: 2,
        },
        {
          id: 'ptr:A1',
          materialId: 'ptr:MAT1',
          quoteText: 'Page 1 quote',
          note: '',
          color: '#5fb236',
          page: 1,
          pageIndex: 0,
          rects: [],
          sortIndex: '00000|000000|00010',
          source: 'materials',
          readOnly: false,
          createdAt: 1,
          updatedAt: 1,
        },
      ],
    };
    provider.setActiveSession(activeSession);
    const roots = provider.getChildren();
    expect(roots.map((n) => n.kind)).toEqual(['session', 'page-group', 'page-group']);
    expect(roots[1]!.label).toBe('第 1 页');
    expect(roots[2]!.label).toBe('第 3 页');

    const p1Children = provider.getChildren(roots[1]);
    expect(p1Children).toHaveLength(1);
    expect(p1Children[0]!.contextValue).toBe('unipapers-annotation');
    expect(p1Children[0]!.label).toBe('Page 1 quote');
  });

  it('contains zero colored Unicode emojis across package.json, README.md, src/, and tests/', () => {
    const emojiRegex = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u;
    const filesToCheck: string[] = [
      path.join(pkgRoot, 'package.json'),
      path.join(pkgRoot, 'README.md'),
    ];
    const collectTs = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          collectTs(full);
        } else if (/\.(ts|mjs|js)$/.test(entry.name)) {
          filesToCheck.push(full);
        }
      }
    };
    collectTs(path.join(pkgRoot, 'src'));
    collectTs(path.join(pkgRoot, 'tests'));

    for (const file of filesToCheck) {
      const content = fs.readFileSync(file, 'utf8');
      expect(emojiRegex.test(content), `Unexpected emoji found in ${file}`).toBe(false);
    }
  });

  it('built dist/extension.js bundles cleanly without external @uni/* requires', () => {
    const distFile = path.join(pkgRoot, 'dist', 'extension.js');
    if (!fs.existsSync(distFile)) {
      return;
    }
    const bundle = fs.readFileSync(distFile, 'utf8');
    expect(bundle).not.toMatch(/require\(["']@uni\//);
    expect(bundle).toContain('unipapers.pdfViewer');
    expect(bundle).toContain('unipapers.annotationsView');
    expect(bundle).toContain('unipapers.exportAnnotationsProduct');
  });

  it('detects UniStorage installation and builds workingDir mount mode items accordingly', () => {
    expect(isUniStorageInstalled((id) => (id === 'union.unistorage' ? {} : undefined))).toBe(true);
    expect(isUniStorageInstalled((id) => (id === 'union.unimaterials' ? {} : undefined))).toBe(true);
    expect(isUniStorageInstalled(() => undefined)).toBe(false);

    const withUniStorage = buildFolderMountModeItems(true);
    expect(withUniStorage).toHaveLength(2);
    expect(withUniStorage[0]).toMatchObject({
      mode: 'unistorage',
      label: '挂载 UniStorage 受管文件夹',
    });
    expect(withUniStorage[1]).toMatchObject({
      mode: 'external',
      label: '挂载外部文件夹',
    });

    const withoutUniStorage = buildFolderMountModeItems(false);
    expect(withoutUniStorage).toHaveLength(1);
    expect(withoutUniStorage[0]).toMatchObject({
      mode: 'external',
      label: '挂载外部文件夹',
    });
    expect(withoutUniStorage.some((item) => item.mode === 'unistorage')).toBe(false);

    const candidates = buildManagedFolderCandidates(
      [
        { id: 'm1', label: 'Papers Mount', absPath: '/data/papers' },
        { id: 'm2', label: 'No Path' },
      ],
      [
        { slug: 'unipapers', label: 'UniPapers Zone', relPath: 'UniPapers', absPath: '/ws/UniPapers' },
        { slug: 'dup', label: 'Duplicate Path', absPath: '/data/papers' },
      ]
    );
    expect(candidates).toHaveLength(2);
    expect(candidates[0]).toMatchObject({
      physicalId: 'mount:m1',
      label: 'Papers Mount',
      kind: 'mount',
      absPath: '/data/papers',
    });
    expect(candidates[1]).toMatchObject({
      physicalId: 'workspace:UniPapers',
      label: 'UniPapers Zone',
      kind: 'zone',
      absPath: '/ws/UniPapers',
      relPath: 'UniPapers',
    });

    expect(buildExternalMountRegisterPayload('/Users/demo/papers-folder/')).toEqual({
      role: 'workspace',
      absPath: '/Users/demo/papers-folder',
      label: 'papers-folder',
      ownerPlugin: 'unipapers',
    });

    const extSrc = fs.readFileSync(path.join(pkgRoot, 'src', 'extension.ts'), 'utf8');
    expect(extSrc).toContain("buildExternalMountRegisterPayload(selectedDir, 'unipapers')");
    expect(extSrc).toContain(".call('storage', 'mounts.add'");
    expect(extSrc).toContain('.catch(() => null)');
  });

  it('discovers UniStorage via optional capabilities and surfaces explicit degraded/duplicate states', async () => {
    const disabledAvail = discoverUniStorageAvailability({
      getModule: (id) => (id === 'union.unistorage' ? { id, state: 'disabled', enabled: false } : undefined),
    });
    expect(disabledAvail.available).toBe(false);
    expect(disabledAvail.status).toBe('disabled');
    expect(disabledAvail.reasonCode).toBe('UNISTORAGE_DISABLED');
    expect(disabledAvail.alternativeAction.mode).toBe('external');

    const disabledQuery = await resolveUniStorageMountQuery(disabledAvail, async () => ({ mounts: [], zones: [] }));
    expect(disabledQuery.ok).toBe(false);
    expect(disabledQuery.errorCode).toBe('UNISTORAGE_DISABLED');
    expect(disabledQuery.fallbackMode).toBe('external');

    const unauthAvail = discoverUniStorageAvailability({
      getModule: (id) => (id === 'union.unistorage' ? { id, state: 'active', enabled: true } : undefined),
      hasCapability: () => false,
    });
    expect(unauthAvail.status).toBe('unauthorized');
    expect(unauthAvail.reasonCode).toBe('UNISTORAGE_UNAUTHORIZED');

    const okAvail = discoverUniStorageAvailability({
      getModule: (id) => (id === 'union.unistorage' ? { id, state: 'active', enabled: true } : undefined),
      hasCapability: () => true,
    });
    expect(okAvail.available).toBe(true);
    const rpcErrQuery = await resolveUniStorageMountQuery(okAvail, async () => {
      throw new Error('403 Forbidden: missing storage grant');
    });
    expect(rpcErrQuery.ok).toBe(false);
    expect(rpcErrQuery.errorCode).toBe('UNISTORAGE_UNAUTHORIZED');

    const m1 = registerWorkingDirMount([], '/tmp/papers-dir/');
    expect(m1.status).toBe('mounted');
    expect(m1.deduplicated).toBe(false);
    const m2 = registerWorkingDirMount(m1.mounts, '/tmp/papers-dir');
    expect(m2.status).toBe('duplicate');
    expect(m2.deduplicated).toBe(true);
    expect(m2.mounts).toHaveLength(1);
  });
});
