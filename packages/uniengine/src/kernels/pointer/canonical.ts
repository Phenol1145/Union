/**
 * 统一范畴模型、唯一标准型与语法文本范畴化引擎（Pointer Kernel Canonical Engine）
 *
 * 对照 docs/design/canonical-category-architecture.md 实现：
 * - 公共原语：normalizeAtomText / stableCanonicalJson / sha256Hex / compareCanonical
 * - Unimap Merkle-AHU 标准型：canonicalizeUnimap（支持 .um / .mmd / MindMapDocument / UmFile）
 * - Unicards 双部关系集标准型：canonicalizeUnicards（商去卡型语法糖、Note ID、顺序与 FSRS 参数）
 * - 含跨边/环一般箭图标准型：canonicalizeQuiver（1-WL 颜色细化 + 对称破缺回溯规范标号）
 * - Markdown 语法范畴化与 L1/L3 标准型：canonicalizeMarkdown（纯 TS 块/行内解析 + LINKS_TO / CITES）
 * - TS/JS 源码语法范畴化与 L1-L3 标准型：canonicalizeCode（typescript AST + De Bruijn + 顶层声明序归一化）
 * - 跨模态自然函子：projectUnimapToUnicards / foldUnicardsToUnimap
 * - Vault 文件物化入口：materializeCategorizedFile（写入 canonical_hash 并注册 Symbol/Section 子图）
 *
 * 严格遵循副作用边界：零裸文件系统读取导入。
 */
import * as crypto from 'node:crypto';
import ts from 'typescript';
import { isFlowDocument, isMindMapDocument, parseUmFile } from '@uni/unimap-engine';
import type {
  AnyDocument,
  FlowDocument,
  MindMapDocument,
  MindMapNode,
  UmFile,
} from '@uni/unimap-engine';
import type { Note } from '@uni/unicards';
import type { DecomposeResult, PointerKernel, PointerNode } from './index.js';
import type { FileSubEdgeSpec, FileSubNodeSpec, VaultKernel } from '../vault/index.js';

export type CanonicalKind = 'unimap' | 'unicards' | 'quiver' | 'markdown' | 'code';
export type CanonicalLevel = 'L1' | 'L2' | 'L3';

export interface CanonicalResult {
  kind: CanonicalKind;
  level: CanonicalLevel;
  canonicalForm: unknown;
  canonicalJson: string;
  canonicalHash: string;
  stats: {
    objectCount: number;
    morphismCount: number;
  };
}

export interface CategorizedNodeSpec {
  key: string;
  kind: string;
  label: string;
  props?: Record<string, unknown>;
  canonicalHash?: string | null;
  orderIndex?: number;
  parentKey?: string;
}

export interface CategorizedEdgeSpec {
  src: string;
  dst: string;
  relType: string;
  layer: 'syn' | 'sem';
  props?: Record<string, unknown>;
  orderIndex?: number;
}

export interface CategorizedFileGraph {
  fileKind: 'markdown' | 'code' | 'unimap';
  nodes: CategorizedNodeSpec[];
  edges: CategorizedEdgeSpec[];
  synEdges: CategorizedEdgeSpec[];
  semEdges: CategorizedEdgeSpec[];
}

export interface NormalizeAtomTextOptions {
  preserveIndent?: boolean;
}

// ---------- 1. 公共原语 ----------

function compareUtf16(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

/** 原子文本归一化：Unicode NFC、统一换行 \n、裁剪首尾与行尾多余空白 */
export function normalizeAtomText(text: string, options?: NormalizeAtomTextOptions): string {
  const nfc = (text ?? '').normalize('NFC').replace(/\r\n?/g, '\n');
  const lines = nfc.split('\n').map((line) => line.replace(/[ \t]+$/g, ''));
  if (options?.preserveIndent) {
    while (lines.length > 0 && lines[0].trim() === '') {
      lines.shift();
    }
    while (lines.length > 0 && lines[lines.length - 1].trim() === '') {
      lines.pop();
    }
    return lines.join('\n');
  }
  return lines.join('\n').trim();
}

/** RFC 8785 风格确定性 JSON 序列化（递归按 UTF-16 字典序排键，无多余空格） */
export function stableCanonicalJson(value: unknown): string {
  if (value === null || value === undefined) return 'null';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return 'null';
    return JSON.stringify(Object.is(value, -0) ? 0 : value);
  }
  if (typeof value === 'string') return JSON.stringify(value);
  if (Array.isArray(value)) {
    const items = value.map((item) => (item === undefined ? 'null' : stableCanonicalJson(item)));
    return `[${items.join(',')}]`;
  }
  if (typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    const keys = Object.keys(obj)
      .filter((k) => obj[k] !== undefined)
      .sort(compareUtf16);
    const entries = keys.map((k) => `${JSON.stringify(k)}:${stableCanonicalJson(obj[k])}`);
    return `{${entries.join(',')}}`;
  }
  return JSON.stringify(String(value));
}

/** 计算 UTF-8 文本的 SHA-256 十六进制摘要 */
export function sha256Hex(text: string): string {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

/** 比对两个标准型结果或哈希是否等价 */
export function compareCanonical(
  a: CanonicalResult | string,
  b: CanonicalResult | string
): { equivalent: boolean; hashA: string; hashB: string } {
  const hashA = typeof a === 'string' ? a : a.canonicalHash;
  const hashB = typeof b === 'string' ? b : b.canonicalHash;
  return {
    equivalent: hashA === hashB,
    hashA,
    hashB,
  };
}

function buildCanonicalResult(
  kind: CanonicalKind,
  level: CanonicalLevel,
  canonicalForm: unknown,
  stats: { objectCount: number; morphismCount: number }
): CanonicalResult {
  const canonicalJson = stableCanonicalJson(canonicalForm);
  const canonicalHash = sha256Hex(canonicalJson);
  return {
    kind,
    level,
    canonicalForm,
    canonicalJson,
    canonicalHash,
    stats,
  };
}

function normalizeGenericValue(val: unknown): unknown {
  if (val === null || val === undefined) return null;
  if (typeof val === 'string') return normalizeAtomText(val);
  if (typeof val === 'number' || typeof val === 'boolean') return val;
  if (Array.isArray(val)) return val.map((item) => normalizeGenericValue(item));
  if (typeof val === 'object') {
    const out: Record<string, unknown> = {};
    const rec = val as Record<string, unknown>;
    for (const k of Object.keys(rec).sort(compareUtf16)) {
      if (rec[k] !== undefined) {
        out[normalizeAtomText(k)] = normalizeGenericValue(rec[k]);
      }
    }
    return out;
  }
  return String(val);
}

// ---------- 2. Unimap Merkle-AHU 标准型 ----------

export interface CanonicalizeUnimapOptions {
  defaultOrdering?: 'unordered' | 'ordered';
}

type MindMapNodeLike = MindMapNode & {
  ordered?: boolean;
  edgeLabel?: string;
};

function resolveMindMapDocument(input: MindMapDocument | UmFile | AnyDocument | string): AnyDocument {
  if (typeof input === 'string') {
    const parsed = parseUmFile(input, '<canonical>');
    return parsed.document;
  }
  if (input && typeof input === 'object' && 'document' in input && input.document) {
    return (input as UmFile).document;
  }
  return input as AnyDocument;
}

function normalizeTags(tags?: string[]): string[] | undefined {
  if (!Array.isArray(tags) || tags.length === 0) return undefined;
  const set = new Set<string>();
  for (const tag of tags) {
    const norm = normalizeAtomText(tag);
    if (norm) set.add(norm);
  }
  if (set.size === 0) return undefined;
  return Array.from(set).sort(compareUtf16);
}

function inferUnimapNodeKind(node: MindMapNodeLike): string {
  const data = node.data;
  if (data?.codeBlock || data?.code) return 'code';
  if (data?.table) return 'table';
  if (data?.excerpt) return 'excerpt';
  return 'topic';
}

function buildUnimapNodePayload(node: MindMapNodeLike): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    text: normalizeAtomText(node.text),
  };
  const data = node.data;
  if (data) {
    const tags = normalizeTags(data.tags);
    if (tags) payload.tags = tags;

    if (typeof data.note === 'string') {
      const note = normalizeAtomText(data.note);
      if (note) payload.note = note;
    }
    if (typeof data.hyperlink === 'string') {
      const link = normalizeAtomText(data.hyperlink);
      if (link) payload.hyperlink = link;
    }
    if (data.codeBlock) {
      const language = normalizeAtomText(data.codeBlock.language || data.code?.language || 'text').toLowerCase();
      const body = normalizeAtomText((data.codeBlock.lines ?? []).join('\n'), { preserveIndent: true });
      payload.code = { language, body };
    } else if (data.code?.language) {
      const language = normalizeAtomText(data.code.language).toLowerCase();
      if (language) payload.code = { language };
    }
    if (data.table) {
      payload.table = {
        header: (data.table.header ?? []).map((cell) => normalizeAtomText(cell)),
        rows: (data.table.rows ?? []).map((row) => row.map((cell) => normalizeAtomText(cell))),
      };
    }
    if (data.excerpt) {
      const excerptObj: Record<string, unknown> = {
        text: normalizeAtomText(data.excerpt.text),
      };
      if (data.excerpt.anchor) {
        excerptObj.anchor = normalizeAtomText(data.excerpt.anchor);
      }
      if (data.excerpt.source?.title) {
        excerptObj.sourceTitle = normalizeAtomText(data.excerpt.source.title);
      }
      payload.excerpt = excerptObj;
    }
  }
  return payload;
}

function isOrderedBranch(node: MindMapNodeLike, defaultOrdering: 'unordered' | 'ordered'): boolean {
  const dataRec = node.data as Record<string, unknown> | undefined;
  if (node.ordered === true || dataRec?.ordered === true) return true;
  if (node.ordered === false || dataRec?.ordered === false) return false;
  return defaultOrdering === 'ordered';
}

function extractEdgeLabel(child: MindMapNodeLike): string {
  const dataRec = child.data as Record<string, unknown> | undefined;
  const raw =
    typeof child.edgeLabel === 'string'
      ? child.edgeLabel
      : typeof dataRec?.edgeLabel === 'string'
        ? dataRec.edgeLabel
        : 'child';
  return normalizeAtomText(raw) || 'child';
}

function encodeUnimapTree(
  node: MindMapNodeLike,
  defaultOrdering: 'unordered' | 'ordered',
  counts: { objectCount: number; morphismCount: number }
): { form: unknown; hash: string } {
  counts.objectCount += 1;
  const payload = buildUnimapNodePayload(node);
  const children = Array.isArray(node.children) ? (node.children as MindMapNodeLike[]) : [];

  if (children.length === 0) {
    const kind = inferUnimapNodeKind(node);
    const form = ['atom', kind, payload];
    const hash = sha256Hex(stableCanonicalJson(form));
    return { form, hash };
  }

  counts.morphismCount += children.length;
  const encodedChildren = children.map((child) => {
    const edgeLabel = extractEdgeLabel(child);
    const childEncoded = encodeUnimapTree(child, defaultOrdering, counts);
    return {
      edgeLabel,
      childHash: childEncoded.hash,
      childForm: childEncoded.form,
    };
  });

  const ordered = isOrderedBranch(node, defaultOrdering);
  if (!ordered) {
    encodedChildren.sort((a, b) => {
      const cmpLabel = compareUtf16(a.edgeLabel, b.edgeLabel);
      if (cmpLabel !== 0) return cmpLabel;
      return compareUtf16(a.childHash, b.childHash);
    });
  }

  const branchTag = ordered ? 'seq' : 'set';
  const form = [
    branchTag,
    payload,
    encodedChildren.map((item) => [item.edgeLabel, item.childForm]),
  ];
  const hash = sha256Hex(stableCanonicalJson(form));
  return { form, hash };
}

