#!/usr/bin/env node
/**
 * OneLook-Vault → 统一 DSL 迁移脚本（安全三段式）
 *
 * 1. 全量无损自证：逐文件 JSON 解析 → serializeUmDsl → parseUmDsl → 结构等价断言
 *    （任何文件失败则整体中止，磁盘零改动）
 * 2. 文件名清理：剥离 `-<hex4..12>` 遗留哈希后缀、归一化 `未命名导图_N`；
 *    同目录冲突自动派生 `名称(1)`、`名称(2)`…，仅在这些改名场景同步 doc.name / root.text
 * 3. 内容统一 DSL：原子写入（tmp + rename），随后全量复扫 parseUmFile 验证 100% 通过
 *
 * 用法： node scripts/migrate-vault-dsl.mjs <vaultRoot>
 */
import * as fs from 'node:fs/promises';
import * as fsSync from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

if (!process.argv[2]?.trim() || process.argv[2].startsWith('-')) {
  console.error('Usage: node scripts/migrate-vault-dsl.mjs <vaultRoot>');
  process.exit(1);
}

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const {
  parseUmFile,
  parseUmDsl,
  serializeUmDsl,
  serializeUmFile,
} = await import(path.join(repoRoot, 'packages/unimap-engine/dist/index.js'));

const vaultRoot = path.resolve(process.argv[2]);

const HASH_SUFFIX_RE = /^(.+)-[a-f0-9]{4,12}$/;
const UNTITLED_SEQ_RE = /^未命名导图[_ ](\d+)$/;

/** ---------- 工具 ---------- */

