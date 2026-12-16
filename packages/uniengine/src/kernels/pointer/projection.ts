/**
 * Pointer Kernel 多态投影引擎（Transition State Polymorphic Projection）
 *
 * 原则：
 * - 零裸 `node:fs` 导入：所有读取均通过 PointerKernel / VaultKernel 完成；
 * - 投影是纯只读计算视图，绝不修改底层 Pointer 节点、边或 Vault 文件；
 * - 同一 `ptr:<ulid>` 或外部别名可按需投影为 badge / card / tree / table / code / citation / graph / cards / markdown。
 */
import type { DecomposeResult, PointerKernel, PointerNode } from './index.js';
import type { VaultKernel } from '../vault/index.js';

export type PolymorphicProjection =
  | 'badge'
  | 'card'
  | 'tree'
  | 'table'
  | 'code'
  | 'citation'
  | 'graph'
  | 'cards'
  | 'markdown';

export const ALL_POLYMORPHIC_PROJECTIONS: readonly PolymorphicProjection[] = [
  'badge',
  'card',
  'tree',
  'table',
  'code',
  'citation',
  'graph',
  'cards',
  'markdown',
];

export interface AvailableProjectionsResult {
  pointerId: string;
  kind: string;
  label: string;
  defaultProjection: PolymorphicProjection;
  available: PolymorphicProjection[];
}

export interface PointerProjectionResult {
  pointerId: string;
  kind: string;
  label: string;
  canonicalHash: string | null;
  projection: PolymorphicProjection;
  availableProjections: PolymorphicProjection[];
  summaryText: string;
  markdown: string;
  payload: Record<string, unknown>;
  resolvedAt: number;
}

export interface ProjectPointerOptions {
  vault?: VaultKernel;
}

const CODE_EXTENSION_TO_LANG: Record<string, string> = {
  '.ts': 'ts',
  '.tsx': 'tsx',
  '.js': 'js',
  '.jsx': 'jsx',
  '.mjs': 'js',
  '.cjs': 'js',
  '.py': 'python',
  '.rs': 'rust',
  '.go': 'go',
  '.java': 'java',
  '.c': 'c',
  '.cpp': 'cpp',
  '.h': 'c',
  '.hpp': 'cpp',
  '.css': 'css',
  '.html': 'html',
  '.json': 'json',
  '.yaml': 'yaml',
  '.yml': 'yaml',
  '.sh': 'bash',
  '.sql': 'sql',
  '.um': 'mermaid',
  '.mmd': 'mermaid',
  '.mermaid': 'mermaid',
};

function getExtLower(relPath: string): string {
  const dot = relPath.lastIndexOf('.');
  return dot >= 0 ? relPath.slice(dot).toLowerCase() : '';
}

function isCodePath(relPath: unknown): boolean {
  if (typeof relPath !== 'string' || !relPath) return false;
  return getExtLower(relPath) in CODE_EXTENSION_TO_LANG;
}

function inferLanguage(props: Record<string, unknown>, kind: string): string {
  if (typeof props.language === 'string' && props.language.trim()) {
    return props.language.trim().toLowerCase();
  }
  const relPath =
    typeof props.relPath === 'string'
      ? props.relPath
      : typeof props.filePath === 'string'
        ? props.filePath
        : '';
  if (relPath) {
    const ext = getExtLower(relPath);
    if (ext in CODE_EXTENSION_TO_LANG) return CODE_EXTENSION_TO_LANG[ext]!;
  }
  if (kind.startsWith('code.')) {
    const sub = kind.slice('code.'.length);
    if (sub === 'ts' || sub === 'js' || sub === 'python') return sub;
  }
  return 'text';
}