/** 计算 Unimap（MindMapDocument / UmFile / .um / .mmd）的 Merkle-AHU 唯一标准型 */
export function canonicalizeUnimap(
  input: MindMapDocument | UmFile | AnyDocument | string,
  options?: CanonicalizeUnimapOptions
): CanonicalResult {
  const defaultOrdering = options?.defaultOrdering ?? 'unordered';
  const doc = resolveMindMapDocument(input);

  if (isFlowDocument(doc)) {
    const flowDoc = doc as FlowDocument;
    const quiverRes = canonicalizeQuiver({
      objects: flowDoc.nodes.map((n) => ({
        id: n.id,
        kind: `flow.${n.kind}`,
        label: n.text,
      })),
      morphisms: flowDoc.edges.map((e) => ({
        src: e.from,
        dst: e.to,
        label: e.label ?? 'FLOW',
      })),
    });
    return buildCanonicalResult('unimap', 'L3', quiverRes.canonicalForm, quiverRes.stats);
  }

  if (!isMindMapDocument(doc)) {
    const generic = normalizeGenericValue(doc);
    return buildCanonicalResult('unimap', 'L3', ['diagram', generic], {
      objectCount: 1,
      morphismCount: 0,
    });
  }

  const counts = { objectCount: 0, morphismCount: 0 };
  const encoded = encodeUnimapTree(doc.root as MindMapNodeLike, defaultOrdering, counts);
  return buildCanonicalResult('unimap', 'L3', encoded.form, counts);
}

// ---------- 3. Unicards 原子双部关系集标准型 ----------

export interface CanonicalCardNoteInput {
  id?: string;
  modelId?: string;
  deckId?: string;
  deckName?: string;
  fields: Record<string, string>;
  tags?: string[];
  sourcePointer?: string;
  due?: number;
  stability?: number;
  difficulty?: number;
  reps?: number;
  lapses?: number;
  [key: string]: unknown;
}

export interface CanonicalizeUnicardsOptions {
  includeDeckScope?: boolean;
}

const CLOZE_MARKER_RE = /\{\{c(\d+)::([\s\S]*?)(?:::([\s\S]*?))?\}\}/g;

function getFieldCaseInsensitive(fields: Record<string, string>, names: string[]): string {
  for (const name of names) {
    if (typeof fields[name] === 'string') return fields[name];
  }
  const lowerEntries = Object.entries(fields).map(([k, v]) => [k.toLowerCase(), v] as const);
  for (const name of names) {
    const target = name.toLowerCase();
    const hit = lowerEntries.find(([k]) => k === target);
    if (hit && typeof hit[1] === 'string') return hit[1];
  }
  return '';
}

function expandClozeNote(
  rawText: string,
  extraText: string
): Array<{ k: string; tau: string; w: string }> {
  const ordinals = new Set<number>();
  for (const m of rawText.matchAll(CLOZE_MARKER_RE)) {
    ordinals.add(Number(m[1]));
  }
  if (ordinals.size === 0) return [];

  const sortedOrds = Array.from(ordinals).sort((a, b) => a - b);
  const out: Array<{ k: string; tau: string; w: string }> = [];
  const normExtra = normalizeAtomText(extraText);

  for (const ord of sortedOrds) {
    const answers: string[] = [];
    const cue = rawText.replace(
      CLOZE_MARKER_RE,
      (_whole, nRaw: string, answer: string, hint?: string) => {
        const n = Number(nRaw);
        if (n !== ord) return answer;
        answers.push(normalizeAtomText(answer));
        const h = hint ? normalizeAtomText(hint) : '';
        return h ? `[${h}]` : '[...]';
      }
    );
    const k = normalizeAtomText(cue);
    const baseAnswer = normalizeAtomText(answers.join(' | '));
    const w = normExtra ? `${baseAnswer}\n---\n${normExtra}` : baseAnswer;
    out.push({ k, tau: 'cloze', w });
  }
  return out;
}

function expandNoteToMorphisms(
  note: CanonicalCardNoteInput | Note
): Array<{ k: string; tau: string; w: string }> {
  const fields = note.fields ?? {};
  const modelId = (note.modelId ?? '').trim().toLowerCase();

  const textField = getFieldCaseInsensitive(fields, ['Text', 'Front']);
  const hasCloze = modelId === 'cloze' || /\{\{c\d+::[\s\S]*?\}\}/.test(textField);

  if (hasCloze) {
    const extraField = getFieldCaseInsensitive(fields, ['Extra', 'Back']);
    const expanded = expandClozeNote(textField, extraField);
    if (expanded.length > 0) return expanded;
  }

  const front = normalizeAtomText(getFieldCaseInsensitive(fields, ['Front', 'Question', 'Text']));
  const back = normalizeAtomText(getFieldCaseInsensitive(fields, ['Back', 'Answer', 'Extra']));
  if (!front && !back) return [];

  if (modelId === 'basic-reversed') {
    return [
      { k: front, tau: 'recall', w: back },
      { k: back, tau: 'recall', w: front },
    ];
  }
  return [{ k: front, tau: 'recall', w: back }];
}

/** 计算 Unicards 笔记集合的规范化原子双部关系集标准型 */
export function canonicalizeUnicards(
  notes: Array<CanonicalCardNoteInput | Note>,
  options?: CanonicalizeUnicardsOptions
): CanonicalResult {
  const includeDeckScope = options?.includeDeckScope === true;
  const kMap = new Map<string, unknown>();
  const wMap = new Map<string, unknown>();
  const rMap = new Map<string, [string, string, string]>();

  for (const note of notes) {
    const rawDeck =
      typeof (note as CanonicalCardNoteInput).deckName === 'string'
        ? normalizeAtomText((note as CanonicalCardNoteInput).deckName!)
        : typeof note.deckId === 'string'
          ? normalizeAtomText(note.deckId)
          : '';

    const morphisms = expandNoteToMorphisms(note);
    for (const m of morphisms) {
      const kVal: unknown =
        includeDeckScope && rawDeck ? { deck: rawDeck, text: m.k } : m.k;
      const wVal: unknown = m.w;

      const hk = sha256Hex(stableCanonicalJson(kVal));
      const hw = sha256Hex(stableCanonicalJson(wVal));

      if (!kMap.has(hk)) kMap.set(hk, kVal);
      if (!wMap.has(hw)) wMap.set(hw, wVal);

      const rKey = `${hk}\0${m.tau}\0${hw}`;
      if (!rMap.has(rKey)) {
        rMap.set(rKey, [hk, m.tau, hw]);
      }
    }
  }

  const kHat = Array.from(kMap.entries()).sort((a, b) => compareUtf16(a[0], b[0]));
  const wHat = Array.from(wMap.entries()).sort((a, b) => compareUtf16(a[0], b[0]));
  const rHat = Array.from(rMap.values()).sort((a, b) => {
    const c0 = compareUtf16(a[0], b[0]);
    if (c0 !== 0) return c0;
    const c1 = compareUtf16(a[1], b[1]);
    if (c1 !== 0) return c1;
    return compareUtf16(a[2], b[2]);
  });

  const canonicalForm = ['bipartite', kHat, wHat, rHat];
  return buildCanonicalResult('unicards', 'L3', canonicalForm, {
    objectCount: kHat.length + wHat.length,
    morphismCount: rHat.length,
  });
}

// ---------- 4. 含跨边 / 环一般箭图标准型（1-WL + 回溯规范标号） ----------

export interface QuiverObjectInput {
  id: string;
  kind?: string;
  label: string;
  props?: Record<string, unknown>;
}

export interface QuiverMorphismInput {
  src: string;
  dst: string;
  label: string;
  props?: Record<string, unknown>;
}

export interface QuiverInput {
  objects: QuiverObjectInput[];
  morphisms: QuiverMorphismInput[];
}

const MAX_QUIVER_BACKTRACK_STATES = 4096;

function normalizeQuiverObject(obj: QuiverObjectInput): Record<string, unknown> {
  const out: Record<string, unknown> = {
    kind: normalizeAtomText(obj.kind ?? 'node') || 'node',
    label: normalizeAtomText(obj.label),
  };
  if (obj.props && Object.keys(obj.props).length > 0) {
    out.props = normalizeGenericValue(obj.props);
  }
  return out;
}

function normalizeQuiverMorphismLabel(m: QuiverMorphismInput): unknown {
  const rel = normalizeAtomText(m.label);
  if (m.props && Object.keys(m.props).length > 0) {
    return {
      rel,
      props: normalizeGenericValue(m.props),
    };
  }
  return rel;
}

function refine1WL(
  initialColors: string[],
  outAdj: Array<Array<{ labelJson: string; dst: number }>>,
  inAdj: Array<Array<{ labelJson: string; src: number }>>
): string[] {
  const n = initialColors.length;
  let colors = initialColors.slice();

  const signatureRank = (cols: string[]): number[] => {
    const sortedUnique = Array.from(new Set(cols)).sort(compareUtf16);
    const map = new Map<string, number>();
    sortedUnique.forEach((c, idx) => map.set(c, idx));
    return cols.map((c) => map.get(c)!);
  };

  let prevPartitionKey = signatureRank(colors).join(',');
  for (let round = 0; round <= n; round += 1) {
    const nextColors = new Array<string>(n);
    for (let i = 0; i < n; i += 1) {
      const outs = outAdj[i]
        .map((e) => [e.labelJson, colors[e.dst]] as [string, string])
        .sort((a, b) => compareUtf16(a[0], b[0]) || compareUtf16(a[1], b[1]));
      const ins = inAdj[i]
        .map((e) => [e.labelJson, colors[e.src]] as [string, string])
        .sort((a, b) => compareUtf16(a[0], b[0]) || compareUtf16(a[1], b[1]));
      nextColors[i] = sha256Hex(stableCanonicalJson([colors[i], outs, ins]));
    }
    colors = nextColors;
    const nextPartitionKey = signatureRank(colors).join(',');
    if (nextPartitionKey === prevPartitionKey) break;
    prevPartitionKey = nextPartitionKey;
  }
  return colors;
}

function groupByColor(colors: string[]): number[][] {
  const groups = new Map<string, number[]>();
  for (let i = 0; i < colors.length; i += 1) {
    const c = colors[i];
    const bucket = groups.get(c);
    if (bucket) bucket.push(i);
    else groups.set(c, [i]);
  }
  return Array.from(groups.entries())
    .sort((a, b) => compareUtf16(a[0], b[0]))
    .map(([, list]) => list);
}