async function walk(root, relDir = '') {
  const out = [];
  let entries;
  try {
    entries = await fs.readdir(path.join(root, relDir), { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    if (e.name.startsWith('.') || e.name === 'node_modules') continue;
    const rel = relDir ? `${relDir}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...await walk(root, rel));
    else if (e.isFile() && (e.name.endsWith('.um') || e.name.endsWith('.olook'))) out.push(rel);
  }
  return out.sort();
}

function stripParentId(node) {
  const { parentId, children, isExpanded, ...rest } = node;
  void parentId;
  return { ...rest, isExpanded: isExpanded ?? true, children: (children ?? []).map(stripParentId) };
}

/** 递归键排序后序列化：消除键序差异，仅比较结构语义 */
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    const out = {};
    for (const k of Object.keys(value).sort()) out[k] = canonical(value[k]);
    return out;
  }
  return value;
}

function docSignature(doc) {
  return JSON.stringify(canonical({
    id: doc.id,
    type: doc.type,
    name: doc.name,
    layout: doc.layout,
    theme: doc.theme,
    connectionStyle: doc.connectionStyle,
    rainbowBranch: doc.rainbowBranch,
    lastCodeLanguage: doc.lastCodeLanguage,
    version: doc.version,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
    root: stripParentId(doc.root),
  }));
}

async function atomicWrite(abs, content) {
  const tmp = `${abs}.migrating.tmp`;
  await fs.writeFile(tmp, content, 'utf8');
  await fs.rename(tmp, abs);
}

/** ---------- Phase 1: 无损往返自证 ---------- */

async function verifyRoundtrip(files) {
  const failures = [];
  for (const rel of files) {
    const abs = path.join(vaultRoot, rel);
    let original;
    try {
      const raw = await fs.readFile(abs, 'utf8');
      original = parseUmFile(raw, rel);
    } catch (e) {
      failures.push([rel, `原始解析失败: ${e.message}`]);
      continue;
    }
    try {
      const dsl = serializeUmDsl(original, {
        app: original.app === 'OneLook' ? 'OneLook' : 'Unimap',
        version: original.version,
        modified: original.modified,
      });
      const reparsed = parseUmDsl(dsl, rel);
      const a = docSignature(original.document);
      const b = docSignature(reparsed.document);
      if (a !== b) {
        failures.push([rel, '结构签名不一致:\n  原始: ' + a.slice(0, 400) + '\n  还原: ' + b.slice(0, 400)]);
        continue;
      }
      if (
        reparsed.app !== original.app ||
        reparsed.version !== original.version ||
        reparsed.created !== original.created ||
        reparsed.modified !== original.modified
      ) {
        failures.push([rel, '包装字段不一致']);
        continue;
      }
    } catch (e) {
      failures.push([rel, `DSL 往返抛错: ${e.message}`]);
    }
  }
  return failures;
}

/** ---------- Phase 2: 文件名清理 ---------- */

function desiredStem(filename) {
  const ext = filename.endsWith('.olook') ? '.olook' : '.um';
  let stem = filename.slice(0, filename.length - ext.length);

  // 未命名导图_N → 未命名导图（未命名导图 N 带空格属干净命名，保持不动）
  const untitled = UNTITLED_SEQ_RE.exec(stem);
  if (untitled && stem.includes('_')) {
    return { stem: stem.replace(/_\d+$/, ''), ext, reason: 'untitled' };
  }
  // 遗留哈希后缀 English-6b93ab82 → English
  const hashed = HASH_SUFFIX_RE.exec(stem);
  if (hashed && hashed[1].trim()) {
    return { stem: hashed[1], ext, reason: 'hash' };
  }
  return { stem, ext, reason: null };
}

function planRenames(files) {
  const planned = []; // { from, to, reason, syncName }
  const taken = new Set(files); // 最终占用路径（初始 = 现有路径集合）
  for (const rel of files) {
    const dir = path.posix.dirname(rel) === '.' ? '' : path.posix.dirname(rel);
    const { stem, ext, reason } = desiredStem(path.posix.basename(rel));
    const from = rel;
    if (reason === null) continue;

    let candidate = dir ? `${dir}/${stem}${ext}` : `${stem}${ext}`;
    let deduped = false;
    let n = 1;
    while (taken.has(candidate) && candidate !== from) {
      candidate = dir ? `${dir}/${stem}(${n})${ext}` : `${stem}(${n})${ext}`;
      deduped = true;
      n += 1;
    }
    if (candidate === from) continue; // 去重后回到原名（如已是裸名）

    taken.delete(from);
    taken.add(candidate);
    // 仅「未命名归一化」与「冲突去重」改写文档显示名；纯哈希后缀剥离保留原显示名
    // （English-6b93ab82.um -> English.um 时 doc.name 本就是 English；而 C-xxxx.um 的 doc.name 可能是 C++）
    planned.push({
      from,
      to: candidate,
      reason,
      syncName: reason === 'untitled' || deduped,
    });
  }
  return planned;
}

/** ---------- 主流程 ---------- */

async function main() {
  console.log(`[migrate] Vault: ${vaultRoot}`);
  if (!fsSync.existsSync(vaultRoot)) {
    console.error(`[migrate] 目录不存在，中止`);
    process.exit(1);
  }

  const files = await walk(vaultRoot);
  console.log(`[migrate] 发现 ${files.length} 个 .um / .olook 文件`);

  // Phase 1: 无损自证
  const failures = await verifyRoundtrip(files);
  if (failures.length) {
    console.error(`[migrate] ✖ ${failures.length} 个文件往返验证失败，中止（磁盘未做任何修改）:`);
    for (const [rel, why] of failures) console.error(`  - ${rel}: ${why}`);
    process.exit(1);
  }
  console.log(`[migrate] ✔ Phase 1 无损往返验证全部通过（${files.length}/${files.length}）`);

  // Phase 2: 文件名清理
  const renames = planRenames(files);
  let renamed = 0;
  let nameSynced = 0;
  for (const r of renames) {
    await fs.rename(path.join(vaultRoot, r.from), path.join(vaultRoot, r.to));
    renamed += 1;
    if (r.syncName) nameSynced += 1;
    console.log(`[migrate] rename: ${r.from} -> ${r.to}${r.syncName ? '（将同步 doc.name/root.text）' : ''}`);
  }
  console.log(`[migrate] ✔ Phase 2 重命名 ${renamed} 个（其中 ${nameSynced} 个需同步文档名）`);

  // Phase 3: 内容统一 DSL（含文档名同步）
  const finalFiles = await walk(vaultRoot);
  const renameMap = new Map(renames.map(r => [r.to, r.syncName]));
  let converted = 0;
  for (const rel of finalFiles) {
    const abs = path.join(vaultRoot, rel);
    const raw = await fs.readFile(abs, 'utf8');
    const wrapper = parseUmFile(raw, rel);
    const doc = wrapper.document;

    if (renameMap.get(rel) === true && doc.root) {
      const stem = path.posix.basename(rel).replace(/\.(um|olook)$/, '');
      doc.name = stem;
      doc.root.text = stem;
    }

    const dsl = serializeUmFile(doc, {
      app: wrapper.app === 'OneLook' ? 'OneLook' : 'Unimap',
      version: wrapper.version,
      modified: wrapper.modified,
    });
    await atomicWrite(abs, dsl);
    converted += 1;
  }
  console.log(`[migrate] ✔ Phase 3 内容转换为 DSL：${converted} 个文件原子写入`);

  // 终检：全量复扫解析
  const rescan = await walk(vaultRoot);
  const bad = [];
  let sample = null;
  for (const rel of rescan) {
    const raw = await fs.readFile(path.join(vaultRoot, rel), 'utf8');
    try {
      const w = parseUmFile(raw, rel);
      if (!w.document) throw new Error('空文档');
      if (!sample && raw.includes('::id(')) sample = { rel, raw };
    } catch (e) {
      bad.push([rel, e.message]);
    }
  }
  if (bad.length) {
    console.error(`[migrate] ✖ 终检失败 ${bad.length} 个:`);
    for (const [rel, why] of bad) console.error(`  - ${rel}: ${why}`);
    process.exit(1);
  }
  console.log(`[migrate] ✔ 终检：${rescan.length}/${rescan.length} 文件 parseUmFile 全部通过`);

  if (sample) {
    console.log('\n[migrate] 样例 DSL（' + sample.rel + '，前 24 行）:');
    console.log(sample.raw.split('\n').slice(0, 24).map(l => '  | ' + l).join('\n'));
  }
  console.log(`\n[migrate] 完成：重命名 ${renamed} 个（文档名同步 ${nameSynced}），内容转换 ${converted} 个。`);
}

main().catch(e => {
  console.error('[migrate] 未预期错误:', e);
  process.exit(1);
});
