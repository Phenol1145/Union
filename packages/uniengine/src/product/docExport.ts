import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { crc32, deflateSync } from 'node:zlib';
import { components, type DocNode } from '@uni/presentation';
import { readMedium } from '@uni/unidataset/medium';
import { DomUtils, parseDocument } from 'htmlparser2';
import { renderHtml, renderSvg } from './docMarkup.js';

export type Target = 'html' | 'svg';
export type LossCode = 'quiz.expand' | 'code.layout' | 'table.structure' | 'figure.3d';

export interface DocImage {
  revision: string;
  width: number;
  height: number;
  /** Approved RGBA8 pixels only. No paths, metadata, SVG/HTML strings or external fetches. */
  rgba: Uint8Array;
  interactive3d?: boolean;
}

export interface DocExportOptions {
  resources?: Readonly<Record<string, DocImage>>;
  confirmLosses?: readonly LossCode[];
  requiredInteractions?: readonly string[];
  /** A local host can recheck its live scope before rendering and again at publication. */
  authorize?: () => boolean;
}

export interface DocLoss {
  key: string;
  code: LossCode;
  reason: string;
  replacement: string;
  confirmed: boolean;
}

export interface Artifact {
  target: Target;
  content: string;
  contentHash: string;
  renderer: 'union-doc/1';
  resources: { key: string; revision: string; digest: string }[];
  losses: DocLoss[];
}

export class DocExportError extends Error {
  readonly code: string;
  readonly losses?: DocLoss[];
  constructor(code: string, losses?: DocLoss[]) {
    super(code);
    if (losses) this.losses = losses;
    this.name = 'DocExportError';
    this.code = code;
  }
}

function fail(code: string): never {
  throw new DocExportError(code);
}

function check(valid: unknown): asserts valid {
  if (!valid) fail('INVALID_DOCUMENT');
}

function exact(input: unknown, ...fields: string[]) {
  check(input && typeof input === 'object' && !Array.isArray(input));
  const proto = Object.getPrototypeOf(input);
  check((proto === Object.prototype || proto === null) && Reflect.ownKeys(input).length === fields.length);
  for (const field of fields) {
    const desc = Object.getOwnPropertyDescriptor(input, field);
    check(desc?.enumerable && 'value' in desc);
  }
}

function list(input: unknown) {
  check(Array.isArray(input) && Object.getPrototypeOf(input) === Array.prototype);
  check(Reflect.ownKeys(input).length === input.length + 1);
  for (let i = 0; i < input.length; i++) {
    const desc = Object.getOwnPropertyDescriptor(input, i);
    check(desc?.enumerable && 'value' in desc);
  }
}

function visible(value: string) {
  check(typeof value === 'string' && !/[\x00-\x08\x0b\x0c\x0e-\x1f\uD800-\uDFFF\uFFFE\uFFFF]/u.test(value));
  if (/(?:uni[\w-]*|onelook|vault|file|vscode|material|workspace):\/\/|\bptr:|unidit:slot|@unidit:/i.test(value) ||
      /\bdata-(?:ptr|pointer-id|unidit-[\w-]+)\s*=/i.test(value) ||
      /(?:\b[a-z]:[\\/]|\\\\[^\\]+\\|~\/|\/(?:Users|home|private|tmp|root|Volumes|var|mnt|opt|etc)\/)/i.test(value)) {
    fail('PRIVATE_CONTENT');
  }
}