/** 计算含跨边或环的一般带标箭图唯一标准型 */
export function canonicalizeQuiver(quiver: QuiverInput): CanonicalResult {
  const objects = quiver.objects ?? [];
  const morphisms = quiver.morphisms ?? [];
  const n = objects.length;

  if (n === 0) {
    return buildCanonicalResult('quiver', 'L3', ['quiver', [], []], {
      objectCount: 0,
      morphismCount: 0,
    });
  }

  const idToIdx = new Map<string, number>();
  objects.forEach((obj, idx) => {
    idToIdx.set(obj.id, idx);
  });

  const normObjs = objects.map(normalizeQuiverObject);
  const baseColors = normObjs.map((o) => sha256Hex(stableCanonicalJson(o)));

  const outAdj: Array<Array<{ labelJson: string; dst: number }>> = Array.from(
    { length: n },
    () => []
  );
  const inAdj: Array<Array<{ labelJson: string; src: number }>> = Array.from(
    { length: n },
    () => []
  );
  const resolvedEdges: Array<{
    src: number;
    dst: number;
    label: unknown;
    labelJson: string;
  }> = [];

  for (const m of morphisms) {
    const srcIdx = idToIdx.get(m.src);
    const dstIdx = idToIdx.get(m.dst);
    if (srcIdx === undefined || dstIdx === undefined) {
      throw new Error(`canonicalizeQuiver: 态射引用了不存在的对象 (${m.src} -> ${m.dst})`);
    }
    const label = normalizeQuiverMorphismLabel(m);
    const labelJson = stableCanonicalJson(label);
    outAdj[srcIdx].push({ labelJson, dst: dstIdx });
    inAdj[dstIdx].push({ labelJson, src: srcIdx });
    resolvedEdges.push({ src: srcIdx, dst: dstIdx, label, labelJson });
  }

  const buildCandidateFromOrder = (order: number[]): { form: unknown; json: string } => {
    // 1-based canonical labeling pi: O -> {1, ..., |O|}
    const pi = new Array<number>(n);
    for (let i = 0; i < n; i += 1) {
      pi[order[i]] = i + 1;
    }

    const orderedObjects = order.map((idx) => normObjs[idx]);
    const edgeSet = new Map<string, [number, unknown, number]>();
    for (const e of resolvedEdges) {
      const s = pi[e.src];
      const d = pi[e.dst];
      const key = `${s}\0${e.labelJson}\0${d}`;
      if (!edgeSet.has(key)) {
        edgeSet.set(key, [s, e.label, d]);
      }
    }
    const sortedMorphisms = Array.from(edgeSet.entries())
      .sort((a, b) => {
        const va = a[1];
        const vb = b[1];
        if (va[0] !== vb[0]) return va[0] - vb[0];
        const cmpLbl = compareUtf16(stableCanonicalJson(va[1]), stableCanonicalJson(vb[1]));
        if (cmpLbl !== 0) return cmpLbl;
        return va[2] - vb[2];
      })
      .map(([, tuple]) => tuple);

    const form = ['quiver', orderedObjects, sortedMorphisms];
    return { form, json: stableCanonicalJson(form) };
  };

  let best: { form: unknown; json: string } | null = null;
  let statesVisited = 0;

  const search = (currentColors: string[], depth: number): void => {
    if (statesVisited >= MAX_QUIVER_BACKTRACK_STATES) return;
    statesVisited += 1;

    const refined = refine1WL(currentColors, outAdj, inAdj);
    const classes = groupByColor(refined);
    const ambiguous = classes.find((grp) => grp.length > 1);

    if (!ambiguous) {
      const order = classes.map((grp) => grp[0]);
      const candidate = buildCandidateFromOrder(order);
      if (!best || compareUtf16(candidate.json, best.json) < 0) {
        best = candidate;
      }
      return;
    }

    for (const candidateNode of ambiguous) {
      if (statesVisited >= MAX_QUIVER_BACKTRACK_STATES) break;
      const nextColors = refined.slice();
      nextColors[candidateNode] = sha256Hex(
        stableCanonicalJson(['$indiv', depth, refined[candidateNode]])
      );
      search(nextColors, depth + 1);
    }
  };

  search(baseColors, 0);

  if (!best) {
    // 极端大规模完全对称图回落：按初始颜色稳定排序构造确定性标号
    const fallbackOrder = groupByColor(refine1WL(baseColors, outAdj, inAdj)).flat();
    best = buildCandidateFromOrder(fallbackOrder);
  }

  const finalBest = best as { form: unknown; json: string };
  const uniqueMorphismCount = (finalBest.form as [string, unknown[], unknown[]])[2].length;
  return buildCanonicalResult('quiver', 'L3', finalBest.form, {
    objectCount: n,
    morphismCount: uniqueMorphismCount,
  });
}

// ---------- 5. Markdown 语法范畴化与 L1/L3 标准型 ----------

interface MdBlockAst {
  key: string;
  kind:
    | 'doc.section'
    | 'doc.paragraph'
    | 'doc.code'
    | 'doc.math'
    | 'doc.list.unordered'
    | 'doc.list.ordered'
    | 'doc.table';
  label: string;
  props: Record<string, unknown>;
  children: MdBlockAst[];
  canonicalForm: unknown;
  canonicalHash: string;
}

interface ExtractedMdSemRef {
  srcKey: string;
  relType: 'LINKS_TO' | 'CITES';
  target: string;
  props: Record<string, unknown>;
}

const MD_WIKILINK_RE = /\[\[([^\]|\n]+)(?:\|([^\]\n]+))?\]\]/g;
const MD_LINK_RE = /(?<!!)\[([^\]\n]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
const MD_CITE_BRACKET_RE = /\[([^\]]*@[A-Za-z0-9_.:-]+[^\]]*)\]/g;
const MD_CITE_KEY_RE = /@([A-Za-z0-9_][A-Za-z0-9_.:-]*)/g;

function normalizeProse(text: string): string {
  return normalizeAtomText(text).replace(/[ \t]*\n[ \t]*/g, ' ').replace(/[ \t]{2,}/g, ' ').trim();
}

function extractInlineSemantics(
  srcKey: string,
  text: string,
  out: ExtractedMdSemRef[]
): void {
  for (const m of text.matchAll(MD_WIKILINK_RE)) {
    const target = normalizeAtomText(m[1]);
    if (!target) continue;
    const alias = m[2] ? normalizeAtomText(m[2]) : undefined;
    out.push({
      srcKey,
      relType: 'LINKS_TO',
      target,
      props: { linkType: 'wikilink', target, ...(alias ? { alias } : {}) },
    });
  }
  for (const m of text.matchAll(MD_LINK_RE)) {
    const target = normalizeAtomText(m[2]);
    if (!target) continue;
    const label = normalizeAtomText(m[1]);
    out.push({
      srcKey,
      relType: 'LINKS_TO',
      target,
      props: { linkType: 'markdown', target, label },
    });
  }
  for (const bracket of text.matchAll(MD_CITE_BRACKET_RE)) {
    const inner = bracket[1];
    for (const keyMatch of inner.matchAll(MD_CITE_KEY_RE)) {
      const citeKey = normalizeAtomText(keyMatch[1]);
      if (!citeKey) continue;
      out.push({
        srcKey,
        relType: 'CITES',
        target: citeKey,
        props: { citeKey },
      });
    }
  }
}

function isTableSeparatorLine(line: string): boolean {
  return /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/.test(line);
}

function splitTableRow(line: string): string[] {
  let trimmed = line.trim();
  if (trimmed.startsWith('|')) trimmed = trimmed.slice(1);
  if (trimmed.endsWith('|')) trimmed = trimmed.slice(0, -1);
  return trimmed.split('|').map((cell) => normalizeProse(cell));
}

function matchFenceStart(line: string): { char: '`' | '~'; len: number; lang: string } | null {
  const m = /^[ \t]*(`{3,}|~{3,})(.*)$/.exec(line);
  if (!m) return null;
  const fence = m[1];
  const rest = m[2].trim();
  if (fence[0] === '`' && rest.includes('`')) return null;
  return {
    char: fence[0] as '`' | '~',
    len: fence.length,
    lang: normalizeAtomText(rest.split(/\s+/)[0] ?? '').toLowerCase(),
  };
}

function isFenceEnd(line: string, char: '`' | '~', minLen: number): boolean {
  const trimmed = line.trim();
  if (trimmed.length < minLen) return false;
  for (let i = 0; i < trimmed.length; i += 1) {
    if (trimmed[i] !== char) return false;
  }
  return true;
}

function parseListLine(
  line: string
): { ordered: boolean; indent: number; text: string } | null {
  const ul = /^([ \t]*)([-*+])[ \t]+(.*)$/.exec(line);
  if (ul) {
    return { ordered: false, indent: ul[1].length, text: ul[3] };
  }
  const ol = /^([ \t]*)(\d+)[.)][ \t]+(.*)$/.exec(line);
  if (ol) {
    return { ordered: true, indent: ol[1].length, text: ol[3] };
  }
  return null;
}

