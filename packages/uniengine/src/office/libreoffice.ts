/**
 * UniEngine - Office Sub-Engine（LibreOffice headless 后端）
 *
 * 以隔离用户配置（-env:UserInstallation=file://<临时Profile>）驱动 headless soffice，
 * 每次 invocation 在独立临时目录中执行，绝不与正在运行的 LibreOffice GUI 实例冲突：
 * - 二进制发现链：显式 sofficePath → UNI_SOFFICE_PATH → which soffice/libreoffice
 *   → macOS App 包 → Linux/Windows 标准安装位置；附带 --version 探活与内嵌 Python UNO 探测。
 * - 转换缓存：有界内存 SHA-256 LRU（默认 32 项），键为 (contentSha256, targetFormat)，
 *   重复预览/检视即时返回。
 * - 纯 JS 兜底：LibreOffice 缺失时 .csv 直接解析、.txt/.md 原文透传，其余结构化格式
 *   抛出携带结构化原因的 OfficeBackendError。
 */
import { spawn, execFileSync } from 'node:child_process';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as fsSync from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';

// ---------- 公共契约 ----------

export type OfficeTargetFormat =
  | 'pdf' | 'docx' | 'xlsx' | 'pptx' | 'odt' | 'ods' | 'odp'
  | 'html' | 'txt' | 'csv' | 'png';

export const OFFICE_OUTPUT_FORMATS: readonly OfficeTargetFormat[] = [
  'pdf', 'docx', 'xlsx', 'pptx', 'odt', 'ods', 'odp', 'html', 'txt', 'csv', 'png',
];

export const OFFICE_INPUT_EXTENSIONS: readonly string[] = [
  'doc', 'docx', 'odt', 'rtf', 'xls', 'xlsx', 'ods', 'csv', 'ppt', 'pptx', 'odp',
  // 附加可读输入（LibreOffice 原生支持，便于 Flat ODF / HTML / 纯文本纳入管线）
  'fodt', 'fods', 'fodp', 'html', 'htm', 'txt',
];

export const OFFICE_DOCUMENT_EXTENSIONS = new Set(['doc', 'docx', 'odt', 'rtf', 'fodt', 'html', 'htm', 'txt']);
export const OFFICE_SPREADSHEET_EXTENSIONS = new Set(['xls', 'xlsx', 'ods', 'fods', 'csv']);
export const OFFICE_PRESENTATION_EXTENSIONS = new Set(['ppt', 'pptx', 'odp', 'fodp']);

export const OFFICE_MIME_TYPES: Record<OfficeTargetFormat, string> = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  odt: 'application/vnd.oasis.opendocument.text',
  ods: 'application/vnd.oasis.opendocument.spreadsheet',
  odp: 'application/vnd.oasis.opendocument.presentation',
  html: 'text/html; charset=utf-8',
  txt: 'text/plain; charset=utf-8',
  csv: 'text/csv; charset=utf-8',
  png: 'image/png',
};

export type OfficeBackendErrorCode =
  | 'SOFFICE_NOT_FOUND'
  | 'UNSUPPORTED_FORMAT'
  | 'INVALID_INPUT'
  | 'CONVERSION_FAILED'
  | 'TIMEOUT';

/** 结构化后端错误（网关层据此映射 GatewayError.code + details.reason） */
export class OfficeBackendError extends Error {
  public readonly code: OfficeBackendErrorCode;
  public readonly details?: unknown;

  constructor(code: OfficeBackendErrorCode, message: string, details?: unknown) {
    super(message);
    this.name = 'OfficeBackendError';
    this.code = code;
    this.details = details ?? { reason: code };
  }
}

export interface OfficeHealthResult {
  available: boolean;
  binaryPath: string | null;
  version: string | null;
  unoAvailable: boolean;
  supportedInputFormats: string[];
  supportedOutputFormats: OfficeTargetFormat[];
}

export interface OfficeConvertInput {
  /** 服务端本地绝对路径（与 contentBase64 二选一） */
  path?: string;
  contentBase64?: string;
  fileName: string;
  targetFormat: OfficeTargetFormat;
  sofficePath?: string;
  timeoutMs?: number;
}

export interface OfficeConvertResult {
  ok: boolean;
  format: OfficeTargetFormat;
  mimeType: string;
  dataBase64: string;
  text?: string;
  durationMs: number;
  cached: boolean;
  outputFileName: string;
}

export interface OfficeDocHeading {
  level: number;
  text: string;
}

