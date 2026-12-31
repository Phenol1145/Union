/**
 * UniEngine - Vault Sub-Engine（Vault 管理核）
 *
 * Obsidian 风格导图仓库纳管（纯 Node 实现，零 VSCode 依赖）：
 * - Vault 仓库初始化与配置（.unimap/vault.json + 全局注册表 ~/.config/unimap/vaults.json）
 * - .um / .olook 导图文件原子读写（临时文件 + rename）、重命名自愈、冲突副本生成
 * - 导图与文件树双向转换调度（splitNodeToSubtreeMaps / fsTreeToMindMap）
 * - In-Flight 自写抑制登记（WriteSuppressor），防止磁盘事件回环死循环
 */
import * as fs from 'node:fs/promises';
import * as fsSync from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  NodeVaultFs,
  type VaultDirent,
  WriteSuppressor,
  computeContentHash,
  normalizeVaultPath,
  getParentDir,
} from '../dataset/index.js';
import {
  isFlowDocument,
  isMermaidDiagramDocument,
  parseUmFile,
  makeWrapper,
  serializeFlowchartBody,
  serializePureMermaidMindmap,
  serializeUmFile,
  splitNodeToSubtreeMaps,
  fsTreeToMindMap,
} from '../map/index.js';
import type {
  AnyDocument,
  FsTreeNode,
  LayoutType,
  MindMapDocument,
  MindMapNode,
  ThemeType,
  UmFile,
} from '../map/index.js';

/** Vault 元数据（.unimap/vault.json） */
export interface VaultMetadata {
  id: string;
  name: string;
  version: string;
  createdAt: number;
  updatedAt: number;
  defaultLayout?: string;
  description?: string;
}

/** 全局注册表条目（~/.config/unimap/vaults.json） */
export interface KnownVault {
  id: string;
  name: string;
  path: string;
  lastOpened: number;
}