function isMdBlockStarter(line: string, nextLine?: string): boolean {
  const trimmed = line.trim();
  if (!trimmed) return true;
  if (/^#{1,6}(?:[ \t]+|$)/.test(trimmed)) return true;
  if (matchFenceStart(line) !== null) return true;
  if (trimmed.startsWith('$$') || trimmed.startsWith('\\[')) return true;
  if (parseListLine(line) !== null) return true;
  if (trimmed.includes('|') && nextLine !== undefined && isTableSeparatorLine(nextLine)) return true;
  if (/^(-{3,}|\*{3,}|_{3,})\s*$/.test(trimmed)) return true;
  return false;
}

/** 计算 Markdown 语法范畴图（Section/Block + LINKS_TO/CITES）与 L1/L3 唯一标准型 */
export function canonicalizeMarkdown(
  markdownText: string
): { canonical: CanonicalResult; graph: CategorizedFileGraph } {
  const normalized = (markdownText ?? '').normalize('NFC').replace(/\r\n?/g, '\n');
  const lines = normalized.split('\n');

  let keySeq = 0;
  const nextKey = (prefix: string): string => {
    keySeq += 1;
    return `${prefix}:${keySeq}`;
  };

  interface SectionFrame {
    level: number;
    block: MdBlockAst;
  }

  const rootChildren: MdBlockAst[] = [];
  const stack: SectionFrame[] = [];
  const semRefs: ExtractedMdSemRef[] = [];

  const attachBlock = (block: MdBlockAst): void => {
    if (stack.length > 0) {
      stack[stack.length - 1].block.children.push(block);
    } else {
      rootChildren.push(block);
    }
  };

  const pushSection = (level: number, rawTitle: string): void => {
    const title = normalizeProse(rawTitle);
    const key = nextKey('sec');
    extractInlineSemantics(key, rawTitle, semRefs);
    const secBlock: MdBlockAst = {
      key,
      kind: 'doc.section',
      label: title || `Section H${level}`,
      props: { level, title },
      children: [],
      canonicalForm: null,
      canonicalHash: '',
    };
    while (stack.length > 0 && stack[stack.length - 1].level >= level) {
      stack.pop();
    }
    attachBlock(secBlock);
    stack.push({ level, block: secBlock });
  };

  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    // 1. 围栏代码块
    const fence = matchFenceStart(line);
    if (fence) {
      i += 1;
      const codeLines: string[] = [];
      while (i < lines.length && !isFenceEnd(lines[i], fence.char, fence.len)) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1;
      const codeBody = normalizeAtomText(codeLines.join('\n'), { preserveIndent: true });
      const form = ['code', fence.lang, codeBody];
      attachBlock({
        key: nextKey('code'),
        kind: 'doc.code',
        label: fence.lang ? `code:${fence.lang}` : 'code',
        props: { language: fence.lang, code: codeBody },
        children: [],
        canonicalForm: form,
        canonicalHash: sha256Hex(stableCanonicalJson(form)),
      });
      continue;
    }

    // 2. 块级数学公式 $$...$$ 或 \[...\]
    if (trimmed.startsWith('$$')) {
      const single = /^\$\$(.+?)\$\$\s*$/.exec(trimmed);
      let tex = '';
      if (single) {
        tex = normalizeAtomText(single[1]);
        i += 1;
      } else {
        const afterOpen = trimmed.slice(2);
        const mathLines: string[] = afterOpen ? [afterOpen] : [];
        i += 1;
        while (i < lines.length) {
          const cur = lines[i].trim();
          const closeIdx = cur.indexOf('$$');
          if (closeIdx >= 0) {
            const beforeClose = cur.slice(0, closeIdx);
            if (beforeClose) mathLines.push(beforeClose);
            i += 1;
            break;
          }
          mathLines.push(lines[i]);
          i += 1;
        }
        tex = normalizeAtomText(mathLines.join('\n'));
      }
      const form = ['math', tex];
      attachBlock({
        key: nextKey('math'),
        kind: 'doc.math',
        label: tex.slice(0, 48) || 'math',
        props: { tex },
        children: [],
        canonicalForm: form,
        canonicalHash: sha256Hex(stableCanonicalJson(form)),
      });
      continue;
    }

    if (trimmed.startsWith('\\[')) {
      const single = /^\\\[(.+?)\\\]\s*$/.exec(trimmed);
      let tex = '';
      if (single) {
        tex = normalizeAtomText(single[1]);
        i += 1;
      } else {
        const afterOpen = trimmed.slice(2);
        const mathLines: string[] = afterOpen ? [afterOpen] : [];
        i += 1;
        while (i < lines.length) {
          const cur = lines[i].trim();
          const closeIdx = cur.indexOf('\\]');
          if (closeIdx >= 0) {
            const beforeClose = cur.slice(0, closeIdx);
            if (beforeClose) mathLines.push(beforeClose);
            i += 1;
            break;
          }
          mathLines.push(lines[i]);
          i += 1;
        }
        tex = normalizeAtomText(mathLines.join('\n'));
      }
      const form = ['math', tex];
      attachBlock({
        key: nextKey('math'),
        kind: 'doc.math',
        label: tex.slice(0, 48) || 'math',
        props: { tex },
        children: [],
        canonicalForm: form,
        canonicalHash: sha256Hex(stableCanonicalJson(form)),
      });
      continue;
    }

    // 3. ATX 标题
    const atx = /^(#{1,6})(?:[ \t]+(.*?))?(?:[ \t]+#+[ \t]*)?$/.exec(trimmed);
    if (atx) {
      const level = atx[1].length;
      const rawTitle = (atx[2] ?? '').replace(/[ \t]+#+\s*$/, '');
      pushSection(level, rawTitle);
      i += 1;
      continue;
    }

    // 4. Setext 标题（=== 为 H1，--- 为 H2）
    if (
      i + 1 < lines.length &&
      !isMdBlockStarter(line, lines[i + 1]) &&
      /^(=+|-+)\s*$/.test(lines[i + 1].trim())
    ) {
      const underline = lines[i + 1].trim();
      const level = underline[0] === '=' ? 1 : 2;
      pushSection(level, trimmed);
      i += 2;
      continue;
    }

    // 5. GFM 表格
    if (
      i + 1 < lines.length &&
      trimmed.includes('|') &&
      isTableSeparatorLine(lines[i + 1])
    ) {
      const key = nextKey('table');
      const header = splitTableRow(lines[i]);
      for (const cell of header) extractInlineSemantics(key, cell, semRefs);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i].trim().includes('|') && !isTableSeparatorLine(lines[i])) {
        const row = splitTableRow(lines[i]);
        for (const cell of row) extractInlineSemantics(key, cell, semRefs);
        rows.push(row);
        i += 1;
      }
      const form = ['table', header, rows];
      attachBlock({
        key,
        kind: 'doc.table',
        label: header.join(' | ').slice(0, 64) || 'table',
        props: { header, rows },
        children: [],
        canonicalForm: form,
        canonicalHash: sha256Hex(stableCanonicalJson(form)),
      });
      continue;
    }

    // 6. 列表（区分无序与有序；无序列表项在 L3 按子项哈希排序）
    const firstList = parseListLine(line);
    if (firstList) {
      const isOrdered = firstList.ordered;
      const key = nextKey('list');
      const rawItems: string[] = [firstList.text];
      i += 1;
      while (i < lines.length) {
        const curLine = lines[i];
        const curTrim = curLine.trim();
        if (!curTrim) break;
        const nextItem = parseListLine(curLine);
        if (nextItem) {
          if (nextItem.ordered !== isOrdered) break;
          rawItems.push(nextItem.text);
          i += 1;
          continue;
        }
        if (isMdBlockStarter(curLine, lines[i + 1])) break;
        rawItems[rawItems.length - 1] = `${rawItems[rawItems.length - 1]} ${curTrim}`;
        i += 1;
      }

      const normItems = rawItems.map((item) => {
        extractInlineSemantics(key, item, semRefs);
        const text = normalizeProse(item);
        const itemForm = ['item', text];
        return {
          text,
          itemForm,
          itemHash: sha256Hex(stableCanonicalJson(itemForm)),
        };
      });

      const canonicalItems = isOrdered
        ? normItems.map((it) => it.itemForm)
        : normItems
            .slice()
            .sort((a, b) => compareUtf16(a.itemHash, b.itemHash))
            .map((it) => it.itemForm);

      const listKind = isOrdered ? 'doc.list.ordered' : 'doc.list.unordered';
      const form = [isOrdered ? 'list.ordered' : 'list.unordered', canonicalItems];
      attachBlock({
        key,
        kind: listKind,
        label: normItems.map((it) => it.text).join('; ').slice(0, 64) || listKind,
        props: { ordered: isOrdered, items: normItems.map((it) => it.text) },
        children: [],
        canonicalForm: form,
        canonicalHash: sha256Hex(stableCanonicalJson(form)),
      });
      continue;
    }

    // 7. 分隔线（忽略，仅作块分隔）
    if (/^(-{3,}|\*{3,}|_{3,})\s*$/.test(trimmed)) {
      i += 1;
      continue;
    }

    // 8. 普通段落
    const paraLines: string[] = [line];
    i += 1;
    while (i < lines.length) {
      const next = lines[i];
      if (!next.trim()) break;
      // 下一行若为 Setext 下划线，则当前段落最后一个行其实属于 Setext 标题，提前停下
      if (
        i + 1 < lines.length &&
        /^(=+|-+)\s*$/.test(lines[i + 1].trim()) &&
        !isMdBlockStarter(next, lines[i + 1])
      ) {
        break;
      }
      if (isMdBlockStarter(next, lines[i + 1])) break;
      paraLines.push(next);
      i += 1;
    }
    const rawPara = paraLines.join('\n');
    const key = nextKey('para');
    extractInlineSemantics(key, rawPara, semRefs);
    const paraText = normalizeProse(rawPara);
    const form = ['paragraph', paraText];
    attachBlock({
      key,
      kind: 'doc.paragraph',
      label: paraText.slice(0, 64) || 'paragraph',
      props: { text: paraText },
      children: [],
      canonicalForm: form,
      canonicalHash: sha256Hex(stableCanonicalJson(form)),
    });
  }

  // 自底向上构造 Section canonicalForm 与图结构
  const nodes: CategorizedNodeSpec[] = [];
  const synEdges: CategorizedEdgeSpec[] = [];

  const finalizeBlock = (block: MdBlockAst, parentKey: string | undefined, orderIndex: number): unknown => {
    let form = block.canonicalForm;
    let hash = block.canonicalHash;
    if (block.kind === 'doc.section') {
      const childForms = block.children.map((ch, idx) => finalizeBlock(ch, block.key, idx));
      form = ['section', block.props.level, block.props.title, childForms];
      hash = sha256Hex(stableCanonicalJson(form));
      block.canonicalForm = form;
      block.canonicalHash = hash;
    }

    nodes.push({
      key: block.key,
      kind: block.kind,
      label: block.label,
      props: block.props,
      canonicalHash: hash,
      orderIndex,
      parentKey,
    });

    if (parentKey) {
      synEdges.push({
        src: parentKey,
        dst: block.key,
        relType: 'CONTAINS',
        layer: 'syn',
        orderIndex,
      });
    }
    return form;
  };

  // 先为顶层块分配 nodes/synEdges，再展开各自子块以保持稳定拓扑序
  const topForms: unknown[] = [];
  rootChildren.forEach((child, idx) => {
    topForms.push(finalizeBlock(child, undefined, idx));
  });

  const semEdgeSeen = new Set<string>();
  const semEdges: CategorizedEdgeSpec[] = [];
  for (const ref of semRefs) {
    const dedupKey = `${ref.srcKey}\0${ref.relType}\0${ref.target}`;
    if (semEdgeSeen.has(dedupKey)) continue;
    semEdgeSeen.add(dedupKey);
    semEdges.push({
      src: ref.srcKey,
      dst: ref.target,
      relType: ref.relType,
      layer: 'sem',
      props: ref.props,
    });
  }

  const edges = [...synEdges, ...semEdges];
  const canonicalForm = ['markdown', topForms];
  const canonical = buildCanonicalResult('markdown', 'L3', canonicalForm, {
    objectCount: nodes.length,
    morphismCount: edges.length,
  });

  return {
    canonical,
    graph: {
      fileKind: 'markdown',
      nodes,
      edges,
      synEdges,
      semEdges,
    },
  };
}

// ---------- 6. TS / JS 代码语法范畴化与 L1-L3 标准型 ----------

export interface CanonicalizeCodeOptions {
  language?: 'ts' | 'js';
  level?: CanonicalLevel;
}

interface LexicalScope {
  kind: 'function' | 'block';
  bindings: Map<string, number>;
  nextSlot: number;
}

interface CodeSerializerContext {
  level: CanonicalLevel;
  scopes: LexicalScope[];
}

function pushScope(ctx: CodeSerializerContext, kind: 'function' | 'block'): LexicalScope {
  const scope: LexicalScope = { kind, bindings: new Map(), nextSlot: 0 };
  ctx.scopes.push(scope);
  return scope;
}