export interface OfficeSheetData {
  name: string;
  rows: string[][];
}

export interface OfficeSlideItem {
  index: number;
  title: string;
  bullets: string[];
  notes?: string;
}

export interface OfficeInspectInput {
  path?: string;
  contentBase64?: string;
  fileName: string;
  sofficePath?: string;
  timeoutMs?: number;
}

export interface OfficeInspectDocument {
  title: string;
  headings: OfficeDocHeading[];
  paragraphs: string[];
  rawText: string;
  htmlPreview: string;
}

export interface OfficeInspectSpreadsheet {
  sheets: OfficeSheetData[];
}

export interface OfficeInspectPresentation {
  title: string;
  slides: OfficeSlideItem[];
}

export interface OfficeInspectResult {
  ok: boolean;
  kind: 'document' | 'spreadsheet' | 'presentation';
  fileName: string;
  backend: 'libreoffice' | 'pure-js';
  durationMs: number;
  cached: boolean;
  document?: OfficeInspectDocument;
  spreadsheet?: OfficeInspectSpreadsheet;
  presentation?: OfficeInspectPresentation;
}

export interface OfficeRenderPreviewInput {
  path?: string;
  contentBase64?: string;
  fileName: string;
  format?: 'html' | 'pdf';
  sofficePath?: string;
  timeoutMs?: number;
}

export interface OfficeRenderPreviewResult {
  ok: boolean;
  format: 'html' | 'pdf';
  html?: string;
  pdfBase64?: string;
  mimeType: string;
  durationMs: number;
  cached: boolean;
}

export interface OfficeCoreOptions {
  /** 单次 soffice 调用超时（毫秒），默认 30s */
  timeoutMs?: number;
  /** SHA-256 LRU 缓存容量，默认 32 */
  cacheMaxEntries?: number;
  /** 默认 soffice 路径（优先级低于每次调用显式传入的 sofficePath） */
  sofficePath?: string;
}

// ---------- 工具：CSV / HTML / Flat-ODF 轻量解析 ----------

