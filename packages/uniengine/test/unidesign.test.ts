/**
 * UniDesign Engine (DesignSubengine) 单元测试与架构约束自证
 */
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createEngineKernels,
  type EngineKernels,
  type WebTransport,
} from '../dist/kernels/index.js';
import { ProductExportService } from '../dist/product/index.js';
import {
  DESIGN_BOARD_KIND,
  DESIGN_COMPONENT_KIND,
  DESIGN_FILE_KIND,
  DESIGN_PAGE_KIND,
  DESIGN_TOKEN_SET_KIND,
  DesignSubengine,
  assertSafeDesignOutDirRelPath,
  boardToCss,
  compileTokens,
  computeContrastRatio,
  computeDesignCanonicalHash,
  designBoardAlias,
  designComponentAlias,
  designFileAlias,
  designPageAlias,
  designTokenSetAlias,
  parseSvgToNodes,
  renderBoardSvg,
} from '../dist/design/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DESIGN_SRC_DIR = path.resolve(__dirname, '..', 'src', 'design');
const TEST_FILE_PATH = path.resolve(__dirname, 'unidesign.test.ts');
const EMOJI_RE = /\p{Extended_Pictographic}/u;

describe('UniDesign Engine — 完整核心能力与副作用边界自证', () => {
  let wsRoot = '';
  let productRoot = '';
  let kernels: EngineKernels;
  let product: ProductExportService;
  let design: DesignSubengine;
  let mockWebMode: 'ok' | 'offline' | 'auth_error' = 'ok';

  const mockTransport: WebTransport = async (url, init) => {
    if (mockWebMode === 'offline') {
      throw new Error('ECONNREFUSED offline');
    }
    if (mockWebMode === 'auth_error') {
      return new Response('Unauthorized', { status: 401 });
    }
    if (url.includes('/api/rpc/command/get-profile')) {
      return new Response(
        JSON.stringify({ id: 'user-1', email: 'designer@union.local', version: '2.4.0' }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }
    if (url.includes('/api/rpc/command/get-file')) {
      return new Response(
        JSON.stringify({
          id: 'penpot-file-42',
          name: 'Remote Penpot Workspace',
          revn: 17,
          teamId: 'team-alpha',
          data: {
            pages: ['pg-1'],
            pagesIndex: {
              'pg-1': {
                id: 'pg-1',
                name: 'Landing Page',
                background: '#FFFFFF',
                objects: {
                  'frame-1': {
                    id: 'frame-1',
                    name: 'Hero Frame',
                    type: 'frame',
                    x: 10,
                    y: 20,
                    width: 1200,
                    height: 720,
                    shapes: ['rect-1', 'txt-1'],
                  },
                  'rect-1': {
                    id: 'rect-1',
                    name: 'Hero Background',
                    type: 'rect',
                    x: 0,
                    y: 0,
                    width: 1200,
                    height: 720,
                    fills: [{ fillColor: '#0F172A' }],
                  },
                  'txt-1': {
                    id: 'txt-1',
                    name: 'Headline',
                    type: 'text',
                    x: 48,
                    y: 64,
                    width: 600,
                    height: 60,
                    content: 'Open Design System',
                    fills: [{ fillColor: '#F8FAFC' }],
                  },
                },
              },
            },
            components: {
              'cmp-badge': {
                id: 'cmp-badge',
                name: 'StatusBadge',
                objects: {
                  'badge-bg': {
                    id: 'badge-bg',
                    name: 'Badge Bg',
                    type: 'rect',
                    x: 0,
                    y: 0,
                    width: 96,
                    height: 28,
                    fills: [{ fillColor: '#2563EB' }],
                  },
                },
              },
            },
            tokens: {
              color: {
                $type: 'color',
                brand: {
                  primary: { $value: '#2563EB' },
                },
              },
            },
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }
    if (url.includes('/api/rpc/command/update-file') && init?.method === 'POST') {
      return new Response(JSON.stringify({ revn: 18 }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    return new Response('Not Found', { status: 404 });
  };

  beforeEach(async () => {
    mockWebMode = 'ok';
    wsRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'unidesign-ws-'));
    productRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'unidesign-prod-'));
    kernels = createEngineKernels({
      dbPath: ':memory:',
      workspaceRoot: wsRoot,
      webPolicy: { transport: mockTransport },
    });
    product = new ProductExportService({ workspaceRoot: wsRoot, productRoot });
    design = new DesignSubengine({
      kernels,
      writeProductFile: (relPath, content) => product.writeText(relPath, content),
      workspaceRoot: wsRoot,
      productRoot,
    });
  });

  afterEach(async () => {
    kernels.dispose();
    await fs.rm(wsRoot, { recursive: true, force: true });
    await fs.rm(productRoot, { recursive: true, force: true });
  });

  it('registers all 5 design.* PointerKinds with stable URI aliases and CONTAINS DAG', () => {
    const file = design.createFile({
      id: 'app-ui',
      name: 'App Design System',
    });
    const tokens = design.upsertTokenSet({
      fileId: file.id,
      slug: 'core',
      name: 'Core Tokens',
      tokens: {
        color: {
          $type: 'color',
          brand: { primary: { $value: '#2563EB' } },
          surface: { bg: { $value: '#FFFFFF' } },
        },
      },
    });
    const page = design.upsertPage({
      id: 'page-main',
      fileId: file.id,
      name: 'Main Flows',
      index: 0,
    });
    const cmp = design.upsertComponent({
      id: 'cmp-btn',
      fileId: file.id,
      name: 'PrimaryButton',
      nodes: [
        {
          id: 'btn-bg',
          name: 'Background',
          type: 'rect',
          x: 0,
          y: 0,
          width: 140,
          height: 40,
          rx: 8,
          tokenBindings: { fill: 'color.brand.primary' },
        },
        {
          id: 'btn-label',
          name: 'Label',
          type: 'text',
          x: 16,
          y: 12,
          width: 108,
          height: 16,
          text: 'Click Me',
          fill: '#FFFFFF',
        },
      ],
    });
    const matNode = kernels.pointer.createAtom({
      kind: 'material.item',
      label: 'Hero Photo',
      alias: 'material://item/hero-photo',
    });
    const board = design.upsertBoard({
      id: 'board-login',
      fileId: file.id,
      pageId: page.id,
      name: 'Login Screen',
      width: 1280,
      height: 720,
      tokenSetId: tokens.id,
      layoutMode: 'flex',
      cssLayoutProps: { flexDirection: 'column', gap: 16, padding: 24 },
      nodes: [
        {
          id: 'hero-img',
          name: 'Hero',
          type: 'image',
          x: 0,
          y: 0,
          width: 640,
          height: 320,
          materialPtrId: matNode.id,
        },
        {
          id: 'submit-btn',
          name: 'Submit Button',
          type: 'component_instance',
          x: 40,
          y: 360,
          width: 140,
          height: 40,
          componentId: cmp.id,
          overrides: { 'btn-label': { text: 'Sign In' } },
        },
      ],
    });

    assert.equal(kernels.pointer.resolve(designFileAlias(file.id))?.kind, DESIGN_FILE_KIND);
    assert.equal(kernels.pointer.resolve(designPageAlias(file.id, page.id))?.kind, DESIGN_PAGE_KIND);
    assert.equal(kernels.pointer.resolve(designBoardAlias(file.id, board.id))?.kind, DESIGN_BOARD_KIND);
    assert.equal(kernels.pointer.resolve(designComponentAlias(file.id, cmp.id))?.kind, DESIGN_COMPONENT_KIND);
    assert.equal(kernels.pointer.resolve(designTokenSetAlias(file.id, 'core'))?.kind, DESIGN_TOKEN_SET_KIND);

    const fileTree = design.decompose(file.pointerId, { depth: 'full' });
    assert.equal(fileTree.members.length, 2); // page + component
    const pageSub = fileTree.children?.[page.pointerId];
    assert.ok(pageSub);
    assert.equal(pageSub.members[0]?.node.id, board.pointerId);

    // whereUsed traverses INSTANTIATES, USES_TOKENS, USES_MATERIAL, CONTAINS
    const cmpUsages = design.whereUsed(cmp.id);
    assert.ok(cmpUsages.usages.some((u) => u.pointerId === board.pointerId && u.relType === 'INSTANTIATES'));
    assert.ok(cmpUsages.usages.some((u) => u.pointerId === file.pointerId && u.relType === 'CONTAINS'));

    const tokenUsages = design.whereUsed(tokens.pointerId);
    assert.ok(tokenUsages.usages.some((u) => u.pointerId === board.pointerId && u.relType === 'USES_TOKENS'));

    const matUsages = design.whereUsed(matNode.id);
    assert.ok(matUsages.usages.some((u) => u.pointerId === board.pointerId && u.relType === 'USES_MATERIAL'));

    const health = design.health();
    assert.equal(health.ok, true);
    assert.deepEqual(health.counts, {
      files: 1,
      pages: 1,
      boards: 1,
      components: 1,
      tokenSets: 1,
    });
  });

  it('computes deterministic canonicalHash ignoring timestamps and transient viewport offsets', () => {
    const h1 = computeDesignCanonicalHash(DESIGN_BOARD_KIND, {
      fileId: 'f1',
      pageId: 'p1',
      name: 'Dashboard',
      width: 1440,
      height: 900,
      x: 100,
      y: 200,
      layoutMode: 'grid',
      cssLayoutProps: { gridTemplateColumns: '1fr 1fr', gap: 16 },
      nodes: [{ id: 'r1', name: 'Card', type: 'rect', x: 10, y: 10, width: 200, height: 120 }],
    });
    const h2 = computeDesignCanonicalHash(DESIGN_BOARD_KIND, {
      fileId: 'f1',
      pageId: 'p1',
      name: 'Dashboard',
      width: 1440,
      height: 900,
      x: 9999,
      y: -450,
      layoutMode: 'grid',
      cssLayoutProps: { gap: 16, gridTemplateColumns: '1fr 1fr' },
      nodes: [{ id: 'r1', name: 'Card', type: 'rect', x: 500, y: 800, width: 200, height: 120 }],
    });
    assert.equal(h1, h2);

    const h3 = computeDesignCanonicalHash(DESIGN_BOARD_KIND, {
      fileId: 'f1',
      pageId: 'p1',
      name: 'Dashboard',
      width: 1440,
      height: 900,
      layoutMode: 'grid',
      cssLayoutProps: { gridTemplateColumns: '1fr 1fr', gap: 24 },
      nodes: [{ id: 'r1', name: 'Card', type: 'rect', x: 10, y: 10, width: 200, height: 120 }],
    });
    assert.notEqual(h1, h3);
  });

  it('resolves DTCG token aliases, inheritance, WCAG contrast, cycle errors, and compiles w3c/css/tailwind/ts', () => {
    const file = design.createFile({ id: 'tok-file', name: 'Tokens File' });
    const baseSet = design.upsertTokenSet({
      fileId: file.id,
      slug: 'base',
      name: 'Base',
      tokens: {
        color: {
          $type: 'color',
          blue600: { $value: '#2563EB' },
          white: { $value: '#FFFFFF' },
          slate900: { $value: '#0F172A' },
        },
        spacing: {
          $type: 'dimension',
          md: { $value: '16px' },
        },
      },
    });

    const themeSet = design.upsertTokenSet({
      fileId: file.id,
      slug: 'light',
      name: 'Light Theme',
      parentSetId: baseSet.id,
      themeGroup: 'light',
      tokens: {
        color: {
          $type: 'color',
          brand: {
            primary: { $value: '{color.blue600}', $description: 'Primary action color' },
          },
          text: {
            primary: { $value: '{color.slate900}' },
          },
          surface: {
            bg: { $value: '{color.white}' },
          },
        },
        border: {
          focus: { $value: '2px solid {color.brand.primary}' },
        },
      },
    });

    const resolved = design.tokens.resolve(themeSet.id, { fileId: file.id });
    assert.equal(resolved.flatValues['color.brand.primary'], '#2563EB');
    assert.equal(resolved.flatValues['border.focus'], '2px solid #2563EB');
    assert.equal(resolved.flatValues['spacing.md'], '16px');
    assert.equal(resolved.warnings.length, 0);
    assert.ok(resolved.contrastPairs.length >= 1);
    assert.equal(resolved.contrastPairs[0]?.aa, true);

    const wcag = computeContrastRatio('#0F172A', '#FFFFFF');
    assert.ok(wcag.ratio > 15);
    assert.equal(wcag.aa, true);
    assert.equal(wcag.aaa, true);
    assert.equal(wcag.aaLarge, true);

    const cssOut = compileTokens(resolved, 'css');
    assert.ok(cssOut.includes(':root {'));
    assert.ok(cssOut.includes('--color-brand-primary: #2563EB;'));

    const twOut = compileTokens(resolved, 'tailwind');
    assert.ok(twOut.includes('module.exports ='));
    assert.ok(twOut.includes('"primary": "#2563EB"'));

    const tsOut = compileTokens(resolved, 'ts');
    assert.ok(tsOut.includes('export const designTokens ='));
    assert.ok(tsOut.includes('as const;'));

    const w3cOut = compileTokens(resolved, 'w3c');
    const parsedW3c = JSON.parse(w3cOut) as { color: { brand: { primary: { $value: string } } } };
    assert.equal(parsedW3c.color.brand.primary.$value, '#2563EB');

    // Alias cycle detection
    const cyclicSet = design.upsertTokenSet({
      fileId: file.id,
      slug: 'cyclic',
      name: 'Cyclic',
      tokens: {
        a: { $value: '{b}' },
        b: { $value: '{a}' },
      },
    });
    assert.throws(
      () => design.tokens.resolve(cyclicSet.id, { fileId: file.id }),
      /循环依赖/
    );
  });

  it('renders self-contained SVG with component overrides, XML escaping, Flex/Grid CSS, and imports SVG back', () => {
    const file = design.createFile({ id: 'svg-file', name: 'SVG File' });
    const page = design.upsertPage({ id: 'svg-page', fileId: file.id, name: 'Page 1' });
    design.upsertTokenSet({
      fileId: file.id,
      slug: 'ui',
      name: 'UI Tokens',
      tokens: {
        color: {
          $type: 'color',
          accent: { $value: '#1D4ED8' },
          ink: { $value: '#FFFFFF' },
        },
      },
    });
    const cmp = design.upsertComponent({
      id: 'card-cmp',
      fileId: file.id,
      name: 'ActionCard',
      nodes: [
        {
          id: 'card-box',
          name: 'Box',
          type: 'rect',
          x: 0,
          y: 0,
          width: 240,
          height: 80,
          rx: 12,
          tokenBindings: { fill: 'color.accent' },
        },
        {
          id: 'card-title',
          name: 'Title',
          type: 'text',
          x: 16,
          y: 24,
          width: 200,
          height: 24,
          text: 'Default <Title>',
          tokenBindings: { fill: 'color.ink' },
          fontSize: 16,
        },
      ],
    });
    const board = design.upsertBoard({
      id: 'hero-board',
      fileId: file.id,
      pageId: page.id,
      name: 'Hero & Cards',
      width: 800,
      height: 400,
      background: '#F8FAFC',
      tokenSetId: 'ui',
      layoutMode: 'flex',
      cssLayoutProps: { flexDirection: 'row', gap: 20, justifyContent: 'space-between', alignItems: 'center' },
      nodes: [
        {
          id: 'frame-grid',
          name: 'Grid Section',
          type: 'frame',
          x: 20,
          y: 20,
          width: 300,
          height: 120,
          layoutMode: 'grid',
          cssLayoutProps: { gridTemplateColumns: 'repeat(2, 1fr)', gap: 12 },
          children: [
            { id: 'dot', name: 'Dot', type: 'ellipse', x: 10, y: 10, width: 24, height: 24, fill: '#10B981' },
            { id: 'sep', name: 'Sep', type: 'line', x: 0, y: 50, width: 100, height: 0, x2: 100, y2: 50, stroke: '#94A3B8' },
          ],
        },
      ],
    });

    const inst = design.instantiateComponent({
      boardId: board.id,
      componentId: cmp.id,
      x: 360,
      y: 40,
      overrides: {
        'card-title': { text: 'Save & "Continue" <Now>' },
      },
    });
    assert.equal(inst.instanceNode.type, 'component_instance');

    const { svg, css } = design.renderBoardSvg(board.id);
    assert.ok(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 400"'));
    assert.ok(svg.includes('fill="#1D4ED8"'));
    assert.ok(svg.includes('Save &amp; &quot;Continue&quot; &lt;Now&gt;'));
    assert.ok(!svg.includes('<Now>'));
    assert.ok(css.includes('display: flex;'));
    assert.ok(css.includes('justify-content: space-between;'));
    assert.ok(css.includes('display: grid;'));
    assert.ok(css.includes('grid-template-columns: repeat(2, 1fr);'));

    // parseSvgToNodes & importSvgBoard round-trip
    const rawSvg = `
      <svg xmlns="http://www.w3.org/2000/svg" width="640" height="320" viewBox="0 0 640 320">
        <rect id="bg" x="0" y="0" width="640" height="320" rx="8" fill="#111827" />
        <circle id="badge" cx="50" cy="50" r="20" fill="#3B82F6" />
        <ellipse id="pill" cx="150" cy="50" rx="30" ry="15" fill="#10B981" />
        <line id="rule" x1="20" y1="100" x2="620" y2="100" stroke="#374151" stroke-width="2" />
        <path id="icon" d="M 10 10 L 30 30" stroke="#F9FAFB" />
        <text id="heading" x="20" y="140" font-size="24" fill="#FFFFFF">Imported &amp; Ready</text>
      </svg>
    `;
    const parsed = parseSvgToNodes(rawSvg);
    assert.equal(parsed.width, 640);
    assert.equal(parsed.height, 320);
    assert.equal(parsed.nodes.length, 6);
    assert.equal(parsed.nodes[1]?.type, 'ellipse');
    assert.equal(parsed.nodes[1]?.width, 40);
    assert.equal(parsed.nodes[5]?.text, 'Imported & Ready');

    const importedBoard = design.importSvgBoard({
      fileId: file.id,
      pageId: page.id,
      name: 'Imported Banner',
      svgText: rawSvg,
    });
    assert.equal(importedBoard.width, 640);
    assert.equal(importedBoard.nodes.length, 6);
    const rerendered = renderBoardSvg(importedBoard);
    assert.ok(rerendered.includes('Imported &amp; Ready'));
  });

  it('bridges Penpot via mocked WebKernel and degrades gracefully when unconfigured/offline/unauthorized', async () => {
    // 1. Unconfigured
    const unconf = await design.penpot.status();
    assert.deepEqual(unconf, { configured: false, reachability: 'unconfigured' });
    const unconfPull = await design.penpot.pull({ penpotFileId: 'penpot-file-42' });
    assert.equal(unconfPull.ok, false);
    assert.equal(unconfPull.reachability, 'unconfigured');

    // 2. Configured + reachable
    const settings = design.penpot.configure({
      baseUrl: 'http://localhost:9001',
      accessToken: 'secret-token',
      teamId: 'team-alpha',
    });
    assert(!('accessToken' in settings));
    const statusOk = await design.penpot.status();
    assert.equal(statusOk.configured, true);
    assert.equal(statusOk.reachability, 'reachable');
    assert.equal(statusOk.serverVersion, '2.4.0');

    const pullRes = await design.penpot.pull({ penpotFileId: 'penpot-file-42' });
    assert.equal(pullRes.ok, true);
    assert.equal(pullRes.pagesImported, 1);
    assert.equal(pullRes.boardsImported, 1);
    assert.equal(pullRes.componentsImported, 1);
    assert.equal(pullRes.tokenSetsImported, 1);
    assert.ok(pullRes.file);

    const pushRes = await design.penpot.push({ fileId: pullRes.file!.id });
    assert.equal(pushRes.ok, true);
    assert.equal(pushRes.rev, '18');

    // 3. Auth error
    mockWebMode = 'auth_error';
    const statusAuth = await design.penpot.status();
    assert.equal(statusAuth.reachability, 'auth_error');

    // 4. Offline network error
    mockWebMode = 'offline';
    const statusOffline = await design.penpot.status();
    assert.equal(statusOffline.configured, true);
    assert.equal(statusOffline.reachability, 'unreachable');
    assert.ok(statusOffline.error?.includes('offline'));
    const pullOffline = await design.penpot.pull({ penpotFileId: 'penpot-file-42' });
    assert.equal(pullOffline.ok, false);
    assert.equal(pullOffline.reachability, 'unreachable');
  });

  it('bakes static SVG, tokens, Tailwind preset, and offline CSP-safe HTML spec to productRoot with anchor stripping and traversal guard', async () => {
    assert.throws(() => assertSafeDesignOutDirRelPath('../escape'), /目录穿越/);
    assert.throws(() => assertSafeDesignOutDirRelPath('/abs/path'), /禁止绝对路径/);
    assert.throws(() => assertSafeDesignOutDirRelPath('bad\0path'), /非法空字符/);

    const file = design.createFile({ id: 'bake-file', name: 'Marketing Site' });
    const page = design.upsertPage({ id: 'bake-page', fileId: file.id, name: 'Home' });
    const tokens = design.upsertTokenSet({
      fileId: file.id,
      slug: 'brand',
      name: 'Brand Tokens',
      tokens: {
        color: {
          $type: 'color',
          brand: { primary: { $value: '#0284C7' } },
          text: { main: { $value: '#0F172A' } },
          surface: { canvas: { $value: '#FFFFFF' } },
        },
      },
    });
    const fakeAnchorNode = kernels.pointer.createAtom({
      kind: 'doc.section',
      label: 'Hero Copy',
    });
    design.upsertBoard({
      id: 'home-hero',
      fileId: file.id,
      pageId: page.id,
      name: 'Home Hero',
      width: 1024,
      height: 512,
      tokenSetId: tokens.id,
      layoutMode: 'flex',
      cssLayoutProps: { flexDirection: 'column', gap: 16 },
      nodes: [
        {
          id: 'hero-rect',
          name: 'Hero Surface',
          type: 'rect',
          x: 0,
          y: 0,
          width: 1024,
          height: 512,
          tokenBindings: { fill: 'color.brand.primary' },
        },
        {
          id: 'hero-copy',
          name: 'Copy',
          type: 'text',
          x: 40,
          y: 60,
          width: 600,
          height: 40,
          text: `Welcome ${fakeAnchorNode.id}`,
          fill: '#FFFFFF',
        },
      ],
    });

    assert.throws(
      () => design.bake({ fileId: file.id, outDirRelPath: '../../outside' }),
      /目录穿越/
    );

    const baked = design.bake({
      fileId: file.id,
      outDirRelPath: 'design/marketing-site',
      targets: ['svg', 'tokens-json', 'tokens-css', 'tailwind', 'ts', 'html'],
    });
    assert.equal(baked.outDirRelPath, 'design/marketing-site');
    assert.equal(baked.artifacts.length, 6);
    assert.ok(baked.strippedAnchorsCount >= 1);

    const svgText = await fs.readFile(path.join(productRoot, 'design/marketing-site/boards/home-hero.svg'), 'utf8');
    const htmlText = await fs.readFile(path.join(productRoot, 'design/marketing-site/design-spec.html'), 'utf8');
    const cssText = await fs.readFile(path.join(productRoot, 'design/marketing-site/tokens.css'), 'utf8');
    const twText = await fs.readFile(path.join(productRoot, 'design/marketing-site/tailwind.preset.cjs'), 'utf8');

    assert.ok(svgText.includes('fill="#0284C7"'));
    assert.ok(!svgText.includes(fakeAnchorNode.id));
    assert.ok(!htmlText.includes(fakeAnchorNode.id));
    assert.ok(!htmlText.includes('<script'));
    assert.equal(EMOJI_RE.test(svgText), false);
    assert.equal(EMOJI_RE.test(htmlText), false);
    assert.ok(cssText.includes('--color-brand-primary: #0284C7;'));
    assert.ok(twText.includes('module.exports ='));
  });

  it('enforces zero bare node:fs, zero bare fetch, and zero colored Unicode emojis in src/design and test', async () => {
    const srcFiles = (await fs.readdir(DESIGN_SRC_DIR)).filter((f) => f.endsWith('.ts'));
    assert.ok(srcFiles.length >= 7);
    const fsImportRe = /(?:from|import|require)\s*(?:\(\s*)?['"](?:node:)?fs(?:\/promises)?['"]/;
    const bareFetchRe = /\b(?:globalThis\.)?fetch\s*\(/;
    for (const fileName of srcFiles) {
      const content = await fs.readFile(path.join(DESIGN_SRC_DIR, fileName), 'utf8');
      assert.equal(
        fsImportRe.test(content),
        false,
        `${fileName} must not import node:fs`
      );
      assert.equal(
        bareFetchRe.test(content),
        false,
        `${fileName} must not call bare fetch()`
      );
      assert.equal(
        EMOJI_RE.test(content),
        false,
        `${fileName} must not contain colored Unicode emojis`
      );
    }
    const testContent = await fs.readFile(TEST_FILE_PATH, 'utf8');
    assert.equal(EMOJI_RE.test(testContent), false, 'test file must not contain colored Unicode emojis');
  });
});