function popScope(ctx: CodeSerializerContext): void {
  ctx.scopes.pop();
}

function bindLocalName(
  ctx: CodeSerializerContext,
  name: string,
  targetScopeKind: 'nearest' | 'function' = 'nearest'
): [string, number, number] {
  let scopeIdx = ctx.scopes.length - 1;
  if (targetScopeKind === 'function') {
    while (scopeIdx >= 0 && ctx.scopes[scopeIdx].kind !== 'function') {
      scopeIdx -= 1;
    }
  }
  if (scopeIdx < 0) scopeIdx = ctx.scopes.length - 1;
  const scope = ctx.scopes[scopeIdx];
  let slot = scope.bindings.get(name);
  if (slot === undefined) {
    slot = scope.nextSlot;
    scope.nextSlot += 1;
    scope.bindings.set(name, slot);
  }
  const depth = ctx.scopes.length - 1 - scopeIdx;
  return ['$bind', depth, slot];
}

function lookupLocalName(ctx: CodeSerializerContext, name: string): [string, number, number] | null {
  for (let i = ctx.scopes.length - 1; i >= 0; i -= 1) {
    const slot = ctx.scopes[i].bindings.get(name);
    if (slot !== undefined) {
      const depth = ctx.scopes.length - 1 - i;
      return ['$db', depth, slot];
    }
  }
  return null;
}

function registerBindingPattern(
  ctx: CodeSerializerContext,
  pattern: ts.BindingName,
  targetScopeKind: 'nearest' | 'function'
): unknown {
  if (ts.isIdentifier(pattern)) {
    if (ctx.level === 'L1' || ctx.scopes.length === 0) {
      return ['Identifier', pattern.text];
    }
    return bindLocalName(ctx, pattern.text, targetScopeKind);
  }
  if (ts.isObjectBindingPattern(pattern)) {
    return [
      'ObjectBindingPattern',
      pattern.elements.map((el) => {
        const propName = el.propertyName
          ? serializePropertyNameNode(ctx, el.propertyName)
          : ts.isIdentifier(el.name)
            ? ['Key', el.name.text]
            : null;
        const boundName = registerBindingPattern(ctx, el.name, targetScopeKind);
        const init = el.initializer ? serializeAstNode(ctx, el.initializer) : null;
        return [Boolean(el.dotDotDotToken), propName, boundName, init];
      }),
    ];
  }
  if (ts.isArrayBindingPattern(pattern)) {
    return [
      'ArrayBindingPattern',
      pattern.elements.map((el) => {
        if (ts.isOmittedExpression(el)) return 'Omitted';
        const boundName = registerBindingPattern(ctx, el.name, targetScopeKind);
        const init = el.initializer ? serializeAstNode(ctx, el.initializer) : null;
        return [Boolean(el.dotDotDotToken), boundName, init];
      }),
    ];
  }
  return serializeAstNode(ctx, pattern);
}

function serializePropertyNameNode(ctx: CodeSerializerContext, prop: ts.PropertyName): unknown {
  if (ts.isIdentifier(prop) || ts.isPrivateIdentifier(prop)) {
    return ['Key', prop.text];
  }
  if (ts.isStringLiteral(prop) || ts.isNumericLiteral(prop)) {
    return ['Key', prop.text];
  }
  if (ts.isComputedPropertyName(prop)) {
    return ['ComputedKey', serializeAstNode(ctx, prop.expression)];
  }
  return serializeAstNode(ctx, prop);
}

function isPureTopLevelDeclaration(stmt: ts.Statement): boolean {
  if (
    ts.isFunctionDeclaration(stmt) ||
    ts.isInterfaceDeclaration(stmt) ||
    ts.isTypeAliasDeclaration(stmt)
  ) {
    return true;
  }
  return false;
}

function serializeStatements(ctx: CodeSerializerContext, stmts: readonly ts.Statement[]): unknown[] {
  const nonEmpty = stmts.filter((s) => !ts.isEmptyStatement(s));

  if (ctx.level !== 'L3') {
    return nonEmpty.map((s) => serializeAstNode(ctx, s));
  }

  // 在模块/块前先预注册局部块内函数声明名称（仅函数/块作用域内生效）
  if (ctx.scopes.length > 0) {
    for (const s of nonEmpty) {
      if (ts.isFunctionDeclaration(s) && s.name) {
        bindLocalName(ctx, s.name.text, 'nearest');
      }
    }
  }

  const out: unknown[] = [];
  let pendingPure: Array<{ form: unknown; hash: string }> = [];

  const flushPure = (): void => {
    if (pendingPure.length === 0) return;
    pendingPure.sort((a, b) => compareUtf16(a.hash, b.hash));
    for (const item of pendingPure) {
      out.push(item.form);
    }
    pendingPure = [];
  };

  for (const s of nonEmpty) {
    if (ctx.scopes.length === 0 && isPureTopLevelDeclaration(s)) {
      const form = serializeAstNode(ctx, s);
      pendingPure.push({ form, hash: sha256Hex(stableCanonicalJson(form)) });
    } else {
      flushPure();
      out.push(serializeAstNode(ctx, s));
    }
  }
  flushPure();
  return out;
}

function serializeFunctionLike(
  ctx: CodeSerializerContext,
  kindLabel: string,
  node: ts.FunctionLikeDeclaration,
  preservedName: string | null,
  modifiers?: readonly ts.ModifierLike[]
): unknown {
  const modList = modifiers
    ? modifiers.map((m) => ts.SyntaxKind[m.kind]).sort(compareUtf16)
    : [];
  const typeParams = node.typeParameters
    ? node.typeParameters.map((tp) => serializeAstNode(ctx, tp))
    : [];

  pushScope(ctx, 'function');
  try {
    const params = node.parameters.map((param) => {
      const paramMods = param.modifiers
        ? param.modifiers.map((m) => ts.SyntaxKind[m.kind]).sort(compareUtf16)
        : [];
      const boundName = registerBindingPattern(ctx, param.name, 'function');
      const paramType = param.type ? serializeAstNode(ctx, param.type) : null;
      const paramInit = param.initializer ? serializeAstNode(ctx, param.initializer) : null;
      return [
        paramMods,
        Boolean(param.dotDotDotToken),
        boundName,
        Boolean(param.questionToken),
        paramType,
        paramInit,
      ];
    });
    const returnType = node.type ? serializeAstNode(ctx, node.type) : null;
    const body = node.body ? serializeAstNode(ctx, node.body) : null;
    return [
      kindLabel,
      modList,
      Boolean(node.asteriskToken),
      preservedName,
      typeParams,
      params,
      returnType,
      body,
    ];
  } finally {
    popScope(ctx);
  }
}