/** RFC 4180 CSV 解析（支持引号内逗号 / 双引号转义 / 换行） */
export function parseCsvText(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else if (ch === '\r') {
      // 忽略 CRLF 的 \r
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

/** HTML/XML 实体解码 */
function decodeEntities(text: string): string {
  return text
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

/** 去标签 + 实体解码 + 空白折叠（结构标签 → 换行，源码换行折叠为空格） */
function htmlToText(html: string): string {
  const body = html.slice(Math.max(html.indexOf('<body'), 0));
  return decodeEntities(
    body
      .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')
      .replace(/<br\s*\/?>/gi, '\u0000NL\u0000')
      .replace(/<\/(p|div|h[1-6]|li|tr|table)\s*>/gi, '\u0000NL\u0000')
      .replace(/<[^>]+>/g, '')
      .replace(/\s+/g, ' ')
      .replace(/ ?\u0000NL\u0000 ?/g, '\n')
  )
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function collapseWs(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

/** 从 LibreOffice Writer 导出的 HTML 中提取结构化文档信息 */
export function parseOfficeHtmlDocument(html: string): OfficeInspectDocument {
  const headings: OfficeDocHeading[] = [];
  const headingRe = /<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi;
  let m: RegExpExecArray | null;
  while ((m = headingRe.exec(html)) !== null) {
    const text = collapseWs(decodeEntities(m[2].replace(/<[^>]+>/g, '')));
    if (text) headings.push({ level: Number(m[1]), text });
  }

  const paragraphs: string[] = [];
  const paraRe = /<p\b[^>]*>([\s\S]*?)<\/p>/gi;
  while ((m = paraRe.exec(html)) !== null) {
    const text = collapseWs(decodeEntities(m[1].replace(/<[^>]+>/g, ' ')));
    if (text && text !== '\u00a0') paragraphs.push(text);
  }

  const titleMatch = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  const title =
    (titleMatch ? collapseWs(decodeEntities(titleMatch[1].replace(/<[^>]+>/g, ''))) : '') ||
    headings[0]?.text ||
    paragraphs[0]?.slice(0, 80) ||
    '';

  return { title, headings, paragraphs, rawText: htmlToText(html), htmlPreview: html };
}

/**
 * 从 Flat ODF Presentation（fodp，`--convert-to fodp` 的单文件 XML 输出）提取幻灯片结构。
 * draw:page 元素 → 每页一个 slide；标题取样式名含 title 的首段（否则首个非空段落），
 * 其余非空段落作为 bullets。
 */
export function parseFlatPresentation(xml: string): OfficeInspectPresentation {
  const pageRe = /<draw:page\b[^>]*\/?>([\s\S]*?)(?=<draw:page\b|<\/office:presentation>|$)/g;
  const paraRe = /<(?:text:p|text:h)\b([^>]*)>([\s\S]*?)<\/(?:text:p|text:h)>/g;
  const slides: OfficeSlideItem[] = [];
  let pageMatch: RegExpExecArray | null;
  while ((pageMatch = pageRe.exec(xml)) !== null) {
    const pageXml = pageMatch[0];
    const paragraphs: Array<{ isTitleStyle: boolean; text: string }> = [];
    paraRe.lastIndex = 0;
    let pm: RegExpExecArray | null;
    while ((pm = paraRe.exec(pageXml)) !== null) {
      const attrs = pm[1] || '';
      const text = collapseWs(decodeEntities(pm[2].replace(/<[^>]+>/g, ' ')));
      // 跳过版式占位字段（<number> / <date> / <title> 等由母版注入的域文本）
      if (!text || /^<[-\w\s]*>$/.test(text)) continue;
      paragraphs.push({ isTitleStyle: /text:style-name\s*=\s*"[^"]*title[^"]*"/i.test(attrs), text });
    }
    if (paragraphs.length === 0) {
      slides.push({ index: slides.length + 1, title: `幻灯片 ${slides.length + 1}`, bullets: [] });
      continue;
    }
    const titlePara =
      paragraphs.find((p) => p.isTitleStyle) ?? paragraphs[0];
    const bullets = paragraphs.filter((p) => p !== titlePara).map((p) => p.text);
    slides.push({ index: slides.length + 1, title: titlePara.text, bullets });
  }
  return { title: slides[0]?.title ?? '', slides };
}

// ---------- OfficeCore ----------

interface CacheEntry {
  key: string;
  value: unknown;
}

const DISCOVERY_CACHE_TTL_MS = 30_000;
const HEALTH_CACHE_TTL_MS = 30_000;
const MAX_INPUT_BYTES = 64 * 1024 * 1024;

export class OfficeCore {
  private readonly defaultTimeoutMs: number;
  private readonly cacheMaxEntries: number;
  private readonly defaultSofficePath?: string;

  private readonly cache = new Map<string, CacheEntry>();
  private discoveryCache: { key: string; path: string | null; expiresAt: number } | null = null;
  private healthCache = new Map<string, { result: OfficeHealthResult; expiresAt: number }>();

  constructor(options: OfficeCoreOptions = {}) {
    this.defaultTimeoutMs = options.timeoutMs ?? 30_000;
    this.cacheMaxEntries = options.cacheMaxEntries ?? 32;
    this.defaultSofficePath = options.sofficePath;
  }

  // ---------- 缓存 ----------

  private cacheGet<T>(key: string): T | undefined {
    const entry = this.cache.get(key);
    if (!entry) return undefined;
    this.cache.delete(key);
    this.cache.set(key, entry); // 刷新 LRU 新鲜度
    return entry.value as T;
  }

  private cacheSet(key: string, value: unknown): void {
    if (this.cache.has(key)) this.cache.delete(key);
    this.cache.set(key, { key, value });
    while (this.cache.size > this.cacheMaxEntries) {
      const oldest = this.cache.keys().next().value as string | undefined;
      if (oldest === undefined) break;
      this.cache.delete(oldest);
    }
  }

  /** 清空转换缓存（诊断/测试用） */
  public clearCache(): void {
    this.cache.clear();
  }

  public get cacheSize(): number {
    return this.cache.size;
  }

  // ---------- 二进制发现与探活 ----------

  private candidatePaths(explicit?: string): string[] {
    const candidates: string[] = [];
    const push = (p: string | undefined): void => {
      if (p && p.trim() && !candidates.includes(p.trim())) candidates.push(p.trim());
    };
    push(explicit);
    push(this.defaultSofficePath);
    push(process.env.UNI_SOFFICE_PATH);
    if (candidates.length > 0) return candidates; // 显式指定时不再猜测

    // which / where 探测
    for (const name of ['soffice', 'libreoffice']) {
      const found = whichBinary(name);
      if (found) push(found);
    }
    if (process.platform === 'darwin') {
      push('/Applications/LibreOffice.app/Contents/MacOS/soffice');
    } else if (process.platform === 'win32') {
      push('C:\\Program Files\\LibreOffice\\program\\soffice.exe');
      push('C:\\Program Files\\LibreOffice\\program\\soffice.com');
      push('C:\\Program Files (x86)\\LibreOffice\\program\\soffice.exe');
    } else {
      push('/usr/bin/soffice');
      push('/usr/local/bin/soffice');
      push('/usr/bin/libreoffice');
      push('/usr/local/bin/libreoffice');
      push('/usr/lib/libreoffice/program/soffice');
      try {
        for (const entry of fsSync.readdirSync('/opt')) {
          push(path.join('/opt', entry, 'program', 'soffice'));
        }
      } catch { /* /opt 不存在 */ }
    }
    return candidates;
  }

  /** 解析 soffice 可执行文件：显式路径 → 环境变量 → which → 平台默认位置 */
  public resolveSoffice(explicit?: string): string | null {
    const cacheKey = explicit ?? this.defaultSofficePath ?? process.env.UNI_SOFFICE_PATH ?? '__auto__';
    const now = Date.now();
    if (this.discoveryCache && this.discoveryCache.key === cacheKey && this.discoveryCache.expiresAt > now) {
      return this.discoveryCache.path;
    }
    let resolved: string | null = null;
    for (const candidate of this.candidatePaths(explicit)) {
      try {
        fsSync.accessSync(candidate, fsSync.constants.X_OK);
        // which/符号链接解析到真实二进制（macOS /usr/local/bin/soffice → App 包内）
        resolved = fsSync.realpathSync(candidate);
        break;
      } catch {
        // 继续尝试下一候选
      }
    }
    this.discoveryCache = { key: cacheKey, path: resolved, expiresAt: now + DISCOVERY_CACHE_TTL_MS };
    return resolved;
  }

  /** 探测 `soffice --version` 输出的版本号 */
  private probeVersion(binary: string, timeoutMs = 15_000): string | null {
    try {
      const out = execFileSync(binary, ['--version'], {
        timeout: timeoutMs,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env },
      }).toString();
      const m = /LibreOffice\s+([\d.]+)/i.exec(out);
      return m ? m[1] : out.trim().split('\n')[0] || null;
    } catch {
      return null;
    }
  }

  /** 检测内嵌 Python UNO 可用性（macOS Resources/python、program/python 等） */
  private probeUno(binary: string): boolean {
    const dir = path.dirname(binary);
    const candidates = [
      path.resolve(dir, '../Resources/python'),
      path.resolve(dir, '../Resources/python.bin'),
      path.join(dir, 'python'),
      path.join(dir, 'python.bin'),
      path.join(dir, 'python.exe'),
      path.join(dir, 'unohelper.py'),
    ];
    return candidates.some((p) => {
      try {
        return fsSync.statSync(p).isFile();
      } catch {
        return false;
      }
    });
  }

  /** 后端健康报告：二进制位置 / 版本 / UNO / 支持格式矩阵 */
  public async health(opts: { sofficePath?: string; force?: boolean } = {}): Promise<OfficeHealthResult> {
    const cacheKey = opts.sofficePath ?? this.defaultSofficePath ?? process.env.UNI_SOFFICE_PATH ?? '__auto__';
    const now = Date.now();
    const cached = this.healthCache.get(cacheKey);
    if (!opts.force && cached && cached.expiresAt > now) return cached.result;

    const binaryPath = this.resolveSoffice(opts.sofficePath);
    const available = binaryPath !== null;
    const result: OfficeHealthResult = {
      available,
      binaryPath,
      version: available ? this.probeVersion(binaryPath!) : null,
      unoAvailable: available ? this.probeUno(binaryPath!) : false,
      supportedInputFormats: [...OFFICE_INPUT_EXTENSIONS],
      supportedOutputFormats: [...OFFICE_OUTPUT_FORMATS],
    };
    this.healthCache.set(cacheKey, { result, expiresAt: now + HEALTH_CACHE_TTL_MS });
    return result;
  }

  // ---------- 输入物化 ----------

  private validateFileName(fileName: string): { base: string; ext: string } {
    if (typeof fileName !== 'string' || !fileName.trim()) {
      throw new OfficeBackendError('INVALID_INPUT', '`fileName` 必须为非空字符串');
    }
    const base = path.basename(fileName.trim());
    const ext = base.slice(base.lastIndexOf('.') + 1).toLowerCase();
    if (!base.includes('.') || !OFFICE_INPUT_EXTENSIONS.includes(ext)) {
      throw new OfficeBackendError(
        'UNSUPPORTED_FORMAT',
        `不支持的输入格式: ${base}（支持: ${OFFICE_INPUT_EXTENSIONS.join('/')}）`
      );
    }
    return { base, ext };
  }

  private async materializeInput(input: { path?: string; contentBase64?: string; fileName: string }): Promise<{
    bytes: Buffer;
    ext: string;
    base: string;
    sha: string;
  }> {
    const { base, ext } = this.validateFileName(input.fileName);
    let bytes: Buffer;
    if (typeof input.contentBase64 === 'string' && input.contentBase64.length > 0) {
      bytes = Buffer.from(input.contentBase64, 'base64');
    } else if (typeof input.path === 'string' && input.path.trim()) {
      const abs = path.resolve(input.path.trim());
      let stat: fsSync.Stats;
      try {
        stat = await fs.stat(abs);
        if (!stat.isFile()) throw new Error('not a file');
      } catch {
        throw new OfficeBackendError('INVALID_INPUT', `输入文件不存在或不可读: ${abs}`);
      }
      bytes = await fs.readFile(abs);
    } else {
      throw new OfficeBackendError('INVALID_INPUT', '`contentBase64` 与 `path` 必须提供其一');
    }
    if (bytes.length === 0) {
      throw new OfficeBackendError('INVALID_INPUT', '输入内容为空');
    }
    if (bytes.length > MAX_INPUT_BYTES) {
      throw new OfficeBackendError('INVALID_INPUT', `输入过大（${bytes.length} 字节，上限 ${MAX_INPUT_BYTES}）`);
    }
    const sha = crypto.createHash('sha256').update(bytes).digest('hex');
    return { bytes, ext, base, sha };
  }

  // ---------- 安全隔离执行 ----------

  /**
   * 在一次性临时目录中以隔离用户配置运行 headless soffice：
   * 临时目录内含 input 文件 / outdir / 独立 profile，绝不触碰用户正在使用的
   * LibreOffice GUI 配置；结束后 finally 递归清理；超时按进程组 SIGTERM→SIGKILL。
   */
  private async runSoffice(args: {
    sofficePath?: string;
    inputFile: string;
    workDir: string;
    infilter?: string;
    convertToSpec: string;
    timeoutMs?: number;
  }): Promise<{ outDir: string; stdout: string; stderr: string }> {
    const binary = this.resolveSoffice(args.sofficePath);
    if (!binary) {
      throw new OfficeBackendError(
        'SOFFICE_NOT_FOUND',
        '未找到 LibreOffice soffice 可执行文件（可经 sofficePath / UNI_SOFFICE_PATH 显式指定，或安装 LibreOffice）'
      );
    }
    const outDir = path.join(args.workDir, 'out');
    const profileDir = path.join(args.workDir, 'profile');
    await fs.mkdir(outDir, { recursive: true });
    await fs.mkdir(profileDir, { recursive: true });

    const cliArgs = [
      '--headless', '--invisible', '--nologo', '--nodefault', '--nofirststartwizard', '--nolockcheck',
      `-env:UserInstallation=${pathToFileURL(profileDir).href}`,
      ...(args.infilter ? [`--infilter=${args.infilter}`] : []),
      '--convert-to', args.convertToSpec,
      '--outdir', outDir,
      args.inputFile,
    ];
    const timeoutMs = args.timeoutMs ?? this.defaultTimeoutMs;
    return await new Promise<{ outDir: string; stdout: string; stderr: string }>((resolve, reject) => {
      const child = spawn(binary, cliArgs, { stdio: ['ignore', 'pipe', 'pipe'], detached: true });
      let stdout = '';
      let stderr = '';
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        killTree(child);
        reject(new OfficeBackendError('TIMEOUT', `LibreOffice 转换超时（${timeoutMs}ms）`));
      }, timeoutMs);
      child.stdout?.on('data', (d: Buffer) => { stdout += d.toString(); });
      child.stderr?.on('data', (d: Buffer) => { stderr += d.toString(); });
      child.on('error', (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(new OfficeBackendError('SOFFICE_NOT_FOUND', `无法启动 soffice: ${err.message}`));
      });
      child.on('close', (code) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({ outDir, stdout, stderr });
      });
    });
  }

  /** 通用转换内核：物化输入 → 缓存查询 → 隔离执行 → 产物回读 → 缓存写入 */
  private async convertInternal(args: {
    input: { path?: string; contentBase64?: string; fileName: string; sofficePath?: string; timeoutMs?: number };
    infilter?: string;
    convertToSpec: string;
    outputExt: string;
    cacheKey: string;
    textOutput?: boolean;
  }): Promise<{ dataBase64: string; text?: string; outputFileName: string; fromCache: boolean }> {
    const cached = this.cacheGet<{ dataBase64: string; text?: string; outputFileName: string }>(args.cacheKey);
    if (cached) return { ...cached, fromCache: true };

    const materialized = await this.materializeInput(args.input);

    const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'uni-office-'));
    try {
      const sanitizedBase = materialized.base.replace(/[^\w.\-\u4e00-\u9fa5]/g, '_') || `input.${materialized.ext}`;
      const inputFile = path.join(workDir, sanitizedBase);
      await fs.writeFile(inputFile, materialized.bytes);

      const { outDir, stderr } = await this.runSoffice({
        sofficePath: args.input.sofficePath,
        inputFile,
        workDir,
        infilter: args.infilter,
        convertToSpec: args.convertToSpec,
        timeoutMs: args.input.timeoutMs,
      });

      const outputs = (await fs.readdir(outDir)).filter((f) => f.toLowerCase().endsWith(`.${args.outputExt}`));
      if (outputs.length === 0) {
        throw new OfficeBackendError('CONVERSION_FAILED', `LibreOffice 未产出 .${args.outputExt} 文件`, {
          stderrTail: stderr.slice(-500),
        });
      }
      const preferred =
        outputs.find((f) => path.basename(f, path.extname(f)) === path.basename(sanitizedBase, path.extname(sanitizedBase))) ??
        outputs.sort((a, b) => a.localeCompare(b))[0];
      const outBytes = await fs.readFile(path.join(outDir, preferred));
      const result = {
        dataBase64: outBytes.toString('base64'),
        text: args.textOutput ? outBytes.toString('utf8') : undefined,
        outputFileName: preferred,
      };
      this.cacheSet(args.cacheKey, result);
      return { ...result, fromCache: false };
    } finally {
      await fs.rm(workDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  // ---------- 公开操作 ----------

  /** 格式转换：Office 全家 → pdf/docx/xlsx/pptx/odt/ods/odp/html/txt/csv/png */
  public async convert(input: OfficeConvertInput): Promise<OfficeConvertResult> {
    if (typeof input !== 'object' || input === null) {
      throw new OfficeBackendError('INVALID_INPUT', '参数必须为对象');
    }
    const target = input.targetFormat as OfficeTargetFormat;
    if (!OFFICE_OUTPUT_FORMATS.includes(target)) {
      throw new OfficeBackendError(
        'UNSUPPORTED_FORMAT',
        `不支持的目标格式: ${String(input.targetFormat)}（支持: ${OFFICE_OUTPUT_FORMATS.join('/')}）`
      );
    }
    const started = Date.now();
    const { ext: inputExt } = this.validateFileName(input.fileName);
    const sha = await this.inputSha(input);
    const sofficeKey = input.sofficePath ?? 'auto';
    const { infilter, convertToSpec } = resolveSofficeConvertOptions(inputExt, target);
    const cacheKey = `convert:${sha}:${target}:${infilter ?? ''}:${convertToSpec}:${sofficeKey}`;
    const isText = target === 'html' || target === 'txt' || target === 'csv';
    const out = await this.convertInternal({
      input,
      infilter,
      convertToSpec,
      outputExt: target,
      cacheKey,
      textOutput: isText,
    });
    return {
      ok: true,
      format: target,
      mimeType: OFFICE_MIME_TYPES[target],
      dataBase64: out.dataBase64,
      text: out.text,
      durationMs: Date.now() - started,
      cached: out.fromCache,
      outputFileName: out.outputFileName,
    };
  }

  /** 结构化检视：文档 / 电子表格 / 演示文稿 → 结构化模型（标题、段落、工作表、幻灯片） */
  public async inspect(input: OfficeInspectInput): Promise<OfficeInspectResult> {
    if (typeof input !== 'object' || input === null) {
      throw new OfficeBackendError('INVALID_INPUT', '参数必须为对象');
    }
    const started = Date.now();
    const { ext } = this.validateFileName(input.fileName);
    const kind: OfficeInspectResult['kind'] = OFFICE_SPREADSHEET_EXTENSIONS.has(ext)
      ? 'spreadsheet'
      : OFFICE_PRESENTATION_EXTENSIONS.has(ext)
        ? 'presentation'
        : 'document';

    // 纯 JS 快路径：CSV / TXT 无需 LibreOffice 即可完整检视
    if (ext === 'csv' || ext === 'txt') {
      const materialized = await this.materializeInput(input);
      const text = materialized.bytes.toString('utf8');
      const result: OfficeInspectResult =
        ext === 'csv'
          ? {
              ok: true, kind: 'spreadsheet', fileName: input.fileName, backend: 'pure-js',
              durationMs: Date.now() - started, cached: false,
              spreadsheet: { sheets: [{ name: path.basename(input.fileName, path.extname(input.fileName)) || 'CSV', rows: parseCsvText(text) }] },
            }
          : {
              ok: true, kind: 'document', fileName: input.fileName, backend: 'pure-js',
              durationMs: Date.now() - started, cached: false,
              document: {
                title: input.fileName, headings: [], paragraphs: text.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean),
                rawText: text, htmlPreview: '',
              },
            };
      return result;
    }

    const sha = await this.inputSha(input);
    const cacheKey = `inspect:${sha}:${input.sofficePath ?? 'auto'}`;
    const cached = this.cacheGet<OfficeInspectResult>(cacheKey);
    if (cached) return { ...cached, cached: true, durationMs: Date.now() - started };

    let result: OfficeInspectResult;
    if (kind === 'document') {
      const out = await this.convertInternal({ input, convertToSpec: 'html', outputExt: 'html', cacheKey: `${cacheKey}:html`, textOutput: true });
      const parsed = parseOfficeHtmlDocument(out.text ?? Buffer.from(out.dataBase64, 'base64').toString('utf8'));
      result = {
        ok: true, kind, fileName: input.fileName, backend: 'libreoffice',
        durationMs: Date.now() - started, cached: false,
        document: { ...parsed, htmlPreview: out.text ?? '' },
      };
    } else if (kind === 'spreadsheet') {
      const sheets = await this.extractSheetsViaCsv(input, cacheKey);
      result = {
        ok: true, kind, fileName: input.fileName, backend: 'libreoffice',
        durationMs: Date.now() - started, cached: false,
        spreadsheet: { sheets },
      };
    } else {
      const out = await this.convertInternal({ input, convertToSpec: 'fodp', outputExt: 'fodp', cacheKey: `${cacheKey}:fodp`, textOutput: true });
      const xml = out.text ?? Buffer.from(out.dataBase64, 'base64').toString('utf8');
      const parsed = parseFlatPresentation(xml);
      result = {
        ok: true, kind, fileName: input.fileName, backend: 'libreoffice',
        durationMs: Date.now() - started, cached: false,
        presentation: parsed,
      };
    }
    this.cacheSet(cacheKey, result);
    return result;
  }

  /** 高保真预览：LibreOffice 渲染 HTML 或 PDF */
  public async renderPreview(input: OfficeRenderPreviewInput): Promise<OfficeRenderPreviewResult> {
    if (typeof input !== 'object' || input === null) {
      throw new OfficeBackendError('INVALID_INPUT', '参数必须为对象');
    }
    const format = input.format === 'pdf' ? 'pdf' : 'html';
    const started = Date.now();
    const sha = await this.inputSha(input);
    const cacheKey = `preview:${sha}:${format}:${input.sofficePath ?? 'auto'}`;
    const cached = this.cacheGet<OfficeRenderPreviewResult>(cacheKey);
    if (cached) return { ...cached, cached: true, durationMs: Date.now() - started };

    const out = await this.convertInternal({
      input,
      convertToSpec: format,
      outputExt: format,
      cacheKey: `${cacheKey}:raw`,
      textOutput: format === 'html',
    });
    const result: OfficeRenderPreviewResult =
      format === 'html'
        ? { ok: true, format, html: out.text ?? '', mimeType: OFFICE_MIME_TYPES.html, durationMs: Date.now() - started, cached: false }
        : { ok: true, format, pdfBase64: out.dataBase64, mimeType: OFFICE_MIME_TYPES.pdf, durationMs: Date.now() - started, cached: false };
    this.cacheSet(cacheKey, result);
    return result;
  }

  // ---------- 内部辅助 ----------

  private async inputSha(input: { path?: string; contentBase64?: string; fileName: string }): Promise<string> {
    const { sha } = await this.materializeInput(input);
    return sha;
  }

  /** 多工作表电子表格 → 逐表 CSV（LibreOffice Calc 负责公式求值） */
  private async extractSheetsViaCsv(
    input: OfficeInspectInput,
    cacheKey: string
  ): Promise<OfficeSheetData[]> {
    const materialized = await this.materializeInput(input);
    const sheetsCached = this.cacheGet<OfficeSheetData[]>(`${cacheKey}:sheets`);
    if (sheetsCached) return sheetsCached;

    const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'uni-office-'));
    try {
      const sanitizedBase = materialized.base.replace(/[^\w.\-\u4e00-\u9fa5]/g, '_') || `input.${materialized.ext}`;
      const inputFile = path.join(workDir, sanitizedBase);
      await fs.writeFile(inputFile, materialized.bytes);
      await this.runSoffice({
        sofficePath: input.sofficePath,
        inputFile,
        workDir,
        convertToSpec: CSV_ALL_SHEETS_SPEC,
        timeoutMs: input.timeoutMs,
      });
      const outDir = path.join(workDir, 'out');
      const csvFiles = (await fs.readdir(outDir)).filter((f) => f.toLowerCase().endsWith('.csv')).sort();
      if (csvFiles.length === 0) {
        throw new OfficeBackendError('CONVERSION_FAILED', 'LibreOffice 未产出 CSV 工作表文件');
      }
      const stem = path.basename(sanitizedBase, path.extname(sanitizedBase));
      const sheets: OfficeSheetData[] = [];
      for (const file of csvFiles) {
        const base = path.basename(file, '.csv');
        const name = base.startsWith(`${stem}-`) ? base.slice(stem.length + 1) : base;
        const rows = parseCsvText(await fs.readFile(path.join(outDir, file), 'utf8'));
        sheets.push({ name: name || `Sheet${sheets.length + 1}`, rows });
      }
      this.cacheSet(`${cacheKey}:sheets`, sheets);
      return sheets;
    } finally {
      await fs.rm(workDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }
}

// CSV 导出 filter：44=逗号 34=双引号 76=UTF-8；末位 -1 = 导出全部工作表（LO ≥ 7.2）
const CSV_ALL_SHEETS_SPEC = 'csv:Text - txt - csv (StarCalc):44,34,76,1,,0,false,true,true,false,false,-1';
const CSV_FIRST_SHEET_SPEC = 'csv:Text - txt - csv (StarCalc):44,34,76,1,,0,false,true,true,false,false';

/**
 * 解析 soffice 转换参数（输入过滤器 + 输出格式规范）。
 *
 * LibreOffice 默认用 Web 模块（HTML）打开 .html/.htm，该模块没有 .docx/.odt 导出器，
 * 会导致 `--convert-to docx` 静默无产物。为 HTML 输入显式指定 `--infilter=HTML (StarWriter)`
 * 使其进入 Writer 模块，从而稳定导出 .docx / .odt / .pdf / .txt。
 */
export function resolveSofficeConvertOptions(
  inputExt: string,
  target: OfficeTargetFormat
): { infilter?: string; convertToSpec: string } {
  if (target === 'csv') {
    return { convertToSpec: CSV_FIRST_SHEET_SPEC };
  }
  const normalizedExt = inputExt.trim().replace(/^\./, '').toLowerCase();
  if (normalizedExt === 'html' || normalizedExt === 'htm') {
    if (target === 'docx') {
      return { infilter: 'HTML (StarWriter)', convertToSpec: 'docx:MS Word 2007 XML' };
    }
    if (target === 'odt') {
      return { infilter: 'HTML (StarWriter)', convertToSpec: 'odt:writer8' };
    }
    if (target === 'pdf' || target === 'txt') {
      return { infilter: 'HTML (StarWriter)', convertToSpec: target };
    }
  }
  return { convertToSpec: target };
}

/** which/where 探测可执行文件绝对路径 */
function whichBinary(name: string): string | null {
  const finder = process.platform === 'win32' ? 'where' : 'which';
  try {
    const out = execFileSync(finder, [name], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 5000 });
    const first = out.split('\n').map((l) => l.trim()).filter(Boolean)[0];
    return first ?? null;
  } catch {
    return null;
  }
}

/** 进程组终止：SIGTERM → 宽限 → SIGKILL（detached spawn 使子树自成进程组） */
function killTree(child: { pid?: number; kill: (signal?: NodeJS.Signals) => void }): void {
  const pid = child.pid;
  try {
    if (pid) process.kill(-pid, 'SIGTERM');
    else child.kill('SIGTERM');
  } catch {
    try { child.kill('SIGTERM'); } catch { /* 已退出 */ }
  }
  setTimeout(() => {
    try {
      if (pid) process.kill(-pid, 'SIGKILL');
    } catch { /* 已退出 */ }
  }, 1500).unref();
}