function computeProjectionMeta(
  node: PointerNode,
  decomposed: DecomposeResult
): { defaultProjection: PolymorphicProjection; available: PolymorphicProjection[] } {
  const kind = node.kind;
  const props = node.props ?? {};
  const availableSet = new Set<PolymorphicProjection>(['badge', 'card', 'markdown']);

  const hasStructure = decomposed.members.length > 0 || decomposed.internalEdges.length > 0;
  if (
    hasStructure ||
    kind === 'vault.dir' ||
    kind.startsWith('unimap.') ||
    kind === 'office.doc' ||
    kind.startsWith('doc.')
  ) {
    availableSet.add('tree');
    availableSet.add('graph');
  }

  if (
    kind.startsWith('dataset.table') ||
    Array.isArray(props.header) ||
    Array.isArray(props.rows) ||
    Array.isArray(props.columns) ||
    decomposed.members.length > 0
  ) {
    availableSet.add('table');
  }

  if (
    kind.startsWith('code.') ||
    typeof props.code === 'string' ||
    typeof props.source === 'string' ||
    typeof props.language === 'string' ||
    isCodePath(props.relPath)
  ) {
    availableSet.add('code');
  }

  if (
    kind.startsWith('quote.') ||
    props.citation !== undefined ||
    props.author !== undefined ||
    props.authors !== undefined ||
    props.doi !== undefined ||
    props.arxivId !== undefined ||
    props.quoteText !== undefined
  ) {
    availableSet.add('citation');
  }

  if (
    kind.startsWith('card.') ||
    props.front !== undefined ||
    props.back !== undefined ||
    (props.fields !== undefined && typeof props.fields === 'object' && props.fields !== null)
  ) {
    availableSet.add('cards');
  }

  let defaultProjection: PolymorphicProjection = 'card';
  if (kind.startsWith('quote.')) {
    defaultProjection = 'citation';
  } else if (kind.startsWith('code.')) {
    defaultProjection = 'code';
  } else if (kind.startsWith('card.')) {
    defaultProjection = 'cards';
  } else if (kind.startsWith('dataset.table')) {
    defaultProjection = 'table';
  } else if (
    kind === 'vault.dir' ||
    kind.startsWith('unimap.') ||
    kind === 'office.doc'
  ) {
    defaultProjection = 'tree';
  }

  availableSet.add(defaultProjection);

  const available = ALL_POLYMORPHIC_PROJECTIONS.filter((p) => availableSet.has(p));
  return { defaultProjection, available };
}

/** 列出指定 Pointer 可用的多态投影视图及默认推荐投影 */
export function listAvailableProjections(
  pointer: PointerKernel,
  idOrAlias: string
): AvailableProjectionsResult {
  const node = pointer.resolve(idOrAlias);
  if (!node) {
    throw new Error(`Pointer 不存在 (${idOrAlias})`);
  }
  const decomposed = pointer.decompose(node.id, { depth: 1 });
  const { defaultProjection, available } = computeProjectionMeta(node, decomposed);
  return {
    pointerId: node.id,
    kind: node.kind,
    label: node.label,
    defaultProjection,
    available,
  };
}

function escapeMdTableCell(val: unknown): string {
  const str =
    val === null || val === undefined
      ? ''
      : typeof val === 'string'
        ? val
        : typeof val === 'number' || typeof val === 'boolean'
          ? String(val)
          : JSON.stringify(val);
  return str.replace(/\|/g, '\\|').replace(/[\r\n]+/g, ' ');
}