function serializeAstNode(ctx: CodeSerializerContext, node: ts.Node): unknown {
  const kindName = ts.SyntaxKind[node.kind] ?? `Kind_${node.kind}`;

  if (ts.isIdentifier(node)) {
    if (ctx.level !== 'L1' && ctx.scopes.length > 0) {
      const resolved = lookupLocalName(ctx, node.text);
      if (resolved) return resolved;
    }
    return ['Identifier', node.text];
  }

  if (ts.isPrivateIdentifier(node)) {
    return ['PrivateIdentifier', node.text];
  }

  if (
    ts.isStringLiteral(node) ||
    ts.isNumericLiteral(node) ||
    ts.isBigIntLiteral(node) ||
    ts.isRegularExpressionLiteral(node) ||
    ts.isNoSubstitutionTemplateLiteral(node) ||
    ts.isTemplateHead(node) ||
    ts.isTemplateMiddle(node) ||
    ts.isTemplateTail(node)
  ) {
    return [kindName, node.text];
  }

  if (ts.isImportDeclaration(node)) {
    const modSpec = serializeAstNode(ctx, node.moduleSpecifier);
    let clauseForm: unknown = null;
    if (node.importClause) {
      const ic = node.importClause;
      const defName = ic.name ? ic.name.text : null;
      let namedForm: unknown = null;
      if (ic.namedBindings) {
        if (ts.isNamespaceImport(ic.namedBindings)) {
          namedForm = ['NamespaceImport', ic.namedBindings.name.text];
        } else if (ts.isNamedImports(ic.namedBindings)) {
          const specs = ic.namedBindings.elements.map((el) => [
            Boolean(el.isTypeOnly),
            el.propertyName ? el.propertyName.text : el.name.text,
            el.name.text,
          ]);
          if (ctx.level === 'L3') {
            specs.sort((a, b) =>
              compareUtf16(String(a[1]), String(b[1])) || compareUtf16(String(a[2]), String(b[2]))
            );
          }
          namedForm = ['NamedImports', specs];
        }
      }
      clauseForm = [Boolean(ic.isTypeOnly), defName, namedForm];
    }
    return ['ImportDeclaration', clauseForm, modSpec];
  }

  if (ts.isFunctionDeclaration(node)) {
    let fnName: unknown = node.name ? node.name.text : null;
    if (ctx.level !== 'L1' && ctx.scopes.length > 0 && node.name) {
      fnName = bindLocalName(ctx, node.name.text, 'nearest');
    }
    return serializeFunctionLike(ctx, 'FunctionDeclaration', node, fnName as string | null, ts.getModifiers(node));
  }

  if (ts.isFunctionExpression(node)) {
    let fnName: unknown = node.name ? node.name.text : null;
    if (ctx.level !== 'L1' && node.name) {
      pushScope(ctx, 'function');
      try {
        fnName = bindLocalName(ctx, node.name.text, 'function');
        return serializeFunctionLike(ctx, 'FunctionExpression', node, fnName as string | null, ts.getModifiers(node));
      } finally {
        popScope(ctx);
      }
    }
    return serializeFunctionLike(ctx, 'FunctionExpression', node, fnName as string | null, ts.getModifiers(node));
  }

  if (ts.isArrowFunction(node)) {
    return serializeFunctionLike(ctx, 'ArrowFunction', node, null, ts.getModifiers(node));
  }

  if (ts.isMethodDeclaration(node)) {
    const propName = serializePropertyNameNode(ctx, node.name);
    return ['MethodDeclaration', propName, serializeFunctionLike(ctx, 'Method', node, null, ts.getModifiers(node))];
  }

  if (ts.isConstructorDeclaration(node)) {
    return serializeFunctionLike(ctx, 'Constructor', node, null, ts.getModifiers(node));
  }

  if (ts.isGetAccessorDeclaration(node) || ts.isSetAccessorDeclaration(node)) {
    const propName = serializePropertyNameNode(ctx, node.name);
    return [kindName, propName, serializeFunctionLike(ctx, kindName, node, null, ts.getModifiers(node))];
  }

  if (ts.isBlock(node)) {
    if (ctx.level === 'L1') {
      return ['Block', serializeStatements(ctx, node.statements)];
    }
    pushScope(ctx, 'block');
    try {
      return ['Block', serializeStatements(ctx, node.statements)];
    } finally {
      popScope(ctx);
    }
  }

  if (ts.isForStatement(node) || ts.isForOfStatement(node) || ts.isForInStatement(node)) {
    if (ctx.level !== 'L1') {
      pushScope(ctx, 'block');
    }
    try {
      const children: unknown[] = [];
      node.forEachChild((ch) => {
        children.push(serializeAstNode(ctx, ch));
      });
      return [kindName, children];
    } finally {
      if (ctx.level !== 'L1') {
        popScope(ctx);
      }
    }
  }

  if (ts.isCatchClause(node)) {
    if (ctx.level !== 'L1') {
      pushScope(ctx, 'block');
    }
    try {
      const varDecl = node.variableDeclaration
        ? registerBindingPattern(ctx, node.variableDeclaration.name, 'nearest')
        : null;
      const blk = serializeAstNode(ctx, node.block);
      return ['CatchClause', varDecl, blk];
    } finally {
      if (ctx.level !== 'L1') {
        popScope(ctx);
      }
    }
  }

  if (ts.isVariableDeclarationList(node)) {
    const isConst = Boolean(node.flags & ts.NodeFlags.Const);
    const isLet = Boolean(node.flags & ts.NodeFlags.Let);
    const declKind = isConst ? 'const' : isLet ? 'let' : 'var';
    const targetScope: 'nearest' | 'function' = isConst || isLet ? 'nearest' : 'function';
    const decls = node.declarations.map((decl) => {
      // 先序列化初始化表达式，再绑定左侧名称（与 JS/TS 求值顺序一致）
      const init = decl.initializer ? serializeAstNode(ctx, decl.initializer) : null;
      const typeNode = decl.type ? serializeAstNode(ctx, decl.type) : null;
      const nameForm =
        ctx.level !== 'L1' && ctx.scopes.length > 0
          ? registerBindingPattern(ctx, decl.name, targetScope)
          : serializeAstNode(ctx, decl.name);
      return [nameForm, typeNode, init];
    });
    return ['VariableDeclarationList', declKind, decls];
  }

  if (ts.isPropertyAccessExpression(node)) {
    return [
      'PropertyAccessExpression',
      serializeAstNode(ctx, node.expression),
      Boolean(node.questionDotToken),
      node.name.text,
    ];
  }

  if (ts.isPropertyAssignment(node)) {
    return [
      'PropertyAssignment',
      serializePropertyNameNode(ctx, node.name),
      serializeAstNode(ctx, node.initializer),
    ];
  }

  if (ts.isShorthandPropertyAssignment(node)) {
    // { x } 等价于 { x: x }，同时保持键名语义与右侧值 De Bruijn 查找
    return [
      'PropertyAssignment',
      ['Key', node.name.text],
      serializeAstNode(ctx, node.name),
    ];
  }

  if (ts.isTypeReferenceNode(node)) {
    const typeName = node.typeName.getText();
    const typeArgs = node.typeArguments
      ? node.typeArguments.map((t) => serializeAstNode(ctx, t))
      : [];
    return ['TypeReference', typeName, typeArgs];
  }

  if (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) {
    return [
      kindName,
      ts.SyntaxKind[node.operator] ?? node.operator,
      serializeAstNode(ctx, node.operand),
    ];
  }

  if (ts.isBinaryExpression(node)) {
    return [
      'BinaryExpression',
      ts.SyntaxKind[node.operatorToken.kind] ?? node.operatorToken.kind,
      serializeAstNode(ctx, node.left),
      serializeAstNode(ctx, node.right),
    ];
  }

  if (ts.isClassDeclaration(node) || ts.isInterfaceDeclaration(node)) {
    const mods = ts.getModifiers(node)?.map((m) => ts.SyntaxKind[m.kind]).sort(compareUtf16) ?? [];
    const name = node.name ? node.name.text : null;
    const heritage = node.heritageClauses
      ? node.heritageClauses.map((hc) => [
          ts.SyntaxKind[hc.token],
          hc.types.map((t) => serializeAstNode(ctx, t)),
        ])
      : [];
    const members = node.members.map((m) => serializeAstNode(ctx, m));
    return [kindName, mods, name, heritage, members];
  }

  if (ts.isTypeAliasDeclaration(node)) {
    const mods = ts.getModifiers(node)?.map((m) => ts.SyntaxKind[m.kind]).sort(compareUtf16) ?? [];
    const typeParams = node.typeParameters
      ? node.typeParameters.map((tp) => serializeAstNode(ctx, tp))
      : [];
    return ['TypeAliasDeclaration', mods, node.name.text, typeParams, serializeAstNode(ctx, node.type)];
  }

  // 通用 AST 子节点递归（剥离所有位置偏移、注释与 Trivia）
  const children: unknown[] = [];
  node.forEachChild((ch) => {
    if (ch.kind === ts.SyntaxKind.EndOfFileToken) return;
    children.push(serializeAstNode(ctx, ch));
  });
  return children.length > 0 ? [kindName, children] : kindName;
}

function serializeSourceFileCanonical(
  sf: ts.SourceFile,
  level: CanonicalLevel
): unknown {
  const ctx: CodeSerializerContext = { level, scopes: [] };
  const nonEmpty = sf.statements.filter((s) => !ts.isEmptyStatement(s));

  if (level !== 'L3') {
    return ['module', nonEmpty.map((s) => serializeAstNode(ctx, s))];
  }

  // L3：将顶层 import 集合排序归一化，再序列化其余声明/语句（纯声明组按 hash 排序）
  const imports: Array<{ form: unknown; hash: string }> = [];
  const rest: ts.Statement[] = [];
  for (const stmt of nonEmpty) {
    if (ts.isImportDeclaration(stmt)) {
      const form = serializeAstNode(ctx, stmt);
      imports.push({ form, hash: sha256Hex(stableCanonicalJson(form)) });
    } else {
      rest.push(stmt);
    }
  }
  imports.sort((a, b) => compareUtf16(a.hash, b.hash));

  const bodyForms = serializeStatements(ctx, rest);
  return ['module', [...imports.map((imp) => imp.form), ...bodyForms]];
}

function collectCallsInNode(node: ts.Node, out: Set<string>): void {
  const visit = (cur: ts.Node): void => {
    if (ts.isCallExpression(cur)) {
      const expr = cur.expression;
      if (ts.isIdentifier(expr)) {
        out.add(expr.text);
      } else if (ts.isPropertyAccessExpression(expr)) {
        out.add(expr.name.text);
      }
    }
    ts.forEachChild(cur, visit);
  };
  visit(node);
}