function randomId(): string {
  return typeof crypto !== 'undefined' && crypto.randomUUID
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * 全局 Vault 注册表：跨 VSCode 扩展与独立 UI 共享的仓库列表
 */
export class VaultRegistry {
  private readonly registryPath: string;

  constructor(options: { registryPath?: string } = {}) {
    this.registryPath =
      options.registryPath ?? path.join(os.homedir(), '.config', 'unimap', 'vaults.json');
  }

  public get path(): string {
    return this.registryPath;
  }

  public async list(): Promise<KnownVault[]> {
    try {
      const raw = await fs.readFile(this.registryPath, 'utf-8');
      const data = JSON.parse(raw) as { vaults?: KnownVault[] };
      return Array.isArray(data.vaults) ? data.vaults : [];
    } catch {
      return [];
    }
  }

  public async record(v: { path: string; name?: string; id?: string }): Promise<KnownVault> {
    const absPath = path.resolve(v.path);
    const vaults = await this.list();
    const entry: KnownVault = {
      id: v.id || randomId(),
      name: v.name || path.basename(absPath),
      path: absPath,
      lastOpened: Date.now(),
    };

    const index = vaults.findIndex((existing) => path.resolve(existing.path) === absPath);
    if (index >= 0) {
      entry.id = v.id || vaults[index].id;
      vaults[index] = entry;
    } else {
      vaults.unshift(entry);
    }

    await fs.mkdir(path.dirname(this.registryPath), { recursive: true });
    await fs.writeFile(this.registryPath, JSON.stringify({ vaults }, null, 2), 'utf-8');
    return entry;
  }

  public async remove(target: { path?: string; id?: string }): Promise<boolean> {
    const vaults = await this.list();
    let removed = false;
    const kept = vaults.filter((v) => {
      const match =
        (target.path && path.resolve(v.path) === path.resolve(target.path)) ||
        (target.id && v.id === target.id);
      if (match) removed = true;
      return !match;
    });
    if (!removed) return false;
    await fs.mkdir(path.dirname(this.registryPath), { recursive: true });
    await fs.writeFile(this.registryPath, JSON.stringify({ vaults: kept }, null, 2), 'utf-8');
    return true;
  }
}

export interface UniVaultOptions {
  /** Vault 根目录（文件夹即仓库） */
  root: string;
  /** 全局注册表；null 表示不写入全局注册表 */
  registry?: VaultRegistry | null;
  /** In-Flight 自写抑制器（缺省独立创建） */
  suppressor?: WriteSuppressor;
  /** 底层受控文件系统（缺省基于 root 创建 NodeVaultFs） */
  fs?: NodeVaultFs;
}

export interface WriteMapResult {
  file: string;
  hash: string;
}

export interface SplitToFolderOptions {
  targetParentDir?: string;
  layout?: LayoutType;
  theme?: ThemeType;
  connectionStyle?: MindMapDocument['connectionStyle'];
}

export interface SplitToFolderResult {
  folderPath: string;
  folderName: string;
  createdFiles: string[];
}

export interface FolderToMapOptions {
  mapName?: string;
  layout?: LayoutType;
  theme?: ThemeType;
  maxExpandDepth?: number;
  maxScanDepth?: number;
}

export interface FolderToMapResult {
  file: string;
  document: MindMapDocument;
}

/**
 * UniVault：单个导图仓库的纳管门面
 *
 * 路径全部以 Vault 相对路径表达（如 "docs/架构.um"）；
 * 写入经由临时文件 + rename 原子落盘，并登记 WriteSuppressor 抑制回环。
 */
export class UniVault {
  public readonly root: string;
  public readonly vaultFs: NodeVaultFs;
  public readonly suppressor: WriteSuppressor;
  public readonly registry: VaultRegistry | null;

  constructor(options: UniVaultOptions) {
    this.root = path.resolve(options.root);
    this.vaultFs = options.fs ?? new NodeVaultFs(this.root);
    this.suppressor = options.suppressor ?? new WriteSuppressor();
    this.registry = options.registry === undefined ? null : options.registry;
  }

  /** 打开（必要时初始化）一个 Vault；传入 registry 时同步登记全局注册表 */
  public static async open(options: UniVaultOptions & { name?: string }): Promise<UniVault> {
    const vault = new UniVault(options);
    await vault.init(options.name);
    if (vault.registry) {
      const meta = await vault.readMetadata();
      await vault.registry.record({
        path: vault.root,
        name: meta?.name,
        id: meta?.id,
      });
    }
    return vault;
  }

  private abs(rel: string): string {
    const norm = normalizeVaultPath(rel);
    const abs = path.resolve(this.root, this.vaultFs.mapObjects.diskKey(norm));
    const rootWithSep = this.root.endsWith(path.sep) ? this.root : this.root + path.sep;
    if (abs !== this.root && !abs.startsWith(rootWithSep)) {
      throw new Error(`Path escapes vault root: ${rel}`);
    }
    return abs;
  }

  private resolveMapPath(file: string): string {
    const norm = normalizeVaultPath(file);
    if (!/\.(um|olook|mmd|mermaid)$/i.test(norm)) {
      throw new Error(`无效的导图文件名（仅支持 .um / .olook / .mmd / .mermaid）: ${file}`);
    }
    this.abs(norm);
    return norm;
  }

  private static isPureMermaidPath(norm: string): boolean {
    return /\.(mmd|mermaid)$/i.test(norm);
  }

  private static serializePureMermaidDocument(doc: AnyDocument): string {
    if (isFlowDocument(doc)) {
      return serializeFlowchartBody(doc);
    }
    if (isMermaidDiagramDocument(doc)) {
      return doc.dsl ? `${doc.dsl.replace(/\s+$/, '')}\n` : '';
    }
    return serializePureMermaidMindmap(doc as MindMapDocument);
  }

  // ---------- 仓库初始化与配置 ----------

  /** 初始化 Vault（幂等）：创建 .unimap/vault.json 元数据 */
  public async init(name?: string): Promise<VaultMetadata> {
    await fs.mkdir(this.root, { recursive: true });
    const metaPath = path.join(this.root, '.unimap', 'vault.json');

    if (fsSync.existsSync(metaPath)) {
      try {
        return JSON.parse(await fs.readFile(metaPath, 'utf-8')) as VaultMetadata;
      } catch {
        // 损坏的元数据走重建
      }
    }

    const metadata: VaultMetadata = {
      id: randomId(),
      name: name || path.basename(this.root),
      version: '1.0.0',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      defaultLayout: 'mind',
      description: 'Unimap 知识导图 Vault (UniEngine 纳管)',
    };
    await fs.mkdir(path.dirname(metaPath), { recursive: true });
    await fs.writeFile(metaPath, JSON.stringify(metadata, null, 2), 'utf-8');
    return metadata;
  }

  private metadataPath(): string {
    const candidates = [
      path.join(this.root, '.unimap', 'vault.json'),
      path.join(this.root, 'vault.json'),
      path.join(this.root, '.onelook', 'vault.json'),
    ];
    for (const p of candidates) {
      if (fsSync.existsSync(p)) return p;
    }
    return candidates[0];
  }

  public async readMetadata(): Promise<VaultMetadata | null> {
    try {
      const p = this.metadataPath();
      if (!fsSync.existsSync(p)) return null;
      return JSON.parse(await fs.readFile(p, 'utf-8')) as VaultMetadata;
    } catch {
      return null;
    }
  }

  public async updateMetadata(patch: Partial<VaultMetadata>): Promise<VaultMetadata> {
    const current = (await this.readMetadata()) ?? (await this.init());
    const next: VaultMetadata = { ...current, ...patch, updatedAt: Date.now() };
    const p = this.metadataPath();
    await fs.mkdir(path.dirname(p), { recursive: true });
    await fs.writeFile(p, JSON.stringify(next, null, 2), 'utf-8');
    return next;
  }

  // ---------- 导图文件读写（原子 + 自写抑制） ----------

  /** 递归列出全部 .um / .olook 导图（忽略隐藏目录与 node_modules） */
  public async listMaps(dir = ''): Promise<string[]> {
    const base = normalizeVaultPath(dir);
    const results: string[] = [];

    const walk = async (relDir: string): Promise<void> => {
      let entries: VaultDirent[];
      try {
        entries = this.vaultFs.mapObjects.children(relDir);
      } catch {
        return;
      }
      for (const entry of entries) {
        if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
        const rel = relDir ? `${relDir}/${entry.name}` : entry.name;
        if (entry.isDirectory()) {
          await walk(rel);
        } else if (entry.isFile() && (entry.name.endsWith('.um') || entry.name.endsWith('.olook'))) {
          results.push(rel);
        }
      }
    };

    await walk(base);
    return results.sort();
  }

  public async readMap(file: string): Promise<UmFile> {
    const norm = this.resolveMapPath(file);
    let raw: string;
    try {
      raw = await this.vaultFs.readText(norm);
    } catch {
      throw new Error(`Map file not found in vault: ${norm}`);
    }
    return parseUmFile(raw, norm);
  }

  private toWrapper(
    content: MindMapDocument | UmFile,
    file: string
  ): UmFile {
    const candidate = content as Partial<UmFile> & Partial<MindMapDocument>;
    if (
      candidate &&
      typeof candidate === 'object' &&
      candidate.app &&
      candidate.document &&
      typeof candidate.document === 'object'
    ) {
      return content as UmFile;
    }
    if (candidate && candidate.root && Array.isArray(candidate.root.children)) {
      const app = file.endsWith('.olook') ? 'OneLook' : 'Unimap';
      return makeWrapper(content as MindMapDocument, { app });
    }
    throw new Error(`无效的导图内容（需 MindMapDocument 或 UmFile 包装）: ${file}`);
  }

  /** 原子写入导图（临时文件 + rename；.mmd/.mermaid 输出纯标准 Mermaid，.um/.olook 输出统一 DSL），并预登记 In-Flight 自写抑制 */
  public async writeMap(
    file: string,
    content: MindMapDocument | UmFile,
    options: { modified?: number } = {}
  ): Promise<WriteMapResult> {
    const norm = this.resolveMapPath(file);
    const wrapper = this.toWrapper(content, norm);
    const modified = options.modified ?? Date.now();
    const app = wrapper.app === 'OneLook' || norm.endsWith('.olook') ? 'OneLook' : 'Unimap';
    const text = UniVault.isPureMermaidPath(norm)
      ? UniVault.serializePureMermaidDocument(wrapper.document)
      : serializeUmFile(wrapper.document, {
          app,
          version: wrapper.version,
          modified,
        });
    const hash = computeContentHash(text);

    this.suppressor.recordWrite(norm, hash);
    await this.vaultFs.writeText(norm, text);
    return { file: norm, hash };
  }

  public async deleteMap(file: string): Promise<{ file: string; deleted: boolean }> {
    const norm = this.resolveMapPath(file);
    const existed = await this.vaultFs.exists(norm);
    if (existed) {
      await this.vaultFs.deleteFile(norm);
    }
    return { file: norm, deleted: existed };
  }

  /**
   * 重命名自愈：文件改名时同步修复内容身份
   * （document.name / root.text / updatedAt / wrapper.modified），保持文件名与根节点强绑定。
   * 目标名已被其他文件占用（大小写不敏感 FS 上的等价名亦同）时直接抛冲突错误，
   * 不再自动派生 `名称(1)`；纯大小写重命名（同一物理文件，dev+ino 相同）放行。
   * `.mmd`（纯 Mermaid 源码）不做内容自愈：保留 `.mmd` 扩展名，仅物理重命名。
   */
  public async renameMap(file: string, newName: string): Promise<{ from: string; to: string }> {
    const norm = this.resolveMapPath(file);
    this.vaultFs.mapObjects.guardMutation(norm);
    const ext = norm.endsWith('.olook')
      ? '.olook'
      : /\.mermaid$/i.test(norm)
        ? '.mermaid'
        : /\.mmd$/i.test(norm)
          ? '.mmd'
          : '.um';
    const requestedName = newName.trim().replace(/\.(um|olook|mmd|mermaid)$/i, '');
    if (!requestedName) throw new Error('文件名不能为空');

    const parent = getParentDir(norm);
    const newRel = parent ? `${parent}/${requestedName}${ext}` : `${requestedName}${ext}`;
    this.vaultFs.mapObjects.guardMutation(newRel);
    if (newRel !== norm && fsSync.existsSync(this.abs(newRel))) {
      // 目标已存在：dev+ino 相同 → 同一物理文件（大小写不敏感 FS 上的纯大小写重命名）放行；
      // 否则目标被其他文件占用 → 拒绝重命名（网关映射为 CONFLICT），不自动派生 (1)
      let samePhysicalFile = false;
      try {
        const fromStat = await fs.stat(this.abs(norm));
        const toStat = await fs.stat(this.abs(newRel));
        samePhysicalFile = fromStat.dev === toStat.dev && fromStat.ino === toStat.ino;
      } catch {
        // stat 失败视为不同物理文件 → 按冲突处理
      }
      if (!samePhysicalFile) throw new Error(`目标文件已存在: ${newRel}`);
    }

    // .mmd / .mermaid 为纯 Mermaid 图源：无 .um 结构化内容身份，跳过自愈直接物理重命名
    if (ext === '.mmd' || ext === '.mermaid') {
      if (newRel !== norm) {
        await fs.rename(this.abs(norm), this.abs(newRel));
      }
      return { from: norm, to: newRel };
    }

    // 自愈：改名前先把内容身份与目标文件名对齐（DSL 与旧版 JSON 均可读，统一回写 DSL）
    try {
      const raw = await this.vaultFs.readText(norm);
      const wrapper = parseUmFile(raw, norm);
      const doc = wrapper.document as Partial<MindMapDocument> & { name?: string };
      if (doc && typeof doc === 'object') {
        doc.name = requestedName;
        if (doc.root && Array.isArray(doc.root.children)) {
          doc.root.text = requestedName;
        }
        (doc as { updatedAt?: number }).updatedAt = Date.now();
        const app = wrapper.app === 'OneLook' || norm.endsWith('.olook') ? 'OneLook' : 'Unimap';
        const healed = serializeUmFile(doc as MindMapDocument, {
          app,
          version: wrapper.version,
          modified: Date.now(),
        });
        const hash = computeContentHash(healed);
        this.suppressor.recordWrite(norm, hash);
        this.suppressor.recordWrite(newRel, hash);
        await this.vaultFs.writeText(norm, healed);
      }
    } catch {
      // 容错：内容自愈失败不阻塞物理重命名
    }

    if (newRel !== norm) {
      await fs.rename(this.abs(norm), this.abs(newRel));
    }
    return { from: norm, to: newRel };
  }

  /** 冲突副本路径：`<原名>.conflict-YYYYMMDD-HHmmss<扩展名>`，冲突时追加序号 */
  public conflictCopyPath(file: string): string {
    const norm = this.resolveMapPath(file);
    const ext = norm.endsWith('.olook')
      ? '.olook'
      : /\.mermaid$/i.test(norm)
        ? '.mermaid'
        : /\.mmd$/i.test(norm)
          ? '.mmd'
          : '.um';
    const stem = norm.slice(0, norm.length - ext.length);
    const d = new Date();
    const p = (n: number): string => String(n).padStart(2, '0');
    const stamp = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;

    let candidate = `${stem}.conflict-${stamp}${ext}`;
    let n = 1;
    while (fsSync.existsSync(this.abs(candidate))) {
      candidate = `${stem}.conflict-${stamp}-${n}${ext}`;
      n += 1;
    }
    return candidate;
  }

  /** 冲突防护「另存副本」：把内容写到原文件旁的冲突副本（.mmd/.mermaid 写纯 Mermaid，其余写 DSL） */
  public async writeConflictCopy(
    file: string,
    content?: MindMapDocument | UmFile | string
  ): Promise<{ file: string }> {
    const norm = this.resolveMapPath(file);
    let text: string;
    if (content === undefined) {
      text = await this.vaultFs.readText(norm);
    } else if (typeof content === 'string') {
      text = content;
    } else {
      const wrapper = this.toWrapper(content, norm);
      const app = wrapper.app === 'OneLook' || norm.endsWith('.olook') ? 'OneLook' : 'Unimap';
      text = UniVault.isPureMermaidPath(norm)
        ? UniVault.serializePureMermaidDocument(wrapper.document)
        : serializeUmFile(wrapper.document, {
            app,
            version: wrapper.version,
            modified: wrapper.modified,
          });
    }

    const copy = this.conflictCopyPath(norm);
    const hash = computeContentHash(text);
    this.suppressor.recordWrite(copy, hash);
    await this.vaultFs.writeText(copy, text);
    return { file: copy };
  }

  public isSuppressed(file: string, contentHash: string): boolean {
    return this.suppressor.isSuppressed(normalizeVaultPath(file), contentHash);
  }

  // ---------- 导图 <-> 文件树双向转换调度 ----------

  /** 在导图文档中按 nodeId 查找节点 */
  public static findNodeInTree(
    root: MindMapNode | undefined,
    nodeId: string
  ): MindMapNode | null {
    if (!root) return null;
    if (root.id === nodeId) return root;
    for (const child of root.children || []) {
      const hit = UniVault.findNodeInTree(child, nodeId);
      if (hit) return hit;
    }
    return null;
  }

  /**
   * 拆分导图节点为文件夹与独立子导图：
   * 核心计算由 unimap-engine splitNodeToSubtreeMaps 负责，此处负责物理写入与调度。
   */
  public async splitToFolder(
    file: string,
    nodeId: string,
    options: SplitToFolderOptions = {}
  ): Promise<SplitToFolderResult> {
    const norm = this.resolveMapPath(file);
    const wrapper = await this.readMap(norm);
    const doc = wrapper.document as Partial<MindMapDocument>;
    const node = UniVault.findNodeInTree(doc.root, nodeId);
    if (!node) throw new Error(`导图中不存在目标节点: ${nodeId}`);

    const plan = splitNodeToSubtreeMaps(node, {
      layout: options.layout ?? (doc.layout as LayoutType | undefined),
      theme: options.theme ?? (doc.theme as ThemeType | undefined),
      connectionStyle: options.connectionStyle,
    });

    const parentDir =
      options.targetParentDir !== undefined
        ? normalizeVaultPath(options.targetParentDir)
        : getParentDir(norm);

    let folderName = plan.folderName;
    let folderRel = parentDir ? `${parentDir}/${folderName}` : folderName;
    let n = 1;
    while (await this.vaultFs.exists(folderRel)) {
      folderName = `${plan.folderName}(${n})`;
      folderRel = parentDir ? `${parentDir}/${folderName}` : folderName;
      n += 1;
    }

    await this.vaultFs.mkdirp(folderRel);
    const createdFiles: string[] = [];
    for (const item of plan.generatedMaps) {
      const target = `${folderRel}/${item.filename}`;
      // 统一写 DSL 纯文本（与 writeMap 同一通路：原子写入 + 自写抑制登记）
      await this.writeMap(target, item.wrapper.document as MindMapDocument, {
        modified: item.wrapper.modified,
      });
      createdFiles.push(target);
    }

    return { folderPath: folderRel, folderName, createdFiles };
  }

  private async scanFsTree(relDir: string, maxDepth: number, depth = 0): Promise<FsTreeNode> {
    const name = relDir === '' ? path.basename(this.root) : path.basename(relDir);
    const node: FsTreeNode = { name, isDirectory: true, children: [] };
    if (depth >= maxDepth) return node;

    let entries: VaultDirent[];
    try {
      entries = this.vaultFs.mapObjects.children(relDir);
    } catch {
      return node;
    }

    const visible = entries.filter((e) => !e.name.startsWith('.') && e.name !== 'node_modules');
    visible.sort((a, b) => {
      if (a.isDirectory() === b.isDirectory()) return a.name.localeCompare(b.name);
      return a.isDirectory() ? -1 : 1;
    });

    for (const entry of visible) {
      const rel = relDir ? `${relDir}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        node.children!.push(await this.scanFsTree(rel, maxDepth, depth + 1));
      } else {
        let size = 0;
        try {
          size = (await fs.stat(this.abs(rel))).size;
        } catch {
          // 忽略统计失败
        }
        node.children!.push({
          name: entry.name,
          isDirectory: false,
          size,
          extension: path.extname(entry.name) || undefined,
        });
      }
    }
    return node;
  }

  /**
   * 扫描目录结构生成聚合导图：
   * 核心计算由 unimap-engine fsTreeToMindMap 负责，此处负责文件系统扫描与落盘。
   */
  public async folderToMap(
    dir: string,
    options: FolderToMapOptions = {}
  ): Promise<FolderToMapResult> {
    const norm = normalizeVaultPath(dir);
    if (!(await this.vaultFs.exists(norm))) {
      throw new Error(`目录不存在于 Vault: ${norm || '(vault root)'}`);
    }

    const tree = await this.scanFsTree(norm, options.maxScanDepth ?? 8);
    const rootName = norm === '' ? path.basename(this.root) : path.basename(norm);
    const mapName = options.mapName ?? `${rootName}-目录结构`;

    const doc = fsTreeToMindMap(tree, {
      mapName,
      layout: options.layout ?? 'tree',
      theme: options.theme ?? 'fresh',
      maxExpandDepth: options.maxExpandDepth ?? 3,
    });

    let candidate = `${mapName}.um`;
    let n = 1;
    while (await this.vaultFs.exists(candidate)) {
      candidate = `${mapName}(${n}).um`;
      n += 1;
    }

    await this.writeMap(candidate, doc);
    return { file: candidate, document: doc };
  }
}