function escapeMermaidLabel(text: string): string {
  return text.replace(/"/g, "'").replace(/[\r\n]+/g, ' ').trim() || 'node';
}

interface TreeProjectionNode {
  id: string;
  kind: string;
  label: string;
  canonicalHash: string | null;
  children: TreeProjectionNode[];
}

function buildTreeProjectionNode(dec: DecomposeResult): TreeProjectionNode {
  return {
    id: dec.root.id,
    kind: dec.root.kind,
    label: dec.root.label,
    canonicalHash: dec.root.canonicalHash,
    children: dec.members.map((m) => {
      const sub = dec.children?.[m.node.id];
      if (sub) return buildTreeProjectionNode(sub);
      return {
        id: m.node.id,
        kind: m.node.kind,
        label: m.node.label,
        canonicalHash: m.node.canonicalHash,
        children: [],
      };
    }),
  };
}

function renderTreeMarkdownLines(node: TreeProjectionNode, depth = 0): string[] {
  const indent = '  '.repeat(depth);
  const lines = [`${indent}- **${node.label}** (\`${node.kind}\`, \`${node.id}\`)`];
  for (const child of node.children) {
    lines.push(...renderTreeMarkdownLines(child, depth + 1));
  }
  return lines;
}

function collectGraphFromDecompose(
  dec: DecomposeResult,
  nodesMap: Map<string, { id: string; kind: string; label: string }>,
  edges: Array<{ src: string; dst: string; relType: string }>
): void {
  if (!nodesMap.has(dec.root.id)) {
    nodesMap.set(dec.root.id, {
      id: dec.root.id,
      kind: dec.root.kind,
      label: dec.root.label,
    });
  }
  for (const m of dec.members) {
    if (!nodesMap.has(m.node.id)) {
      nodesMap.set(m.node.id, {
        id: m.node.id,
        kind: m.node.kind,
        label: m.node.label,
      });
    }
    edges.push({ src: dec.root.id, dst: m.node.id, relType: 'CONTAINS' });
    const sub = dec.children?.[m.node.id];
    if (sub) {
      collectGraphFromDecompose(sub, nodesMap, edges);
    }
  }
  for (const e of dec.internalEdges) {
    edges.push({ src: e.srcId, dst: e.dstId, relType: e.relType });
  }
}

function safeReadVaultText(vault: VaultKernel | undefined, props: Record<string, unknown>): string | null {
  if (!vault) return null;
  const relPath =
    typeof props.relPath === 'string'
      ? props.relPath
      : typeof props.filePath === 'string'
        ? props.filePath
        : null;
  if (!relPath) return null;
  try {
    return vault.readTextIfExists(relPath);
  } catch {
    return null;
  }
}

/** 将指定 Pointer 投影为目标多态视图（纯只读计算，不修改底层真相源） */
export function projectPointer(
  pointer: PointerKernel,
  idOrAlias: string,
  projection?: PolymorphicProjection,
  params: Record<string, unknown> = {},
  options: ProjectPointerOptions = {}
): PointerProjectionResult {
  const node = pointer.resolve(idOrAlias);
  if (!node) {
    throw new Error(`Pointer 不存在 (${idOrAlias})`);
  }

  const shallowDecompose = pointer.decompose(node.id, { depth: 1 });
  const { defaultProjection, available } = computeProjectionMeta(node, shallowDecompose);
  const targetProjection = projection ?? defaultProjection;

  if (!ALL_POLYMORPHIC_PROJECTIONS.includes(targetProjection)) {
    throw new Error(`无效的多态投影模态: ${String(targetProjection)}`);
  }

  const requestedDepth =
    params.depth === 'full'
      ? 'full'
      : typeof params.depth === 'number' && Number.isFinite(params.depth) && params.depth >= 1
        ? Math.floor(params.depth)
        : targetProjection === 'tree' || targetProjection === 'graph'
          ? 2
          : 1;

  const decomposed =
    requestedDepth === 1
      ? shallowDecompose
      : pointer.decompose(node.id, { depth: requestedDepth });

  const aliases = pointer.listAliases(node.id);
  const props = node.props ?? {};
  const resolvedAt = Date.now();

  let summaryText = '';
  let markdown = '';
  let payload: Record<string, unknown> = {};

  switch (targetProjection) {
    case 'badge': {
      summaryText = `[${node.kind}] ${node.label} (${node.id})`;
      markdown = `\`[${node.kind}]\` **${node.label}** (\`${node.id}\`)`;
      payload = {
        id: node.id,
        kind: node.kind,
        label: node.label,
        aliases,
        contentHash: node.contentHash,
        canonicalHash: node.canonicalHash,
        memberCount: decomposed.members.length,
      };
      break;
    }

    case 'card': {
      summaryText = `${node.label} (${node.kind}, ${decomposed.members.length} members)`;
      const lines = [
        `### ${node.label}`,
        '',
        `- ID: \`${node.id}\``,
        `- Kind: \`${node.kind}\``,
        ...(aliases.length > 0 ? [`- Aliases: ${aliases.map((a) => `\`${a}\``).join(', ')}`] : []),
        ...(node.canonicalHash ? [`- CanonicalHash: \`${node.canonicalHash}\``] : []),
        `- Members: ${decomposed.members.length}`,
        `- InternalEdges: ${decomposed.internalEdges.length}`,
      ];
      const propKeys = Object.keys(props).slice(0, 12);
      if (propKeys.length > 0) {
        lines.push('', '#### Properties', '');
        for (const k of propKeys) {
          lines.push(`- \`${k}\`: ${escapeMdTableCell(props[k])}`);
        }
      }
      markdown = lines.join('\n');
      payload = {
        id: node.id,
        kind: node.kind,
        label: node.label,
        aliases,
        props,
        contentHash: node.contentHash,
        canonicalHash: node.canonicalHash,
        memberCount: decomposed.members.length,
        edgeCount: decomposed.internalEdges.length,
        createdAt: node.createdAt,
        updatedAt: node.updatedAt,
      };
      break;
    }

    case 'tree': {
      const tree = buildTreeProjectionNode(decomposed);
      summaryText = `${node.label}: ${tree.children.length} direct children`;
      markdown = renderTreeMarkdownLines(tree).join('\n');
      payload = {
        root: tree,
        depth: requestedDepth,
        directMemberCount: decomposed.members.length,
      };
      break;
    }

    case 'table': {
      let columns: string[];
      let rows: unknown[][];

      if (Array.isArray(props.header) || Array.isArray(props.rows)) {
        const rawHeader = Array.isArray(props.header)
          ? props.header.map((c) => String(c))
          : Array.isArray(props.columns)
            ? props.columns.map((c) => String(c))
            : [];
        const rawRows = Array.isArray(props.rows)
          ? props.rows.map((r) => (Array.isArray(r) ? r : [r]))
          : [];
        columns =
          rawHeader.length > 0
            ? rawHeader
            : rawRows[0]
              ? rawRows[0].map((_, idx) => `col_${idx + 1}`)
              : ['value'];
        rows = rawRows;
      } else if (decomposed.members.length > 0) {
        columns = ['order', 'id', 'kind', 'label', 'canonicalHash'];
        rows = decomposed.members.map((m) => [
          m.orderIndex,
          m.node.id,
          m.node.kind,
          m.node.label,
          m.node.canonicalHash ?? '',
        ]);
      } else {
        columns = ['key', 'value'];
        rows = Object.entries(props).map(([k, v]) => [k, v]);
        if (rows.length === 0) {
          rows = [
            ['id', node.id],
            ['kind', node.kind],
            ['label', node.label],
          ];
        }
      }

      summaryText = `Table (${columns.length} cols, ${rows.length} rows)`;
      const headerLine = `| ${columns.map(escapeMdTableCell).join(' | ')} |`;
      const sepLine = `| ${columns.map(() => '---').join(' | ')} |`;
      const bodyLines = rows.map(
        (r) => `| ${columns.map((_, i) => escapeMdTableCell(r[i])).join(' | ')} |`
      );
      markdown = [headerLine, sepLine, ...bodyLines].join('\n');
      payload = {
        columns,
        rows,
        totalRows: rows.length,
      };
      break;
    }

    case 'code': {
      const language = inferLanguage(props, node.kind);
      const vaultText =
        typeof props.code !== 'string' &&
        typeof props.source !== 'string' &&
        typeof props.text !== 'string'
          ? safeReadVaultText(options.vault, props)
          : null;
      const codeText =
        typeof props.code === 'string'
          ? props.code
          : typeof props.source === 'string'
            ? props.source
            : typeof props.text === 'string'
              ? props.text
              : vaultText !== null
                ? vaultText
                : JSON.stringify(props, null, 2);
      const lineCount = codeText.length === 0 ? 0 : codeText.split(/\r?\n/).length;
      summaryText = `Code (${language}, ${lineCount} lines)`;
      markdown = `\`\`\`${language}\n${codeText}\n\`\`\``;
      payload = {
        id: node.id,
        kind: node.kind,
        label: node.label,
        language,
        relPath: typeof props.relPath === 'string' ? props.relPath : null,
        code: codeText,
        lineCount,
      };
      break;
    }

    case 'citation': {
      const usedParents = node.kind === 'quote.excerpt' ? pointer.whereUsed(node.id) : [];
      const paperParent = usedParents.find((p) => p.kind === 'quote.paper') ?? usedParents[0];
      const parentProps = paperParent?.props ?? {};
      const title =
        typeof props.paperTitle === 'string'
          ? props.paperTitle
          : typeof props.title === 'string'
            ? props.title
            : typeof parentProps.title === 'string'
              ? parentProps.title
              : node.label;
      const authors = Array.isArray(props.authors)
        ? props.authors.map(String)
        : typeof props.author === 'string'
          ? [props.author]
          : Array.isArray(parentProps.authors)
            ? parentProps.authors.map(String)
            : [];
      const year = props.year ?? parentProps.year;
      const venue =
        typeof props.venue === 'string'
          ? props.venue
          : typeof parentProps.venue === 'string'
            ? parentProps.venue
            : undefined;
      const doi =
        typeof props.doi === 'string'
          ? props.doi
          : typeof parentProps.doi === 'string'
            ? parentProps.doi
            : undefined;
      const arxivId =
        typeof props.arxivId === 'string'
          ? props.arxivId
          : typeof parentProps.arxivId === 'string'
            ? parentProps.arxivId
            : undefined;
      const citeKey =
        typeof props.citeKey === 'string'
          ? props.citeKey
          : typeof parentProps.citeKey === 'string'
            ? parentProps.citeKey
            : undefined;
      const quoteText =
        typeof props.quoteText === 'string'
          ? props.quoteText
          : typeof props.text === 'string'
            ? props.text
            : undefined;
      const note = typeof props.note === 'string' ? props.note : undefined;
      const page = props.page !== undefined ? String(props.page) : undefined;

      const authorText = authors.length > 0 ? authors.join(', ') : 'Unknown';
      const yearText = year !== undefined ? ` (${String(year)})` : '';
      const venueText = venue ? `. ${venue}` : '';
      const doiText = doi ? ` doi:${doi}` : '';
      const formatted =
        typeof props.citation === 'string'
          ? props.citation
          : `${authorText}${yearText}. ${title}${venueText}.${doiText}`.trim();

      const mdLines: string[] = [];
      if (quoteText) {
        mdLines.push(`> ${quoteText.replace(/\r?\n/g, '\n> ')}`);
        mdLines.push('');
      }
      mdLines.push(`- Citation: ${formatted}`);
      if (citeKey) mdLines.push(`- CiteKey: \`${citeKey}\``);
      if (page) mdLines.push(`- Page: ${page}`);
      if (note) mdLines.push(`- Note: ${note}`);

      summaryText = quoteText ? `"${quoteText.slice(0, 80)}" -- ${formatted}` : formatted;
      markdown = mdLines.join('\n');
      payload = {
        id: node.id,
        kind: node.kind,
        label: node.label,
        citeKey: citeKey ?? null,
        title,
        authors,
        year: year ?? null,
        venue: venue ?? null,
        doi: doi ?? null,
        arxivId: arxivId ?? null,
        quoteText: quoteText ?? null,
        note: note ?? null,
        page: page ?? null,
        formatted,
      };
      break;
    }

    case 'graph': {
      const nodesMap = new Map<string, { id: string; kind: string; label: string }>();
      const edges: Array<{ src: string; dst: string; relType: string }> = [];
      collectGraphFromDecompose(decomposed, nodesMap, edges);
      const nodes = Array.from(nodesMap.values());

      const idToSym = new Map<string, string>();
      nodes.forEach((n, idx) => idToSym.set(n.id, `n${idx}`));

      const mermaidLines = ['flowchart TD'];
      for (const n of nodes) {
        const sym = idToSym.get(n.id)!;
        mermaidLines.push(`  ${sym}["${escapeMermaidLabel(n.label)} (${escapeMermaidLabel(n.kind)})"]`);
      }
      for (const e of edges) {
        const srcSym = idToSym.get(e.src);
        const dstSym = idToSym.get(e.dst);
        if (srcSym && dstSym) {
          mermaidLines.push(`  ${srcSym} -->|${escapeMermaidLabel(e.relType)}| ${dstSym}`);
        }
      }
      const mermaid = mermaidLines.join('\n');
      summaryText = `Graph (${nodes.length} nodes, ${edges.length} edges)`;
      markdown = `\`\`\`mermaid\n${mermaid}\n\`\`\``;
      payload = {
        nodes,
        edges,
        mermaid,
      };
      break;
    }

    case 'cards': {
      const rawFields =
        props.fields && typeof props.fields === 'object' && !Array.isArray(props.fields)
          ? (props.fields as Record<string, unknown>)
          : {};
      const cards: Array<{
        id: string;
        front: string;
        back: string;
        tags: string[];
        modelId?: string;
      }> = [];

      if (
        typeof props.front === 'string' ||
        typeof props.back === 'string' ||
        typeof rawFields.Front === 'string' ||
        typeof rawFields.Back === 'string' ||
        typeof rawFields.Text === 'string'
      ) {
        cards.push({
          id: node.id,
          front: String(props.front ?? rawFields.Front ?? rawFields.Text ?? node.label),
          back: String(props.back ?? rawFields.Back ?? rawFields.Extra ?? ''),
          tags: Array.isArray(props.tags) ? props.tags.map(String) : [],
          modelId: typeof props.modelId === 'string' ? props.modelId : undefined,
        });
      } else if (decomposed.members.length > 0) {
        for (const m of decomposed.members) {
          const mp = m.node.props ?? {};
          const mf =
            mp.fields && typeof mp.fields === 'object' && !Array.isArray(mp.fields)
              ? (mp.fields as Record<string, unknown>)
              : {};
          cards.push({
            id: m.node.id,
            front: String(mp.front ?? mf.Front ?? mf.Text ?? m.node.label),
            back: String(mp.back ?? mf.Back ?? mf.Extra ?? ''),
            tags: Array.isArray(mp.tags) ? mp.tags.map(String) : [],
            modelId: typeof mp.modelId === 'string' ? mp.modelId : undefined,
          });
        }
      } else {
        cards.push({
          id: node.id,
          front: node.label,
          back: typeof props.note === 'string' ? props.note : JSON.stringify(props),
          tags: Array.isArray(props.tags) ? props.tags.map(String) : [],
        });
      }

      summaryText = `Cards (${cards.length})`;
      const mdBlocks = cards.map((c, idx) =>
        [
          `#### Card ${idx + 1}: ${c.id}`,
          '',
          `- **Front:** ${c.front}`,
          `- **Back:** ${c.back}`,
          ...(c.tags.length > 0 ? [`- **Tags:** ${c.tags.join(', ')}`] : []),
        ].join('\n')
      );
      markdown = mdBlocks.join('\n\n');
      payload = {
        cards,
        count: cards.length,
      };
      break;
    }

    case 'markdown': {
      const vaultText = safeReadVaultText(options.vault, props);
      const bodyText =
        typeof props.content === 'string'
          ? props.content
          : typeof props.text === 'string'
            ? props.text
            : typeof props.quoteText === 'string'
              ? props.quoteText
              : typeof props.note === 'string'
                ? props.note
                : vaultText;

      const mdLines = [`# ${node.label}`, ''];
      if (bodyText !== null && bodyText !== undefined && bodyText !== '') {
        mdLines.push(bodyText);
      } else {
        mdLines.push(`- ID: \`${node.id}\``);
        mdLines.push(`- Kind: \`${node.kind}\``);
        if (aliases.length > 0) {
          mdLines.push(`- Aliases: ${aliases.map((a) => `\`${a}\``).join(', ')}`);
        }
      }
      if (decomposed.members.length > 0) {
        mdLines.push('', '## Members', '');
        for (const m of decomposed.members) {
          mdLines.push(`- **${m.node.label}** (\`${m.node.kind}\`, \`${m.node.id}\`)`);
        }
      }
      summaryText = bodyText
        ? `${node.label}: ${bodyText.split(/\r?\n/)[0]?.slice(0, 100) ?? ''}`
        : `${node.label} (${node.kind})`;
      markdown = mdLines.join('\n');
      payload = {
        id: node.id,
        kind: node.kind,
        label: node.label,
        content: bodyText ?? null,
        members: decomposed.members.map((m) => ({
          id: m.node.id,
          kind: m.node.kind,
          label: m.node.label,
        })),
      };
      break;
    }
  }

  return {
    pointerId: node.id,
    kind: node.kind,
    label: node.label,
    canonicalHash: node.canonicalHash,
    projection: targetProjection,
    availableProjections: available,
    summaryText,
    markdown,
    payload,
    resolvedAt,
  };
}