/** 计算 TypeScript / JavaScript 源码的 Symbol 级范畴图与 L1-L3 唯一标准型 */
export function canonicalizeCode(
  sourceText: string,
  options?: CanonicalizeCodeOptions
): { canonical: CanonicalResult; graph: CategorizedFileGraph } {
  const language = options?.language ?? 'ts';
  const level = options?.level ?? 'L3';
  const normalizedSource = (sourceText ?? '').normalize('NFC').replace(/\r\n?/g, '\n');
  const scriptKind = language === 'js' ? ts.ScriptKind.JS : ts.ScriptKind.TS;
  const virtualFileName = language === 'js' ? 'module.js' : 'module.ts';

  const sf = ts.createSourceFile(
    virtualFileName,
    normalizedSource,
    ts.ScriptTarget.Latest,
    true,
    scriptKind
  );

  const moduleForm = serializeSourceFileCanonical(sf, level);
  const moduleHash = sha256Hex(stableCanonicalJson(moduleForm));

  const nodes: CategorizedNodeSpec[] = [];
  const synEdges: CategorizedEdgeSpec[] = [];
  const semEdges: CategorizedEdgeSpec[] = [];

  const moduleKey = 'code:module';
  const moduleNodeHash = sha256Hex(stableCanonicalJson(['code.module', language, moduleForm]));
  nodes.push({
    key: moduleKey,
    kind: 'code.module',
    label: virtualFileName,
    props: { language, level },
    canonicalHash: moduleNodeHash,
    orderIndex: 0,
  });

  const symbolNameToKey = new Map<string, string>();
  const pendingCalls: Array<{ srcKey: string; callee: string }> = [];
  const pendingHeritage: Array<{
    srcKey: string;
    relType: 'EXTENDS' | 'IMPLEMENTS';
    targetName: string;
  }> = [];

  let orderCounter = 0;
  const serializeSingle = (node: ts.Node): string => {
    const ctx: CodeSerializerContext = { level, scopes: [] };
    return sha256Hex(stableCanonicalJson(serializeAstNode(ctx, node)));
  };

  for (const stmt of sf.statements) {
    if (ts.isImportDeclaration(stmt)) {
      orderCounter += 1;
      const specText = ts.isStringLiteral(stmt.moduleSpecifier)
        ? stmt.moduleSpecifier.text
        : stmt.moduleSpecifier.getText(sf);
      const impKey = `code:import:${orderCounter}`;
      const impHash = serializeSingle(stmt);
      nodes.push({
        key: impKey,
        kind: 'code.import',
        label: specText,
        props: { moduleSpecifier: specText },
        canonicalHash: impHash,
        orderIndex: orderCounter,
        parentKey: moduleKey,
      });
      synEdges.push({
        src: moduleKey,
        dst: impKey,
        relType: 'CONTAINS',
        layer: 'syn',
        orderIndex: orderCounter,
      });
      semEdges.push({
        src: moduleKey,
        dst: `module:${specText}`,
        relType: 'IMPORTS',
        layer: 'sem',
        props: { moduleSpecifier: specText, importNodeKey: impKey },
      });
      continue;
    }

    if (ts.isFunctionDeclaration(stmt) && stmt.name) {
      orderCounter += 1;
      const name = stmt.name.text;
      const fnKey = `code:fn:${name}:${orderCounter}`;
      symbolNameToKey.set(name, fnKey);
      nodes.push({
        key: fnKey,
        kind: 'code.function',
        label: name,
        props: {
          name,
          exported: Boolean(
            ts.getModifiers(stmt)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)
          ),
        },
        canonicalHash: serializeSingle(stmt),
        orderIndex: orderCounter,
        parentKey: moduleKey,
      });
      synEdges.push({
        src: moduleKey,
        dst: fnKey,
        relType: 'CONTAINS',
        layer: 'syn',
        orderIndex: orderCounter,
      });
      if (stmt.body) {
        const callees = new Set<string>();
        collectCallsInNode(stmt.body, callees);
        for (const callee of callees) {
          pendingCalls.push({ srcKey: fnKey, callee });
        }
      }
      continue;
    }

    if (ts.isClassDeclaration(stmt) && stmt.name) {
      orderCounter += 1;
      const className = stmt.name.text;
      const classKey = `code:class:${className}:${orderCounter}`;
      symbolNameToKey.set(className, classKey);
      nodes.push({
        key: classKey,
        kind: 'code.class',
        label: className,
        props: { name: className },
        canonicalHash: serializeSingle(stmt),
        orderIndex: orderCounter,
        parentKey: moduleKey,
      });
      synEdges.push({
        src: moduleKey,
        dst: classKey,
        relType: 'CONTAINS',
        layer: 'syn',
        orderIndex: orderCounter,
      });

      for (const hc of stmt.heritageClauses ?? []) {
        const relType = hc.token === ts.SyntaxKind.ImplementsKeyword ? 'IMPLEMENTS' : 'EXTENDS';
        for (const t of hc.types) {
          const targetName = t.expression.getText(sf);
          if (targetName) {
            pendingHeritage.push({ srcKey: classKey, relType, targetName });
          }
        }
      }

      let methodOrder = 0;
      for (const member of stmt.members) {
        if (ts.isMethodDeclaration(member) && member.name) {
          methodOrder += 1;
          const mName = member.name.getText(sf);
          const mKey = `code:method:${className}.${mName}:${methodOrder}`;
          symbolNameToKey.set(`${className}.${mName}`, mKey);
          symbolNameToKey.set(mName, symbolNameToKey.get(mName) ?? mKey);
          nodes.push({
            key: mKey,
            kind: 'code.method',
            label: `${className}.${mName}`,
            props: { className, name: mName },
            canonicalHash: serializeSingle(member),
            orderIndex: methodOrder,
            parentKey: classKey,
          });
          synEdges.push({
            src: classKey,
            dst: mKey,
            relType: 'CONTAINS',
            layer: 'syn',
            orderIndex: methodOrder,
          });
          if (member.body) {
            const callees = new Set<string>();
            collectCallsInNode(member.body, callees);
            for (const callee of callees) {
              pendingCalls.push({ srcKey: mKey, callee });
            }
          }
        }
      }
      continue;
    }

    if (ts.isInterfaceDeclaration(stmt)) {
      orderCounter += 1;
      const ifaceName = stmt.name.text;
      const ifaceKey = `code:interface:${ifaceName}:${orderCounter}`;
      symbolNameToKey.set(ifaceName, ifaceKey);
      nodes.push({
        key: ifaceKey,
        kind: 'code.interface',
        label: ifaceName,
        props: { name: ifaceName },
        canonicalHash: serializeSingle(stmt),
        orderIndex: orderCounter,
        parentKey: moduleKey,
      });
      synEdges.push({
        src: moduleKey,
        dst: ifaceKey,
        relType: 'CONTAINS',
        layer: 'syn',
        orderIndex: orderCounter,
      });
      for (const hc of stmt.heritageClauses ?? []) {
        for (const t of hc.types) {
          const targetName = t.expression.getText(sf);
          if (targetName) {
            pendingHeritage.push({ srcKey: ifaceKey, relType: 'EXTENDS', targetName });
          }
        }
      }
      continue;
    }

    if (ts.isTypeAliasDeclaration(stmt) || ts.isEnumDeclaration(stmt)) {
      orderCounter += 1;
      const typeName = stmt.name.text;
      const typeKey = `code:type:${typeName}:${orderCounter}`;
      symbolNameToKey.set(typeName, typeKey);
      nodes.push({
        key: typeKey,
        kind: 'code.type',
        label: typeName,
        props: { name: typeName },
        canonicalHash: serializeSingle(stmt),
        orderIndex: orderCounter,
        parentKey: moduleKey,
      });
      synEdges.push({
        src: moduleKey,
        dst: typeKey,
        relType: 'CONTAINS',
        layer: 'syn',
        orderIndex: orderCounter,
      });
      continue;
    }

    if (ts.isVariableStatement(stmt)) {
      for (const decl of stmt.declarationList.declarations) {
        if (
          ts.isIdentifier(decl.name) &&
          decl.initializer &&
          (ts.isArrowFunction(decl.initializer) || ts.isFunctionExpression(decl.initializer))
        ) {
          orderCounter += 1;
          const fnName = decl.name.text;
          const fnKey = `code:fn:${fnName}:${orderCounter}`;
          symbolNameToKey.set(fnName, fnKey);
          nodes.push({
            key: fnKey,
            kind: 'code.function',
            label: fnName,
            props: { name: fnName },
            canonicalHash: serializeSingle(stmt),
            orderIndex: orderCounter,
            parentKey: moduleKey,
          });
          synEdges.push({
            src: moduleKey,
            dst: fnKey,
            relType: 'CONTAINS',
            layer: 'syn',
            orderIndex: orderCounter,
          });
          const callees = new Set<string>();
          collectCallsInNode(decl.initializer, callees);
          for (const callee of callees) {
            pendingCalls.push({ srcKey: fnKey, callee });
          }
        }
      }
    }
  }

  for (const h of pendingHeritage) {
    semEdges.push({
      src: h.srcKey,
      dst: symbolNameToKey.get(h.targetName) ?? `symbol:${h.targetName}`,
      relType: h.relType,
      layer: 'sem',
      props: { targetName: h.targetName },
    });
  }

  const callSeen = new Set<string>();
  for (const c of pendingCalls) {
    const dst = symbolNameToKey.get(c.callee) ?? `symbol:${c.callee}`;
    const dedup = `${c.srcKey}\0CALLS\0${dst}`;
    if (callSeen.has(dedup)) continue;
    callSeen.add(dedup);
    semEdges.push({
      src: c.srcKey,
      dst,
      relType: 'CALLS',
      layer: 'sem',
      props: { callee: c.callee },
    });
  }

  const edges = [...synEdges, ...semEdges];
  const canonical = buildCanonicalResult('code', level, moduleForm, {
    objectCount: nodes.length,
    morphismCount: edges.length,
  });

  return {
    canonical,
    graph: {
      fileKind: 'code',
      nodes,
      edges,
      synEdges,
      semEdges,
    },
  };
}

// ---------- 7. 跨模态自然函子桥 ----------

export interface ProjectUnimapToUnicardsOptions {
  deckName?: string;
}

/** Unimap -> Unicards 自然函子投影：父子态射投影为 (路径上下文键, 子节点文本) 记忆卡集合 */
export function projectUnimapToUnicards(
  input: MindMapDocument | UmFile | string,
  options?: ProjectUnimapToUnicardsOptions
): CanonicalCardNoteInput[] {
  const doc = resolveMindMapDocument(input);
  if (!isMindMapDocument(doc)) {
    throw new Error('projectUnimapToUnicards: 输入必须为有效的 MindMapDocument / .um / .mmd');
  }

  const notes: CanonicalCardNoteInput[] = [];
  const walk = (node: MindMapNode, pathSegments: string[]): void => {
    const curText = normalizeAtomText(node.text);
    const nextPath = [...pathSegments, curText];
    const pathKey = nextPath.join(' > ');

    for (const child of node.children ?? []) {
      const childText = normalizeAtomText(child.text);
      notes.push({
        modelId: 'basic',
        ...(options?.deckName ? { deckName: options.deckName } : {}),
        fields: {
          Front: pathKey,
          Back: childText,
        },
        tags: normalizeTags(child.data?.tags),
      });
      walk(child, nextPath);
    }
  };

  walk(doc.root, []);
  return notes;
}

/** Unicards -> Unimap 自然函子折叠：按键路径或牌组层级折叠为标准型导图结构 */
export function foldUnicardsToUnimap(
  notes: Array<CanonicalCardNoteInput | Note>,
  rootTitle = 'Unicards Knowledge Map'
): MindMapDocument {
  const now = Date.now();
  let seq = 0;
  const makeNode = (text: string, tags?: string[]): MindMapNode => {
    seq += 1;
    const node: MindMapNode = {
      id: `fold_${seq}`,
      text,
      children: [],
      isExpanded: true,
    };
    if (tags && tags.length > 0) {
      node.data = { tags };
    }
    return node;
  };

  const root = makeNode(normalizeAtomText(rootTitle) || 'Unicards Knowledge Map');

  const ensureChildPath = (start: MindMapNode, segments: string[]): MindMapNode => {
    let cur = start;
    for (const rawSeg of segments) {
      const seg = normalizeAtomText(rawSeg);
      if (!seg) continue;
      let existing = cur.children.find((ch) => ch.text === seg);
      if (!existing) {
        existing = makeNode(seg);
        cur.children.push(existing);
      }
      cur = existing;
    }
    return cur;
  };

  for (const note of notes) {
    const rawDeck =
      typeof (note as CanonicalCardNoteInput).deckName === 'string'
        ? normalizeAtomText((note as CanonicalCardNoteInput).deckName!)
        : '';
    const deckSegments = rawDeck ? rawDeck.split('::').filter(Boolean) : [];
    const baseNode = deckSegments.length > 0 ? ensureChildPath(root, deckSegments) : root;

    const expanded = expandNoteToMorphisms(note);
    for (const m of expanded) {
      // 若 Front 形如 "Root > Branch > Sub"，保留其中路径层级（若首段与 root 相同则剥离）
      const keyParts = m.k.split(/\s+>\s+/).map((s) => normalizeAtomText(s)).filter(Boolean);
      const effectiveParts =
        keyParts.length > 1 && keyParts[0] === root.text ? keyParts.slice(1) : keyParts;
      const parentNode = ensureChildPath(baseNode, effectiveParts.length > 0 ? effectiveParts : [m.k]);
      const valueText = normalizeAtomText(m.w);
      if (!parentNode.children.some((ch) => ch.text === valueText)) {
        parentNode.children.push(makeNode(valueText, normalizeTags(note.tags)));
      }
    }
  }

  return {
    id: 'doc_folded_unicards',
    type: 'mindmap',
    name: root.text,
    root,
    layout: 'mind',
    theme: 'light',
    createdAt: now,
    updatedAt: now,
    version: '1.0.0',
  };
}

// ---------- 8. Vault 文件物化入口 ----------

export interface MaterializeCategorizedFileOptions {
  level?: CanonicalLevel;
  defaultOrdering?: 'unordered' | 'ordered';
  syncIfMissing?: boolean;
}

export interface MaterializeCategorizedFileResult {
  relPath: string;
  fileUri: string;
  filePointerId: string;
  canonical: CanonicalResult;
  graph: CategorizedFileGraph;
  nodeCount: number;
  edgeCount: number;
  decomposed: DecomposeResult;
}

function normalizeVaultPath(relPath: string): string {
  const posix = relPath.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  if (!posix || posix === '.') {
    throw new Error(`materializeCategorizedFile: 无效的文件路径 (${relPath})`);
  }
  const parts = posix.split('/').filter((p) => p && p !== '.');
  if (parts.some((p) => p === '..')) {
    throw new Error(`VaultKernel 安全错误：路径不允许包含 ".." (${relPath})`);
  }
  return parts.join('/');
}

function extOfPath(relPath: string): string {
  const idx = relPath.lastIndexOf('.');
  return idx >= 0 ? relPath.slice(idx).toLowerCase() : '';
}