// Emit exactly IHDR, IDAT and IEND. Only approved pixels can enter the file.
function png(image: DocImage) {
  try {
    exact(image, 'width', 'height', 'rgba', 'revision', ...(Object.hasOwn(image, 'interactive3d') ? ['interactive3d'] : []));
  } catch {
    fail('INVALID_RESOURCE');
  }
  const { width, height, rgba, revision } = image;
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width <= 0 || height <= 0 ||
      width * height > 4_194_304 || !(rgba instanceof Uint8Array) || rgba.length !== width * height * 4 ||
      typeof revision !== 'string' || !revision.trim() ||
      (image.interactive3d !== undefined && typeof image.interactive3d !== 'boolean')) fail('INVALID_RESOURCE');
  function chunk(type: string, data: Buffer) {
    const out = Buffer.alloc(data.length + 12);
    out.writeUInt32BE(data.length);
    out.write(type, 4);
    data.copy(out, 8);
    out.writeUInt32BE(crc32(out.subarray(4, -4)), out.length - 4);
    return out;
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(height, 4);
  header.set([8, 6], 8);
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) raw.set(rgba.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

const hash = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');
const local = /^[\w-][\w.-]{0,127}$/;
const contracts = new Map<string, { slots: Record<string, readonly string[]> }>(
  Object.values(components).map(c => [c.output, c]),
);

function prepare(root: DocNode, target: Target, options: DocExportOptions) {
  const keys = new Set<string>();
  const images = new Map<string, string>();
  const resources: Artifact['resources'] = [];
  const losses: Artifact['losses'] = [];
  const values: [string, string][] = [];
  let quizzes = 0;
  function lose(node: DocNode, code: LossCode, reason: string, replacement: string) {
    losses.push({ key: node.key, code, reason, replacement, confirmed: options.confirmLosses?.includes(code) === true });
  }
  function collect(kind: string, value: string) {
    visible(value);
    values.push([kind, target === 'svg' ? value.replace(/\r\n?/g, '\n') : value]);
  }
  function visit(n: DocNode, allowed?: readonly string[]) {
    check(n && typeof n === 'object');
    const kind = Object.getOwnPropertyDescriptor(n, 'kind')?.value;
    if (kind === 'ref' || kind === 'hole') fail('UNRESOLVED');
    const contract = contracts.get(kind);
    check(contract && (!allowed || allowed.includes(kind)));
    exact(n, 'kind', 'key', 'attrs', 'children',
      ...(kind === 'angle' ? ['alt'] : kind === 'figure' ? ['alt', 'resourceKey'] : []));
    check(typeof n.key === 'string' && local.test(n.key) && !keys.has(n.key));
    keys.add(n.key);
    list(n.children);
    const slots = Object.entries(contract.slots);
    check(n.children.length === slots.length);

    switch (n.kind) {
      case 'text':
        exact(n.attrs, 'text');
        collect('text', n.attrs.text);
        break;
      case 'angle': {
        exact(n.attrs, 'hundredths', 'unit');
        const { hundredths, unit } = n.attrs;
        check(Number.isSafeInteger(hundredths) && unit === '0.01 degree');
        const digits = String(Math.abs(hundredths)).padStart(3, '0');
        check(n.alt === (hundredths < 0 ? '−' : '') + digits.slice(0, -2) + '.' + digits.slice(-2) + '°');
        collect('angle', n.alt);
        break;
      }
      case 'table': {
        exact(n.attrs, 'columns', 'rows');
        const { columns, rows } = n.attrs;
        list(columns);
        list(rows);
        check(columns.length);
        for (const column of columns) {
          exact(column, 'id', 'label');
          collect('header', column.label);
        }
        for (const row of rows) {
          exact(row, 'id', 'cells');
          list(row.cells);
          check(row.cells.length === columns.length);
          for (const cell of row.cells) {
            exact(cell, 'type', 'value');
            readMedium({ v: 1, kind: 'value', ...cell });
            collect('cell', String(cell.value));
          }
        }
        for (const axis of [columns, rows]) {
          const ids = axis.map(entry => entry.id);
          check(ids.every(id => typeof id === 'string' && id.trim()) && new Set(ids).size === ids.length);
        }
        if (target === 'svg') lose(n, 'table.structure', '静态图没有原生表格结构', '按原顺序绘制表头和单元格');
        break;
      }
      case 'code':
        exact(n.attrs, 'source', 'language', ...(Object.hasOwn(n.attrs, 'firstLine') ? ['firstLine'] : []));
        visible(n.attrs.language);
        check(n.attrs.language.trim() && (n.attrs.firstLine === undefined ||
          (Number.isSafeInteger(n.attrs.firstLine) && n.attrs.firstLine > 0)));
        collect('code', n.attrs.source);
        if (target === 'svg') lose(n, 'code.layout', '矢量图不能保留源码换行编码', '逐行等宽排版');
        break;
      case 'figure': {
        exact(n.attrs);
        const key = n.resourceKey;
        check(typeof key === 'string' && local.test(key) && typeof n.alt === 'string' && n.alt.trim());
        visible(n.alt);
        const image: DocImage | undefined = Object.getOwnPropertyDescriptor(options.resources ?? {}, key)?.value;
        if (!image) fail('MISSING_RESOURCE');
        if (!images.has(key)) {
          const data = png(image);
          resources.push({ key, revision: image.revision, digest: hash(data) });
          images.set(key, 'data:image/png;base64,' + data.toString('base64'));
        }
        if (image.interactive3d) lose(n, 'figure.3d', '离线图像不可旋转', '嵌入已确认视角的像素与图注');
        values.push(['image', images.get(key)!]);
        break;
      }
      case 'quiz':
        exact(n.attrs);
        quizzes++;
        if (target === 'svg') lose(n, 'quiz.expand', '静态图不支持展开', '并列显示问题和答案');
        break;
      default: exact(n.attrs);
    }
    slots.forEach(([name, kinds], i) => {
      const slot = n.children[i];
      exact(slot, 'kind', 'key', 'attrs', 'children');
      exact(slot.attrs);
      list(slot.children);
      check(slot.kind === name && slot.key === n.key + '/' + name && slot.children.length);
      for (const child of slot.children) visit(child, kinds);
      if (name === 'fallback') check(slot.children.some(child => child.kind !== 'text' || child.attrs.text.trim()));
    });
  }
  visit(root);
  for (const requirement of options.requiredInteractions ?? []) {
    if (requirement !== 'quiz.expand' || target !== 'html' || !quizzes) fail('UNSUPPORTED_INTERACTION');
  }
  if (losses.some(loss => !loss.confirmed)) throw new DocExportError('LOSS_NOT_CONFIRMED', losses);
  return { images, resources, losses, values, quizzes };
}

/** Parse delivered bytes independently of Vue, the input doc and all host lookups. */
export function reopenOffline({ content, target }: Pick<Artifact, 'content' | 'target'>) {
  const xml = target === 'svg';
  const document = parseDocument(content, { xmlMode: xml });
  const elements = DomUtils.findAll(() => true, document.children);
  if (elements[0]?.name !== target) fail('READBACK_FAILED');
  const values: [string, string][] = [];
  const answers: string[] = [];
  const labels = ['angle', 'text', 'header', 'cell', 'code'];
  for (const el of elements) {
    const { name, attribs } = el;
    if (attribs.class === 'answer') answers.push(DomUtils.textContent(el));
    if (name === 'img' || name === 'image') {
      values.push(['image', attribs.src ?? attribs.href]);
      continue;
    }
    const kind = name === 'th' ? 'header' : name === 'td' ? 'cell' : name === 'code' ? 'code' : attribs.class;
    if (labels.includes(kind)) {
      const text = xml ? DomUtils.getElementsByTagName('text', el).map(DomUtils.textContent).join('\n') : DomUtils.textContent(el);
      values.push([kind, text]);
    }
  }
  if (!xml && elements.filter(el => el.name === 'summary').length !== answers.length) fail('READBACK_FAILED');
  return { answer: answers[0], answers, values };
}

export function bake(doc: DocNode, target: Target, options: DocExportOptions = {}): Artifact {
  if (target !== 'html' && target !== 'svg') fail('UNSUPPORTED_TARGET');
  if (options.authorize !== undefined && (typeof options.authorize !== 'function' || options.authorize() !== true)) {
    fail('EXPORT_DENIED');
  }
  if (options.confirmLosses !== undefined && !Array.isArray(options.confirmLosses)) fail('LOSS_NOT_CONFIRMED');
  if (options.requiredInteractions !== undefined && !Array.isArray(options.requiredInteractions)) fail('UNSUPPORTED_INTERACTION');
  const { images, resources, losses, values, quizzes } = prepare(doc, target, options);
  const content = target === 'html' ? renderHtml(doc, images) : renderSvg(doc, images);
  const reopened = reopenOffline({ target, content });
  if (!isDeepStrictEqual(reopened.values, values) || reopened.answers.length !== quizzes) fail('READBACK_FAILED');
  return { target, content, contentHash: hash(content), renderer: 'union-doc/1', resources, losses };
}