function buildUnimapFileGraph(
  doc: AnyDocument,
  canonical: CanonicalResult
): CategorizedFileGraph {
  const nodes: CategorizedNodeSpec[] = [];
  const synEdges: CategorizedEdgeSpec[] = [];
  const semEdges: CategorizedEdgeSpec[] = [];

  if (isMindMapDocument(doc)) {
    let seq = 0;
    const walk = (n: MindMapNode, parentKey: string | undefined, orderIndex: number): void => {
      seq += 1;
      const key = `um:node:${seq}`;
      const text = normalizeAtomText(n.text);
      const nodeHash = sha256Hex(stableCanonicalJson(['topic', text]));
      nodes.push({
        key,
        kind: 'unimap.node',
        label: text || key,
        props: { text },
        canonicalHash: nodeHash,
        orderIndex,
        parentKey,
      });
      if (parentKey) {
        synEdges.push({
          src: parentKey,
          dst: key,
          relType: 'CONTAINS',
          layer: 'syn',
          orderIndex,
        });
      }
      if (n.data?.ref?.docId) {
        semEdges.push({
          src: key,
          dst: `unimap://${n.data.ref.docId}`,
          relType: 'REFERENCES',
          layer: 'sem',
          props: { docId: n.data.ref.docId, nodeId: n.data.ref.nodeId },
        });
      }
      (n.children ?? []).forEach((ch, idx) => walk(ch, key, idx));
    };
    walk(doc.root, undefined, 0);
  } else {
    nodes.push({
      key: 'um:root',
      kind: 'unimap.document',
      label: doc.name || 'unimap',
      canonicalHash: canonical.canonicalHash,
      orderIndex: 0,
    });
  }

  return {
    fileKind: 'unimap',
    nodes,
    edges: [...synEdges, ...semEdges],
    synEdges,
    semEdges,
  };
}

// Keep the receipt outside node props so custom graph entries and independent
// bindings cannot be mistaken for generated children with the same label.
interface MaterializedGraphReceipt {
  inputHash: string;
  members: Record<string, string>;
  edges: Record<string, string>;
}

function graphDigest(value: unknown): string {
  return sha256Hex(stableCanonicalJson(value));
}

// Pre-receipt databases can only be adopted as a whole. Match member data
// and order bijectively, then compare the full multiset of resolved edges.
function matchesLegacyGraph(current: DecomposeResult, nodes: FileSubNodeSpec[], edges: FileSubEdgeSpec[]): boolean {
  if (!nodes.length || nodes.length !== current.members.length || edges.length !== current.internalEdges.length) {
    return false;
  }
  const shape = (n: FileSubNodeSpec, order?: number) =>
    graphDigest([n.kind, n.label, n.props ?? {}, n.contentHash, n.canonicalHash, order]);
  const members = new Map<string, string>();
  for (const entry of current.members) {
    if (Object.keys(entry.props).length) return false;
    members.set(shape(entry.node, entry.orderIndex), entry.node.id);
  }
  if (members.size !== nodes.length) return false;
  const ids = new Map<string, string>();
  for (const node of nodes) {
    const digest = shape(node, node.orderIndex);
    const id = members.get(digest);
    if (!id || !node.key || ids.has(node.key)) return false;
    members.delete(digest);
    ids.set(node.key, id);
  }
  const expected = edges.map(e => graphDigest([
    ids.get(e.src) ?? e.src, ids.get(e.dst) ?? e.dst, e.relType, e.props ?? {}, e.orderIndex,
  ])).sort();
  const actual = current.internalEdges.map(e =>
    graphDigest([e.srcId, e.dstId, e.relType, e.props, e.orderIndex])).sort();
  return expected.every((hash, i) => hash === actual[i]);
}

function refreshCategorizedGraph(
  vault: VaultKernel,
  pointer: PointerKernel,
  file: PointerNode,
  contentHash: string,
  canonicalHash: string,
  nodes: FileSubNodeSpec[],
  edges: FileSubEdgeSpec[]
): DecomposeResult {
  const db = pointer.db;
  const key = 'categorized-graph:v1:' + file.id;
  const previous = db.getMeta<MaterializedGraphReceipt>(key);
  const current = pointer.decompose(file.id);
  const inputHash = graphDigest([nodes, edges]);
  // Only retire entries whose identities and contents still match our last
  // committed write. Keep legacy, edited and manually added entries intact.
  const ownedMembers = current.members.filter(m => previous?.members[m.edgeId] === graphDigest(m));
  const ownedEdges = current.internalEdges.filter(e => previous?.edges[e.id] === graphDigest(e));

  if (file.contentHash !== contentHash || file.canonicalHash !== canonicalHash) {
    pointer.updateNode(file.id, { contentHash, canonicalHash });
  }
  if (previous?.inputHash === inputHash &&
      ownedMembers.length === Object.keys(previous.members).length &&
      ownedEdges.length === Object.keys(previous.edges).length) {
    return pointer.decompose(file.id);
  }

  for (const edge of ownedEdges) {
    db.sqlExec('DELETE FROM edges WHERE id = ? AND scope_pointer_id = ?', [edge.id, file.id]);
  }
  for (const { edgeId } of ownedMembers) {
    db.sqlExec('DELETE FROM edges WHERE id = ? AND src_id = ?', [edgeId, file.id]);
  }

  // Install the new edges before collecting old nodes. A Markdown link can
  // refer to a previous member by its pointer ID.
  const adopt = !previous && file.contentHash === contentHash && file.canonicalHash === canonicalHash &&
    matchesLegacyGraph(current, nodes, edges);
  const oldMembers = new Set(adopt ? [] : current.members.map(m => m.edgeId));
  const oldEdges = new Set(adopt ? [] : current.internalEdges.map(e => e.id));
  const next = adopt ? current : vault.registerFileSubgraph(file.id, nodes, edges, { replace: false });
  for (const { node } of ownedMembers) {
    // Cascading deletion would silently remove aliases and links from other graphs.
    db.sqlExec(
      `DELETE FROM nodes WHERE id = ?
       AND NOT EXISTS (SELECT 1 FROM edges
                       WHERE src_id = nodes.id OR dst_id = nodes.id OR scope_pointer_id = nodes.id)
       AND NOT EXISTS (SELECT 1 FROM pointer_aliases WHERE pointer_id = nodes.id)
       AND NOT EXISTS (SELECT 1 FROM unidit_bindings
                       WHERE src_pointer_id = nodes.id OR dst_file_pointer_id = nodes.id OR pointer_id = nodes.id)
       AND NOT EXISTS (SELECT 1 FROM unidit_shelf WHERE pointer_id = nodes.id)`,
      [node.id]
    );
  }

  const receipt: MaterializedGraphReceipt = {
    inputHash,
    members: Object.fromEntries(next.members.filter(m => !oldMembers.has(m.edgeId))
      .map(m => [m.edgeId, graphDigest(m)])),
    edges: Object.fromEntries(next.internalEdges.filter(e => !oldEdges.has(e.id))
      .map(e => [e.id, graphDigest(e)])),
  };
  db.setMeta(key, receipt);
  return next;
}

/**
 * 读取 Vault 内受支持文件，计算标准型与语法范畴图，
 * 为 vault.file Pointer 写入 canonical_hash 并物化 Symbol/Section 子图与语义边。
 */
export function materializeCategorizedFile(
  vaultKernel: VaultKernel,
  pointerKernel: PointerKernel,
  relPath: string,
  options?: MaterializeCategorizedFileOptions
): MaterializeCategorizedFileResult {
  const normPath = normalizeVaultPath(relPath);
  const fileUri = `vault://${normPath}`;
  const text = vaultKernel.readText(normPath);
  const ext = extOfPath(normPath);

  let canonical: CanonicalResult;
  let graph: CategorizedFileGraph;

  if (ext === '.md' || ext === '.markdown') {
    const res = canonicalizeMarkdown(text);
    canonical = res.canonical;
    graph = res.graph;
  } else if (ext === '.ts' || ext === '.tsx') {
    const res = canonicalizeCode(text, {
      language: 'ts',
      level: options?.level ?? 'L3',
    });
    canonical = res.canonical;
    graph = res.graph;
  } else if (ext === '.js' || ext === '.mjs' || ext === '.cjs' || ext === '.jsx') {
    const res = canonicalizeCode(text, {
      language: 'js',
      level: options?.level ?? 'L3',
    });
    canonical = res.canonical;
    graph = res.graph;
  } else if (ext === '.um' || ext === '.olook' || ext === '.mmd' || ext === '.mermaid') {
    const parsed = parseUmFile(text, normPath);
    canonical = canonicalizeUnimap(parsed, {
      defaultOrdering: options?.defaultOrdering ?? 'unordered',
    });
    graph = buildUnimapFileGraph(parsed.document, canonical);
  } else {
    throw new Error(`materializeCategorizedFile: 不支持的文件扩展名 "${ext || '<none>'}" (${normPath})`);
  }

  return pointerKernel.db.transaction(() => {
    // 确保 vault.file 节点存在
    let fileNode: PointerNode | null = pointerKernel.resolve(fileUri);
    if (!fileNode && options?.syncIfMissing !== false) {
      vaultKernel.syncVaultToPointers();
      fileNode = pointerKernel.resolve(fileUri);
    }
    if (!fileNode) {
      const fileName = normPath.includes('/') ? normPath.slice(normPath.lastIndexOf('/') + 1) : normPath;
      fileNode = pointerKernel.createAtom({
        kind: 'vault.file',
        label: fileName,
        alias: fileUri,
        contentHash: vaultKernel.computeFileHash(normPath),
        canonicalHash: canonical.canonicalHash,
        props: { relPath: normPath, name: fileName },
      });
    }

    const subNodes: FileSubNodeSpec[] = graph.nodes.map((n, idx) => ({
      key: n.key,
      kind: n.kind,
      label: n.label,
      props: {
        ...(n.props ?? {}),
        ...(n.parentKey ? { parentKey: n.parentKey } : {}),
      },
      contentHash: n.canonicalHash ?? null,
      canonicalHash: n.canonicalHash ?? null,
      orderIndex: n.orderIndex ?? idx,
    }));

    const knownKeys = new Set(graph.nodes.map((n) => n.key));
    const internalEdges: FileSubEdgeSpec[] = [];

    for (const edge of graph.edges) {
      let dst = edge.dst;
      if (!knownKeys.has(dst)) {
        const existingTarget = pointerKernel.resolve(dst);
        if (existingTarget) {
          dst = existingTarget.id;
        } else {
          const targetKind =
            edge.relType === 'CITES'
              ? 'quote.citation_ref'
              : edge.relType === 'LINKS_TO'
                ? 'doc.link_target'
                : edge.relType === 'IMPORTS'
                  ? 'code.external_module'
                  : 'code.external_symbol';
          const targetHash = sha256Hex(stableCanonicalJson([targetKind, dst]));
          subNodes.push({
            key: dst,
            kind: targetKind,
            label: dst,
            props: { ...(edge.props ?? {}), externalTarget: dst },
            contentHash: targetHash,
            canonicalHash: targetHash,
            orderIndex: subNodes.length,
          });
          knownKeys.add(dst);
        }
      }
      internalEdges.push({
        src: edge.src,
        dst,
        relType: edge.relType,
        props: { ...(edge.props ?? {}), layer: edge.layer },
        orderIndex: edge.orderIndex,
      });
    }

    const decomposed = refreshCategorizedGraph(
      vaultKernel, pointerKernel, fileNode, sha256Hex(text), canonical.canonicalHash, subNodes, internalEdges
    );

    return {
      relPath: normPath,
      fileUri,
      filePointerId: fileNode.id,
      canonical,
      graph,
      nodeCount: decomposed.members.length,
      edgeCount: decomposed.internalEdges.length,
      decomposed,
    };
  });
}
