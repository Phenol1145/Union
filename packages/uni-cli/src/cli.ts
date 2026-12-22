/**
 * unidataengine / ue / uniengine / uni 命令行接口（cli.ts）
 *
 * 顶层短命令矩阵（同时 100% 向后兼容 `uni server <subcmd>`）：
 * - 实例生命周期：
 *   - start [-d|--daemon] [--port 47290] [--host 127.0.0.1] [--workspace <path>|--vault <path>] [--materials <path>] [--product <path>] [--name <id>] [--token <t>]
 *   - stop [id|pid|port|all]
 *   - restart [id|port] [--port <p>] [--host <h>] [--workspace <path>|--vault <path>] [--materials <path>] [--product <path>] [--name <id>] [--token <t>]
 *   - switch <path> [--materials <path>] [--product <path>] [--name <name>] [--json]
 *   - ls [--json] / list [--json]
 *   - status [--json]
 *   - use <id|port>
 *   - logs [id|port] [-n|--lines 50] [-f|--follow]
 * - 运行态内核探查与调试（直连活跃实例，支持 --url / --token 覆盖）：
 *   - health [--json]
 *   - sync [--json]
 *   - cypher "<query>" [--params '<json>'] [--json]
 *   - sql "<query>" [--params '<json>'] [--json]
 *   - rpc <ns>.<method> [jsonParams] [--json]
 *   - canonical <fileA> [fileB] [--level L1|L2|L3] [--json]
 *   - categorize <vaultRelPath> [--level L1|L2|L3] [--json]
 *   - project <idOrAlias> [projection] [--params '<json>'] [--json]
 *   - bake <target> [--type pointer|unimap_file] [--format markdown|mermaid|json|html] [--out <relPath>] [--projection <mode>] [--manifest] [--json]
 *   - products [info|list [relDir]] [--json]
 *   - meta [status|slots|spawn|stop|repair] [args...] [--json]
 *
 * 纯手写参数解析，零第三方依赖；runCli 返回退出码，便于测试与脚本化集成。
 */
import * as fsSync from 'node:fs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { createServerRegistry } from './registry.js';
import type { ServerRegistry } from './registry.js';
import {
  callGatewayRpc,
  fetchHealth,
  formatAsciiTable,
  resolveConnectionTarget,
} from './rpcClient.js';
import type { ConnectionTarget } from './rpcClient.js';
import {
  DEFAULT_UNI_PORT,
  UNI_ENGINE_VERSION,
  collectInstanceRows,
  getServerStatus,
  resolveDefaultVaultRoot,
  resolveInstanceLogFile,
  restartServerInstance,
  startDaemonServer,
  startForegroundServer,
  stopServerInstances,
} from './serverManager.js';
import type { DaemonServerHandle, ForegroundServerHandle } from './serverManager.js';
import { expandHome } from './types.js';
import { cmdDsh, runDshExec } from './dshCli.js';
import type { DshSpawnFn } from './dshCli.js';
import type { InstanceStatusRow } from './types.js';

export const UNI_CLI_VERSION = '0.2.0';

export interface CliIo {
  /** 输出通道（默认 console.log；测试可注入收集器） */
  stdout?: (line: string) => void;
  stderr?: (line: string) => void;
  /** 调用程序名（默认 'uni'，通过 bin/uni.mjs 软链调用时传入实际命令名） */
  progName?: string;
  /** 可选取消信号（用于测试 logs -f 优雅退出） */
  signal?: AbortSignal;
  /** 注入：`dsh exec` 本地透传 spawn（测试用） */
  dshSpawn?: DshSpawnFn;
  /** 注入：是否交互式终端（`dsh update` 激活确认；默认检测 stdin/stdout TTY） */
  isTTY?: boolean;
  /** 注入：交互确认（`dsh update` 激活确认；默认 readline y/N） */
  confirm?: (question: string) => Promise<boolean>;
}

// ---------- 参数解析 ----------

export interface ParsedArgs {
  flags: Record<string, string | boolean>;
  positionals: string[];
}

/** 永远视为布尔开关（不吞后续 token 作为值）的标志集合 */
const BOOLEAN_FLAGS = new Set([
  'daemon',
  'd',
  'follow',
  'f',
  'json',
  'manifest',
  'strict',
  'refresh-bindings',
  'keep-unidit-markers',
  'dry-run',
  'fail-on-stale',
  'force',
  'include-detached',
  'include-subtags',
  'write',
  'no-recursive',
  'no-strip',
  'check-remote',
  'resolve',
  'um',
  'errors',
  'help',
  'h',
  'version',
  'v',
  'check',
  'yes',
  'y',
  'activate',
  'all',
  'verbose',
  'clear',
]);

/** 接收值参数的短标志集合 */
const SHORT_VALUE_FLAGS = new Set(['n']);

/** 解析 `--key value` / `--key=value` / `--flag` / `-d` / `-n 50`；`--` 之后全部视为位置参数 */
export function parseArgs(argv: string[], options: { valueFlags?: ReadonlySet<string> } = {}): ParsedArgs {
  const isBooleanFlag = (name: string) => BOOLEAN_FLAGS.has(name) && !options.valueFlags?.has(name);
  const flags: Record<string, string | boolean> = {};
  const positionals: string[] = [];
  let i = 0;
  for (; i < argv.length; i++) {
    const token = argv[i]!;
    if (token === '--') {
      positionals.push(...argv.slice(i + 1));
      break;
    }
    if (token.startsWith('--')) {
      const body = token.slice(2);
      const eq = body.indexOf('=');
      if (eq >= 0) {
        flags[body.slice(0, eq)] = body.slice(eq + 1);
      } else if (isBooleanFlag(body)) {
        flags[body] = true;
      } else if (i + 1 < argv.length && !argv[i + 1]!.startsWith('-')) {
        flags[body] = argv[i + 1]!;
        i++;
      } else {
        flags[body] = true;
      }
    } else if (token.startsWith('-') && token.length > 1) {
      const body = token.slice(1);
      const eq = body.indexOf('=');
      if (eq >= 0) {
        flags[body.slice(0, eq)] = body.slice(eq + 1);
      } else if (SHORT_VALUE_FLAGS.has(body)) {
        if (i + 1 < argv.length && !argv[i + 1]!.startsWith('-')) {
          flags[body] = argv[i + 1]!;
          i++;
        } else {
          flags[body] = true;
        }
      } else if (body.length > 1 && SHORT_VALUE_FLAGS.has(body[0]!)) {
        flags[body[0]!] = body.slice(1);
      } else {
        flags[body] = true;
      }
    } else {
      positionals.push(token);
    }
  }
  return { flags, positionals };
}

function flagString(flags: Record<string, string | boolean>, ...names: string[]): string | undefined {
  for (const name of names) {
    const v = flags[name];
    if (typeof v === 'string' && v.length > 0) return v;
  }
  return undefined;
}

function flagNumber(flags: Record<string, string | boolean>, ...names: string[]): number | undefined {
  for (const name of names) {
    const v = flagString(flags, name);
    if (v !== undefined) {
      const n = Number(v);
      if (!Number.isInteger(n)) throw new Error(`--${name} 需要整数，实际收到: ${v}`);
      return n;
    }
  }
  return undefined;
}

function flagBool(flags: Record<string, string | boolean>, ...names: string[]): boolean {
  return names.some((n) => flags[n] === true);
}

// ---------- 帮助文案（纯文本 / ASCII） ----------

export function buildUsage(prog = 'uni'): string {
  return `${prog} - UniDataEngine 全局控制面 CLI (v${UNI_CLI_VERSION})

实例生命周期管理:
  ${prog} start [-d|--daemon] [--port 47290] [--host 127.0.0.1] [--workspace <path>|--vault <path>] [--materials <path>] [--product <path>] [--name <id>] [--token <t>]
      启动 UniDataEngine 与 UniGateway，共用 ~/.union/instances/ 下的一条实例记录；
      未传 --workspace / --vault 时优先选用 ~/.config/unimap/vaults.json 最近打开的合法目录；
      未传 --materials 时默认使用 <workspaceRoot>-materials（可用环境变量 UNI_MATERIALS_ROOT 覆盖）；
      未传 --product 时默认使用 <workspaceRoot>-product 独立非纳管目录；
      -d/--daemon 后台分离运行（日志: ~/.union/logs/）；端口占用自动递增。
  ${prog} stop [id|pid|port|all]
      安全停机（SIGTERM，超时升级 SIGKILL）；省略目标 = 停止当前活跃实例。
  ${prog} restart [id|port] [--port <p>] [--host <h>] [--workspace <path>|--vault <path>] [--materials <path>] [--product <path>] [--token <t>]
      读取既有实例配置（支持命令行覆盖），安全停机后以 daemon 重新拉起。
  ${prog} switch <path> [--materials <path>] [--product <path>] [--name <name>] [--json]
      切换当前活跃实例挂载的三目录绑定（workspace / materials / product）。
  ${prog} ls [--json] | ${prog} list [--json]
      列出全部存活实例: ID | PID | URL | VAULT | HEALTH | ACTIVE | SERVICES。
  ${prog} status [--json]
      输出当前活跃实例的健康指标与连接信息。
  ${prog} use <id|port>
      切换全局活跃实例（原子写 ~/.union/active-server.json）。
  ${prog} logs [id|port] [-n|--lines 50] [-f|--follow]
      查看实例尾部日志（~/.union/logs/server-port-<port>.log）；-f 增量流式跟踪。

运行态内核探查与调试（自动连接活跃实例，支持 --url <url> --token <t> 覆盖）:
  ${prog} health [--json]
      请求 GET /health，输出服务状态、Vault、方法总数与耗时。
  ${prog} sync [--json]
      调用 vault.syncPointers，同步 Vault 目录/文件指针并输出计数。
  ${prog} cypher "<query>" [--params '<json>'] [--json]
      执行 pointer.cypher 图查询，以对齐表格或 JSON 输出结果。
  ${prog} sql "<query>" [--params '<json>'] [--json]
      执行 pointer.sql SQLite 查询，以对齐表格或 JSON 输出结果。
  ${prog} rpc <ns>.<method> [jsonParams] [--json]
      直调任意 Gateway RPC 方法（如 ${prog} rpc cards.listDecks）。
  ${prog} canonical <fileA> [fileB] [--level L1|L2|L3] [--json]
      计算单个文件标准型与 canonicalHash，或比对两个文件是否语义等价（EQUIVALENT/DIFFERENT）。
  ${prog} categorize <vaultRelPath> [--level L1|L2|L3] [--json]
      对 Vault 文件执行语法文本范畴化，写入 canonical_hash 并物化 Symbol/Section 子图。
  ${prog} project <idOrAlias> [projection] [--params '<json>'] [--json]
      将指定 Pointer 投影为 badge|card|tree|table|code|citation|graph|cards|markdown 视图。
  ${prog} bake <target> [--type pointer|unimap_file|workspace_file] [--format markdown|mermaid|json|html] [--out <relPath>] [--projection <mode>] [--refresh-bindings] [--strict] [--manifest] [--json]
      将动态 Pointer、导图或受管工作区文件求值固化为静态产物并写入非纳管 productRoot（自动剥离 Unidit 槽位标记）。
  ${prog} products [info|list [relDir]] [--json]
      查看非纳管终端产物目录元信息或列出已固化静态产物文件。
  ${prog} anki <info|decks|lectures|models|import <file.apkg>|export [--deck <id>] [--out <relPath>]> [--json]
      查看原生 Anki (FSRS) 后端状态、列出牌组/讲义/笔记类型、导入或导出 .apkg 包。
  ${prog} lab <health|traces|analytics|sessions|export-nb|kernels> [args...] [--json]
      health                                           查看 IPython PTC 内核、轨迹数与 Notebook 计数
      traces [--source <s>] [--tool <t>] [--agent <a>] [--session <id>] [--limit <n>]  列出工具调用轨迹
      analytics [--source <s>] [--agent <a>] [--session <id>]                          查看聚合统计与 P50/P95 耗时
      sessions                                         列出活跃 PTC/IPython 会话
      export-nb [--session <id>] [--agent <a>] [--source <s>] [--out <relPath>] [--target product|workspace] [--title <t>]  导出轨迹为 .ipynb
  ${prog} design <health|init|list|tokens|penpot|bake> [args...] [--json]
      health                                           Check UniDesign DB and Penpot status
      init <name> [--id <id>]                          Create a DesignFile and default Page 1
      list [fileId] [--kind files|pages|boards|components|tokens]  List design files or file entities
      tokens <get|set|resolve|project|contrast> [args...] [--file <id>] [--set <idOrSlug>] [--format w3c|css|tailwind|ts]
      penpot <status|configure|pull|push> [args...]    Inspect or sync with Penpot
      bake <fileId> [--boards <b1,b2>] [--tokens <id>] [--out <relDir>] [--targets svg,tokens-css,html] [--no-strip]
  ${prog} manager <health|project|issue|cycle|module|milestone|link|plane|bake> [args...] [--json]
      health [--check-remote]                          Check UniManager counts and Plane sync status
      project <list|create|get|update> [args...]       Manage projects
      issue <list|create|get|update|delete|comment|dispatch> [args...]  Manage issues and dispatch agents
      cycle <list|create|update|burndown> [args...]    Manage sprint cycles and burndowns
      module <list|create|update|summary> [args...]    Manage feature modules and summaries
      milestone <list|create|update> [args...]         Manage milestones
      link <add|remove|graph|blocking> [args...]       Manage semantic links and blocking chains
      plane <status|configure|sync> [args...]          Configure and run Plane REST sync
      bake <projectKey> [--kind report|burndown|release-notes] [--cycle <id>] [--out <dir>]  Bake deliverables to productRoot
  ${prog} search <health|query|fetch|events|clip|cdp> [args...] [--json]
      cdp <status|doctor|start|stop|restart|open <url>|screenshot|extract> [args...] [--json]
  ${prog} browser <status|doctor|start|stop|restart|open <url>|screenshot|extract|help> [args...] [--json]
      status|doctor|start [--url <url>] [--width <n>] [--height <n>]|stop|restart
      open <url> [--actor agent|user] [--agent <slotId>]
      screenshot [--out <path>]
      extract [--max <n>|--max-chars <n>]
      health                                           Check UniSearch event, tab, bookmark counts and provider
      query <q...> [--provider duckduckgo|searxng] [--limit <n>] [--actor user|agent] [--agent <slotId>]
      fetch <url> [--mode readable|markdown|raw] [--max-chars <n>] [--actor user|agent] [--agent <slotId>]
      events [--actor user|agent] [--agent <slotId>] [--kind query|fetch|clip] [--limit <n>]
      clip <url> --title <title> [--excerpt <text>] [--content <text>] [--tags <t1,t2>] [--actor user|agent] [--agent <slotId>]
  ${prog} material <info|ingest|list|search|export-bib|export-annotations|import-folder|sync-zotero|migrate-legacy|tag-tree> [args...] [--json]
      info
      ingest <payload> [--source file|url|doi|arxiv|bibtex|ris|text|zotero] [--type <assetType>] [--title <t>] [--tag <t1,t2>] [--collection <id>] [--triage inbox|curated|archived]
      list [--type <assetType>] [--triage <status>] [--collection <id>] [--limit <n>]
      search [query] [--type <assetType>] [--triage <status>] [--tag <slugs>] [--include-subtags] [--collection <id>] [--min-rating <n>] [--year-from <n>] [--year-to <n>] [--limit <n>]
      export-bib [--format bibtex|csl-json|ris|markdown] [--collection <id>] [--items <id1,id2>] [--out <relPath>] [--write]
      export-annotations [materialId] [--pdf <relPath>] [--format markdown|json|both] [--out <relPath>]
      import-folder [dirPath] [--vault-subdir <subPath>] [--materials-subdir <subPath>] [--collection <id>] [--tag <t1,t2>] [--no-recursive]
      sync-zotero [--collection <name>] [--limit <n>]
      migrate-legacy [--categories literature,web,materials]
      tag-tree
  ${prog} storage zones [list|ensure] [--space materials|workspace|product] [--json]
      list [--space <space>]                           查看三大空间分区目录与文件数统计
      ensure [--space <space>]                         幂等补齐缺失的空间分区空目录
  ${prog} storage views [list|query <id>|upsert|rm <id>] [--json]
      list                                             列出全部内置与自定义逻辑视图
      query <id> [--limit <n>]                         执行指定视图查询并展示跨空间物理条目
      upsert <json|@file> | --id <id> --name <name>    创建或更新声明式逻辑视图
      rm <id>                                          删除自定义逻辑视图（内置视图受保护）
  ${prog} storage meta [get <pid>|set <pid>|rm <pid>|keys] [--json]
      get <physicalId>                                 读取文件或文件夹的自定义备注与属性
      set <physicalId> [--note <t>] [--status <s>] [--rating <n>] [--tags a,b] [--prop k=v] [--kind file|folder]
      rm <physicalId>                                  清除指定物理条目的自定义属性记录
      keys                                             列出当前库中所有已使用的自定义属性键名
  ${prog} storage mounts [list|add <absPath> --role <materials|workspace|product> [--zone <slug>] [--label <name>]|rm <id>] [--json]
      list [--role <role>]                             列出默认与用户声明的物理目录挂载
      add <absPath> --role <role> [--zone <slug>] [--label <name>] [--read-only]
                                                       将任意物理目录声明为指定空间角色集合
      rm <id>                                          移除用户挂载声明（绝不删除磁盘物理文件）
  ${prog} unidit <extract|bind|list|check|sync|push-back|detach|export|clusters|propagate|shelf|types> [args...] [--json]
      extract <pointer-or-path> [--symbol <s>] [--heading <h>] [--node <id>] [--to .md|.ts|.tex|.um]
      bind <src-pointer-or-path> --dst <path> [--mode semantic|slot] [--policy one-way-auto|one-way-manual|two-way-lens|pinned]
      list [--dst <path>] [--status clean|stale|conflict|pinned|detached]
      check [--dst <path>] [--fail-on-stale]
      sync [<binding-id> | --dst <path>] [--dry-run] [--force]
      push-back <binding-id> [--fragment <text>] [--dry-run]
      detach <binding-id> [--no-strip]
      export [--dst <path>] [--out <file>]
      clusters
      propagate [--file <path> | --doc <docId>] [--node <nodeId>] [--dry-run]
      shelf <list|stage|pin|unpin|remove|clear> [args...] [--tier current|pinned|all] [--json]
  ${prog} meta [status|slots|spawn|stop|repair] [args...] [--json]
      status                                           查看 PID 0 健康状态与监督树摘要
      slots                                            以缩进树展示父子监督关系与 Epoch/模型
      spawn <name> [--parent <slotId>] [--model <id>]  派生新会话 Slot
      stop <slotId> [--urgency immediate|step|turn]    停止指定 Slot
      repair <slotId> [--action recover|rollback|reset_env]  PID 0 修复指定 Slot
  ${prog} agent <dsh-info|tree|sessions|trim|compact|fork-at|help> [args...] [--json]
      dsh-info                                         ${prog} dsh status 的别名
      tree [--um]                                      展示监督树（--um 导出 2 空格缩进 .um 大纲）
      sessions [--query <q>] [--archived] [--limit <n>] 浏览会话数据库
      trim <slotId> [--until <id> | --drop-from <id> --drop-to <id>]  无损剪裁会话
      compact <slotId> [--from <id>] [--to <id>] [--strategy <s>] [--instruction <t>] [--dry-run]  区间/整会话压缩
      fork-at <slotId> <messageId> [--name <n>] [--strategy <s>]  从指定消息分叉新会话
      help                                             显示 agent 子命令帮助
  ${prog} dsh <status|probe|switch|rollback|install|update|patch|doctor|presets|plugins|skills|exec|help> [args...] [--json]
      status [--force]                                 DSH 版本、dshHome、活跃槽位、profile、patch 路径与双槽探测
      probe [slot-a|slot-b] [--force] | switch <slot> | rollback
      install <version|tag> [--slot <id>] [--activate]  装入非活跃槽位（可选激活）
      update [--tag <t>|--version <v>] [--check] [--yes]  检查/安装更新（--check: 有更新退出码 10）
      patch [show|path|reset] [--all] | doctor
      presets list|add|edit|rm|default | plugins list|install|rm|enable|disable | skills list
      exec -- <args...>                                本地透传运行活跃槽位 dsh（不经 daemon）

向后兼容前缀:
  ${prog} server start | ${prog} server stop | ${prog} server restart | ${prog} server list
  ${prog} server use <id|port> | ${prog} server status | ${prog} server logs

其他命令:
  ${prog} help | --help | -h       显示本帮助
  ${prog} version | --version | -v 显示版本

状态目录: ~/.union/（可用环境变量 UNI_STATE_DIR 覆盖）`;
}

// ---------- 表格与树格式化（纯文本 / ASCII） ----------

function formatServices(services: unknown): string {
  if (!Array.isArray(services)) return '-';
  return services.map(item => item?.displayName).filter(name => typeof name === 'string').join(', ') || '-';
}

function formatTable(rows: InstanceStatusRow[]): string {
  const header = ['ID', 'PID', 'URL', 'VAULT', 'HEALTH', 'ACTIVE', 'SERVICES'];
  const body = rows.map((r) => [
    r.id,
    String(r.pid),
    r.serverUrl,
    r.vaultRoot || '-',
    r.health,
    r.active ? '*' : '',
    formatServices(r.services),
  ]);
  const widths = header.map((h, col) =>
    Math.max(h.length, ...body.map((cells) => Math.min(cells[col]!.length, 40)))
  );
  const line = (cells: string[]) =>
    cells.map((c, i) => (i === cells.length - 1 ? c : c.padEnd(widths[i]!))).join('  ').trimEnd();
  return [line(header), widths.map((w) => '-'.repeat(w)).join('  '), ...body.map(line)].join('\n');
}

function formatUptime(startedAt: string): string {
  const ms = Date.now() - Date.parse(startedAt);
  if (!Number.isFinite(ms) || ms < 0) return '-';
  const s = Math.floor(ms / 1000);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (h > 0) return `${h}h${m}m`;
  if (m > 0) return `${m}m${s % 60}s`;
  return `${s}s`;
}

interface TreeNodeView {
  slotId: string;
  parentSlotId?: string;
  label: string;
}

function renderSupervisionTreeLines(nodes: TreeNodeView[]): string[] {
  if (nodes.length === 0) return ['(empty)'];
  const byId = new Map<string, TreeNodeView>();
  for (const n of nodes) byId.set(n.slotId, n);

  const childrenMap = new Map<string, TreeNodeView[]>();
  const roots: TreeNodeView[] = [];
  for (const n of nodes) {
    if (n.parentSlotId && byId.has(n.parentSlotId) && n.parentSlotId !== n.slotId) {
      const list = childrenMap.get(n.parentSlotId) ?? [];
      list.push(n);
      childrenMap.set(n.parentSlotId, list);
    } else {
      roots.push(n);
    }
  }

  const lines: string[] = [];
  const visited = new Set<string>();

  const walk = (node: TreeNodeView, prefix: string, isRoot: boolean, isLast: boolean): void => {
    if (visited.has(node.slotId)) return;
    visited.add(node.slotId);
    const branch = isRoot ? '- ' : isLast ? '`-- ' : '|-- ';
    lines.push(`${prefix}${branch}${node.label}`);
    const kids = childrenMap.get(node.slotId) ?? [];
    const nextPrefix = isRoot ? '  ' : `${prefix}${isLast ? '    ' : '|   '}`;
    for (let i = 0; i < kids.length; i++) {
      walk(kids[i]!, nextPrefix, false, i === kids.length - 1);
    }
  };

  for (let i = 0; i < roots.length; i++) {
    walk(roots[i]!, '', true, i === roots.length - 1);
  }
  // 兜底：若存在循环引用未遍历节点，补打在顶层
  for (const n of nodes) {
    if (!visited.has(n.slotId)) {
      walk(n, '', true, true);
    }
  }
  return lines;
}

// ---------- 上下文与公共辅助 ----------

interface Ctx {
  io: { stdout: (l: string) => void; stderr: (l: string) => void };
  prog: string;
  signal?: AbortSignal;
  registry: ServerRegistry;
  dshSpawn?: DshSpawnFn;
  isTTY?: boolean;
  confirm?: (question: string) => Promise<boolean>;
}

function parseJsonArg(raw: string, flagName: string): unknown {
  try {
    return JSON.parse(raw);
  } catch (e) {
    throw new Error(`${flagName} 不是合法 JSON: ${e instanceof Error ? e.message : String(e)}`);
  }
}

function parseJsonObjectArg(raw: string | undefined, flagName: string): Record<string, unknown> {
  if (raw === undefined) return {};
  const parsed = parseJsonArg(raw, flagName);
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`${flagName} 必须是 JSON 对象`);
  }
  return parsed as Record<string, unknown>;
}

async function requireConnection(
  ctx: Ctx,
  flags: Record<string, string | boolean>
): Promise<ConnectionTarget | null> {
  const url = flagString(flags, 'url');
  const token = flagString(flags, 'token');
  const target = await resolveConnectionTarget(ctx.registry, { url, token });
  if (!target) {
    ctx.io.stderr(`错误: 当前没有活跃的 UniGateway 实例（请先执行 ${ctx.prog} start 或指定 --url <url>）`);
    return null;
  }
  return target;
}

function printStartBanner(
  ctx: Ctx,
  meta: {
    id: string;
    pid: number;
    serverUrl: string;
    wsUrl: string;
    vaultRoot: string;
    workspaceRoot?: string;
    materialsRoot?: string;
    productRoot?: string;
    port: number;
  },
  requestedPort: number,
  extra?: string
): void {
  const out = ctx.io.stdout;
  if (meta.port !== requestedPort) {
    out(`提示: 请求端口 ${requestedPort} 被占用，已自动改用 ${meta.port}`);
  }
  out(`UniDataEngine 已启动 (实例 ${meta.id})`);
  out(`  PID       : ${meta.pid}`);
  out(`  HTTP      : ${meta.serverUrl}/rpc`);
  out(`  Health    : ${meta.serverUrl}/health`);
  out(`  Events    : ${meta.wsUrl}`);
  out(`  Vault     : ${meta.vaultRoot}`);
  if (meta.materialsRoot) out(`  Materials : ${meta.materialsRoot}`);
  if (meta.workspaceRoot) out(`  Workspace : ${meta.workspaceRoot}`);
  if (meta.productRoot) out(`  Product   : ${meta.productRoot}`);
  if (extra) out(extra);
}

// ---------- 生命周期命令 ----------

function resolveCliWorkspaceArgs(
  flags: Record<string, string | boolean>
): { workspaceRoot?: string; vaultRoot?: string; resolved?: string } {
  const wsArg = flagString(flags, 'workspace');
  const vaultArg = flagString(flags, 'vault');
  if (wsArg !== undefined && vaultArg !== undefined) {
    const resolvedWs = path.resolve(expandHome(wsArg));
    const resolvedVault = path.resolve(expandHome(vaultArg));
    if (resolvedWs !== resolvedVault) {
      throw new Error(`--workspace (${resolvedWs}) 与 --vault (${resolvedVault}) 冲突，请保持一致或仅传其一`);
    }
    return { workspaceRoot: resolvedWs, vaultRoot: resolvedVault, resolved: resolvedWs };
  }
  const single = wsArg ?? vaultArg;
  if (single !== undefined) {
    const resolved = path.resolve(expandHome(single));
    return { workspaceRoot: resolved, vaultRoot: resolved, resolved };
  }
  return {};
}

async function cmdStart(ctx: Ctx, flags: Record<string, string | boolean>, positionals: string[]): Promise<number> {
  if (positionals.length > 0) {
    ctx.io.stderr(`错误: start 不接受位置参数（${positionals.join(' ')}）\n${buildUsage(ctx.prog)}`);
    return 1;
  }
  let port: number;
  try {
    port = flagNumber(flags, 'port') ?? DEFAULT_UNI_PORT;
  } catch (e) {
    ctx.io.stderr(`错误: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
  if (port < 0 || port > 65535) {
    ctx.io.stderr(`错误: --port 取值范围 0~65535，实际收到 ${port}（0 = 随机端口）`);
    return 1;
  }
  const host = flagString(flags, 'host') ?? '127.0.0.1';
  let vaultRoot: string | undefined;
  try {
    const ws = resolveCliWorkspaceArgs(flags);
    vaultRoot = ws.resolved ?? resolveDefaultVaultRoot();
  } catch (e) {
    ctx.io.stderr(`错误: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
  const materialsArg =
    flagString(flags, 'materials') ??
    (process.env.UNI_MATERIALS_ROOT?.trim() || undefined);
  const materialsRoot =
    materialsArg !== undefined ? path.resolve(expandHome(materialsArg)) : undefined;
  const productArg = flagString(flags, 'product');
  const productRoot = productArg !== undefined ? path.resolve(expandHome(productArg)) : undefined;
  const token = flagString(flags, 'token');
  const name = flagString(flags, 'name');
  // daemon 子进程（UNI_CLI_DAEMON_CHILD=1）强制走前台路径，避免再次派生造成无限链
  const asDaemon = flagBool(flags, 'daemon', 'd') && process.env.UNI_CLI_DAEMON_CHILD !== '1';

  try {
    if (asDaemon) {
      const handle: DaemonServerHandle = await startDaemonServer({
        host,
        port,
        vaultRoot,
        workspaceRoot: vaultRoot,
        materialsRoot,
        productRoot,
        token,
        name,
        registry: ctx.registry,
      });
      printStartBanner(ctx, handle.meta, port, `  日志      : ${handle.logFile}（后台进程 PID ${handle.pid}）`);
      return 0;
    }
    const handle: ForegroundServerHandle = await startForegroundServer({
      host,
      port,
      vaultRoot,
      workspaceRoot: vaultRoot,
      materialsRoot,
      productRoot,
      token,
      name,
      registry: ctx.registry,
    });
    printStartBanner(ctx, handle.meta, port, '  前台运行中，按 Ctrl+C 停止...');
    await handle.stopped;
    ctx.io.stdout('UniDataEngine 已停止');
    return 0;
  } catch (e) {
    ctx.io.stderr(`启动失败: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

async function cmdStop(ctx: Ctx, positionals: string[]): Promise<number> {
  if (positionals.length > 1) {
    ctx.io.stderr(`错误: stop 至多接受一个目标（id|pid|port|all）\n${buildUsage(ctx.prog)}`);
    return 1;
  }
  const selector = positionals[0];
  try {
    const report = await stopServerInstances(selector, ctx.registry);
    if (report.stopped.length === 0) {
      ctx.io.stdout('没有正在运行的 UniDataEngine 实例');
      return 0;
    }
    for (const meta of report.stopped) {
      if (report.preparedShutdownPids.includes(meta.pid)) {
        ctx.io.stdout(`已触发安全落盘与页面快照保存 (${meta.id})`);
      }
      ctx.io.stdout(`已停止实例 ${meta.id} (pid ${meta.pid}, ${meta.serverUrl})`);
    }
    return 0;
  } catch (e) {
    ctx.io.stderr(`${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

async function cmdRestart(ctx: Ctx, flags: Record<string, string | boolean>, positionals: string[]): Promise<number> {
  if (positionals.length > 1) {
    ctx.io.stderr(`错误: restart 至多接受一个目标（id|port）\n${buildUsage(ctx.prog)}`);
    return 1;
  }
  let portOverride: number | undefined;
  try {
    portOverride = flagNumber(flags, 'port');
  } catch (e) {
    ctx.io.stderr(`错误: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
  if (portOverride !== undefined && (portOverride < 0 || portOverride > 65535)) {
    ctx.io.stderr(`错误: --port 取值范围 0~65535，实际收到 ${portOverride}`);
    return 1;
  }
  const selector = positionals[0];
  const hostOverride = flagString(flags, 'host');
  let vaultOverride: string | undefined;
  try {
    vaultOverride = resolveCliWorkspaceArgs(flags).resolved;
  } catch (e) {
    ctx.io.stderr(`错误: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
  const materialsOverride =
    flagString(flags, 'materials') ??
    (process.env.UNI_MATERIALS_ROOT?.trim() || undefined);
  const productOverride = flagString(flags, 'product');
  const tokenOverride = flagString(flags, 'token');
  const nameOverride = flagString(flags, 'name');

  try {
    const report = await restartServerInstance(
      selector,
      {
        host: hostOverride,
        port: portOverride,
        vaultRoot: vaultOverride,
        workspaceRoot: vaultOverride,
        materialsRoot: materialsOverride,
        productRoot: productOverride,
        token: tokenOverride,
        name: nameOverride,
      },
      ctx.registry
    );
    const meta = report.handle.meta;
    if (flagBool(flags, 'json')) {
      ctx.io.stdout(
        JSON.stringify(
          {
            previousPid: report.previous.pid,
            previousId: report.previous.id,
            preparedShutdown: report.preparedShutdown,
            instance: meta,
            logFile: report.handle.logFile,
            health: report.health,
          },
          null,
          2
        )
      );
      return report.health === 'UP' ? 0 : 1;
    }
    if (report.preparedShutdown) {
      ctx.io.stdout('已触发安全落盘与页面快照保存');
    }
    ctx.io.stdout(`UniDataEngine 已重启 (原 PID ${report.previous.pid} -> 新实例 ${meta.id})`);
    ctx.io.stdout(`  PID       : ${meta.pid}`);
    ctx.io.stdout(`  URL       : ${meta.serverUrl}`);
    ctx.io.stdout(`  Vault     : ${meta.vaultRoot}`);
    if (meta.materialsRoot) ctx.io.stdout(`  Materials : ${meta.materialsRoot}`);
    if (meta.workspaceRoot) ctx.io.stdout(`  Workspace : ${meta.workspaceRoot}`);
    if (meta.productRoot) ctx.io.stdout(`  Product   : ${meta.productRoot}`);
    ctx.io.stdout(`  Health    : ${report.health}`);
    ctx.io.stdout(`  日志      : ${report.handle.logFile}`);
    return report.health === 'UP' ? 0 : 1;
  } catch (e) {
    ctx.io.stderr(`重启失败: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

async function cmdList(ctx: Ctx, flags: Record<string, string | boolean>): Promise<number> {
  const rows = await collectInstanceRows(ctx.registry);
  if (flagBool(flags, 'json')) {
    ctx.io.stdout(JSON.stringify(rows, null, 2));
    return 0;
  }
  if (rows.length === 0) {
    ctx.io.stdout(`没有正在运行的 UniDataEngine 实例（可执行 ${ctx.prog} start 启动）`);
    return 0;
  }
  ctx.io.stdout(formatTable(rows));
  ctx.io.stdout(`\n共 ${rows.length} 个实例；* 为全局活跃实例（${ctx.prog} use <id|port> 切换）`);
  return 0;
}

async function cmdUse(ctx: Ctx, positionals: string[]): Promise<number> {
  const target = positionals[0];
  if (!target) {
    ctx.io.stderr(`错误: 用法 ${ctx.prog} use <id|port>\n${buildUsage(ctx.prog)}`);
    return 1;
  }
  if (positionals.length > 1) {
    ctx.io.stderr('错误: use 至多接受一个目标');
    return 1;
  }
  try {
    const meta = await ctx.registry.setActiveInstance(target);
    ctx.io.stdout(`活跃实例已切换: ${meta.id} (pid ${meta.pid})`);
    ctx.io.stdout(`  HTTP   : ${meta.serverUrl}`);
    ctx.io.stdout(`  Events : ${meta.wsUrl}`);
    return 0;
  } catch (e) {
    ctx.io.stderr(`${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

async function cmdStatus(ctx: Ctx, flags: Record<string, string | boolean>): Promise<number> {
  const snapshot = await getServerStatus(ctx.registry);
  if (flagBool(flags, 'json')) {
    if (!snapshot.activeRow) {
      ctx.io.stdout(JSON.stringify({ active: null, rows: snapshot.rows }, null, 2));
      return 1;
    }
    ctx.io.stdout(JSON.stringify(snapshot.activeRow, null, 2));
    return snapshot.activeRow.health === 'UP' ? 0 : 1;
  }
  if (!snapshot.activeRow) {
    ctx.io.stdout(`当前没有活跃的 UniDataEngine 实例（可执行 ${ctx.prog} start 或 ${ctx.prog} use <id|port>）`);
    return 1;
  }
  const r = snapshot.activeRow;
  ctx.io.stdout(`活跃实例: ${r.id}  [${r.health}]`);
  ctx.io.stdout(`  Services  : ${formatServices(r.services)}`);
  ctx.io.stdout(`  PID       : ${r.pid}`);
  ctx.io.stdout(`  HTTP      : ${r.serverUrl}`);
  ctx.io.stdout(`  Health    : ${r.serverUrl}/health`);
  ctx.io.stdout(`  Events    : ${r.wsUrl}`);
  ctx.io.stdout(`  Vault     : ${r.vaultRoot}`);
  if (r.materialsRoot) ctx.io.stdout(`  Materials : ${r.materialsRoot}`);
  if (r.workspaceRoot) ctx.io.stdout(`  Workspace : ${r.workspaceRoot}`);
  if (r.productRoot) ctx.io.stdout(`  Product   : ${r.productRoot}`);
  ctx.io.stdout(`  Host      : ${r.host}:${r.port}`);
  ctx.io.stdout(`  启动于    : ${r.startedAt}（运行 ${formatUptime(r.startedAt)}）`);
  ctx.io.stdout(`  版本      : ${r.version}`);
  return r.health === 'UP' ? 0 : 1;
}

async function cmdLogs(ctx: Ctx, flags: Record<string, string | boolean>, positionals: string[]): Promise<number> {
  if (positionals.length > 1) {
    ctx.io.stderr(`错误: logs 至多接受一个目标（id|port）\n${buildUsage(ctx.prog)}`);
    return 1;
  }
  let lineCount = 50;
  try {
    const parsed = flagNumber(flags, 'lines', 'n');
    if (parsed !== undefined) lineCount = parsed;
  } catch (e) {
    ctx.io.stderr(`错误: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
  if (lineCount < 0) {
    ctx.io.stderr(`错误: --lines/-n 必须为非负整数，实际收到 ${lineCount}`);
    return 1;
  }

  let logFile: string;
  try {
    const resolved = await resolveInstanceLogFile(positionals[0], ctx.registry);
    logFile = resolved.logFile;
  } catch (e) {
    ctx.io.stderr(`错误: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }

  const follow = flagBool(flags, 'follow', 'f');

  let offset = 0;
  try {
    const fh = await fs.open(logFile, 'r');
    try {
      const st = await fh.stat();
      offset = st.size;
      if (st.size > 0) {
        const buf = Buffer.allocUnsafe(st.size);
        await fh.read(buf, 0, st.size, 0);
        const content = buf.toString('utf8');
        const allLines = content.replace(/\r?\n$/, '').split(/\r?\n/);
        const tail = lineCount === 0 ? [] : allLines.slice(-lineCount);
        for (const line of tail) {
          ctx.io.stdout(line);
        }
      }
    } finally {
      await fh.close();
    }
  } catch (e) {
    ctx.io.stderr(`读取日志失败 (${logFile}): ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }

  if (!follow) {
    return 0;
  }

  // -f / --follow：基于 fs.watch + fs.watchFile 增量流式输出，响应 SIGINT/SIGTERM 优雅退出
  let partial = '';
  let draining = false;
  let drainAgain = false;

  const drain = async (): Promise<void> => {
    if (draining) {
      drainAgain = true;
      return;
    }
    draining = true;
    try {
      do {
        drainAgain = false;
        let st: fsSync.Stats;
        try {
          st = await fs.stat(logFile);
        } catch {
          break;
        }
        if (st.size < offset) {
          // 文件被截断或轮转
          offset = 0;
          partial = '';
        }
        if (st.size > offset) {
          const delta = st.size - offset;
          const buf = Buffer.allocUnsafe(delta);
          const fh = await fs.open(logFile, 'r');
          try {
            const { bytesRead } = await fh.read(buf, 0, delta, offset);
            offset += bytesRead;
            if (bytesRead > 0) {
              const chunk = partial + buf.subarray(0, bytesRead).toString('utf8');
              const parts = chunk.split(/\r?\n/);
              partial = parts.pop() ?? '';
              for (const line of parts) {
                ctx.io.stdout(line);
              }
            }
          } finally {
            await fh.close();
          }
        }
      } while (drainAgain);
    } finally {
      draining = false;
    }
  };

  return new Promise<number>((resolve) => {
    let closed = false;
    let fsWatcher: fsSync.FSWatcher | null = null;

    const cleanup = (): void => {
      if (closed) return;
      closed = true;
      fsSync.unwatchFile(logFile, onWatchFile);
      if (fsWatcher) {
        try {
          fsWatcher.close();
        } catch {
          // ignore
        }
      }
      process.off('SIGINT', onSignal);
      process.off('SIGTERM', onSignal);
      ctx.signal?.removeEventListener('abort', onSignal);
      if (partial.length > 0) {
        ctx.io.stdout(partial);
        partial = '';
      }
      resolve(0);
    };

    const onWatchFile = (): void => {
      if (!closed) void drain();
    };

    const onSignal = (): void => {
      cleanup();
    };

    if (ctx.signal?.aborted) {
      cleanup();
      return;
    }

    fsSync.watchFile(logFile, { interval: 150 }, onWatchFile);
    try {
      fsWatcher = fsSync.watch(logFile, () => {
        if (!closed) void drain();
      });
      fsWatcher.on('error', () => {
        // 回落由 watchFile 持续监听
      });
    } catch {
      // 部分文件系统不支持 fs.watch，仅使用 watchFile
    }

    process.once('SIGINT', onSignal);
    process.once('SIGTERM', onSignal);
    ctx.signal?.addEventListener('abort', onSignal, { once: true });
  });
}

// ---------- 运行态内核探查与调试命令 ----------

async function cmdHealth(ctx: Ctx, flags: Record<string, string | boolean>): Promise<number> {
  const conn = await requireConnection(ctx, flags);
  if (!conn) return 1;

  try {
    const res = await fetchHealth(conn.serverUrl, conn.token);
    if (flagBool(flags, 'json')) {
      ctx.io.stdout(
        JSON.stringify(
          {
            ...res.data,
            ok: res.ok,
            httpStatus: res.status,
            serverUrl: conn.serverUrl,
            latencyMs: res.latencyMs,
          },
          null,
          2
        )
      );
      return res.ok ? 0 : 1;
    }
    const service = typeof res.data.displayName === 'string' ? res.data.displayName
      : res.data.service === 'uniengine-gateway' || res.data.service === 'unigateway' ? 'UniGateway'
      : typeof res.data.service === 'string' ? res.data.service : '-';
    const version = typeof res.data.version === 'string' ? res.data.version : '-';
    const vaultRoot = typeof res.data.vaultRoot === 'string' ? res.data.vaultRoot : '-';
    const workspaceRoot = typeof res.data.workspaceRoot === 'string' ? res.data.workspaceRoot : undefined;
    const materialsRoot = typeof res.data.materialsRoot === 'string' ? res.data.materialsRoot : undefined;
    const productRoot = typeof res.data.productRoot === 'string' ? res.data.productRoot : undefined;
    const vaultName = typeof res.data.vaultName === 'string' && res.data.vaultName ? ` (${res.data.vaultName})` : '';
    const methods = typeof res.data.methods === 'number' ? String(res.data.methods) : '-';

    ctx.io.stdout(`Status    : ${res.ok ? 'OK' : 'FAIL'} (${service} v${version})`);
    if (res.data.services) ctx.io.stdout(`Services  : ${formatServices(res.data.services)}`);
    ctx.io.stdout(`URL       : ${conn.serverUrl}`);
    ctx.io.stdout(`Vault     : ${vaultRoot}${vaultName}`);
    if (materialsRoot) ctx.io.stdout(`Materials : ${materialsRoot}`);
    if (workspaceRoot) ctx.io.stdout(`Workspace : ${workspaceRoot}`);
    if (productRoot) ctx.io.stdout(`Product   : ${productRoot}`);
    ctx.io.stdout(`Methods   : ${methods}`);
    ctx.io.stdout(`Latency   : ${res.latencyMs} ms`);
    return res.ok ? 0 : 1;
  } catch (e) {
    ctx.io.stderr(`健康检查失败 (${conn.serverUrl}): ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

interface SyncPointersResult {
  rootPointerId?: string;
  dirsSynced?: number;
  filesSynced?: number;
  created?: number;
  updated?: number;
  healedRenames?: Array<{ pointerId?: string; from?: string; to?: string }>;
  removedAliases?: string[];
}

async function cmdSync(ctx: Ctx, flags: Record<string, string | boolean>): Promise<number> {
  const conn = await requireConnection(ctx, flags);
  if (!conn) return 1;

  try {
    const { result, durationMs } = await callGatewayRpc<SyncPointersResult>(
      conn.serverUrl,
      'vault',
      'syncPointers',
      {},
      conn.token
    );
    if (flagBool(flags, 'json')) {
      ctx.io.stdout(JSON.stringify(result, null, 2));
      return 0;
    }
    const healed = Array.isArray(result?.healedRenames) ? result.healedRenames : [];
    const removed = Array.isArray(result?.removedAliases) ? result.removedAliases : [];
    ctx.io.stdout(`Vault Pointer Sync 完成${durationMs !== undefined ? ` (${durationMs} ms)` : ''}`);
    if (result?.rootPointerId) ctx.io.stdout(`  Root Pointer  : ${result.rootPointerId}`);
    ctx.io.stdout(`  Dirs Synced   : ${result?.dirsSynced ?? 0}`);
    ctx.io.stdout(`  Files Synced  : ${result?.filesSynced ?? 0}`);
    ctx.io.stdout(`  Created       : ${result?.created ?? 0}`);
    ctx.io.stdout(`  Updated       : ${result?.updated ?? 0}`);
    ctx.io.stdout(`  Healed Renames: ${healed.length}`);
    ctx.io.stdout(`  Removed Alias : ${removed.length}`);
    for (const h of healed) {
      ctx.io.stdout(`    [rename] ${h.from ?? '?'} -> ${h.to ?? '?'}`);
    }
    return 0;
  } catch (e) {
    ctx.io.stderr(`同步失败: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

async function cmdCypher(ctx: Ctx, flags: Record<string, string | boolean>, positionals: string[]): Promise<number> {
  const query = positionals[0];
  if (!query) {
    ctx.io.stderr(`错误: 用法 ${ctx.prog} cypher "<query>" [--params '<json>'] [--json]`);
    return 1;
  }
  let params: Record<string, unknown>;
  try {
    params = parseJsonObjectArg(flagString(flags, 'params'), '--params');
  } catch (e) {
    ctx.io.stderr(`错误: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }

  const conn = await requireConnection(ctx, flags);
  if (!conn) return 1;

  try {
    const { result } = await callGatewayRpc<unknown>(
      conn.serverUrl,
      'pointer',
      'cypher',
      { query, params },
      conn.token
    );
    if (flagBool(flags, 'json')) {
      ctx.io.stdout(JSON.stringify(result, null, 2));
      return 0;
    }
    if (Array.isArray(result)) {
      ctx.io.stdout(formatAsciiTable(result));
    } else {
      ctx.io.stdout(JSON.stringify(result ?? null, null, 2));
    }
    return 0;
  } catch (e) {
    ctx.io.stderr(`Cypher 查询失败: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

async function cmdSql(ctx: Ctx, flags: Record<string, string | boolean>, positionals: string[]): Promise<number> {
  const query = positionals[0];
  if (!query) {
    ctx.io.stderr(`错误: 用法 ${ctx.prog} sql "<query>" [--params '<json>'] [--json]`);
    return 1;
  }
  let params: unknown;
  const rawParams = flagString(flags, 'params');
  if (rawParams !== undefined) {
    try {
      params = parseJsonArg(rawParams, '--params');
    } catch (e) {
      ctx.io.stderr(`错误: ${e instanceof Error ? e.message : String(e)}`);
      return 1;
    }
  }

  const conn = await requireConnection(ctx, flags);
  if (!conn) return 1;

  try {
    const rpcParams: Record<string, unknown> = { sql: query };
    if (params !== undefined) rpcParams.params = params;
    const { result } = await callGatewayRpc<unknown>(
      conn.serverUrl,
      'pointer',
      'sql',
      rpcParams,
      conn.token
    );
    if (flagBool(flags, 'json')) {
      ctx.io.stdout(JSON.stringify(result, null, 2));
      return 0;
    }
    if (Array.isArray(result)) {
      ctx.io.stdout(formatAsciiTable(result));
    } else {
      ctx.io.stdout(JSON.stringify(result ?? null, null, 2));
    }
    return 0;
  } catch (e) {
    ctx.io.stderr(`SQL 查询失败: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

async function cmdRpc(ctx: Ctx, flags: Record<string, string | boolean>, positionals: string[]): Promise<number> {
  const target = positionals[0];
  if (!target) {
    ctx.io.stderr(`错误: 用法 ${ctx.prog} rpc <ns>.<method> [jsonParams] [--json]`);
    return 1;
  }
  const dot = target.indexOf('.');
  if (dot <= 0 || dot === target.length - 1) {
    ctx.io.stderr(`错误: 方法名格式必须为 <ns>.<method>，实际收到: ${target}`);
    return 1;
  }
  const ns = target.slice(0, dot);
  const method = target.slice(dot + 1);

  let params: Record<string, unknown>;
  try {
    const rawParams = positionals[1] ?? flagString(flags, 'params');
    params = parseJsonObjectArg(rawParams, 'jsonParams');
  } catch (e) {
    ctx.io.stderr(`错误: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }

  const conn = await requireConnection(ctx, flags);
  if (!conn) return 1;

  try {
    const { result } = await callGatewayRpc<unknown>(conn.serverUrl, ns, method, params, conn.token);
    ctx.io.stdout(JSON.stringify(result ?? null, null, 2));
    return 0;
  } catch (e) {
    ctx.io.stderr(`RPC ${ns}.${method} 失败: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

interface CanonicalCliResult {
  kind: string;
  level: string;
  canonicalForm: unknown;
  canonicalJson: string;
  canonicalHash: string;
  stats: {
    objectCount: number;
    morphismCount: number;
  };
}

interface CompareCliResult {
  equivalent: boolean;
  hashA: string;
  hashB: string;
  resultA?: CanonicalCliResult;
  resultB?: CanonicalCliResult;
}

interface CategorizeCliResult {
  relPath: string;
  fileUri: string;
  filePointerId: string;
  canonical: CanonicalCliResult;
  nodeCount: number;
  edgeCount: number;
}

const VALID_CANONICAL_LEVELS = new Set(['L1', 'L2', 'L3']);

async function buildCanonicalizePayload(
  target: string,
  level?: string
): Promise<Record<string, unknown>> {
  const payload: Record<string, unknown> = {};
  if (level) payload.level = level;

  let isLocalFile = false;
  try {
    isLocalFile = fsSync.statSync(target).isFile();
  } catch {
    isLocalFile = false;
  }

  if (!isLocalFile) {
    payload.relPath = target;
    return payload;
  }

  const content = await fs.readFile(target, 'utf8');
  const ext = path.extname(target).toLowerCase();
  if (ext === '.md' || ext === '.markdown') {
    payload.kind = 'markdown';
    payload.content = content;
  } else if (ext === '.ts' || ext === '.tsx') {
    payload.kind = 'code';
    payload.language = 'ts';
    payload.content = content;
  } else if (ext === '.js' || ext === '.mjs' || ext === '.cjs' || ext === '.jsx') {
    payload.kind = 'code';
    payload.language = 'js';
    payload.content = content;
  } else if (ext === '.um' || ext === '.olook' || ext === '.mmd' || ext === '.mermaid') {
    payload.kind = 'unimap';
    payload.content = content;
  } else if (ext === '.json') {
    try {
      const parsed = JSON.parse(content) as unknown;
      payload.input = parsed;
      if (Array.isArray(parsed)) {
        payload.kind = 'unicards';
      } else if (
        parsed &&
        typeof parsed === 'object' &&
        Array.isArray((parsed as { objects?: unknown }).objects) &&
        Array.isArray((parsed as { morphisms?: unknown }).morphisms)
      ) {
        payload.kind = 'quiver';
      } else {
        payload.kind = 'unimap';
      }
    } catch {
      payload.kind = 'auto';
      payload.content = content;
    }
  } else {
    payload.kind = 'auto';
    payload.content = content;
  }
  return payload;
}

async function cmdCanonical(
  ctx: Ctx,
  flags: Record<string, string | boolean>,
  positionals: string[]
): Promise<number> {
  const fileA = positionals[0];
  const fileB = positionals[1];
  if (!fileA || positionals.length > 2) {
    ctx.io.stderr(`错误: 用法 ${ctx.prog} canonical <fileA> [fileB] [--level L1|L2|L3] [--json]`);
    return 1;
  }

  const level = flagString(flags, 'level');
  if (level !== undefined && !VALID_CANONICAL_LEVELS.has(level)) {
    ctx.io.stderr(`错误: --level 仅支持 L1|L2|L3，实际收到: ${level}`);
    return 1;
  }

  const conn = await requireConnection(ctx, flags);
  if (!conn) return 1;

  const asJson = flagBool(flags, 'json');
  try {
    const payloadA = await buildCanonicalizePayload(fileA, level);
    const { result: resA } = await callGatewayRpc<CanonicalCliResult>(
      conn.serverUrl,
      'pointer',
      'canonicalize',
      payloadA,
      conn.token
    );

    if (!fileB) {
      if (asJson) {
        ctx.io.stdout(JSON.stringify(resA, null, 2));
        return 0;
      }
      ctx.io.stdout(`Kind          : ${resA.kind}`);
      ctx.io.stdout(`Level         : ${resA.level}`);
      ctx.io.stdout(`CanonicalHash : ${resA.canonicalHash}`);
      ctx.io.stdout(`Objects       : ${resA.stats.objectCount}`);
      ctx.io.stdout(`Morphisms     : ${resA.stats.morphismCount}`);
      const preview =
        resA.canonicalJson.length > 160
          ? `${resA.canonicalJson.slice(0, 160)}...`
          : resA.canonicalJson;
      ctx.io.stdout(`CanonicalForm : ${preview}`);
      return 0;
    }

    const payloadB = await buildCanonicalizePayload(fileB, level);
    const { result: resB } = await callGatewayRpc<CanonicalCliResult>(
      conn.serverUrl,
      'pointer',
      'canonicalize',
      payloadB,
      conn.token
    );
    const { result: cmp } = await callGatewayRpc<CompareCliResult>(
      conn.serverUrl,
      'pointer',
      'compareCanonical',
      { a: resA, b: resB },
      conn.token
    );

    if (asJson) {
      ctx.io.stdout(
        JSON.stringify(
          {
            equivalent: cmp.equivalent,
            hashA: cmp.hashA,
            hashB: cmp.hashB,
            resultA: resA,
            resultB: resB,
          },
          null,
          2
        )
      );
      return 0;
    }

    ctx.io.stdout(`Result        : ${cmp.equivalent ? 'EQUIVALENT' : 'DIFFERENT'}`);
    ctx.io.stdout(`File A        : ${fileA} (${resA.kind}/${resA.level})`);
    ctx.io.stdout(`Hash A        : ${cmp.hashA}`);
    ctx.io.stdout(`File B        : ${fileB} (${resB.kind}/${resB.level})`);
    ctx.io.stdout(`Hash B        : ${cmp.hashB}`);
    return 0;
  } catch (e) {
    ctx.io.stderr(`canonical 执行失败: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

async function cmdCategorize(
  ctx: Ctx,
  flags: Record<string, string | boolean>,
  positionals: string[]
): Promise<number> {
  const relPath = positionals[0];
  if (!relPath || positionals.length > 1) {
    ctx.io.stderr(`错误: 用法 ${ctx.prog} categorize <vaultRelPath> [--level L1|L2|L3] [--json]`);
    return 1;
  }

  const level = flagString(flags, 'level');
  if (level !== undefined && !VALID_CANONICAL_LEVELS.has(level)) {
    ctx.io.stderr(`错误: --level 仅支持 L1|L2|L3，实际收到: ${level}`);
    return 1;
  }

  const conn = await requireConnection(ctx, flags);
  if (!conn) return 1;

  const asJson = flagBool(flags, 'json');
  try {
    const rpcParams: Record<string, unknown> = { relPath };
    if (level) rpcParams.level = level;

    const { result } = await callGatewayRpc<CategorizeCliResult>(
      conn.serverUrl,
      'vault',
      'categorizeFile',
      rpcParams,
      conn.token
    );

    if (asJson) {
      ctx.io.stdout(JSON.stringify(result, null, 2));
      return 0;
    }
    ctx.io.stdout(`File          : ${result.relPath} (${result.fileUri})`);
    ctx.io.stdout(`Pointer ID    : ${result.filePointerId}`);
    ctx.io.stdout(`Kind / Level  : ${result.canonical.kind} / ${result.canonical.level}`);
    ctx.io.stdout(`CanonicalHash : ${result.canonical.canonicalHash}`);
    ctx.io.stdout(`Nodes / Edges : ${result.nodeCount} / ${result.edgeCount}`);
    return 0;
  } catch (e) {
    ctx.io.stderr(`categorize 执行失败: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

// ---------- Polymorphic Projection & Product Export 命令 ----------

const VALID_PROJECTIONS = new Set([
  'badge',
  'card',
  'tree',
  'table',
  'code',
  'citation',
  'graph',
  'cards',
  'markdown',
]);

const VALID_BAKE_FORMATS = new Set(['markdown', 'mermaid', 'json', 'html']);

interface ProjectCliResult {
  pointerId: string;
  kind: string;
  label: string;
  canonicalHash: string | null;
  projection: string;
  availableProjections: string[];
  summaryText: string;
  markdown: string;
  payload: Record<string, unknown>;
}

interface BakeCliResult {
  content: string;
  outRelPath: string;
  absPath: string;
  manifest: {
    workspaceRoot: string;
    productRoot: string;
    outRelPath: string;
    absPath: string;
    format: string;
    sourceType: string;
    sourceId: string;
    canonicalHash: string | null;
    resolvedRefsCount: number;
    bakedAt: number;
    contentHash: string;
  };
}

interface ProductInfoCliResult {
  workspaceRoot: string;
  vaultRoot: string;
  productRoot: string;
  exists: boolean;
  artifactCount: number;
}

interface ProductListCliEntry {
  name: string;
  relPath: string;
  type: 'dir' | 'file';
  size?: number;
  mtimeMs?: number;
}

async function cmdProject(
  ctx: Ctx,
  flags: Record<string, string | boolean>,
  positionals: string[]
): Promise<number> {
  const idOrAlias = positionals[0];
  const projection = positionals[1];
  if (!idOrAlias || positionals.length > 2) {
    ctx.io.stderr(`错误: 用法 ${ctx.prog} project <idOrAlias> [projection] [--params '<json>'] [--json]`);
    return 1;
  }
  if (projection !== undefined && !VALID_PROJECTIONS.has(projection)) {
    ctx.io.stderr(
      `错误: projection 仅支持 ${Array.from(VALID_PROJECTIONS).join('|')}，实际收到: ${projection}`
    );
    return 1;
  }

  let params: Record<string, unknown>;
  try {
    params = parseJsonObjectArg(flagString(flags, 'params'), '--params');
  } catch (e) {
    ctx.io.stderr(`错误: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }

  const conn = await requireConnection(ctx, flags);
  if (!conn) return 1;

  try {
    const rpcParams: Record<string, unknown> = { idOrAlias, params };
    if (projection) rpcParams.projection = projection;
    const { result } = await callGatewayRpc<ProjectCliResult>(
      conn.serverUrl,
      'pointer',
      'project',
      rpcParams,
      conn.token
    );
    if (flagBool(flags, 'json')) {
      ctx.io.stdout(JSON.stringify(result, null, 2));
      return 0;
    }
    ctx.io.stdout(`Pointer    : ${result.pointerId} (${result.kind})`);
    ctx.io.stdout(`Label      : ${result.label}`);
    ctx.io.stdout(`Projection : ${result.projection} (available: ${result.availableProjections.join(', ')})`);
    ctx.io.stdout(`Summary    : ${result.summaryText}`);
    ctx.io.stdout('');
    ctx.io.stdout(result.markdown);
    return 0;
  } catch (e) {
    ctx.io.stderr(`project 执行失败: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

async function cmdBake(
  ctx: Ctx,
  flags: Record<string, string | boolean>,
  positionals: string[]
): Promise<number> {
  const target = positionals[0];
  if (!target || positionals.length > 1) {
    ctx.io.stderr(
      `错误: 用法 ${ctx.prog} bake <target> [--type pointer|unimap_file|workspace_file] [--format markdown|mermaid|json|html] [--out <relPath>] [--projection <mode>] [--refresh-bindings] [--strict] [--manifest] [--json]`
    );
    return 1;
  }

  const explicitType = flagString(flags, 'type');
  if (
    explicitType !== undefined &&
    explicitType !== 'pointer' &&
    explicitType !== 'unimap_file' &&
    explicitType !== 'workspace_file'
  ) {
    ctx.io.stderr(`错误: --type 仅支持 pointer|unimap_file|workspace_file，实际收到: ${explicitType}`);
    return 1;
  }
  const isPointerRef = /^(ptr:|vault:\/\/|doi:|arxiv:|unipapers:\/\/)/i.test(target);
  const targetType: 'pointer' | 'unimap_file' | 'workspace_file' =
    (explicitType as 'pointer' | 'unimap_file' | 'workspace_file' | undefined) ??
    (!isPointerRef && /\.(um|olook|mmd|mermaid)$/i.test(target)
      ? 'unimap_file'
      : !isPointerRef && /\.(md|markdown|ts|tsx|js|mjs|cjs|tex|txt|udoc)$/i.test(target)
        ? 'workspace_file'
        : 'pointer');

  const format = flagString(flags, 'format');
  if (format !== undefined && !VALID_BAKE_FORMATS.has(format)) {
    ctx.io.stderr(`错误: --format 仅支持 markdown|mermaid|json|html，实际收到: ${format}`);
    return 1;
  }

  const projection = flagString(flags, 'projection');
  if (projection !== undefined && !VALID_PROJECTIONS.has(projection)) {
    ctx.io.stderr(
      `错误: --projection 仅支持 ${Array.from(VALID_PROJECTIONS).join('|')}，实际收到: ${projection}`
    );
    return 1;
  }

  const outRelPath = flagString(flags, 'out');
  const writeManifest = flagBool(flags, 'manifest');
  const strict = flagBool(flags, 'strict');
  const refreshBindings = flagBool(flags, 'refresh-bindings');
  const stripUniditMarkers = flagBool(flags, 'keep-unidit-markers') ? false : undefined;

  const conn = await requireConnection(ctx, flags);
  if (!conn) return 1;

  try {
    const rpcParams: Record<string, unknown> = {
      targetType,
      target,
      writeManifest,
      strict,
      refreshBindings,
    };
    if (stripUniditMarkers !== undefined) rpcParams.stripUniditMarkers = stripUniditMarkers;
    if (format) rpcParams.format = format;
    if (outRelPath) rpcParams.outRelPath = outRelPath;
    if (projection) rpcParams.projection = projection;

    const { result } = await callGatewayRpc<BakeCliResult>(
      conn.serverUrl,
      'product',
      'bake',
      rpcParams,
      conn.token
    );
    if (flagBool(flags, 'json')) {
      ctx.io.stdout(JSON.stringify(result, null, 2));
      return 0;
    }
    ctx.io.stdout(`Baked       : ${result.outRelPath}`);
    ctx.io.stdout(`AbsPath     : ${result.absPath}`);
    ctx.io.stdout(`Format      : ${result.manifest.format}`);
    ctx.io.stdout(`Source      : ${result.manifest.sourceType} (${result.manifest.sourceId})`);
    ctx.io.stdout(`ResolvedRefs: ${result.manifest.resolvedRefsCount}`);
    ctx.io.stdout(`ContentHash : ${result.manifest.contentHash}`);
    return 0;
  } catch (e) {
    ctx.io.stderr(`bake 执行失败: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

async function cmdProducts(
  ctx: Ctx,
  flags: Record<string, string | boolean>,
  positionals: string[]
): Promise<number> {
  const sub = positionals[0] ?? 'info';
  const relDir = positionals[1] ?? '';
  if (positionals.length > 2 || (sub !== 'info' && sub !== 'list')) {
    ctx.io.stderr(`错误: 用法 ${ctx.prog} products [info|list [relDir]] [--json]`);
    return 1;
  }

  const conn = await requireConnection(ctx, flags);
  if (!conn) return 1;

  const asJson = flagBool(flags, 'json');
  try {
    if (sub === 'info') {
      const { result } = await callGatewayRpc<ProductInfoCliResult>(
        conn.serverUrl,
        'product',
        'info',
        {},
        conn.token
      );
      if (asJson) {
        ctx.io.stdout(JSON.stringify(result, null, 2));
        return 0;
      }
      ctx.io.stdout(`Workspace     : ${result.workspaceRoot}`);
      ctx.io.stdout(`ProductRoot   : ${result.productRoot}`);
      ctx.io.stdout(`Exists        : ${result.exists}`);
      ctx.io.stdout(`ArtifactCount : ${result.artifactCount}`);
      return 0;
    }

    const { result } = await callGatewayRpc<ProductListCliEntry[]>(
      conn.serverUrl,
      'product',
      'list',
      { relDir },
      conn.token
    );
    if (asJson) {
      ctx.io.stdout(JSON.stringify(result, null, 2));
      return 0;
    }
    ctx.io.stdout(formatAsciiTable(result));
    return 0;
  } catch (e) {
    ctx.io.stderr(`products ${sub} 失败: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

// ---------- Meta (PID 0 / SessionMetaEngine) 命令 ----------

interface Pid0TreeEntry {
  slotId: string;
  name: string;
  parentSlotId?: string;
  status: string;
  activeEpochNumber: number;
  modelId: string;
  restartCountInWindow: number;
  maxRestarts: number;
}

interface Pid0StatusPayload {
  healthy: boolean;
  mode: string;
  runtimeProfile: string;
  totalSlots: number;
  activeSlots: number;
  idleSlots: number;
  crashedSlots: number;
  terminatedSlots: number;
  totalEpochs: number;
  crashedSlotIds: string[];
  supervisionTree: Pid0TreeEntry[];
}

interface MetaSlotSummaryPayload {
  slot: {
    slotId: string;
    name: string;
    parentSlotId?: string;
    status: string;
  };
  activeEpoch: {
    epochId: string;
    epochNumber: number;
    spec?: {
      model?: {
        provider?: string;
        modelId?: string;
      };
    };
  };
  epochCount: number;
  archivedEpochCount: number;
  childSlotIds: string[];
}

const VALID_URGENCIES = new Set(['immediate', 'step', 'turn']);
const VALID_REPAIR_ACTIONS = new Set(['recover', 'rollback', 'reset_env']);

async function cmdMeta(ctx: Ctx, flags: Record<string, string | boolean>, positionals: string[]): Promise<number> {
  const sub = positionals[0] ?? 'status';
  const rest = positionals.slice(1);
  const asJson = flagBool(flags, 'json');

  const conn = await requireConnection(ctx, flags);
  if (!conn) return 1;

  try {
    switch (sub) {
      case 'status': {
        const { result } = await callGatewayRpc<Pid0StatusPayload>(
          conn.serverUrl,
          'agents',
          'metaPid0Status',
          {},
          conn.token
        );
        if (asJson) {
          ctx.io.stdout(JSON.stringify(result, null, 2));
          return result.healthy ? 0 : 1;
        }
        ctx.io.stdout(`PID 0 Status : ${result.healthy ? 'HEALTHY' : 'DEGRADED'} (${result.mode})`);
        ctx.io.stdout(`Profile      : ${result.runtimeProfile}`);
        ctx.io.stdout(
          `Slots        : total=${result.totalSlots} active=${result.activeSlots} idle=${result.idleSlots} crashed=${result.crashedSlots} terminated=${result.terminatedSlots}`
        );
        ctx.io.stdout(`Epochs       : ${result.totalEpochs}`);
        if (Array.isArray(result.crashedSlotIds) && result.crashedSlotIds.length > 0) {
          ctx.io.stdout(`Crashed IDs  : ${result.crashedSlotIds.join(', ')}`);
        }
        const tree = Array.isArray(result.supervisionTree) ? result.supervisionTree : [];
        ctx.io.stdout(`Supervision Tree (${tree.length}):`);
        const lines = renderSupervisionTreeLines(
          tree.map((entry) => ({
            slotId: entry.slotId,
            parentSlotId: entry.parentSlotId,
            label: `[${entry.status}] ${entry.name} (${entry.slotId})  Epoch #${entry.activeEpochNumber}  model=${entry.modelId}  restarts=${entry.restartCountInWindow}/${entry.maxRestarts}`,
          }))
        );
        for (const line of lines) ctx.io.stdout(line);
        return result.healthy ? 0 : 1;
      }

      case 'slots': {
        const { result } = await callGatewayRpc<{ slots: MetaSlotSummaryPayload[] }>(
          conn.serverUrl,
          'agents',
          'metaListSlots',
          {},
          conn.token
        );
        if (asJson) {
          ctx.io.stdout(JSON.stringify(result, null, 2));
          return 0;
        }
        const slots = Array.isArray(result?.slots) ? result.slots : [];
        if (slots.length === 0) {
          ctx.io.stdout('(0 slots)');
          return 0;
        }
        ctx.io.stdout(`Supervision Tree (${slots.length} ${slots.length === 1 ? 'slot' : 'slots'}):`);
        const lines = renderSupervisionTreeLines(
          slots.map((item) => {
            const m = item.activeEpoch?.spec?.model;
            const modelText = m?.provider && m?.modelId ? `${m.provider}/${m.modelId}` : (m?.modelId ?? '-');
            return {
              slotId: item.slot.slotId,
              parentSlotId: item.slot.parentSlotId,
              label: `[${item.slot.status}] ${item.slot.name} (${item.slot.slotId})  Epoch #${item.activeEpoch?.epochNumber ?? 1}  model=${modelText}`,
            };
          })
        );
        for (const line of lines) ctx.io.stdout(line);
        return 0;
      }

      case 'spawn': {
        const name = rest[0];
        if (!name) {
          ctx.io.stderr(`错误: 用法 ${ctx.prog} meta spawn <name> [--parent <slotId>] [--model <modelId>]`);
          return 1;
        }
        const parentSlotId = flagString(flags, 'parent');
        const modelArg = flagString(flags, 'model');
        const params: Record<string, unknown> = { name };
        if (parentSlotId) params.parentSlotId = parentSlotId;
        if (modelArg) {
          const slash = modelArg.indexOf('/');
          if (slash > 0 && slash < modelArg.length - 1) {
            params.spec = {
              model: {
                provider: modelArg.slice(0, slash),
                modelId: modelArg.slice(slash + 1),
              },
            };
          } else {
            params.spec = { model: { modelId: modelArg } };
          }
        }
        const { result } = await callGatewayRpc<{
          slot: { slotId: string; name: string; status: string; parentSlotId?: string };
          epoch: { epochId: string; epochNumber: number; spec?: { model?: { provider?: string; modelId?: string } } };
        }>(conn.serverUrl, 'agents', 'metaSpawnSlot', params, conn.token);
        if (asJson) {
          ctx.io.stdout(JSON.stringify(result, null, 2));
          return 0;
        }
        const m = result.epoch?.spec?.model;
        const modelText = m?.provider && m?.modelId ? `${m.provider}/${m.modelId}` : (m?.modelId ?? '-');
        ctx.io.stdout(`Slot 已派生: ${result.slot.name} (${result.slot.slotId})`);
        ctx.io.stdout(`  Status : ${result.slot.status}`);
        ctx.io.stdout(`  Epoch  : #${result.epoch.epochNumber} (${result.epoch.epochId})`);
        ctx.io.stdout(`  Model  : ${modelText}`);
        if (result.slot.parentSlotId) ctx.io.stdout(`  Parent : ${result.slot.parentSlotId}`);
        return 0;
      }

      case 'stop': {
        const slotId = rest[0];
        if (!slotId) {
          ctx.io.stderr(`错误: 用法 ${ctx.prog} meta stop <slotId> [--urgency immediate|step|turn]`);
          return 1;
        }
        const urgency = flagString(flags, 'urgency');
        if (urgency !== undefined && !VALID_URGENCIES.has(urgency)) {
          ctx.io.stderr(`错误: --urgency 仅支持 immediate|step|turn，实际收到: ${urgency}`);
          return 1;
        }
        const reason = flagString(flags, 'reason');
        const params: Record<string, unknown> = { slotId };
        if (urgency) params.urgency = urgency;
        if (reason) params.reason = reason;

        const { result } = await callGatewayRpc<{
          slotId: string;
          urgency: string;
          wasRunning: boolean;
          status: string;
        }>(conn.serverUrl, 'agents', 'metaStop', params, conn.token);
        if (asJson) {
          ctx.io.stdout(JSON.stringify(result, null, 2));
          return 0;
        }
        ctx.io.stdout(`Slot 停止请求已执行: ${result.slotId}`);
        ctx.io.stdout(`  Status     : ${result.status}`);
        ctx.io.stdout(`  Urgency    : ${result.urgency}`);
        ctx.io.stdout(`  WasRunning : ${result.wasRunning}`);
        return 0;
      }

      case 'repair': {
        const slotId = rest[0];
        if (!slotId) {
          ctx.io.stderr(`错误: 用法 ${ctx.prog} meta repair <slotId> [--action recover|rollback|reset_env]`);
          return 1;
        }
        const action = flagString(flags, 'action');
        if (action !== undefined && !VALID_REPAIR_ACTIONS.has(action)) {
          ctx.io.stderr(`错误: --action 仅支持 recover|rollback|reset_env，实际收到: ${action}`);
          return 1;
        }
        const reason = flagString(flags, 'reason');
        const params: Record<string, unknown> = { slotId };
        if (action) params.action = action;
        if (reason) params.reason = reason;

        const { result } = await callGatewayRpc<{
          ok: boolean;
          slotId: string;
          action: string;
          rolledBackToEpochId?: string;
          slot?: { status?: string };
          activeEpoch?: { epochId?: string; epochNumber?: number };
        }>(conn.serverUrl, 'agents', 'metaPid0Repair', params, conn.token);
        if (asJson) {
          ctx.io.stdout(JSON.stringify(result, null, 2));
          return result.ok ? 0 : 1;
        }
        ctx.io.stdout(`PID 0 修复${result.ok ? '成功' : '失败'}: ${result.slotId}`);
        ctx.io.stdout(`  Action : ${result.action}`);
        if (result.slot?.status) ctx.io.stdout(`  Status : ${result.slot.status}`);
        if (result.activeEpoch?.epochNumber !== undefined) {
          ctx.io.stdout(`  Epoch  : #${result.activeEpoch.epochNumber} (${result.activeEpoch.epochId ?? '-'})`);
        }
        if (result.rolledBackToEpochId) {
          ctx.io.stdout(`  Rolled : ${result.rolledBackToEpochId}`);
        }
        return result.ok ? 0 : 1;
      }

      default:
        ctx.io.stderr(`未知 meta 子命令: ${sub}（支持 status|slots|spawn|stop|repair）`);
        return 1;
    }
  } catch (e) {
    ctx.io.stderr(`meta ${sub} 失败: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

function buildAgentUsage(prog: string): string {
  return `${prog} agent - @deepseek-ai/dsh 微内核、监督树与会话元操作

用法:
  ${prog} agent dsh-info [--json]     ${prog} dsh status 的别名（DSH 微内核引擎、版本、profile 与双槽状态）
  ${prog} agent tree [--um] [--json]  展示监督树（传入 --um 导出 2 空格缩进 .um 大纲文本）
  ${prog} agent sessions [--query <q>] [--archived] [--limit <n>] [--cursor <c>] [--json]
                                      浏览会话数据库（支持搜索、归档切换与分页）
  ${prog} agent trim <slotId> [--until <messageId> | --drop-from <id> --drop-to <id>] [--reason <r>] [--json]
                                      无损剪裁会话（生成新 Epoch 并通过 SUPERSEDES 保留旧 Epoch）
  ${prog} agent compact <slotId> [--from <id>] [--to <id>] [--strategy <agentic|pointer_fold|identity>] [--instruction <t>] [--dry-run] [--json]
                                      对指定区间或整会话执行压缩（支持 --dry-run 预览摘要）
  ${prog} agent fork-at <slotId> <messageId> [--name <name>] [--epoch <epochId>] [--strategy <identity|agentic|pointer_fold>] [--json]
                                      从任意消息位置分叉出新会话
  ${prog} agent help                  显示本帮助

DSH 内核管理（安装/更新/回滚/预设/插件/技能/本地透传）见: ${prog} dsh help`;
}

async function cmdAgent(
  ctx: Ctx,
  flags: Record<string, string | boolean>,
  positionals: string[]
): Promise<number> {
  const sub = positionals[0];
  const asJson = flagBool(flags, 'json');

  if (!sub || sub === 'help') {
    ctx.io.stdout(buildAgentUsage(ctx.prog));
    return 0;
  }

  if (sub === 'dsh-info') {
    // 别名：等价于 `${ctx.prog} dsh status`
    return cmdDsh(ctx, flags, ['status']);
  }

  const supportedSubs = new Set(['tree', 'sessions', 'trim', 'compact', 'fork-at']);
  if (!supportedSubs.has(sub)) {
    ctx.io.stderr(`未知 agent 子命令: ${sub}（支持 dsh-info|tree|sessions|trim|compact|fork-at|help）`);
    return 1;
  }

  const conn = await requireConnection(ctx, flags);
  if (!conn) return 1;

  try {
    if (sub === 'sessions') {
      const params: Record<string, unknown> = {
        includeArchived: flagBool(flags, 'archived'),
      };
      const query = flagString(flags, 'query');
      if (query) params.query = query;
      const limitStr = flagString(flags, 'limit');
      if (limitStr) {
        const parsed = Number.parseInt(limitStr, 10);
        if (Number.isFinite(parsed) && parsed > 0) params.limit = parsed;
      }
      const cursor = flagString(flags, 'cursor');
      if (cursor) params.cursor = cursor;

      const { result } = await callGatewayRpc<{
        sessions: Array<{
          slotId: string;
          name: string;
          depth: number;
          status: string;
          archived: boolean;
          activeEpochNumber: number;
          messageCount: number;
          totalTokensEstimate: number;
          modelLabel: string;
          lastMessagePreview: string;
        }>;
        total: number;
        nextCursor: string | null;
      }>(conn.serverUrl, 'agents.sessions', 'list', params, conn.token);

      if (asJson) {
        ctx.io.stdout(JSON.stringify(result, null, 2));
        return 0;
      }
      const list = Array.isArray(result?.sessions) ? result.sessions : [];
      if (list.length === 0) {
        ctx.io.stdout('(0 sessions)');
        return 0;
      }
      ctx.io.stdout(`Sessions (${list.length}/${result.total}):`);
      for (const s of list) {
        const indent = '  '.repeat(Math.max(0, s.depth || 0));
        const preview = s.lastMessagePreview ? ` | ${s.lastMessagePreview}` : '';
        ctx.io.stdout(
          `${indent}[${s.status}${s.archived ? '/ARCHIVED' : ''}] ${s.name} (${s.slotId})  Ep#${s.activeEpochNumber}  ${s.messageCount} msgs (~${s.totalTokensEstimate} tok)  ${s.modelLabel}${preview}`
        );
      }
      if (result.nextCursor) {
        ctx.io.stdout(`nextCursor=${result.nextCursor}`);
      }
      return 0;
    }

    if (sub === 'trim') {
      const slotId = positionals[1];
      if (!slotId) {
        ctx.io.stderr(`错误: 用法 ${ctx.prog} agent trim <slotId> [--until <messageId> | --drop-from <id> --drop-to <id>]`);
        return 1;
      }
      const untilId = flagString(flags, 'until');
      const dropFrom = flagString(flags, 'drop-from');
      const dropTo = flagString(flags, 'drop-to');
      if (!untilId && !(dropFrom && dropTo)) {
        ctx.io.stderr('错误: trim 需要指定 --until <messageId> 或同时指定 --drop-from <id> --drop-to <id>');
        return 1;
      }
      const params: Record<string, unknown> = { slotId };
      if (untilId) params.keepUntilMessageId = untilId;
      if (dropFrom && dropTo) params.dropRange = { fromId: dropFrom, toId: dropTo };
      const reason = flagString(flags, 'reason');
      if (reason) params.reason = reason;

      const { result } = await callGatewayRpc<{
        slot: { slotId: string; name: string };
        activeEpoch: { epochId: string; epochNumber: number };
        keptCount: number;
        droppedCount: number;
        tokensBefore: number;
        tokensAfter: number;
      }>(conn.serverUrl, 'agents', 'metaTrim', params, conn.token);

      if (asJson) {
        ctx.io.stdout(JSON.stringify(result, null, 2));
        return 0;
      }
      ctx.io.stdout(
        `Trimmed ${result.slot.name} (${result.slot.slotId}) -> Epoch #${result.activeEpoch.epochNumber} (kept=${result.keptCount}, dropped=${result.droppedCount}, tokens ${result.tokensBefore} -> ${result.tokensAfter})`
      );
      return 0;
    }

    if (sub === 'compact') {
      const slotId = positionals[1];
      if (!slotId) {
        ctx.io.stderr(`错误: 用法 ${ctx.prog} agent compact <slotId> [--from <id>] [--to <id>] [--strategy <agentic|pointer_fold|identity>] [--instruction <text>] [--dry-run]`);
        return 1;
      }
      const params: Record<string, unknown> = {
        slotId,
        dryRun: flagBool(flags, 'dry-run'),
      };
      const fromId = flagString(flags, 'from');
      if (fromId) params.fromId = fromId;
      const toId = flagString(flags, 'to');
      if (toId) params.toId = toId;
      const strategy = flagString(flags, 'strategy');
      if (strategy) params.strategy = strategy;
      const instruction = flagString(flags, 'instruction');
      if (instruction) params.instruction = instruction;

      const { result } = await callGatewayRpc<{
        slotId: string;
        strategy: string;
        dryRun: boolean;
        summary: string;
        compactedCount: number;
        tokensBefore: number;
        tokensAfter: number;
        activeEpoch?: { epochId: string; epochNumber: number };
      }>(conn.serverUrl, 'agents', 'metaCompactRange', params, conn.token);

      if (asJson) {
        ctx.io.stdout(JSON.stringify(result, null, 2));
        return 0;
      }
      const prefix = result.dryRun ? '[DRY-RUN] ' : '';
      const epInfo = result.activeEpoch ? ` -> Epoch #${result.activeEpoch.epochNumber}` : '';
      ctx.io.stdout(
        `${prefix}Compacted ${result.slotId}${epInfo} (strategy=${result.strategy}, count=${result.compactedCount}, tokens ${result.tokensBefore} -> ${result.tokensAfter})`
      );
      ctx.io.stdout(`Summary: ${result.summary}`);
      return 0;
    }

    if (sub === 'fork-at') {
      const slotId = positionals[1];
      const messageId = positionals[2];
      if (!slotId || !messageId) {
        ctx.io.stderr(`错误: 用法 ${ctx.prog} agent fork-at <slotId> <messageId> [--name <name>] [--epoch <epochId>] [--strategy <identity|agentic|pointer_fold>]`);
        return 1;
      }
      const params: Record<string, unknown> = { slotId, messageId };
      const name = flagString(flags, 'name');
      if (name) params.name = name;
      const epochId = flagString(flags, 'epoch');
      if (epochId) params.epochId = epochId;
      const strategy = flagString(flags, 'strategy');
      if (strategy) params.compactStrategy = strategy;

      const { result } = await callGatewayRpc<{
        slot: { slotId: string; name: string };
        epoch: { epochId: string; epochNumber: number };
        forkedAtMessageId: string;
        keptMessageCount: number;
      }>(conn.serverUrl, 'agents', 'metaForkAt', params, conn.token);

      if (asJson) {
        ctx.io.stdout(JSON.stringify(result, null, 2));
        return 0;
      }
      ctx.io.stdout(
        `Forked -> ${result.slot.name} (${result.slot.slotId}, Epoch #${result.epoch.epochNumber}, kept=${result.keptMessageCount}, at=${result.forkedAtMessageId})`
      );
      return 0;
    }

    // sub === 'tree'
    if (flagBool(flags, 'um')) {
      const { result } = await callGatewayRpc<{ umText: string; slotCount: number }>(
        conn.serverUrl,
        'agents.meta',
        'exportSupervisionUm',
        {},
        conn.token
      );
      if (asJson) {
        ctx.io.stdout(JSON.stringify(result, null, 2));
        return 0;
      }
      ctx.io.stdout(result.umText ? result.umText : '(empty supervision tree)');
      return 0;
    }

    const { result } = await callGatewayRpc<{ slots: MetaSlotSummaryPayload[] }>(
      conn.serverUrl,
      'agents',
      'metaListSlots',
      {},
      conn.token
    );
    if (asJson) {
      ctx.io.stdout(JSON.stringify(result, null, 2));
      return 0;
    }
    const slots = Array.isArray(result?.slots) ? result.slots : [];
    if (slots.length === 0) {
      ctx.io.stdout('(0 slots)');
      return 0;
    }
    ctx.io.stdout(`Supervision Tree (${slots.length} ${slots.length === 1 ? 'slot' : 'slots'}):`);
    const lines = renderSupervisionTreeLines(
      slots.map((item) => {
        const m = item.activeEpoch?.spec?.model;
        const modelText =
          m?.provider && m?.modelId ? `${m.provider}/${m.modelId}` : (m?.modelId ?? '-');
        return {
          slotId: item.slot.slotId,
          parentSlotId: item.slot.parentSlotId,
          label: `[${item.slot.status}] ${item.slot.name} (${item.slot.slotId})  Epoch #${item.activeEpoch?.epochNumber ?? 1}  model=${modelText}`,
        };
      })
    );
    for (const line of lines) ctx.io.stdout(line);
    return 0;
  } catch (e) {
    ctx.io.stderr(`agent ${sub} 失败: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

// ---------- UniSearch 研究浏览器与可观测检索命令 ----------

async function cmdSearch(
  ctx: Ctx,
  flags: Record<string, string | boolean>,
  positionals: string[]
): Promise<number> {
  const sub = positionals[0];
  const rest = positionals.slice(1);
  const asJson = flagBool(flags, 'json');

  if (!sub || !['health', 'query', 'fetch', 'events', 'clip', 'cdp'].includes(sub)) {
    ctx.io.stderr(
      `Usage: ${ctx.prog} search <health|query|fetch|events|clip|cdp> [args...] [--actor agent|user] [--agent <slotId>] [--json]`
    );
    return 1;
  }

  if (sub === 'cdp') {
    return await cmdBrowser(ctx, flags, rest, `${ctx.prog} search cdp`);
  }

  const conn = await requireConnection(ctx, flags);
  if (!conn) return 1;

  const resolveAgentSlot = (): string | undefined =>
    flagString(flags, 'agent') ?? flagString(flags, 'agent-slot') ?? flagString(flags, 'agentSlotId');

  try {
    if (sub === 'health') {
      const { result } = await callGatewayRpc<{
        ok: boolean;
        engine: string;
        eventCount: number;
        tabCount: number;
        bookmarkCount: number;
        provider: string;
      }>(conn.serverUrl, 'search', 'health', {}, conn.token);
      if (asJson) {
        ctx.io.stdout(JSON.stringify(result, null, 2));
        return 0;
      }
      ctx.io.stdout(`UniSearch Health : ${result.ok ? 'OK' : 'DEGRADED'} (${result.engine})`);
      ctx.io.stdout(`  Provider  : ${result.provider}`);
      ctx.io.stdout(`  Events    : ${result.eventCount}`);
      ctx.io.stdout(`  Tabs      : ${result.tabCount}`);
      ctx.io.stdout(`  Bookmarks : ${result.bookmarkCount}`);
      return 0;
    }

    if (sub === 'query') {
      const q = rest.join(' ').trim();
      if (!q) {
        ctx.io.stderr(`Error: missing query, e.g. ${ctx.prog} search query "union engine"`);
        return 1;
      }
      const params: Record<string, unknown> = { q };
      const provider = flagString(flags, 'provider');
      if (provider) params.provider = provider;
      const limitStr = flagString(flags, 'limit');
      if (limitStr !== undefined) {
        const n = Number(limitStr);
        if (!Number.isFinite(n) || n <= 0) {
          ctx.io.stderr(`Error: --limit must be a positive integer, got: ${limitStr}`);
          return 1;
        }
        params.limit = Math.floor(n);
      }
      const actor = flagString(flags, 'actor');
      if (actor) params.actor = actor;
      const agentSlotId = resolveAgentSlot();
      if (agentSlotId) params.agentSlotId = agentSlotId;

      const { result } = await callGatewayRpc<{
        eventId: string;
        query: string;
        provider: string;
        results: Array<{ title: string; url: string; snippet: string; domain: string }>;
        latencyMs: number;
      }>(conn.serverUrl, 'search', 'query', params, conn.token);

      if (asJson) {
        ctx.io.stdout(JSON.stringify(result, null, 2));
        return 0;
      }
      ctx.io.stdout(
        `Query: ${result.query} (${result.provider}, ${result.results.length} results, ${result.latencyMs}ms)`
      );
      result.results.forEach((item, idx) => {
        ctx.io.stdout(`  [${idx + 1}] ${item.title} (${item.domain})`);
        ctx.io.stdout(`      ${item.url}`);
        if (item.snippet) ctx.io.stdout(`      ${item.snippet}`);
      });
      return 0;
    }

    if (sub === 'fetch') {
      const url = rest[0]?.trim();
      if (!url) {
        ctx.io.stderr(`Error: missing URL, e.g. ${ctx.prog} search fetch https://example.com`);
        return 1;
      }
      const params: Record<string, unknown> = { url };
      const mode = flagString(flags, 'mode');
      if (mode) params.mode = mode;
      const maxCharsStr = flagString(flags, 'max-chars') ?? flagString(flags, 'maxChars');
      if (maxCharsStr !== undefined) {
        const n = Number(maxCharsStr);
        if (!Number.isFinite(n) || n <= 0) {
          ctx.io.stderr(`Error: --max-chars must be a positive integer, got: ${maxCharsStr}`);
          return 1;
        }
        params.maxChars = Math.floor(n);
      }
      const actor = flagString(flags, 'actor');
      if (actor) params.actor = actor;
      const agentSlotId = resolveAgentSlot();
      if (agentSlotId) params.agentSlotId = agentSlotId;

      const { result } = await callGatewayRpc<{
        eventId: string;
        url: string;
        finalUrl: string;
        contentType: string;
        title: string;
        markdown: string;
        text: string;
        links: Array<{ text: string; url: string }>;
        excerpt: string;
        latencyMs: number;
      }>(conn.serverUrl, 'search', 'fetch', params, conn.token);

      if (asJson) {
        ctx.io.stdout(JSON.stringify(result, null, 2));
        return 0;
      }
      ctx.io.stdout(`Title  : ${result.title}`);
      ctx.io.stdout(`URL    : ${result.finalUrl} (${result.contentType}, ${result.latencyMs}ms)`);
      ctx.io.stdout(`Links  : ${result.links.length}`);
      ctx.io.stdout('');
      ctx.io.stdout(mode === 'markdown' ? result.markdown : result.text);
      return 0;
    }

    if (sub === 'clip') {
      const url = rest[0]?.trim();
      const title = flagString(flags, 'title')?.trim();
      if (!url || !title) {
        ctx.io.stderr(
          `Error: clip requires <url> and --title <title>, e.g. ${ctx.prog} search clip https://example.com --title "Example"`
        );
        return 1;
      }
      const params: Record<string, unknown> = { url, title };
      const excerpt = flagString(flags, 'excerpt');
      if (excerpt) params.excerpt = excerpt;
      const content = flagString(flags, 'content');
      if (content) params.content = content;
      const tagsRaw = flagString(flags, 'tags') ?? flagString(flags, 'tag');
      if (tagsRaw) {
        params.tags = tagsRaw
          .split(',')
          .map((t) => t.trim())
          .filter((t) => t.length > 0);
      }
      const actor = flagString(flags, 'actor');
      if (actor) params.actor = actor;
      const agentSlotId = resolveAgentSlot();
      if (agentSlotId) params.agentSlotId = agentSlotId;

      const { result } = await callGatewayRpc<{
        eventId: string;
        pointerId: string;
        materialId?: string;
        url: string;
        title: string;
        tags: string[];
        clippedToMaterials: boolean;
      }>(conn.serverUrl, 'search', 'clip', params, conn.token);

      if (asJson) {
        ctx.io.stdout(JSON.stringify(result, null, 2));
        return 0;
      }
      ctx.io.stdout(`Clipped: ${result.title}`);
      ctx.io.stdout(`  URL      : ${result.url}`);
      ctx.io.stdout(`  Pointer  : ${result.pointerId}`);
      if (result.materialId) {
        ctx.io.stdout(`  Material : ${result.materialId}`);
      }
      return 0;
    }

    // sub === 'events'
    const params: Record<string, unknown> = {};
    const actor = flagString(flags, 'actor');
    if (actor) params.actor = actor;
    const agentSlotId = resolveAgentSlot();
    if (agentSlotId) params.agentSlotId = agentSlotId;
    const kind = flagString(flags, 'kind');
    if (kind) params.kind = kind;
    const limitStr = flagString(flags, 'limit');
    if (limitStr !== undefined) {
      const n = Number(limitStr);
      if (!Number.isFinite(n) || n <= 0) {
        ctx.io.stderr(`Error: --limit must be a positive integer, got: ${limitStr}`);
        return 1;
      }
      params.limit = Math.floor(n);
    }

    const { result } = await callGatewayRpc<
      Array<{
        id: string;
        kind: string;
        actor: string;
        agentSlotId: string | null;
        query: string | null;
        url: string | null;
        title: string | null;
        status: string;
        latencyMs: number | null;
        resultCount: number | null;
      }>
    >(conn.serverUrl, 'search', 'events.list', params, conn.token);

    if (asJson) {
      ctx.io.stdout(JSON.stringify(result, null, 2));
      return 0;
    }
    if (result.length === 0) {
      ctx.io.stdout('No UniSearch events recorded.');
      return 0;
    }
    ctx.io.stdout(`UniSearch Events (${result.length}):`);
    for (const ev of result) {
      const who = ev.actor === 'agent' ? `agent:${ev.agentSlotId ?? 'default'}` : 'user';
      const target = ev.query ?? ev.url ?? ev.title ?? '';
      const meta = [
        ev.status,
        ev.latencyMs !== null ? `${ev.latencyMs}ms` : '',
        ev.resultCount !== null ? `${ev.resultCount} hits` : '',
      ]
        .filter(Boolean)
        .join(', ');
      ctx.io.stdout(`  [${ev.kind}] (${who}) ${target} [${meta}]`);
    }
    return 0;
  } catch (e) {
    ctx.io.stderr(`search ${sub} failed: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

// ---------- WebKernel Embedded CDP Browser 命令 (`ue browser` / `ue search cdp`) ----------

function buildBrowserUsage(cmdPrefix: string): string {
  return [
    `Usage: ${cmdPrefix} <subcommand> [args...] [--json]`,
    '',
    'Subcommands:',
    `  ${cmdPrefix} status [--json]`,
    `  ${cmdPrefix} doctor [--json]`,
    `  ${cmdPrefix} start [--url <url>] [--width <w>] [--height <h>] [--json]`,
    `  ${cmdPrefix} stop [--json]`,
    `  ${cmdPrefix} restart [--url <url>] [--width <w>] [--height <h>] [--json]`,
    `  ${cmdPrefix} open <url> [--actor agent|user] [--agent <slotId>] [--json]`,
    `  ${cmdPrefix} screenshot [--out <path>] [--json]`,
    `  ${cmdPrefix} extract [--max <chars>|--max-chars <chars>] [--json]`,
    `  ${cmdPrefix} help`,
  ].join('\n');
}

async function cmdBrowser(
  ctx: Ctx,
  flags: Record<string, string | boolean>,
  args: string[],
  cmdPrefix = `${ctx.prog} browser`
): Promise<number> {
  const action = args[0]?.trim();
  const rest = args.slice(1);
  const asJson = flagBool(flags, 'json');

  if (!action || action === 'help' || action === '--help' || action === '-h') {
    ctx.io.stdout(buildBrowserUsage(cmdPrefix));
    return 0;
  }

  const supported = ['status', 'doctor', 'start', 'stop', 'restart', 'open', 'screenshot', 'extract'];
  if (!supported.includes(action)) {
    ctx.io.stderr(`Error: unknown browser subcommand "${action}"\n${buildBrowserUsage(cmdPrefix)}`);
    return 1;
  }

  const conn = await requireConnection(ctx, flags);
  if (!conn) return 1;

  const parseStartParams = (): { ok: true; params: Record<string, unknown> } | { ok: false } => {
    const params: Record<string, unknown> = {};
    const wStr = flagString(flags, 'width');
    if (wStr !== undefined) {
      const n = Number(wStr);
      if (!Number.isFinite(n) || n <= 0) {
        ctx.io.stderr(`Error: --width must be a positive integer, got: ${wStr}`);
        return { ok: false };
      }
      params.width = Math.floor(n);
    }
    const hStr = flagString(flags, 'height');
    if (hStr !== undefined) {
      const n = Number(hStr);
      if (!Number.isFinite(n) || n <= 0) {
        ctx.io.stderr(`Error: --height must be a positive integer, got: ${hStr}`);
        return { ok: false };
      }
      params.height = Math.floor(n);
    }
    const url = flagString(flags, 'url') ?? rest[0]?.trim();
    if (url) params.url = url;
    return { ok: true, params };
  };

  try {
    if (action === 'status') {
      const { result } = await callGatewayRpc<{
        running: boolean;
        available: boolean;
        binaryPath?: string;
        url?: string;
        title?: string;
        viewport: { width: number; height: number };
        screencastActive: boolean;
        hasFrame: boolean;
        lastError?: string;
      }>(conn.serverUrl, 'search', 'cdp.status', {}, conn.token);
      if (asJson) {
        ctx.io.stdout(JSON.stringify(result, null, 2));
        return 0;
      }
      ctx.io.stdout(`Browser CDP : ${result.running ? 'RUNNING' : 'STOPPED'} (available=${result.available})`);
      if (result.binaryPath) ctx.io.stdout(`  Binary    : ${result.binaryPath}`);
      if (result.url) ctx.io.stdout(`  URL       : ${result.url}`);
      if (result.title) ctx.io.stdout(`  Title     : ${result.title}`);
      ctx.io.stdout(`  Viewport  : ${result.viewport.width}x${result.viewport.height}`);
      ctx.io.stdout(`  Screencast: ${result.screencastActive ? 'active' : 'inactive'} (hasFrame=${result.hasFrame})`);
      if (result.lastError) ctx.io.stdout(`  LastError : ${result.lastError}`);
      return 0;
    }

    if (action === 'doctor') {
      const { result } = await callGatewayRpc<{
        ok: boolean;
        checks: Array<{ name: string; pass: boolean; detail: string }>;
        binaryPath?: string;
        profileDir: string;
        running: boolean;
      }>(conn.serverUrl, 'search', 'cdp.doctor', {}, conn.token);
      if (asJson) {
        ctx.io.stdout(JSON.stringify(result, null, 2));
        return result.ok ? 0 : 1;
      }
      ctx.io.stdout(`Browser Doctor : ${result.ok ? 'PASS' : 'FAIL'}`);
      for (const chk of result.checks) {
        ctx.io.stdout(`  [${chk.pass ? 'PASS' : 'FAIL'}] ${chk.name}: ${chk.detail}`);
      }
      return result.ok ? 0 : 1;
    }

    if (action === 'start') {
      const parsed = parseStartParams();
      if (!parsed.ok) return 1;
      const { result } = await callGatewayRpc<{
        running: boolean;
        url?: string;
        viewport: { width: number; height: number };
      }>(conn.serverUrl, 'search', 'cdp.start', parsed.params, conn.token);
      if (asJson) {
        ctx.io.stdout(JSON.stringify(result, null, 2));
        return 0;
      }
      ctx.io.stdout(
        `Browser CDP started (${result.viewport.width}x${result.viewport.height}${result.url ? `, ${result.url}` : ''})`
      );
      return 0;
    }

    if (action === 'stop') {
      const { result } = await callGatewayRpc<{ running: boolean }>(
        conn.serverUrl,
        'search',
        'cdp.stop',
        {},
        conn.token
      );
      if (asJson) {
        ctx.io.stdout(JSON.stringify(result, null, 2));
        return 0;
      }
      ctx.io.stdout('Browser CDP stopped.');
      return 0;
    }

    if (action === 'restart') {
      const parsed = parseStartParams();
      if (!parsed.ok) return 1;
      await callGatewayRpc(conn.serverUrl, 'search', 'cdp.stop', {}, conn.token);
      const { result } = await callGatewayRpc<{
        running: boolean;
        url?: string;
        viewport: { width: number; height: number };
      }>(conn.serverUrl, 'search', 'cdp.start', parsed.params, conn.token);
      if (asJson) {
        ctx.io.stdout(JSON.stringify(result, null, 2));
        return 0;
      }
      ctx.io.stdout(
        `Browser CDP restarted (${result.viewport.width}x${result.viewport.height}${result.url ? `, ${result.url}` : ''})`
      );
      return 0;
    }

    if (action === 'open') {
      const url = rest[0]?.trim();
      if (!url) {
        ctx.io.stderr(`Error: missing URL, e.g. ${cmdPrefix} open https://example.com`);
        return 1;
      }
      const params: Record<string, unknown> = { url };
      const actor = flagString(flags, 'actor');
      if (actor) params.actor = actor;
      const agentSlotId =
        flagString(flags, 'agent') ?? flagString(flags, 'agent-slot') ?? flagString(flags, 'agentSlotId');
      if (agentSlotId) params.agentSlotId = agentSlotId;

      const { result } = await callGatewayRpc<{
        url: string;
        title: string;
        eventId?: string;
      }>(conn.serverUrl, 'search', 'cdp.navigate', params, conn.token);
      if (asJson) {
        ctx.io.stdout(JSON.stringify(result, null, 2));
        return 0;
      }
      ctx.io.stdout(`Opened : ${result.url}`);
      if (result.title) ctx.io.stdout(`Title  : ${result.title}`);
      return 0;
    }

    if (action === 'screenshot') {
      const outPath = flagString(flags, 'out');
      const { result } = await callGatewayRpc<{
        data: string;
        format: string;
        width: number;
        height: number;
        url: string;
        title: string;
        timestamp: number;
      }>(conn.serverUrl, 'search', 'cdp.screenshot', {}, conn.token);

      if (outPath) {
        const absOut = path.resolve(outPath);
        await fs.mkdir(path.dirname(absOut), { recursive: true });
        await fs.writeFile(absOut, Buffer.from(result.data, 'base64'));
        if (asJson) {
          ctx.io.stdout(
            JSON.stringify(
              {
                savedTo: absOut,
                format: result.format,
                width: result.width,
                height: result.height,
                url: result.url,
                title: result.title,
                bytes: Buffer.from(result.data, 'base64').byteLength,
              },
              null,
              2
            )
          );
          return 0;
        }
        ctx.io.stdout(`Saved screenshot (${result.width}x${result.height}, ${result.format}) -> ${absOut}`);
        return 0;
      }

      if (asJson) {
        ctx.io.stdout(JSON.stringify(result, null, 2));
        return 0;
      }
      ctx.io.stdout(
        `Screenshot: ${result.width}x${result.height} (${result.format}, ${result.data.length} base64 chars, url=${result.url})`
      );
      return 0;
    }

    // action === 'extract'
    const params: Record<string, unknown> = {};
    const maxCharsStr =
      flagString(flags, 'max') ?? flagString(flags, 'max-chars') ?? flagString(flags, 'maxChars');
    if (maxCharsStr !== undefined) {
      const n = Number(maxCharsStr);
      if (!Number.isFinite(n) || n <= 0) {
        ctx.io.stderr(`Error: --max must be a positive integer, got: ${maxCharsStr}`);
        return 1;
      }
      params.maxChars = Math.floor(n);
    }
    const { result } = await callGatewayRpc<{
      url: string;
      title: string;
      text: string;
    }>(conn.serverUrl, 'search', 'cdp.extract', params, conn.token);
    if (asJson) {
      ctx.io.stdout(JSON.stringify(result, null, 2));
      return 0;
    }
    ctx.io.stdout(`Title : ${result.title}`);
    ctx.io.stdout(`URL   : ${result.url}`);
    ctx.io.stdout('');
    ctx.io.stdout(result.text);
    return 0;
  } catch (e) {
    ctx.io.stderr(`browser ${action} failed: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

// ---------- UniStorage 空间分区命令 ----------

async function cmdStorage(
  ctx: Ctx,
  flags: Record<string, string | boolean>,
  positionals: string[]
): Promise<number> {
  const sub = positionals[0];
  const rest = positionals.slice(1);
  const asJson = flagBool(flags, 'json');

  if (sub === 'views') {
    const action = rest[0] ?? 'list';
    const viewRest = rest.slice(1);

    if (action !== 'list' && action !== 'query' && action !== 'upsert' && action !== 'rm' && action !== 'delete' && action !== 'get') {
      ctx.io.stderr(
        `未知 storage views 子命令: ${action}（支持 list|get|query|upsert|rm）`
      );
      return 1;
    }

    const conn = await requireConnection(ctx, flags);
    if (!conn) return 1;

    try {
      if (action === 'list') {
        const { result } = await callGatewayRpc<{
          views: Array<{
            id: string;
            name: string;
            builtin?: boolean;
            layout: string;
            source: { spaces: string[]; zoneSlugs?: string[] };
            sortBy?: string;
            description?: string;
          }>;
        }>(conn.serverUrl, 'storage.views', 'list', {}, conn.token);

        if (asJson) {
          ctx.io.stdout(JSON.stringify(result, null, 2));
          return 0;
        }
        ctx.io.stdout(
          formatAsciiTable(
            result.views.map((v) => ({
              id: v.id,
              name: v.name,
              builtin: v.builtin ? 'yes' : 'no',
              layout: v.layout,
              spaces: v.source.spaces.length > 0 ? v.source.spaces.join(',') : 'all',
              sort: v.sortBy ?? 'mtimeDesc',
            }))
          )
        );
        return 0;
      }

      if (action === 'get') {
        const id = viewRest[0] ?? flagString(flags, 'id');
        if (!id) {
          ctx.io.stderr(`错误: 用法 ${ctx.prog} storage views get <id> [--json]`);
          return 1;
        }
        const { result } = await callGatewayRpc<{ view: Record<string, unknown> | null }>(
          conn.serverUrl,
          'storage.views',
          'get',
          { id },
          conn.token
        );
        if (asJson) {
          ctx.io.stdout(JSON.stringify(result, null, 2));
          return 0;
        }
        if (!result.view) {
          ctx.io.stderr(`未找到存储视图: ${id}`);
          return 1;
        }
        ctx.io.stdout(JSON.stringify(result.view, null, 2));
        return 0;
      }

      if (action === 'query') {
        const viewId = viewRest[0] ?? flagString(flags, 'id') ?? 'all-files';
        const limitRaw = flagString(flags, 'limit');
        const params: Record<string, unknown> = { viewId };
        if (limitRaw !== undefined) {
          const parsedLimit = Number(limitRaw);
          if (!Number.isFinite(parsedLimit) || parsedLimit <= 0) {
            ctx.io.stderr(`错误: --limit 必须为正整数，收到: ${limitRaw}`);
            return 1;
          }
          params.limit = Math.floor(parsedLimit);
        }
        const { result } = await callGatewayRpc<{
          view: { id: string; name: string; layout: string };
          total: number;
          items: Array<{
            physicalId: string;
            space: string;
            relPath: string;
            name: string;
            ext: string;
            zoneSlug?: string;
            kind: string;
          }>;
        }>(conn.serverUrl, 'storage.views', 'query', params, conn.token);

        if (asJson) {
          ctx.io.stdout(JSON.stringify(result, null, 2));
          return 0;
        }
        ctx.io.stdout(
          [
            `View  : ${result.view.id} (${result.view.name}) [${result.view.layout}]`,
            `Total : ${result.total}`,
            '',
            result.items.length > 0
              ? formatAsciiTable(
                  result.items.map((item) => ({
                    physicalId: item.physicalId,
                    space: item.space,
                    zone: item.zoneSlug ?? '-',
                    ext: item.ext || '-',
                    kind: item.kind,
                  }))
                )
              : '(无匹配条目)',
          ].join('\n')
        );
        return 0;
      }

      if (action === 'upsert') {
        const fileFlag = flagString(flags, 'file', 'f');
        let viewPayload: Record<string, unknown> | null = null;
        if (fileFlag) {
          const rawText = await fs.readFile(path.resolve(fileFlag), 'utf8');
          viewPayload = JSON.parse(rawText) as Record<string, unknown>;
        } else if (viewRest[0]) {
          const rawArg = viewRest[0];
          if (rawArg.startsWith('@')) {
            const rawText = await fs.readFile(path.resolve(rawArg.slice(1)), 'utf8');
            viewPayload = JSON.parse(rawText) as Record<string, unknown>;
          } else {
            viewPayload = JSON.parse(rawArg) as Record<string, unknown>;
          }
        } else {
          const id = flagString(flags, 'id');
          const name = flagString(flags, 'name');
          if (!id || !name) {
            ctx.io.stderr(
              `错误: 用法 ${ctx.prog} storage views upsert <json|@file> [--json] 或 --id <id> --name <name> [--spaces materials,workspace] [--zones papers] [--exts .um,.mmd] [--layout table|cards|list|board] [--group-by none|space|zone|triageStatus|ext] [--sort-by mtimeDesc|nameAsc|ratingDesc|yearDesc]`
            );
            return 1;
          }
          const spacesRaw = flagString(flags, 'spaces');
          const zonesRaw = flagString(flags, 'zones');
          const extsRaw = flagString(flags, 'exts');
          const tagsRaw = flagString(flags, 'tags');
          const queryVal = flagString(flags, 'query', 'q');
          const triageVal = flagString(flags, 'triage');
          const layoutVal = flagString(flags, 'layout') ?? 'table';
          const groupByVal = flagString(flags, 'group-by');
          const sortByVal = flagString(flags, 'sort-by');
          const descVal = flagString(flags, 'description', 'desc');
          const splitCsv = (raw?: string): string[] | undefined =>
            raw
              ? raw
                  .split(',')
                  .map((s) => s.trim())
                  .filter(Boolean)
              : undefined;

          const source: Record<string, unknown> = {
            spaces: splitCsv(spacesRaw) ?? [],
            ...(splitCsv(zonesRaw) ? { zoneSlugs: splitCsv(zonesRaw) } : {}),
          };
          const filter: Record<string, unknown> = {
            ...(queryVal ? { query: queryVal } : {}),
            ...(splitCsv(extsRaw) ? { exts: splitCsv(extsRaw) } : {}),
            ...(splitCsv(tagsRaw) ? { tags: splitCsv(tagsRaw) } : {}),
            ...(triageVal ? { triageStatus: triageVal } : {}),
          };
          viewPayload = {
            id,
            name,
            ...(descVal ? { description: descVal } : {}),
            source,
            ...(Object.keys(filter).length > 0 ? { filter } : {}),
            layout: layoutVal,
            ...(groupByVal ? { groupBy: groupByVal } : {}),
            ...(sortByVal ? { sortBy: sortByVal } : {}),
          };
        }

        const { result } = await callGatewayRpc<{ view: { id: string; name: string; layout: string } }>(
          conn.serverUrl,
          'storage.views',
          'upsert',
          { view: viewPayload },
          conn.token
        );
        if (asJson) {
          ctx.io.stdout(JSON.stringify(result, null, 2));
          return 0;
        }
        ctx.io.stdout(`已保存视图: ${result.view.id} (${result.view.name}) [${result.view.layout}]`);
        return 0;
      }

      // rm | delete
      const id = viewRest[0] ?? flagString(flags, 'id');
      if (!id) {
        ctx.io.stderr(`错误: 用法 ${ctx.prog} storage views rm <id> [--json]`);
        return 1;
      }
      const { result } = await callGatewayRpc<{ ok: boolean; id: string }>(
        conn.serverUrl,
        'storage.views',
        'delete',
        { id },
        conn.token
      );
      if (asJson) {
        ctx.io.stdout(JSON.stringify(result, null, 2));
        return 0;
      }
      ctx.io.stdout(result.ok ? `已删除视图: ${result.id}` : `视图不存在: ${result.id}`);
      return result.ok ? 0 : 1;
    } catch (e) {
      ctx.io.stderr(`storage views ${action} 失败: ${e instanceof Error ? e.message : String(e)}`);
      return 1;
    }
  }

  if (sub === 'meta') {
    const action = rest[0] ?? 'keys';
    const metaRest = rest.slice(1);

    if (action !== 'get' && action !== 'set' && action !== 'rm' && action !== 'delete' && action !== 'keys') {
      ctx.io.stderr(
        `未知 storage meta 子命令: ${action}（支持 get|set|rm|keys）`
      );
      return 1;
    }

    const conn = await requireConnection(ctx, flags);
    if (!conn) return 1;

    try {
      if (action === 'keys') {
        const { result } = await callGatewayRpc<{ keys: string[] }>(
          conn.serverUrl,
          'storage.meta',
          'listKeys',
          {},
          conn.token
        );
        if (asJson) {
          ctx.io.stdout(JSON.stringify(result, null, 2));
          return 0;
        }
        ctx.io.stdout(result.keys.length > 0 ? result.keys.join('\n') : '(暂无自定义属性键)');
        return 0;
      }

      if (action === 'get') {
        const physicalId = metaRest[0] ?? flagString(flags, 'id');
        if (!physicalId) {
          ctx.io.stderr(`错误: 用法 ${ctx.prog} storage meta get <physicalId> [--json]`);
          return 1;
        }
        const { result } = await callGatewayRpc<{ meta: Record<string, unknown> | null }>(
          conn.serverUrl,
          'storage.meta',
          'get',
          { physicalId },
          conn.token
        );
        if (asJson) {
          ctx.io.stdout(JSON.stringify(result, null, 2));
          return 0;
        }
        if (!result.meta) {
          ctx.io.stdout(`(暂无元数据: ${physicalId})`);
          return 0;
        }
        ctx.io.stdout(JSON.stringify(result.meta, null, 2));
        return 0;
      }

      if (action === 'set') {
        const physicalId = metaRest[0] ?? flagString(flags, 'id');
        if (!physicalId) {
          ctx.io.stderr(
            `错误: 用法 ${ctx.prog} storage meta set <physicalId> [--kind file|folder] [--note <text>] [--status <s>] [--rating <n>] [--tags a,b] [--prop k=v] [--json]`
          );
          return 1;
        }
        const payload: Record<string, unknown> = { physicalId };
        const kind = flagString(flags, 'kind');
        if (kind) payload.entryKind = kind;
        const note = flagString(flags, 'note');
        if (note !== undefined) payload.note = note;
        const status = flagString(flags, 'status');
        if (status !== undefined) payload.status = status;
        const ratingRaw = flagString(flags, 'rating');
        if (ratingRaw !== undefined) {
          const parsed = Number(ratingRaw);
          if (!Number.isFinite(parsed)) {
            ctx.io.stderr(`错误: --rating 必须为数字，收到: ${ratingRaw}`);
            return 1;
          }
          payload.rating = parsed;
        }
        const tagsRaw = flagString(flags, 'tags');
        if (tagsRaw !== undefined) {
          payload.tags = tagsRaw
            .split(',')
            .map((t) => t.trim())
            .filter(Boolean);
        }
        const propRaw = flagString(flags, 'prop');
        const propsJsonRaw = flagString(flags, 'props');
        if (propsJsonRaw !== undefined) {
          payload.properties = JSON.parse(propsJsonRaw) as Record<string, unknown>;
        } else if (propRaw !== undefined) {
          // 增量合并 --prop k=v 到既有 properties，避免覆盖其他自定义属性
          const existing = await callGatewayRpc<{
            meta: { properties?: Record<string, unknown> } | null;
          }>(conn.serverUrl, 'storage.meta', 'get', { physicalId }, conn.token);
          const merged: Record<string, unknown> = {
            ...(existing.result.meta?.properties ?? {}),
          };
          const eqIdx = propRaw.indexOf('=');
          if (eqIdx <= 0) {
            ctx.io.stderr(`错误: --prop 格式必须为 key=value，收到: ${propRaw}`);
            return 1;
          }
          const k = propRaw.slice(0, eqIdx).trim();
          const vRaw = propRaw.slice(eqIdx + 1).trim();
          if (vRaw === 'true') merged[k] = true;
          else if (vRaw === 'false') merged[k] = false;
          else if (vRaw !== '' && !Number.isNaN(Number(vRaw))) merged[k] = Number(vRaw);
          else merged[k] = vRaw;
          payload.properties = merged;
        }

        const { result } = await callGatewayRpc<{ meta: { physicalId: string; entryKind: string } }>(
          conn.serverUrl,
          'storage.meta',
          'upsert',
          payload,
          conn.token
        );
        if (asJson) {
          ctx.io.stdout(JSON.stringify(result, null, 2));
          return 0;
        }
        ctx.io.stdout(`已保存元数据: ${result.meta.physicalId} [${result.meta.entryKind}]`);
        return 0;
      }

      // rm | delete
      const physicalId = metaRest[0] ?? flagString(flags, 'id');
      if (!physicalId) {
        ctx.io.stderr(`错误: 用法 ${ctx.prog} storage meta rm <physicalId> [--json]`);
        return 1;
      }
      const { result } = await callGatewayRpc<{ ok: boolean; physicalId: string }>(
        conn.serverUrl,
        'storage.meta',
        'delete',
        { physicalId },
        conn.token
      );
      if (asJson) {
        ctx.io.stdout(JSON.stringify(result, null, 2));
        return 0;
      }
      ctx.io.stdout(result.ok ? `已清除元数据: ${result.physicalId}` : `无元数据记录: ${result.physicalId}`);
      return result.ok ? 0 : 1;
    } catch (e) {
      ctx.io.stderr(`storage meta ${action} 失败: ${e instanceof Error ? e.message : String(e)}`);
      return 1;
    }
  }

  if (sub === 'mounts') {
    const action = rest[0] ?? 'list';
    if (action !== 'list' && action !== 'add' && action !== 'rm') {
      ctx.io.stderr(
        `未知 storage mounts 子命令: ${action}（支持 list|add|rm）`
      );
      return 1;
    }

    const conn = await requireConnection(ctx, flags);
    if (!conn) return 1;

    try {
      if (action === 'list') {
        const role = flagString(flags, 'role');
        if (
          role !== undefined &&
          role !== 'materials' &&
          role !== 'workspace' &&
          role !== 'product'
        ) {
          ctx.io.stderr(
            `错误: --role 必须为 materials | workspace | product，收到: ${role}`
          );
          return 1;
        }
        const params: Record<string, unknown> = {};
        if (role) params.role = role;
        const { result } = await callGatewayRpc<{
          mounts: Array<{
            id: string;
            absPath: string;
            role: string;
            zoneSlug?: string;
            label?: string;
            readOnly?: boolean;
            builtin?: boolean;
            exists?: boolean;
          }>;
        }>(conn.serverUrl, 'storage.mounts', 'list', params, conn.token);
        if (asJson) {
          ctx.io.stdout(JSON.stringify(result, null, 2));
          return 0;
        }
        if (result.mounts.length === 0) {
          ctx.io.stdout('(无挂载声明)');
          return 0;
        }
        ctx.io.stdout(
          formatAsciiTable(
            result.mounts.map((m) => ({
              id: m.id,
              role: m.role,
              label: m.label ?? '-',
              zone: m.zoneSlug ?? '-',
              builtin: m.builtin ? 'yes' : 'no',
              exists: m.exists ? 'yes' : 'no',
              absPath: m.absPath,
            }))
          )
        );
        return 0;
      }

      if (action === 'add') {
        const rawAbsPath = rest[1]?.trim();
        const role = flagString(flags, 'role');
        if (!rawAbsPath || !role) {
          ctx.io.stderr(
            `错误: 用法 ${ctx.prog} storage mounts add <absPath> --role <materials|workspace|product> [--zone <slug>] [--label <name>] [--read-only] [--json]`
          );
          return 1;
        }
        if (role !== 'materials' && role !== 'workspace' && role !== 'product') {
          ctx.io.stderr(
            `错误: --role 必须为 materials | workspace | product，收到: ${role}`
          );
          return 1;
        }
        const params: Record<string, unknown> = {
          absPath: path.resolve(rawAbsPath),
          role,
        };
        const zoneSlug = flagString(flags, 'zone');
        if (zoneSlug) params.zoneSlug = zoneSlug;
        const label = flagString(flags, 'label');
        if (label) params.label = label;
        if (flags['read-only'] === true || flags.readOnly === true) {
          params.readOnly = true;
        }
        const { result } = await callGatewayRpc<{
          mount: {
            id: string;
            absPath: string;
            role: string;
            zoneSlug?: string;
            label?: string;
          };
        }>(conn.serverUrl, 'storage.mounts', 'upsert', params, conn.token);
        if (asJson) {
          ctx.io.stdout(JSON.stringify(result, null, 2));
          return 0;
        }
        ctx.io.stdout(
          `已声明挂载 [${result.mount.id}] (${result.mount.role}${result.mount.zoneSlug ? `/${result.mount.zoneSlug}` : ''}): ${result.mount.absPath}`
        );
        return 0;
      }

      // rm
      const id = rest[1]?.trim();
      if (!id) {
        ctx.io.stderr(`错误: 用法 ${ctx.prog} storage mounts rm <id> [--json]`);
        return 1;
      }
      const { result } = await callGatewayRpc<{ ok: boolean; id: string }>(
        conn.serverUrl,
        'storage.mounts',
        'delete',
        { id },
        conn.token
      );
      if (asJson) {
        ctx.io.stdout(JSON.stringify(result, null, 2));
        return 0;
      }
      ctx.io.stdout(
        result.ok
          ? `已移除挂载声明: ${result.id}（磁盘物理文件未受影响）`
          : `未找到挂载声明: ${result.id}`
      );
      return result.ok ? 0 : 1;
    } catch (e) {
      ctx.io.stderr(
        `storage mounts ${action} 失败: ${e instanceof Error ? e.message : String(e)}`
      );
      return 1;
    }
  }

  if (sub !== 'zones') {
    ctx.io.stderr(
      `错误: 用法 ${ctx.prog} storage <zones|views|meta|mounts> [args...] [--json]`
    );
    return 1;
  }

  const action = rest[0] ?? 'list';
  if (action !== 'list' && action !== 'ensure') {
    ctx.io.stderr(
      `未知 storage zones 子命令: ${action}（支持 list|ensure）`
    );
    return 1;
  }

  const space = flagString(flags, 'space');
  if (
    space !== undefined &&
    space !== 'materials' &&
    space !== 'workspace' &&
    space !== 'product'
  ) {
    ctx.io.stderr(
      `错误: --space 必须为 materials | workspace | product，收到: ${space}`
    );
    return 1;
  }

  const conn = await requireConnection(ctx, flags);
  if (!conn) return 1;

  try {
    const params: Record<string, unknown> = {};
    if (space) params.space = space;
    const { result } = await callGatewayRpc<{
      roots: { materialsRoot: string; workspaceRoot: string; productRoot: string };
      materialTypes: Array<{ slug: string; name: string; label: string }>;
      plugins: Array<{ slug: string; name: string; label: string }>;
      zones: Array<{
        space: string;
        partitionBy: string;
        slug: string;
        name: string;
        plugin: string;
        label: string;
        relPath: string;
        absPath: string;
        exists: boolean;
        fileCount: number;
        dirCount: number;
      }>;
    }>(conn.serverUrl, 'storage.zones', action, params, conn.token);

    if (asJson) {
      ctx.io.stdout(JSON.stringify(result, null, 2));
      return 0;
    }

    ctx.io.stdout(
      [
        `Materials : ${result.roots.materialsRoot}`,
        `Workspace : ${result.roots.workspaceRoot}`,
        `Product   : ${result.roots.productRoot}`,
        '',
        formatAsciiTable(
          result.zones.map((z) => ({
            space: z.space,
            by: z.partitionBy,
            zone: z.name,
            label: z.label,
            exists: z.exists ? 'yes' : 'no',
            files: String(z.fileCount),
            dirs: String(z.dirCount),
          }))
        ),
      ].join('\n')
    );
    return 0;
  } catch (e) {
    ctx.io.stderr(`storage zones ${action} 失败: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

// ---------- Unidit Sidecar & Binding 命令 ----------

function normalizeCliSyntaxFlag(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return undefined;
  return trimmed.startsWith('.') ? trimmed : `.${trimmed}`;
}

function isPointerIdentifier(raw: string): boolean {
  return /^(ptr:|vault:\/\/|doi:|arxiv:|unipapers:\/\/|unidit:\/\/|code:\/\/|quote:\/\/)/i.test(raw);
}

async function cmdUnidit(
  ctx: Ctx,
  flags: Record<string, string | boolean>,
  positionals: string[]
): Promise<number> {
  const sub = positionals[0];
  const rest = positionals.slice(1);
  const asJson = flagBool(flags, 'json');

  if (!sub) {
    ctx.io.stderr(
      `错误: 用法 ${ctx.prog} unidit <extract|bind|list|check|sync|push-back|detach|export|clusters|propagate|shelf|types> [args...] [--json]`
    );
    return 1;
  }

  const conn = await requireConnection(ctx, flags);
  if (!conn) return 1;

  try {
    switch (sub) {
      case 'extract': {
        const target = rest[0];
        if (!target) {
          ctx.io.stderr(
            `错误: 用法 ${ctx.prog} unidit extract <pointer-or-path> [--symbol <s>] [--heading <h>] [--node <id>] [--to md|ts|tex|um]`
          );
          return 1;
        }
        const params: Record<string, unknown> = isPointerIdentifier(target)
          ? { idOrAlias: target }
          : { vaultRelPath: target };
        const symbol = flagString(flags, 'symbol');
        const heading = flagString(flags, 'heading');
        const nodeId = flagString(flags, 'node', 'node-id');
        const targetSyntax = normalizeCliSyntaxFlag(flagString(flags, 'to', 'syntax'));
        const projection = flagString(flags, 'projection');
        const level = flagString(flags, 'level');
        if (symbol) params.symbol = symbol;
        if (heading) params.heading = heading;
        if (nodeId) params.nodeId = nodeId;
        if (targetSyntax) params.targetSyntax = targetSyntax;
        if (projection) params.projection = projection;
        if (level) params.level = level;

        const { result } = await callGatewayRpc<{
          primitive: { pointerId: string; srcKind: string; label: string; canonicalHash: string; text: string };
          projected?: { syntax: string; projection: string; fragment: string; reversible: boolean };
        }>(conn.serverUrl, 'unidit', 'extract', params, conn.token);

        if (asJson) {
          ctx.io.stdout(JSON.stringify(result, null, 2));
          return 0;
        }
        ctx.io.stdout(`Pointer       : ${result.primitive.pointerId} (${result.primitive.srcKind})`);
        ctx.io.stdout(`Label         : ${result.primitive.label}`);
        ctx.io.stdout(`CanonicalHash : ${result.primitive.canonicalHash}`);
        if (result.projected) {
          ctx.io.stdout(`Projected (${result.projected.syntax}, reversible=${result.projected.reversible}):`);
          ctx.io.stdout(result.projected.fragment);
        } else {
          ctx.io.stdout(result.primitive.text);
        }
        return 0;
      }

      case 'bind': {
        const src = rest[0];
        const dstRelPath = flagString(flags, 'dst');
        if (!src || !dstRelPath) {
          ctx.io.stderr(
            `错误: 用法 ${ctx.prog} unidit bind <src-pointer-or-path> --dst <path> [--mode semantic|slot] [--policy one-way-auto|one-way-manual|two-way-lens|pinned]`
          );
          return 1;
        }
        const params: Record<string, unknown> = {
          ...(isPointerIdentifier(src) ? { srcIdOrAlias: src } : { srcVaultRelPath: src }),
          dstRelPath,
        };
        const mode = flagString(flags, 'mode');
        const policy = flagString(flags, 'policy');
        const symbol = flagString(flags, 'symbol');
        const heading = flagString(flags, 'heading');
        const nodeId = flagString(flags, 'node', 'node-id');
        const slotId = flagString(flags, 'slot');
        const projection = flagString(flags, 'projection');
        const dstSyntax = normalizeCliSyntaxFlag(flagString(flags, 'syntax'));
        if (mode) params.anchorMode = mode;
        if (policy) params.policy = policy;
        if (symbol) params.symbol = symbol;
        if (heading) params.heading = heading;
        if (nodeId) params.nodeId = nodeId;
        if (slotId) params.slotId = slotId;
        if (projection) params.projection = projection;
        if (dstSyntax) params.dstSyntax = dstSyntax;

        const { result } = await callGatewayRpc<{
          binding: { id: string; pointerId: string; status: string; policy: string; anchorMode: string; dstRelPath?: string };
          snapshot: { id: string; canonicalHash: string };
        }>(conn.serverUrl, 'unidit', 'bind', params, conn.token);

        if (asJson) {
          ctx.io.stdout(JSON.stringify(result, null, 2));
          return 0;
        }
        ctx.io.stdout(`Binding   : ${result.binding.id} (${result.binding.pointerId})`);
        ctx.io.stdout(`Target    : ${result.binding.dstRelPath ?? dstRelPath}`);
        ctx.io.stdout(`Mode/Pol  : ${result.binding.anchorMode} / ${result.binding.policy}`);
        ctx.io.stdout(`Status    : ${result.binding.status}`);
        ctx.io.stdout(`Snapshot  : ${result.snapshot.id} (${result.snapshot.canonicalHash})`);
        return 0;
      }

      case 'list': {
        const params: Record<string, unknown> = {};
        const dst = flagString(flags, 'dst');
        const status = flagString(flags, 'status');
        const policy = flagString(flags, 'policy');
        const src = flagString(flags, 'src');
        if (dst) params.dstRelPath = dst;
        if (status) params.status = status;
        if (policy) params.policy = policy;
        if (src) params.srcPointerId = src;
        if (flagBool(flags, 'include-detached')) params.includeDetached = true;

        const { result } = await callGatewayRpc<Array<{
          id: string;
          srcKind: string;
          dstRelPath?: string;
          anchorMode: string;
          policy: string;
          status: string;
        }>>(conn.serverUrl, 'unidit', 'listBindings', params, conn.token);

        if (asJson) {
          ctx.io.stdout(JSON.stringify(result, null, 2));
          return 0;
        }
        ctx.io.stdout(
          formatAsciiTable(
            result.map((b) => ({
              id: b.id,
              srcKind: b.srcKind,
              dst: b.dstRelPath ?? '',
              mode: b.anchorMode,
              policy: b.policy,
              status: b.status,
            }))
          )
        );
        return 0;
      }

      case 'check': {
        const params: Record<string, unknown> = {};
        const dst = flagString(flags, 'dst');
        const bindingId = rest[0] ?? flagString(flags, 'binding');
        if (dst) params.dstRelPath = dst;
        if (bindingId) params.bindingId = bindingId;

        const { result } = await callGatewayRpc<{
          checkedCount: number;
          staleCount: number;
          conflictCount: number;
          cleanCount: number;
          pinnedCount: number;
          entries: Array<{ binding: { id: string; dstRelPath?: string }; currentStatus: string; reason: string }>;
        }>(conn.serverUrl, 'unidit', 'checkStale', params, conn.token);

        const failOnStale = flagBool(flags, 'fail-on-stale');
        const hasIssues = result.staleCount > 0 || result.conflictCount > 0;

        if (asJson) {
          ctx.io.stdout(JSON.stringify(result, null, 2));
          return failOnStale && hasIssues ? 1 : 0;
        }
        ctx.io.stdout(
          `Checked=${result.checkedCount} Clean=${result.cleanCount} Stale=${result.staleCount} Conflict=${result.conflictCount} Pinned=${result.pinnedCount}`
        );
        if (result.entries.length > 0) {
          ctx.io.stdout(
            formatAsciiTable(
              result.entries.map((e) => ({
                id: e.binding.id,
                dst: e.binding.dstRelPath ?? '',
                status: e.currentStatus,
                reason: e.reason,
              }))
            )
          );
        }
        return failOnStale && hasIssues ? 1 : 0;
      }

      case 'sync': {
        const params: Record<string, unknown> = {};
        const bindingId = rest[0] ?? flagString(flags, 'binding');
        const dst = flagString(flags, 'dst');
        if (bindingId) params.bindingId = bindingId;
        if (dst) params.dstRelPath = dst;
        if (flagBool(flags, 'dry-run')) params.dryRun = true;
        if (flagBool(flags, 'force')) params.force = true;

        const { result } = await callGatewayRpc<{
          dryRun: boolean;
          syncedCount: number;
          skippedCount: number;
          conflictCount: number;
          items: Array<{ bindingId: string; dstRelPath: string; status: string; changed: boolean }>;
        }>(conn.serverUrl, 'unidit', 'sync', params, conn.token);

        if (asJson) {
          ctx.io.stdout(JSON.stringify(result, null, 2));
          return 0;
        }
        ctx.io.stdout(
          `Sync (dryRun=${result.dryRun}): synced=${result.syncedCount} skipped=${result.skippedCount} conflict=${result.conflictCount}`
        );
        return 0;
      }

      case 'push-back': {
        const bindingId = rest[0];
        if (!bindingId) {
          ctx.io.stderr(`错误: 用法 ${ctx.prog} unidit push-back <binding-id> [--fragment <text>] [--dry-run]`);
          return 1;
        }
        const params: Record<string, unknown> = { bindingId };
        const editedFragment = flagString(flags, 'fragment');
        if (editedFragment !== undefined) params.editedFragment = editedFragment;
        if (flagBool(flags, 'dry-run')) params.dryRun = true;

        const { result } = await callGatewayRpc<{
          srcRelPath: string;
          applied: boolean;
          previousSrcHash: string;
          nextSrcHash: string;
        }>(conn.serverUrl, 'unidit', 'pushBack', params, conn.token);

        if (asJson) {
          ctx.io.stdout(JSON.stringify(result, null, 2));
          return 0;
        }
        ctx.io.stdout(`PushBack  : ${result.srcRelPath} (applied=${result.applied})`);
        ctx.io.stdout(`PrevHash  : ${result.previousSrcHash}`);
        ctx.io.stdout(`NextHash  : ${result.nextSrcHash}`);
        return 0;
      }

      case 'detach': {
        const bindingId = rest[0];
        if (!bindingId) {
          ctx.io.stderr(`错误: 用法 ${ctx.prog} unidit detach <binding-id> [--no-strip]`);
          return 1;
        }
        const params: Record<string, unknown> = {
          bindingId,
          stripSlotMarkers: !flagBool(flags, 'no-strip'),
        };
        const { result } = await callGatewayRpc<{
          binding: { id: string; status: string };
          dstRelPath?: string;
          strippedMarkersCount: number;
        }>(conn.serverUrl, 'unidit', 'detach', params, conn.token);

        if (asJson) {
          ctx.io.stdout(JSON.stringify(result, null, 2));
          return 0;
        }
        ctx.io.stdout(
          `Detached  : ${result.binding.id} (status=${result.binding.status}, strippedMarkers=${result.strippedMarkersCount})`
        );
        return 0;
      }

      case 'export': {
        const params: Record<string, unknown> = {};
        const dst = flagString(flags, 'dst');
        const outFile = flagString(flags, 'out');
        if (dst) params.dstRelPath = dst;

        const { result } = await callGatewayRpc<Record<string, unknown>>(
          conn.serverUrl,
          'unidit',
          'exportSidecar',
          params,
          conn.token
        );
        const serialized = JSON.stringify(result, null, 2);
        if (outFile) {
          await fs.mkdir(path.dirname(path.resolve(outFile)), { recursive: true });
          await fs.writeFile(path.resolve(outFile), `${serialized}\n`, 'utf8');
        }
        ctx.io.stdout(serialized);
        return 0;
      }

      case 'clusters': {
        const { result } = await callGatewayRpc<
          Array<{ rootKey: string; size: number; members: Array<{ key: string; relPath: string; policy?: string; status?: string }> }>
        >(conn.serverUrl, 'unidit', 'listClusters', {}, conn.token);
        if (asJson) {
          ctx.io.stdout(JSON.stringify(result, null, 2));
          return 0;
        }
        ctx.io.stdout(
          formatAsciiTable(
            result.map((c) => ({
              rootKey: c.rootKey,
              size: c.size,
              files: c.members.map((m) => m.relPath).filter(Boolean).join(', '),
            }))
          )
        );
        return 0;
      }

      case 'propagate': {
        const params: Record<string, unknown> = {};
        const file = flagString(flags, 'file') ?? rest[0];
        const docId = flagString(flags, 'doc', 'doc-id');
        const authorNodeId = flagString(flags, 'node', 'node-id');
        if (file) params.file = file;
        if (docId) params.docId = docId;
        if (authorNodeId) params.authorNodeId = authorNodeId;
        if (flagBool(flags, 'dry-run')) params.dryRun = true;

        const { result } = await callGatewayRpc<{
          authorDocId: string;
          updatedFiles: string[];
          updatedNodeCount: number;
          staleBindings: string[];
        }>(conn.serverUrl, 'unidit', 'propagateUnimap', params, conn.token);

        if (asJson) {
          ctx.io.stdout(JSON.stringify(result, null, 2));
          return 0;
        }
        ctx.io.stdout(
          `Propagate (${result.authorDocId}): updatedFiles=${result.updatedFiles.length} updatedNodes=${result.updatedNodeCount} stale=${result.staleBindings.length}`
        );
        return 0;
      }

      case 'shelf': {
        const shelfSub = rest[0];
        const shelfRest = rest.slice(1);
        if (!shelfSub) {
          ctx.io.stderr(
            `错误: 用法 ${ctx.prog} unidit shelf <list|stage|pin|unpin|remove|clear> [args...] [--tier current|pinned|all] [--json]`
          );
          return 1;
        }
        switch (shelfSub) {
          case 'list': {
            const params: Record<string, unknown> = {};
            const tier = flagString(flags, 'tier');
            if (tier) params.tier = tier;
            const { result } = await callGatewayRpc<Array<{
              id: string;
              tier: string;
              kind: string;
              label: string;
              scope: string;
              docId: string | null;
              nodeId: string | null;
              relPath: string | null;
            }>>(conn.serverUrl, 'unidit', 'listShelf', params, conn.token);
            if (asJson) {
              ctx.io.stdout(JSON.stringify(result, null, 2));
              return 0;
            }
            ctx.io.stdout(
              formatAsciiTable(
                result.map((item) => ({
                  id: item.id,
                  tier: item.tier,
                  kind: item.kind,
                  label: item.label,
                  scope: item.scope,
                  target: item.docId && item.nodeId ? `${item.docId}:${item.nodeId}` : item.relPath ?? '',
                }))
              )
            );
            return 0;
          }

          case 'stage': {
            const kind = flagString(flags, 'kind') ?? shelfRest[0];
            const label = flagString(flags, 'label') ?? (flagString(flags, 'kind') ? shelfRest[0] : shelfRest[1]) ?? '';
            if (!kind) {
              ctx.io.stderr(
                `错误: 用法 ${ctx.prog} unidit shelf stage <kind> [label] [--tier current|pinned] [--pointer <id>] [--doc <id>] [--doc-name <name>] [--node <id>] [--rel-path <path>] [--scope node|tree] [--node-count <n>] [--preview <text>]`
              );
              return 1;
            }
            const params: Record<string, unknown> = { kind, label };
            const tier = flagString(flags, 'tier');
            const pointerId = flagString(flags, 'pointer', 'pointer-id');
            const docId = flagString(flags, 'doc', 'doc-id');
            const docName = flagString(flags, 'doc-name');
            const nodeId = flagString(flags, 'node', 'node-id');
            const relPath = flagString(flags, 'rel-path', 'path');
            const scope = flagString(flags, 'scope');
            const nodeCountStr = flagString(flags, 'node-count');
            const previewText = flagString(flags, 'preview', 'preview-text');
            if (tier) params.tier = tier;
            if (pointerId) params.pointerId = pointerId;
            if (docId) params.docId = docId;
            if (docName) params.docName = docName;
            if (nodeId) params.nodeId = nodeId;
            if (relPath) params.relPath = relPath;
            if (scope) params.scope = scope;
            if (nodeCountStr !== undefined) {
              const parsed = Number(nodeCountStr);
              if (!Number.isFinite(parsed)) {
                ctx.io.stderr(`错误: --node-count 必须为数字，收到: ${nodeCountStr}`);
                return 1;
              }
              params.nodeCount = parsed;
            }
            if (previewText !== undefined) params.previewText = previewText;

            const { result } = await callGatewayRpc<{
              item: { id: string; tier: string; kind: string; label: string; scope: string };
              created: boolean;
            }>(conn.serverUrl, 'unidit', 'stageShelf', params, conn.token);
            if (asJson) {
              ctx.io.stdout(JSON.stringify(result, null, 2));
              return 0;
            }
            ctx.io.stdout(
              `Shelf ${result.created ? 'staged' : 'updated'}: ${result.item.id} (${result.item.tier}, ${result.item.kind}, ${result.item.label})`
            );
            return 0;
          }

          case 'pin':
          case 'unpin': {
            const id = shelfRest[0] ?? flagString(flags, 'id');
            if (!id) {
              ctx.io.stderr(`错误: 用法 ${ctx.prog} unidit shelf ${shelfSub} <id>`);
              return 1;
            }
            const pinned = shelfSub === 'pin';
            const { result } = await callGatewayRpc<{
              item: { id: string; tier: string; label: string };
            }>(conn.serverUrl, 'unidit', 'pinShelf', { id, pinned }, conn.token);
            if (asJson) {
              ctx.io.stdout(JSON.stringify(result, null, 2));
              return 0;
            }
            ctx.io.stdout(`Shelf ${result.item.id} -> tier=${result.item.tier} (${result.item.label})`);
            return 0;
          }

          case 'remove': {
            const id = shelfRest[0] ?? flagString(flags, 'id');
            if (!id) {
              ctx.io.stderr(`错误: 用法 ${ctx.prog} unidit shelf remove <id>`);
              return 1;
            }
            const { result } = await callGatewayRpc<{ removed: boolean; id: string }>(
              conn.serverUrl,
              'unidit',
              'removeShelf',
              { id },
              conn.token
            );
            if (asJson) {
              ctx.io.stdout(JSON.stringify(result, null, 2));
              return 0;
            }
            ctx.io.stdout(`Shelf remove ${result.id}: removed=${result.removed}`);
            return 0;
          }

          case 'clear': {
            const params: Record<string, unknown> = {};
            const tier = flagString(flags, 'tier');
            if (tier) params.tier = tier;
            const { result } = await callGatewayRpc<{ removedCount: number; tier: string }>(
              conn.serverUrl,
              'unidit',
              'clearShelf',
              params,
              conn.token
            );
            if (asJson) {
              ctx.io.stdout(JSON.stringify(result, null, 2));
              return 0;
            }
            ctx.io.stdout(`Shelf cleared (${result.tier}): removedCount=${result.removedCount}`);
            return 0;
          }

          default:
            ctx.io.stderr(
              `未知 unidit shelf 子命令: ${shelfSub}（支持 list|stage|pin|unpin|remove|clear）`
            );
            return 1;
        }
      }

      case 'types': {
        const typesSub = rest[0];
        const typesRest = rest.slice(1);
        if (!typesSub) {
          ctx.io.stderr(
            `错误: 用法 ${ctx.prog} unidit types <list|get|upsert|rm> [args...] [--json]`
          );
          return 1;
        }
        switch (typesSub) {
          case 'list': {
            const query = flagString(flags, 'query', 'q') ?? typesRest[0];
            const params: Record<string, unknown> = {};
            if (query) params.query = query;
            const { result } = await callGatewayRpc<{
              types: Array<{
                id: string;
                name: string;
                description?: string;
                builtin?: boolean;
                slots: Array<{ role: string; label: string; targetType?: string; multiplicity?: string }>;
              }>;
            }>(conn.serverUrl, 'unidit.types', 'list', params, conn.token);
            if (asJson) {
              ctx.io.stdout(JSON.stringify(result, null, 2));
              return 0;
            }
            ctx.io.stdout(
              formatAsciiTable(
                result.types.map((t) => ({
                  id: t.id,
                  name: t.name,
                  builtin: t.builtin ? 'yes' : 'no',
                  slots: t.slots.map((s) => `${s.role}(${s.label})`).join(', '),
                  description: t.description ?? '',
                }))
              )
            );
            return 0;
          }

          case 'get': {
            const id = typesRest[0] ?? flagString(flags, 'id');
            if (!id) {
              ctx.io.stderr(`错误: 用法 ${ctx.prog} unidit types get <id> [--json]`);
              return 1;
            }
            const { result } = await callGatewayRpc<{
              type: {
                id: string;
                name: string;
                description?: string;
                builtin?: boolean;
                slots: Array<{
                  role: string;
                  label: string;
                  targetType?: string;
                  multiplicity?: string;
                  ankiField?: string;
                }>;
                ankiProjection?: {
                  modelName?: string;
                  frontTemplate?: string;
                  backTemplate?: string;
                };
              } | null;
            }>(conn.serverUrl, 'unidit.types', 'get', { id }, conn.token);
            if (asJson) {
              ctx.io.stdout(JSON.stringify(result, null, 2));
              return 0;
            }
            if (!result.type) {
              ctx.io.stderr(`未找到类型模板: ${id}`);
              return 1;
            }
            const t = result.type;
            ctx.io.stdout(
              `Type ${t.id} (${t.name})${t.builtin ? ' [builtin]' : ''}${t.description ? ` - ${t.description}` : ''}`
            );
            ctx.io.stdout(
              formatAsciiTable(
                t.slots.map((s) => ({
                  role: s.role,
                  label: s.label,
                  targetType: s.targetType ?? '*',
                  multiplicity: s.multiplicity ?? '*',
                  ankiField: s.ankiField ?? '',
                }))
              )
            );
            return 0;
          }

          case 'upsert': {
            const fileFlag = flagString(flags, 'file', 'f');
            let typePayload: Record<string, unknown> | null = null;
            if (fileFlag) {
              const rawText = await fs.readFile(path.resolve(fileFlag), 'utf8');
              typePayload = JSON.parse(rawText) as Record<string, unknown>;
            } else if (typesRest[0]) {
              const rawArg = typesRest[0];
              if (rawArg.startsWith('@')) {
                const rawText = await fs.readFile(path.resolve(rawArg.slice(1)), 'utf8');
                typePayload = JSON.parse(rawText) as Record<string, unknown>;
              } else {
                typePayload = JSON.parse(rawArg) as Record<string, unknown>;
              }
            } else {
              const id = flagString(flags, 'id');
              const name = flagString(flags, 'name');
              const slotsRaw = flagString(flags, 'slots');
              if (!id || !name) {
                ctx.io.stderr(
                  `错误: 用法 ${ctx.prog} unidit types upsert <json|@file> [--json] 或 --id <id> --name <name> [--description <desc>] [--slots '<json>'] [--file <path>]`
                );
                return 1;
              }
              const slots = slotsRaw ? (JSON.parse(slotsRaw) as unknown) : [];
              typePayload = {
                id,
                name,
                ...(flagString(flags, 'description', 'desc')
                  ? { description: flagString(flags, 'description', 'desc') }
                  : {}),
                slots,
              };
            }

            const { result } = await callGatewayRpc<{
              type: { id: string; name: string; slots: Array<{ role: string; label: string }> };
            }>(conn.serverUrl, 'unidit.types', 'upsert', { type: typePayload }, conn.token);
            if (asJson) {
              ctx.io.stdout(JSON.stringify(result, null, 2));
              return 0;
            }
            ctx.io.stdout(
              `Type saved: ${result.type.id} (${result.type.name}, slots=${result.type.slots.length})`
            );
            return 0;
          }

          case 'rm':
          case 'delete': {
            const id = typesRest[0] ?? flagString(flags, 'id');
            if (!id) {
              ctx.io.stderr(`错误: 用法 ${ctx.prog} unidit types rm <id> [--json]`);
              return 1;
            }
            const { result } = await callGatewayRpc<{ ok: boolean; id: string }>(
              conn.serverUrl,
              'unidit.types',
              'delete',
              { id },
              conn.token
            );
            if (asJson) {
              ctx.io.stdout(JSON.stringify(result, null, 2));
              return 0;
            }
            ctx.io.stdout(`Type rm ${result.id}: ok=${result.ok}`);
            return 0;
          }

          default:
            ctx.io.stderr(
              `未知 unidit types 子命令: ${typesSub}（支持 list|get|upsert|rm）`
            );
            return 1;
        }
      }

      default:
        ctx.io.stderr(
          `未知 unidit 子命令: ${sub}（支持 extract|bind|list|check|sync|push-back|detach|export|clusters|propagate|shelf|types）`
        );
        return 1;
    }
  } catch (e) {
    ctx.io.stderr(`unidit ${sub} 失败: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

// ---------- UniAnki 命令 ----------

async function cmdAnki(
  ctx: Ctx,
  flags: Record<string, string | boolean>,
  positionals: string[]
): Promise<number> {
  const sub = positionals[0];
  const rest = positionals.slice(1);
  const asJson = flagBool(flags, 'json');

  if (!sub) {
    ctx.io.stderr(
      `错误: 用法 ${ctx.prog} anki <info|decks|lectures|models|import <file.apkg>|export [--deck <id>] [--out <relPath>]> [--json]`
    );
    return 1;
  }

  const conn = await requireConnection(ctx, flags);
  if (!conn) return 1;

  try {
    switch (sub) {
      case 'info': {
        const { result } = await callGatewayRpc<{
          engine: string;
          ankiVersion?: string;
          collectionPath?: string;
          fsrsEnabled: boolean;
          deckCount: number;
          noteCount: number;
          cardCount: number;
        }>(conn.serverUrl, 'anki', 'backendInfo', {}, conn.token);
        if (asJson) {
          ctx.io.stdout(JSON.stringify(result, null, 2));
          return 0;
        }
        ctx.io.stdout(`Engine     : ${result.engine}${result.ankiVersion ? ` (Anki ${result.ankiVersion})` : ''}`);
        ctx.io.stdout(`FSRS       : ${result.fsrsEnabled}`);
        if (result.collectionPath) ctx.io.stdout(`Collection : ${result.collectionPath}`);
        ctx.io.stdout(`Counts     : decks=${result.deckCount} notes=${result.noteCount} cards=${result.cardCount}`);
        return 0;
      }

      case 'decks': {
        const { result } = await callGatewayRpc<Array<{
          id: string;
          name: string;
          newCount: number;
          learningCount: number;
          dueCount: number;
          totalCount: number;
          desiredRetention: number;
        }>>(conn.serverUrl, 'anki', 'listDecks', {}, conn.token);
        if (asJson) {
          ctx.io.stdout(JSON.stringify(result, null, 2));
          return 0;
        }
        ctx.io.stdout(
          formatAsciiTable(
            result.map((d) => ({
              id: d.id,
              name: d.name,
              new: d.newCount,
              learn: d.learningCount,
              due: d.dueCount,
              total: d.totalCount,
              retention: d.desiredRetention,
            }))
          )
        );
        return 0;
      }

      case 'lectures': {
        const { result } = await callGatewayRpc<Array<{
          id: string;
          name: string;
          noteCount: number;
          newCount: number;
          learningCount: number;
          dueCount: number;
          totalCount: number;
          desiredRetention: number;
        }>>(conn.serverUrl, 'anki', 'listLectures', {}, conn.token);
        if (asJson) {
          ctx.io.stdout(JSON.stringify(result, null, 2));
          return 0;
        }
        ctx.io.stdout(
          formatAsciiTable(
            result.map((l) => ({
              id: l.id,
              name: l.name,
              notes: l.noteCount,
              new: l.newCount,
              learn: l.learningCount,
              due: l.dueCount,
              total: l.totalCount,
              retention: l.desiredRetention,
            }))
          )
        );
        return 0;
      }

      case 'models': {
        const { result } = await callGatewayRpc<Array<{
          id: string;
          name: string;
          type: string;
          fields: string[];
          templates: Array<{ name?: string }>;
        }>>(conn.serverUrl, 'anki', 'listModels', {}, conn.token);
        if (asJson) {
          ctx.io.stdout(JSON.stringify(result, null, 2));
          return 0;
        }
        ctx.io.stdout(
          formatAsciiTable(
            result.map((m) => ({
              id: m.id,
              name: m.name,
              type: m.type,
              fields: m.fields.join(','),
              templates: m.templates.length,
            }))
          )
        );
        return 0;
      }

      case 'import': {
        const filePath = rest[0] ?? flagString(flags, 'file');
        if (!filePath) {
          ctx.io.stderr(`错误: 用法 ${ctx.prog} anki import <file.apkg>`);
          return 1;
        }
        const { result } = await callGatewayRpc<{
          filePath: string;
          notesFound: number;
          notesAdded: number;
          notesUpdated: number;
          cardsAdded: number;
          totalNotes: number;
          totalCards: number;
        }>(conn.serverUrl, 'anki', 'importApkg', { filePath }, conn.token);
        if (asJson) {
          ctx.io.stdout(JSON.stringify(result, null, 2));
          return 0;
        }
        ctx.io.stdout(`Imported   : ${result.filePath}`);
        ctx.io.stdout(
          `Summary    : found=${result.notesFound} addedNotes=${result.notesAdded} updatedNotes=${result.notesUpdated} addedCards=${result.cardsAdded}`
        );
        return 0;
      }

      case 'export': {
        const params: Record<string, unknown> = {};
        const deckId = flagString(flags, 'deck');
        const outPath = flagString(flags, 'out') ?? rest[0];
        if (deckId) params.deckId = deckId;
        if (outPath) params.outPath = outPath;
        const { result } = await callGatewayRpc<{
          outPath: string;
          deckId: string | null;
          includeScheduling: boolean;
          sizeBytes: number;
        }>(conn.serverUrl, 'anki', 'exportApkg', params, conn.token);
        if (asJson) {
          ctx.io.stdout(JSON.stringify(result, null, 2));
          return 0;
        }
        ctx.io.stdout(`Exported   : ${result.outPath} (${result.sizeBytes} bytes)`);
        if (result.deckId) ctx.io.stdout(`Deck       : ${result.deckId}`);
        return 0;
      }

      default:
        ctx.io.stderr(`未知 anki 子命令: ${sub}（支持 info|decks|lectures|models|import|export）`);
        return 1;
    }
  } catch (e) {
    ctx.io.stderr(`anki ${sub} 失败: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

// ---------- UniMaterials 命令 ----------

function splitCommaFlag(raw: string | undefined): string[] | undefined {
  if (!raw) return undefined;
  const list = raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return list.length > 0 ? list : undefined;
}

function inferMaterialSourceType(payload: string): string {
  const t = payload.trim();
  if (/^https?:\/\//i.test(t)) return 'url';
  if (/^doi:\s*10\./i.test(t) || /^10\.\d{4,9}\//i.test(t)) return 'doi';
  if (/^arxiv:/i.test(t) || /^\d{4}\.\d{4,5}(?:v\d+)?$/i.test(t)) return 'arxiv';
  if (t.startsWith('@')) return 'bibtex';
  if (/^TY\s{1,2}-/m.test(t)) return 'ris';
  return 'file';
}

interface MaterialTagTreeCliNode {
  id: string;
  slug: string;
  name: string;
  aliases: string[];
  children: MaterialTagTreeCliNode[];
}

function renderMaterialTagTreeLines(nodes: MaterialTagTreeCliNode[], prefix = ''): string[] {
  if (nodes.length === 0 && prefix === '') return ['(empty tag tree)'];
  const lines: string[] = [];
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i]!;
    const isLast = i === nodes.length - 1;
    const branch = prefix === '' ? '- ' : isLast ? '`-- ' : '|-- ';
    const aliasText = n.aliases.length > 0 ? ` [aliases: ${n.aliases.join(', ')}]` : '';
    lines.push(`${prefix}${branch}${n.name} (${n.slug}, ${n.id})${aliasText}`);
    const nextPrefix = prefix === '' ? '  ' : `${prefix}${isLast ? '    ' : '|   '}`;
    lines.push(...renderMaterialTagTreeLines(n.children, nextPrefix));
  }
  return lines;
}

async function cmdMaterial(
  ctx: Ctx,
  flags: Record<string, string | boolean>,
  positionals: string[]
): Promise<number> {
  const sub = positionals[0];
  const rest = positionals.slice(1);
  const asJson = flagBool(flags, 'json');

  if (!sub) {
    ctx.io.stderr(
      `错误: 用法 ${ctx.prog} material <info|ingest|list|search|export-bib|export-annotations|import-folder|sync-zotero|migrate-legacy|tag-tree> [args...] [--json]`
    );
    return 1;
  }

  const conn = await requireConnection(ctx, flags);
  if (!conn) return 1;

  try {
    switch (sub) {
      case 'info': {
        const { result } = await callGatewayRpc<{
          materialsRoot: string;
          workspaceRoot: string;
          productRoot: string;
          exists?: boolean;
          counts: {
            items: number;
            attachments: number;
            annotations: number;
            tags: number;
            collections: number;
            smartCollections: number;
          };
        }>(conn.serverUrl, 'materials', 'info', {}, conn.token);
        if (asJson) {
          ctx.io.stdout(JSON.stringify(result, null, 2));
          return 0;
        }
        ctx.io.stdout(`Materials : ${result.materialsRoot}`);
        ctx.io.stdout(`Workspace : ${result.workspaceRoot}`);
        ctx.io.stdout(`Product   : ${result.productRoot}`);
        ctx.io.stdout(
          `Counts    : items=${result.counts.items} attachments=${result.counts.attachments} annotations=${result.counts.annotations} tags=${result.counts.tags} collections=${result.counts.collections} smart=${result.counts.smartCollections}`
        );
        return 0;
      }

      case 'ingest': {
        const payload = rest.join(' ').trim() || flagString(flags, 'payload') || '';
        const sourceType = flagString(flags, 'source') ?? inferMaterialSourceType(payload);
        if (!payload && sourceType !== 'zotero') {
          ctx.io.stderr(
            `错误: 用法 ${ctx.prog} material ingest <payload> [--source file|url|doi|arxiv|bibtex|ris|text|zotero] [--type <assetType>] [--title <t>] [--tag <t1,t2>] [--collection <id>] [--triage inbox|curated|archived]`
          );
          return 1;
        }
        const params: Record<string, unknown> = { sourceType, payload };
        const assetType = flagString(flags, 'type');
        const title = flagString(flags, 'title');
        const tags = splitCommaFlag(flagString(flags, 'tag', 'tags'));
        const collectionId = flagString(flags, 'collection');
        const triageStatus = flagString(flags, 'triage');
        if (assetType) params.assetType = assetType;
        if (title) params.title = title;
        if (tags) params.tags = tags;
        if (collectionId) params.collectionId = collectionId;
        if (triageStatus) params.triageStatus = triageStatus;

        const { result } = await callGatewayRpc<{
          item: { id: string; assetType: string; title: string; triageStatus: string };
          items: Array<{ id: string }>;
          created: boolean;
          deduplicated: boolean;
          warning?: string;
        }>(conn.serverUrl, 'materials', 'ingest', params, conn.token);

        if (asJson) {
          ctx.io.stdout(JSON.stringify(result, null, 2));
          return 0;
        }
        ctx.io.stdout(
          `Material   : ${result.item.id} (${result.item.assetType}, ${result.item.triageStatus})`
        );
        ctx.io.stdout(`Title      : ${result.item.title}`);
        ctx.io.stdout(
          `Status     : created=${result.created} deduplicated=${result.deduplicated} count=${result.items.length}`
        );
        if (result.warning) ctx.io.stdout(`Warning    : ${result.warning}`);
        return 0;
      }

      case 'list':
      case 'search': {
        const params: Record<string, unknown> = {};
        const query = rest.join(' ').trim() || flagString(flags, 'query');
        const assetType = flagString(flags, 'type');
        const triage = flagString(flags, 'triage');
        const tags = splitCommaFlag(flagString(flags, 'tag', 'tags'));
        const collectionId = flagString(flags, 'collection');
        const limit = flagNumber(flags, 'limit');
        const minRating = flagNumber(flags, 'min-rating');
        const yearFrom = flagNumber(flags, 'year-from');
        const yearTo = flagNumber(flags, 'year-to');

        if (sub === 'search') {
          if (query) params.query = query;
          if (assetType) params.assetTypes = splitCommaFlag(assetType);
          if (triage) params.triageStatuses = splitCommaFlag(triage);
          if (tags) params.tagSlugs = tags;
          if (flagBool(flags, 'include-subtags')) params.includeSubtags = true;
          if (collectionId) params.collectionId = collectionId;
          if (minRating !== undefined) params.minRating = minRating;
          if (yearFrom !== undefined) params.yearFrom = yearFrom;
          if (yearTo !== undefined) params.yearTo = yearTo;
          if (limit !== undefined) params.limit = limit;
        } else {
          if (assetType) params.assetType = assetType;
          if (triage) params.triageStatus = triage;
          if (collectionId) params.collectionId = collectionId;
          if (minRating !== undefined) params.minRating = minRating;
          if (yearFrom !== undefined) params.yearFrom = yearFrom;
          if (yearTo !== undefined) params.yearTo = yearTo;
          if (limit !== undefined) params.limit = limit;
        }

        const method = sub === 'search' ? 'search' : 'list';
        const { result } = await callGatewayRpc<
          Array<{
            id: string;
            assetType: string;
            title: string;
            triageStatus: string;
            year?: number;
            tags: Array<{ slug: string }>;
          }>
        >(conn.serverUrl, 'materials', method, params, conn.token);

        if (asJson) {
          ctx.io.stdout(JSON.stringify(result, null, 2));
          return 0;
        }
        ctx.io.stdout(
          formatAsciiTable(
            result.map((it) => ({
              id: it.id,
              type: it.assetType,
              triage: it.triageStatus,
              year: it.year ?? '-',
              tags: it.tags.map((t) => t.slug).join(','),
              title: it.title,
            }))
          )
        );
        return 0;
      }

      case 'export-bib': {
        const format = flagString(flags, 'format') ?? 'bibtex';
        const params: Record<string, unknown> = { format };
        const collectionId = flagString(flags, 'collection');
        const items = splitCommaFlag(flagString(flags, 'items'));
        const outRelPath = flagString(flags, 'out');
        if (collectionId) params.collectionId = collectionId;
        if (items) params.itemIds = items;
        if (outRelPath) params.outRelPath = outRelPath;
        if (flagBool(flags, 'write')) params.writeToProduct = true;

        const { result } = await callGatewayRpc<{
          content: string;
          count: number;
          format: string;
          outPath?: string;
          outRelPath?: string;
        }>(conn.serverUrl, 'materials', 'exportBibliography', params, conn.token);

        if (asJson) {
          ctx.io.stdout(JSON.stringify(result, null, 2));
          return 0;
        }
        if (result.outPath) {
          ctx.io.stdout(`Exported   : ${result.outPath} (${result.count} items, ${result.format})`);
        } else {
          ctx.io.stdout(result.content.trimEnd());
        }
        return 0;
      }

      case 'export-annotations': {
        const materialId = rest[0] ?? flagString(flags, 'id', 'material');
        const pdfPath = flagString(flags, 'pdf');
        const format = flagString(flags, 'format') ?? 'markdown';
        const outRelPath = flagString(flags, 'out');
        const params: Record<string, unknown> = { format };
        if (materialId) params.materialId = materialId;
        if (pdfPath) params.pdfPath = pdfPath;
        if (outRelPath) params.outRelPath = outRelPath;

        const { result } = await callGatewayRpc<{
          outPath: string;
          outRelPath: string;
          markdown: string;
          jsonPath?: string;
          count: number;
        }>(conn.serverUrl, 'materials', 'exportAnnotationsProduct', params, conn.token);

        if (asJson) {
          ctx.io.stdout(JSON.stringify(result, null, 2));
          return 0;
        }
        ctx.io.stdout(`Exported   : ${result.outPath} (count=${result.count})`);
        if (result.jsonPath) ctx.io.stdout(`JSON       : ${result.jsonPath}`);
        return 0;
      }

      case 'import-folder': {
        const target = rest[0];
        const dirPath = flagString(flags, 'dir') ?? (target && path.isAbsolute(target) ? target : undefined);
        const materialsSubdir = flagString(flags, 'materials-subdir');
        const vaultSubdir =
          flagString(flags, 'vault-subdir') ??
          (materialsSubdir === undefined && target && !path.isAbsolute(target) ? target : undefined);
        const collectionId = flagString(flags, 'collection');
        const tags = splitCommaFlag(flagString(flags, 'tag', 'tags'));
        const params: Record<string, unknown> = {};
        if (dirPath) params.dirPath = dirPath;
        if (vaultSubdir !== undefined) params.vaultSubdir = vaultSubdir;
        if (materialsSubdir !== undefined) params.materialsSubdir = materialsSubdir;
        if (collectionId) params.collectionId = collectionId;
        if (tags) params.tags = tags;
        if (flagBool(flags, 'no-recursive')) params.recursive = false;

        const { result } = await callGatewayRpc<{
          importedCount: number;
          createdCount: number;
          updatedCount: number;
          deduplicatedCount: number;
        }>(conn.serverUrl, 'materials', 'importFolder', params, conn.token);

        if (asJson) {
          ctx.io.stdout(JSON.stringify(result, null, 2));
          return 0;
        }
        ctx.io.stdout(
          `Imported   : total=${result.importedCount} created=${result.createdCount} deduplicated=${result.deduplicatedCount}`
        );
        return 0;
      }

      case 'sync-zotero': {
        const params: Record<string, unknown> = {};
        const collection = flagString(flags, 'collection') ?? rest[0];
        const limit = flagNumber(flags, 'limit');
        if (collection) params.collection = collection;
        if (limit !== undefined) params.limit = limit;

        const { result } = await callGatewayRpc<{
          syncedCount: number;
          createdCount: number;
          updatedCount: number;
          mode: string;
          collection?: string;
        }>(conn.serverUrl, 'materials', 'syncZotero', params, conn.token);

        if (asJson) {
          ctx.io.stdout(JSON.stringify(result, null, 2));
          return 0;
        }
        ctx.io.stdout(
          `Zotero     : synced=${result.syncedCount} created=${result.createdCount} updated=${result.updatedCount} mode=${result.mode}`
        );
        return 0;
      }

      case 'migrate-legacy': {
        const categories = splitCommaFlag(flagString(flags, 'categories'));
        const params: Record<string, unknown> = {};
        if (categories) params.categories = categories;

        const { result } = await callGatewayRpc<{
          migrated: number;
          skipped: number;
          itemIds: string[];
        }>(conn.serverUrl, 'materials', 'migrateLegacyDatasets', params, conn.token);

        if (asJson) {
          ctx.io.stdout(JSON.stringify(result, null, 2));
          return 0;
        }
        ctx.io.stdout(`Migrated   : migrated=${result.migrated} skipped=${result.skipped}`);
        return 0;
      }

      case 'tag-tree': {
        const { result } = await callGatewayRpc<MaterialTagTreeCliNode[]>(
          conn.serverUrl,
          'materials',
          'tagTree',
          {},
          conn.token
        );
        if (asJson) {
          ctx.io.stdout(JSON.stringify(result, null, 2));
          return 0;
        }
        for (const line of renderMaterialTagTreeLines(result)) {
          ctx.io.stdout(line);
        }
        return 0;
      }

      default:
        ctx.io.stderr(
          `未知 material 子命令: ${sub}（支持 info|ingest|list|search|export-bib|export-annotations|import-folder|sync-zotero|migrate-legacy|tag-tree）`
        );
        return 1;
    }
  } catch (e) {
    ctx.io.stderr(`material ${sub} 失败: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

async function cmdLab(
  ctx: Ctx,
  flags: Record<string, string | boolean>,
  positionals: string[]
): Promise<number> {
  const sub = positionals[0];
  const asJson = flagBool(flags, 'json');

  if (!sub) {
    ctx.io.stderr(
      `错误: 用法 ${ctx.prog} lab <health|traces|analytics|sessions|export-nb|kernels> [args...] [--json]`
    );
    return 1;
  }

  const conn = await requireConnection(ctx, flags);
  if (!conn) return 1;

  try {
    switch (sub) {
      case 'health': {
        const { result } = await callGatewayRpc<{
          ok: boolean;
          ptc: {
            backendMode: string;
            totalExecutions: number;
            ipython: { available: boolean; pythonPath: string | null; pythonVersion?: string; ipythonVersion?: string };
          };
          totalTraces: number;
          notebookCount: number;
        }>(conn.serverUrl, 'lab', 'health', {}, conn.token);
        if (asJson) {
          ctx.io.stdout(JSON.stringify(result, null, 2));
          return 0;
        }
        ctx.io.stdout(`Lab Health : ok=${result.ok} backend=${result.ptc.backendMode}`);
        ctx.io.stdout(
          `IPython    : available=${result.ptc.ipython.available}${result.ptc.ipython.ipythonVersion ? ` v${result.ptc.ipython.ipythonVersion}` : ''}${result.ptc.ipython.pythonPath ? ` (${result.ptc.ipython.pythonPath})` : ''}`
        );
        ctx.io.stdout(`Counts     : traces=${result.totalTraces} notebooks=${result.notebookCount} ptcExecs=${result.ptc.totalExecutions}`);
        return 0;
      }

      case 'traces': {
        const params: Record<string, unknown> = {};
        const source = flagString(flags, 'source');
        const toolName = flagString(flags, 'tool');
        const agentName = flagString(flags, 'agent');
        const sessionId = flagString(flags, 'session');
        const limit = flagNumber(flags, 'limit');
        if (source) params.source = source;
        if (toolName) params.toolName = toolName;
        if (agentName) params.agentName = agentName;
        if (sessionId) params.sessionId = sessionId;
        if (limit !== undefined) params.limit = limit;

        const { result } = await callGatewayRpc<{
          traces: Array<{
            id: string;
            source: string;
            toolName: string;
            agentName?: string;
            sessionId?: string;
            ok: boolean;
            durationMs: number;
            timestamp: number;
          }>;
          total: number;
        }>(conn.serverUrl, 'lab', 'listTraces', params, conn.token);
        if (asJson) {
          ctx.io.stdout(JSON.stringify(result, null, 2));
          return 0;
        }
        if (result.traces.length === 0) {
          ctx.io.stdout('Traces     : (empty)');
          return 0;
        }
        ctx.io.stdout(
          formatAsciiTable(
            result.traces.map((t) => ({
              id: t.id,
              source: t.source,
              tool: t.toolName,
              agent: t.agentName ?? '-',
              session: t.sessionId ?? '-',
              ok: t.ok,
              ms: t.durationMs,
            }))
          )
        );
        return 0;
      }

      case 'analytics': {
        const params: Record<string, unknown> = {};
        const source = flagString(flags, 'source');
        const agentName = flagString(flags, 'agent');
        const sessionId = flagString(flags, 'session');
        if (source) params.source = source;
        if (agentName) params.agentName = agentName;
        if (sessionId) params.sessionId = sessionId;

        const { result } = await callGatewayRpc<{
          totalCalls: number;
          successCalls: number;
          errorCalls: number;
          successRate: number;
          avgDurationMs: number;
          p50DurationMs: number;
          p95DurationMs: number;
        }>(conn.serverUrl, 'lab', 'analytics', params, conn.token);
        if (asJson) {
          ctx.io.stdout(JSON.stringify(result, null, 2));
          return 0;
        }
        ctx.io.stdout(
          `Calls      : total=${result.totalCalls} ok=${result.successCalls} err=${result.errorCalls} rate=${(result.successRate * 100).toFixed(1)}%`
        );
        ctx.io.stdout(
          `Latency    : avg=${result.avgDurationMs}ms p50=${result.p50DurationMs}ms p95=${result.p95DurationMs}ms`
        );
        return 0;
      }

      case 'sessions': {
        const { result } = await callGatewayRpc<{
          sessions: Array<{
            sessionId: string;
            kernelKind: string;
            alive: boolean;
            executionCount: number;
            variablesCount: number;
          }>;
          activeSessionIds: string[];
        }>(conn.serverUrl, 'ptc', 'listSessions', {}, conn.token);
        if (asJson) {
          ctx.io.stdout(JSON.stringify(result, null, 2));
          return 0;
        }
        if (result.sessions.length === 0) {
          ctx.io.stdout('Sessions   : (none)');
          return 0;
        }
        ctx.io.stdout(
          formatAsciiTable(
            result.sessions.map((s) => ({
              sessionId: s.sessionId,
              kernel: s.kernelKind,
              alive: s.alive,
              execs: s.executionCount,
              vars: s.variablesCount,
            }))
          )
        );
        return 0;
      }

      case 'export-nb': {
        const params: Record<string, unknown> = {};
        const sessionId = flagString(flags, 'session');
        const agentName = flagString(flags, 'agent');
        const source = flagString(flags, 'source');
        const outRelPath = flagString(flags, 'out');
        const target = flagString(flags, 'target');
        const title = flagString(flags, 'title');
        const limit = flagNumber(flags, 'limit');
        if (sessionId) params.sessionId = sessionId;
        if (agentName) params.agentName = agentName;
        if (source) params.source = source;
        if (outRelPath) params.outRelPath = outRelPath;
        if (target) params.target = target;
        if (title) params.title = title;
        if (limit !== undefined) params.limit = limit;

        const { result } = await callGatewayRpc<{
          target: string;
          outRelPath: string;
          traceCount: number;
          cellCount: number;
          absPath?: string;
        }>(conn.serverUrl, 'lab', 'exportTracesAsNotebook', params, conn.token);
        if (asJson) {
          ctx.io.stdout(JSON.stringify(result, null, 2));
          return 0;
        }
        ctx.io.stdout(
          `Exported   : target=${result.target} path=${result.outRelPath} traces=${result.traceCount} cells=${result.cellCount}`
        );
        return 0;
      }

      case 'kernels': {
        const kSub = positionals[1] ?? 'list';
        const parseOptBool = (posName: string, negName: string): boolean | undefined => {
          const pos = flags[posName];
          if (pos === true || pos === 'true' || pos === '1') return true;
          if (pos === 'false' || pos === '0') return false;
          const neg = flags[negName];
          if (neg === true || neg === 'true' || neg === '1') return false;
          return undefined;
        };

        if (kSub === 'list' || kSub === 'ls') {
          const { result } = await callGatewayRpc<{
            kernels: Array<{
              id: string;
              name: string;
              language: string;
              command: string;
              persistentSession: boolean;
              allowBash: boolean;
              allowNetwork: boolean;
              allowFileWrite: boolean;
              builtin?: boolean;
            }>;
          }>(conn.serverUrl, 'lab.kernels', 'list', {}, conn.token);
          if (asJson) {
            ctx.io.stdout(JSON.stringify(result, null, 2));
            return 0;
          }
          if (result.kernels.length === 0) {
            ctx.io.stdout('Kernels    : (none)');
            return 0;
          }
          ctx.io.stdout(
            formatAsciiTable(
              result.kernels.map((k) => ({
                id: k.id,
                name: k.name,
                lang: k.language,
                cmd: k.command,
                persistent: k.persistentSession,
                bash: k.allowBash,
                builtin: Boolean(k.builtin),
              }))
            )
          );
          return 0;
        }

        if (kSub === 'get') {
          const id = positionals[2] ?? flagString(flags, 'id');
          if (!id) {
            ctx.io.stderr(`错误: 用法 ${ctx.prog} lab kernels get <id> [--json]`);
            return 1;
          }
          const { result } = await callGatewayRpc<{ kernel: Record<string, unknown> | null }>(
            conn.serverUrl,
            'lab.kernels',
            'get',
            { id },
            conn.token
          );
          if (asJson) {
            ctx.io.stdout(JSON.stringify(result, null, 2));
            return 0;
          }
          if (!result.kernel) {
            ctx.io.stderr(`未找到 kernel: ${id}`);
            return 1;
          }
          ctx.io.stdout(JSON.stringify(result.kernel, null, 2));
          return 0;
        }

        if (kSub === 'upsert' || kSub === 'add' || kSub === 'set') {
          const id = positionals[2] ?? flagString(flags, 'id');
          const name = flagString(flags, 'name') ?? id;
          const language = flagString(flags, 'language', 'lang') ?? 'python';
          const command = flagString(flags, 'command', 'cmd') ?? (language === 'node' ? 'node' : language === 'bash' ? 'bash' : 'python3');
          if (!id) {
            ctx.io.stderr(
              `错误: 用法 ${ctx.prog} lab kernels upsert <id> --name <name> [--lang python] [--cmd python3] [--args a,b] [--persistent|--no-persistent] [--allow-bash|--no-bash] [--allow-network|--no-network] [--allow-file-write|--no-file-write] [--json]`
            );
            return 1;
          }
          const rawArgs = flagString(flags, 'args');
          const args = rawArgs ? rawArgs.split(',').map((s) => s.trim()).filter(Boolean) : undefined;
          const persistentSession = parseOptBool('persistent', 'no-persistent');
          const allowBash = parseOptBool('allow-bash', 'no-bash');
          const allowNetwork = parseOptBool('allow-network', 'no-network');
          const allowFileWrite = parseOptBool('allow-file-write', 'no-file-write');
          const cwd = flagString(flags, 'cwd');
          const description = flagString(flags, 'description', 'desc');
          const params: Record<string, unknown> = { id, name, language, command };
          if (args !== undefined) params.args = args;
          if (cwd !== undefined) params.cwd = cwd;
          if (description !== undefined) params.description = description;
          if (persistentSession !== undefined) params.persistentSession = persistentSession;
          if (allowBash !== undefined) params.allowBash = allowBash;
          if (allowNetwork !== undefined) params.allowNetwork = allowNetwork;
          if (allowFileWrite !== undefined) params.allowFileWrite = allowFileWrite;

          const { result } = await callGatewayRpc<{
            kernel: { id: string; name: string; language: string; persistentSession: boolean; allowBash: boolean };
          }>(conn.serverUrl, 'lab.kernels', 'upsert', params, conn.token);
          if (asJson) {
            ctx.io.stdout(JSON.stringify(result, null, 2));
            return 0;
          }
          ctx.io.stdout(
            `Kernel upserted: ${result.kernel.id} (${result.kernel.name}, lang=${result.kernel.language}, persistent=${result.kernel.persistentSession}, bash=${result.kernel.allowBash})`
          );
          return 0;
        }

        if (kSub === 'rm' || kSub === 'delete' || kSub === 'del') {
          const id = positionals[2] ?? flagString(flags, 'id');
          if (!id) {
            ctx.io.stderr(`错误: 用法 ${ctx.prog} lab kernels rm <id> [--json]`);
            return 1;
          }
          const { result } = await callGatewayRpc<{ deleted: boolean; id: string }>(
            conn.serverUrl,
            'lab.kernels',
            'delete',
            { id },
            conn.token
          );
          if (asJson) {
            ctx.io.stdout(JSON.stringify(result, null, 2));
            return 0;
          }
          ctx.io.stdout(`Kernel ${result.id}: deleted=${result.deleted}`);
          return 0;
        }

        ctx.io.stderr(`未知 lab kernels 子命令: ${kSub}（支持 list|get|upsert|rm）`);
        return 1;
      }

      default:
        ctx.io.stderr(
          `未知 lab 子命令: ${sub}（支持 health|traces|analytics|sessions|export-nb|kernels）`
        );
        return 1;
    }
  } catch (e) {
    ctx.io.stderr(`lab ${sub} 失败: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

// ---------- UniDesign 命令 ----------

async function cmdDesign(
  ctx: Ctx,
  flags: Record<string, string | boolean>,
  positionals: string[]
): Promise<number> {
  const sub = positionals[0];
  const rest = positionals.slice(1);
  const asJson = flagBool(flags, 'json');

  if (!sub) {
    ctx.io.stderr(
      `错误: 用法 ${ctx.prog} design <health|init|list|tokens|penpot|bake> [args...] [--json]`
    );
    return 1;
  }

  const conn = await requireConnection(ctx, flags);
  if (!conn) return 1;

  try {
    switch (sub) {
      case 'health': {
        const { result } = await callGatewayRpc<{
          ok: boolean;
          dbOpen: boolean;
          counts: {
            files: number;
            pages: number;
            boards: number;
            components: number;
            tokenSets: number;
          };
          penpotConfigured: boolean;
        }>(conn.serverUrl, 'design', 'health', {}, conn.token);
        if (asJson) {
          ctx.io.stdout(JSON.stringify(result, null, 2));
          return 0;
        }
        ctx.io.stdout(
          `Design Health : ok=${result.ok} dbOpen=${result.dbOpen} penpotConfigured=${result.penpotConfigured}`
        );
        ctx.io.stdout(
          `Counts        : files=${result.counts.files} pages=${result.counts.pages} boards=${result.counts.boards} components=${result.counts.components} tokenSets=${result.counts.tokenSets}`
        );
        return 0;
      }

      case 'init': {
        const name = rest.join(' ').trim() || flagString(flags, 'name') || '';
        if (!name) {
          ctx.io.stderr(`错误: 用法 ${ctx.prog} design init <name> [--id <fileId>]`);
          return 1;
        }
        const params: Record<string, unknown> = { name };
        const id = flagString(flags, 'id');
        if (id) params.id = id;
        const syncMode = flagString(flags, 'sync-mode');
        if (syncMode) params.syncMode = syncMode;

        const { result: file } = await callGatewayRpc<{
          id: string;
          pointerId: string;
          name: string;
          syncMode: string;
        }>(conn.serverUrl, 'design', 'fileCreate', params, conn.token);
        const { result: existingPages } = await callGatewayRpc<Array<{ id: string; name: string }>>(
          conn.serverUrl,
          'design',
          'pageList',
          { fileId: file.id },
          conn.token
        );
        const page =
          existingPages.length > 0
            ? existingPages[0]!
            : (
                await callGatewayRpc<{ id: string; name: string }>(
                  conn.serverUrl,
                  'design',
                  'pageUpsert',
                  { fileId: file.id, name: 'Page 1', index: 0 },
                  conn.token
                )
              ).result;

        const out = { file, page };
        if (asJson) {
          ctx.io.stdout(JSON.stringify(out, null, 2));
          return 0;
        }
        ctx.io.stdout(`DesignFile : ${file.id} (${file.name})`);
        ctx.io.stdout(`Pointer    : ${file.pointerId}`);
        ctx.io.stdout(`Page       : ${page.id} (${page.name})`);
        return 0;
      }

      case 'list': {
        const fileId = flagString(flags, 'file', 'file-id') ?? rest[0];
        const kind = flagString(flags, 'kind') ?? (fileId ? 'all' : 'files');
        if (kind === 'files' || (!fileId && kind === 'all')) {
          const { result: files } = await callGatewayRpc<
            Array<{
              id: string;
              name: string;
              syncMode: string;
              pointerId: string;
            }>
          >(conn.serverUrl, 'design', 'fileList', {}, conn.token);
          if (asJson) {
            ctx.io.stdout(JSON.stringify(files, null, 2));
            return 0;
          }
          ctx.io.stdout(
            formatAsciiTable(
              files.map((f) => ({
                id: f.id,
                name: f.name,
                syncMode: f.syncMode,
                pointerId: f.pointerId,
              }))
            )
          );
          return 0;
        }

        if (kind === 'boards') {
          const { result: boards } = await callGatewayRpc<
            Array<{
              id: string;
              fileId: string;
              pageId: string;
              name: string;
              width: number;
              height: number;
              layoutMode: string;
            }>
          >(conn.serverUrl, 'design', 'boardList', fileId ? { fileId } : {}, conn.token);
          if (asJson) {
            ctx.io.stdout(JSON.stringify(boards, null, 2));
            return 0;
          }
          ctx.io.stdout(
            formatAsciiTable(
              boards.map((b) => ({
                id: b.id,
                name: b.name,
                size: `${b.width}x${b.height}`,
                layout: b.layoutMode,
                fileId: b.fileId,
              }))
            )
          );
          return 0;
        }

        if (kind === 'components') {
          const { result: components } = await callGatewayRpc<
            Array<{ id: string; fileId: string; name: string; variants: unknown[] }>
          >(conn.serverUrl, 'design', 'componentList', fileId ? { fileId } : {}, conn.token);
          if (asJson) {
            ctx.io.stdout(JSON.stringify(components, null, 2));
            return 0;
          }
          ctx.io.stdout(
            formatAsciiTable(
              components.map((c) => ({
                id: c.id,
                name: c.name,
                variants: c.variants.length,
                fileId: c.fileId,
              }))
            )
          );
          return 0;
        }

        if (kind === 'tokens') {
          const { result: tokenSets } = await callGatewayRpc<
            Array<{ id: string; fileId: string; slug: string; name: string }>
          >(conn.serverUrl, 'design', 'tokensList', fileId ? { fileId } : {}, conn.token);
          if (asJson) {
            ctx.io.stdout(JSON.stringify(tokenSets, null, 2));
            return 0;
          }
          ctx.io.stdout(
            formatAsciiTable(
              tokenSets.map((t) => ({
                id: t.id,
                slug: t.slug,
                name: t.name,
                fileId: t.fileId,
              }))
            )
          );
          return 0;
        }

        if (!fileId) {
          ctx.io.stderr(`错误: --kind ${kind} 需要指定 <fileId> 或 --file <fileId>`);
          return 1;
        }
        const [pagesRes, boardsRes, compsRes, tokensRes] = await Promise.all([
          callGatewayRpc<Array<{ id: string; name: string; boardCount: number }>>(
            conn.serverUrl,
            'design',
            'pageList',
            { fileId },
            conn.token
          ),
          callGatewayRpc<Array<{ id: string; name: string; width: number; height: number }>>(
            conn.serverUrl,
            'design',
            'boardList',
            { fileId },
            conn.token
          ),
          callGatewayRpc<Array<{ id: string; name: string }>>(
            conn.serverUrl,
            'design',
            'componentList',
            { fileId },
            conn.token
          ),
          callGatewayRpc<Array<{ id: string; slug: string; name: string }>>(
            conn.serverUrl,
            'design',
            'tokensList',
            { fileId },
            conn.token
          ),
        ]);
        const summary = {
          fileId,
          pages: pagesRes.result,
          boards: boardsRes.result,
          components: compsRes.result,
          tokenSets: tokensRes.result,
        };
        if (asJson) {
          ctx.io.stdout(JSON.stringify(summary, null, 2));
          return 0;
        }
        ctx.io.stdout(
          `DesignFile ${fileId}: pages=${summary.pages.length} boards=${summary.boards.length} components=${summary.components.length} tokenSets=${summary.tokenSets.length}`
        );
        if (summary.boards.length > 0) {
          ctx.io.stdout(
            formatAsciiTable(
              summary.boards.map((b) => ({
                id: b.id,
                name: b.name,
                size: `${b.width}x${b.height}`,
              }))
            )
          );
        }
        return 0;
      }

      case 'tokens': {
        const tokSub = rest[0] ?? 'get';
        const tokRest = rest.slice(1);
        if (tokSub === 'get' || tokSub === 'list') {
          const fileId = flagString(flags, 'file', 'file-id');
          const idOrSlug = flagString(flags, 'set', 'token-set') ?? tokRest[0];
          if (tokSub === 'list' || (!idOrSlug && !flagBool(flags, 'resolve'))) {
            const { result } = await callGatewayRpc<
              Array<{ id: string; slug: string; name: string; fileId: string; themeGroup?: string }>
            >(conn.serverUrl, 'design', 'tokensList', fileId ? { fileId } : {}, conn.token);
            if (asJson) {
              ctx.io.stdout(JSON.stringify(result, null, 2));
              return 0;
            }
            ctx.io.stdout(
              formatAsciiTable(
                result.map((t) => ({
                  id: t.id,
                  slug: t.slug,
                  name: t.name,
                  theme: t.themeGroup ?? '-',
                  fileId: t.fileId,
                }))
              )
            );
            return 0;
          }
          const { result } = await callGatewayRpc<Record<string, unknown> | null>(
            conn.serverUrl,
            'design',
            'tokensGet',
            {
              ...(idOrSlug ? { idOrSlugOrPtr: idOrSlug } : {}),
              ...(fileId ? { fileId } : {}),
            },
            conn.token
          );
          if (asJson) {
            ctx.io.stdout(JSON.stringify(result, null, 2));
            return 0;
          }
          if (!result) {
            ctx.io.stdout('TokenSet: (not found)');
            return 0;
          }
          ctx.io.stdout(`TokenSet : ${String(result.id)} (${String(result.name)})`);
          ctx.io.stdout(`Slug     : ${String(result.slug)}`);
          return 0;
        }

        if (tokSub === 'set') {
          const fileId = flagString(flags, 'file', 'file-id') ?? tokRest[0];
          const name = flagString(flags, 'name') ?? (flagString(flags, 'file', 'file-id') ? tokRest[0] : tokRest[1]);
          const tokensRaw =
            flagString(flags, 'tokens') ??
            (flagString(flags, 'file', 'file-id') ? tokRest[1] : tokRest[2]);
          if (!fileId || !name || !tokensRaw) {
            ctx.io.stderr(
              `错误: 用法 ${ctx.prog} design tokens set <fileId> <name> <tokensJsonOrFile> [--slug <s>] [--id <id>]`
            );
            return 1;
          }
          let rawJson = tokensRaw;
          if (!tokensRaw.trim().startsWith('{')) {
            rawJson = await fs.readFile(path.resolve(tokensRaw), 'utf8');
          }
          const tokens = parseJsonObjectArg(rawJson, 'tokens');
          const params: Record<string, unknown> = { fileId, name, tokens };
          const id = flagString(flags, 'id');
          const slug = flagString(flags, 'slug');
          const parentSetId = flagString(flags, 'parent');
          const themeGroup = flagString(flags, 'theme');
          if (id) params.id = id;
          if (slug) params.slug = slug;
          if (parentSetId) params.parentSetId = parentSetId;
          if (themeGroup) params.themeGroup = themeGroup;

          const { result } = await callGatewayRpc<{
            id: string;
            slug: string;
            name: string;
            fileId: string;
          }>(conn.serverUrl, 'design', 'tokensSet', params, conn.token);
          if (asJson) {
            ctx.io.stdout(JSON.stringify(result, null, 2));
            return 0;
          }
          ctx.io.stdout(`TokenSet saved : ${result.id} (${result.slug}, ${result.name})`);
          return 0;
        }

        if (tokSub === 'resolve') {
          const tokenSetIdOrSlug = flagString(flags, 'set', 'token-set') ?? tokRest[0];
          if (!tokenSetIdOrSlug) {
            ctx.io.stderr(`错误: 用法 ${ctx.prog} design tokens resolve <idOrSlug> [--file <fileId>]`);
            return 1;
          }
          const fileId = flagString(flags, 'file', 'file-id');
          const { result } = await callGatewayRpc<{
            setId: string;
            flatValues: Record<string, unknown>;
            warnings: string[];
            contrastPairs: unknown[];
          }>(
            conn.serverUrl,
            'design',
            'tokensResolve',
            { tokenSetIdOrSlug, ...(fileId ? { fileId } : {}) },
            conn.token
          );
          if (asJson) {
            ctx.io.stdout(JSON.stringify(result, null, 2));
            return 0;
          }
          ctx.io.stdout(
            `Resolved (${result.setId}): tokens=${Object.keys(result.flatValues).length} warnings=${result.warnings.length} contrastPairs=${result.contrastPairs.length}`
          );
          return 0;
        }

        if (tokSub === 'project') {
          const tokenSetIdOrSlug = flagString(flags, 'set', 'token-set') ?? tokRest[0];
          const format = flagString(flags, 'format') ?? 'css';
          if (!tokenSetIdOrSlug) {
            ctx.io.stderr(
              `错误: 用法 ${ctx.prog} design tokens project <idOrSlug> [--format css|tailwind|ts|w3c] [--file <fileId>]`
            );
            return 1;
          }
          const fileId = flagString(flags, 'file', 'file-id');
          const { result } = await callGatewayRpc<{ format: string; code: string }>(
            conn.serverUrl,
            'design',
            'tokensProject',
            { tokenSetIdOrSlug, format, ...(fileId ? { fileId } : {}) },
            conn.token
          );
          if (asJson) {
            ctx.io.stdout(JSON.stringify(result, null, 2));
            return 0;
          }
          ctx.io.stdout(result.code.trimEnd());
          return 0;
        }

        if (tokSub === 'contrast') {
          const fgHex = tokRest[0] ?? flagString(flags, 'fg');
          const bgHex = tokRest[1] ?? flagString(flags, 'bg');
          if (!fgHex || !bgHex) {
            ctx.io.stderr(`错误: 用法 ${ctx.prog} design tokens contrast <fgHex> <bgHex>`);
            return 1;
          }
          const { result } = await callGatewayRpc<{
            ratio: number;
            aa: boolean;
            aaa: boolean;
            aaLarge: boolean;
          }>(conn.serverUrl, 'design', 'tokensContrast', { fgHex, bgHex }, conn.token);
          if (asJson) {
            ctx.io.stdout(JSON.stringify(result, null, 2));
            return 0;
          }
          ctx.io.stdout(
            `Contrast ${fgHex} on ${bgHex}: ratio=${result.ratio}:1 AA=${result.aa} AAA=${result.aaa} AALarge=${result.aaLarge}`
          );
          return 0;
        }

        ctx.io.stderr(`未知 design tokens 子命令: ${tokSub}（支持 get|list|set|resolve|project|contrast）`);
        return 1;
      }

      case 'penpot': {
        const penSub = rest[0] ?? 'status';
        const penRest = rest.slice(1);
        if (penSub === 'status') {
          const { result } = await callGatewayRpc<{
            configured: boolean;
            reachability: string;
            baseUrl?: string;
            error?: string;
          }>(conn.serverUrl, 'design', 'penpotStatus', {}, conn.token);
          if (asJson) {
            ctx.io.stdout(JSON.stringify(result, null, 2));
            return 0;
          }
          ctx.io.stdout(
            `Penpot : configured=${result.configured} reachability=${result.reachability}${result.baseUrl ? ` (${result.baseUrl})` : ''}`
          );
          if (result.error) ctx.io.stdout(`Error  : ${result.error}`);
          return 0;
        }

        if (penSub === 'configure') {
          const baseUrl = flagString(flags, 'url') ?? penRest[0];
          const accessToken = flagString(flags, 'token');
          const teamId = flagString(flags, 'team');
          const params: Record<string, unknown> = {};
          if (baseUrl) params.baseUrl = baseUrl;
          if (accessToken) params.accessToken = accessToken;
          if (teamId) params.teamId = teamId;
          const { result } = await callGatewayRpc<Record<string, unknown>>(
            conn.serverUrl,
            'design',
            'penpotConfigure',
            params,
            conn.token
          );
          if (asJson) {
            ctx.io.stdout(JSON.stringify(result, null, 2));
            return 0;
          }
          ctx.io.stdout(`Penpot configured: baseUrl=${String(result.baseUrl ?? '(unset)')}`);
          return 0;
        }

        if (penSub === 'pull') {
          const penpotFileId = penRest[0] ?? flagString(flags, 'penpot-file');
          if (!penpotFileId) {
            ctx.io.stderr(`错误: 用法 ${ctx.prog} design penpot pull <penpotFileId> [--file <fileId>] [--name <name>]`);
            return 1;
          }
          const params: Record<string, unknown> = { penpotFileId };
          const fileId = flagString(flags, 'file', 'file-id');
          const name = flagString(flags, 'name');
          if (fileId) params.fileId = fileId;
          if (name) params.name = name;
          const { result } = await callGatewayRpc<{
            ok: boolean;
            reachability: string;
            boardsImported: number;
            error?: string;
          }>(conn.serverUrl, 'design', 'penpotPull', params, conn.token);
          if (asJson) {
            ctx.io.stdout(JSON.stringify(result, null, 2));
            return 0;
          }
          ctx.io.stdout(
            `Penpot Pull : ok=${result.ok} reachability=${result.reachability} boards=${result.boardsImported}${result.error ? ` error=${result.error}` : ''}`
          );
          return result.ok ? 0 : 1;
        }

        if (penSub === 'push') {
          const fileId = penRest[0] ?? flagString(flags, 'file', 'file-id');
          if (!fileId) {
            ctx.io.stderr(`错误: 用法 ${ctx.prog} design penpot push <fileId> [--penpot-file <id>]`);
            return 1;
          }
          const params: Record<string, unknown> = { fileId };
          const penpotFileId = flagString(flags, 'penpot-file');
          const comment = flagString(flags, 'comment');
          if (penpotFileId) params.penpotFileId = penpotFileId;
          if (comment) params.comment = comment;
          const { result } = await callGatewayRpc<{
            ok: boolean;
            reachability: string;
            fileId: string;
            error?: string;
          }>(conn.serverUrl, 'design', 'penpotPush', params, conn.token);
          if (asJson) {
            ctx.io.stdout(JSON.stringify(result, null, 2));
            return 0;
          }
          ctx.io.stdout(
            `Penpot Push : ok=${result.ok} reachability=${result.reachability} fileId=${result.fileId}${result.error ? ` error=${result.error}` : ''}`
          );
          return result.ok ? 0 : 1;
        }

        ctx.io.stderr(`未知 design penpot 子命令: ${penSub}（支持 status|configure|pull|push）`);
        return 1;
      }

      case 'bake': {
        const fileId = rest[0] ?? flagString(flags, 'file', 'file-id');
        if (!fileId) {
          ctx.io.stderr(
            `错误: 用法 ${ctx.prog} design bake <fileId> [--boards <b1,b2>] [--tokens <id>] [--out <relDir>] [--targets svg,tokens-css,html] [--no-strip]`
          );
          return 1;
        }
        const params: Record<string, unknown> = { fileId };
        const boardIds = splitCommaFlag(flagString(flags, 'boards'));
        const tokenSetId = flagString(flags, 'tokens');
        const outDirRelPath = flagString(flags, 'out');
        const targets = splitCommaFlag(flagString(flags, 'targets'));
        const title = flagString(flags, 'title');
        if (boardIds) params.boardIds = boardIds;
        if (tokenSetId) params.tokenSetId = tokenSetId;
        if (outDirRelPath) params.outDirRelPath = outDirRelPath;
        if (targets) params.targets = targets;
        if (title) params.title = title;
        if (flagBool(flags, 'no-strip')) params.stripAnchors = false;

        const { result } = await callGatewayRpc<{
          fileId: string;
          outDirRelPath: string;
          artifacts: Array<{ kind: string; relPath: string; byteSize: number }>;
          strippedAnchorsCount: number;
        }>(conn.serverUrl, 'design', 'bake', params, conn.token);
        if (asJson) {
          ctx.io.stdout(JSON.stringify(result, null, 2));
          return 0;
        }
        ctx.io.stdout(
          `Design Baked : file=${result.fileId} dir=${result.outDirRelPath} artifacts=${result.artifacts.length} strippedAnchors=${result.strippedAnchorsCount}`
        );
        return 0;
      }

      default:
        ctx.io.stderr(
          `未知 design 子命令: ${sub}（支持 health|init|list|tokens|penpot|bake）`
        );
        return 1;
    }
  } catch (e) {
    ctx.io.stderr(`design ${sub} 失败: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

// ---------- UniManager 命令 ----------

async function cmdManager(
  ctx: Ctx,
  flags: Record<string, string | boolean>,
  positionals: string[]
): Promise<number> {
  const sub = positionals[0];
  const rest = positionals.slice(1);
  const asJson = flagBool(flags, 'json');

  if (!sub) {
    ctx.io.stderr(
      `错误: 用法 ${ctx.prog} manager <health|project|issue|cycle|module|milestone|link|plane|bake> [args...] [--json]`
    );
    return 1;
  }

  const conn = await requireConnection(ctx, flags);
  if (!conn) return 1;

  try {
    switch (sub) {
      case 'health': {
        const checkRemote = flagBool(flags, 'check-remote');
        const { result } = await callGatewayRpc<{
          ok: boolean;
          counts: {
            projects: number;
            issues: number;
            cycles: number;
            modules: number;
            milestones: number;
            comments: number;
          };
          plane: { configured: boolean; online?: boolean };
        }>(conn.serverUrl, 'manager', 'health', checkRemote ? { checkRemote } : {}, conn.token);
        if (asJson) {
          ctx.io.stdout(JSON.stringify(result, null, 2));
          return 0;
        }
        ctx.io.stdout(
          `Manager Health : ok=${result.ok} planeConfigured=${result.plane.configured}`
        );
        ctx.io.stdout(
          `Counts         : projects=${result.counts.projects} issues=${result.counts.issues} cycles=${result.counts.cycles} modules=${result.counts.modules} milestones=${result.counts.milestones} comments=${result.counts.comments}`
        );
        return 0;
      }

      case 'project': {
        const pSub = rest[0] ?? 'list';
        const pRest = rest.slice(1);
        if (pSub === 'list') {
          const { result } = await callGatewayRpc<
            Array<{
              id: string;
              key: string;
              name: string;
              issueSeqCounter: number;
              syncMode: string;
            }>
          >(conn.serverUrl, 'manager', 'projectList', {}, conn.token);
          if (asJson) {
            ctx.io.stdout(JSON.stringify(result, null, 2));
            return 0;
          }
          ctx.io.stdout(
            formatAsciiTable(
              result.map((p) => ({
                key: p.key,
                name: p.name,
                issues: p.issueSeqCounter,
                sync: p.syncMode,
                id: p.id,
              }))
            )
          );
          return 0;
        }
        if (pSub === 'create') {
          const key = pRest[0] ?? flagString(flags, 'key');
          const name = pRest.slice(1).join(' ').trim() || flagString(flags, 'name') || '';
          if (!key || !name) {
            ctx.io.stderr(`错误: 用法 ${ctx.prog} manager project create <key> <name> [--desc <d>]`);
            return 1;
          }
          const params: Record<string, unknown> = { key, name };
          const desc = flagString(flags, 'desc', 'description');
          if (desc) params.description = desc;
          const { result } = await callGatewayRpc<{
            id: string;
            key: string;
            name: string;
            pointerId: string;
          }>(conn.serverUrl, 'manager', 'projectCreate', params, conn.token);
          if (asJson) {
            ctx.io.stdout(JSON.stringify(result, null, 2));
            return 0;
          }
          ctx.io.stdout(`Project created : ${result.key} (${result.name}) id=${result.id}`);
          return 0;
        }
        if (pSub === 'get') {
          const idOrKey = pRest[0] ?? flagString(flags, 'key', 'id');
          if (!idOrKey) {
            ctx.io.stderr(`错误: 用法 ${ctx.prog} manager project get <idOrKey>`);
            return 1;
          }
          const { result } = await callGatewayRpc<Record<string, unknown> | null>(
            conn.serverUrl,
            'manager',
            'projectGet',
            { idOrKeyOrAlias: idOrKey },
            conn.token
          );
          if (asJson) {
            ctx.io.stdout(JSON.stringify(result, null, 2));
            return 0;
          }
          if (!result) {
            ctx.io.stdout('Project: (not found)');
            return 0;
          }
          ctx.io.stdout(`Project : ${String(result.key)} (${String(result.name)})`);
          ctx.io.stdout(`ID      : ${String(result.id)}`);
          return 0;
        }
        if (pSub === 'update') {
          const idOrKey = pRest[0] ?? flagString(flags, 'key', 'id');
          if (!idOrKey) {
            ctx.io.stderr(`错误: 用法 ${ctx.prog} manager project update <idOrKey> [--name <n>] [--desc <d>]`);
            return 1;
          }
          const params: Record<string, unknown> = { idOrKey };
          const name = flagString(flags, 'name');
          const desc = flagString(flags, 'desc', 'description');
          if (name) params.name = name;
          if (desc !== undefined) params.description = desc;
          const { result } = await callGatewayRpc<{ id: string; key: string; name: string }>(
            conn.serverUrl,
            'manager',
            'projectUpdate',
            params,
            conn.token
          );
          if (asJson) {
            ctx.io.stdout(JSON.stringify(result, null, 2));
            return 0;
          }
          ctx.io.stdout(`Project updated : ${result.key} (${result.name})`);
          return 0;
        }
        ctx.io.stderr(`未知 manager project 子命令: ${pSub}（支持 list|create|get|update）`);
        return 1;
      }

      case 'issue': {
        const iSub = rest[0] ?? 'list';
        const iRest = rest.slice(1);
        if (iSub === 'list') {
          const params: Record<string, unknown> = {};
          const projectKey = flagString(flags, 'project', 'project-key');
          const stateGroup = flagString(flags, 'state', 'state-group');
          const priority = flagString(flags, 'priority');
          const cycleId = flagString(flags, 'cycle');
          const moduleId = flagString(flags, 'module');
          const search = flagString(flags, 'search', 'query') ?? (iRest.length > 0 ? iRest.join(' ') : undefined);
          const limit = flagNumber(flags, 'limit');
          if (projectKey) params.projectKey = projectKey;
          if (stateGroup) params.stateGroup = stateGroup;
          if (priority) params.priority = priority;
          if (cycleId) params.cycleId = cycleId;
          if (moduleId) params.moduleId = moduleId;
          if (search) params.search = search;
          if (limit !== undefined) params.limit = limit;

          const { result } = await callGatewayRpc<
            Array<{
              identifier: string;
              stateName: string;
              priority: string;
              title: string;
              estimatePoints: number | null;
            }>
          >(conn.serverUrl, 'manager', 'issueList', params, conn.token);
          if (asJson) {
            ctx.io.stdout(JSON.stringify(result, null, 2));
            return 0;
          }
          ctx.io.stdout(
            formatAsciiTable(
              result.map((iss) => ({
                identifier: iss.identifier,
                state: iss.stateName,
                priority: iss.priority,
                pts: iss.estimatePoints ?? '-',
                title: iss.title,
              }))
            )
          );
          return 0;
        }

        if (iSub === 'create') {
          const projectIdOrKey = flagString(flags, 'project') ?? iRest[0];
          const title =
            flagString(flags, 'title') ??
            (flagString(flags, 'project') ? iRest.join(' ').trim() : iRest.slice(1).join(' ').trim());
          if (!projectIdOrKey || !title) {
            ctx.io.stderr(
              `错误: 用法 ${ctx.prog} manager issue create <projectKey> <title> [--desc <d>] [--state <group>] [--priority <p>] [--points <n>] [--labels <a,b>]`
            );
            return 1;
          }
          const params: Record<string, unknown> = { projectIdOrKey, title };
          const desc = flagString(flags, 'desc', 'description');
          const stateGroup = flagString(flags, 'state', 'state-group');
          const stateName = flagString(flags, 'state-name');
          const priority = flagString(flags, 'priority');
          const labels = splitCommaFlag(flagString(flags, 'labels', 'label'));
          const points = flagNumber(flags, 'points');
          const cycleId = flagString(flags, 'cycle');
          const moduleId = flagString(flags, 'module');
          const milestoneId = flagString(flags, 'milestone');
          if (desc) params.descriptionMd = desc;
          if (stateGroup) params.stateGroup = stateGroup;
          if (stateName) params.stateName = stateName;
          if (priority) params.priority = priority;
          if (labels) params.labels = labels;
          if (points !== undefined) params.estimatePoints = points;
          if (cycleId) params.cycleId = cycleId;
          if (moduleId) params.moduleId = moduleId;
          if (milestoneId) params.milestoneId = milestoneId;

          const { result } = await callGatewayRpc<{
            id: string;
            identifier: string;
            title: string;
            stateName: string;
          }>(conn.serverUrl, 'manager', 'issueCreate', params, conn.token);
          if (asJson) {
            ctx.io.stdout(JSON.stringify(result, null, 2));
            return 0;
          }
          ctx.io.stdout(`Issue created : ${result.identifier} [${result.stateName}] ${result.title}`);
          return 0;
        }

        if (iSub === 'get') {
          const idOrIdentifier = iRest[0] ?? flagString(flags, 'id');
          if (!idOrIdentifier) {
            ctx.io.stderr(`错误: 用法 ${ctx.prog} manager issue get <idOrIdentifier>`);
            return 1;
          }
          const { result } = await callGatewayRpc<Record<string, unknown> | null>(
            conn.serverUrl,
            'manager',
            'issueGet',
            { idOrIdentifier },
            conn.token
          );
          if (asJson) {
            ctx.io.stdout(JSON.stringify(result, null, 2));
            return 0;
          }
          if (!result) {
            ctx.io.stdout('Issue: (not found)');
            return 0;
          }
          ctx.io.stdout(`Issue : ${String(result.identifier)} - ${String(result.title)}`);
          ctx.io.stdout(`State : ${String(result.stateName)} (${String(result.stateGroup)}) | Priority: ${String(result.priority)}`);
          return 0;
        }

        if (iSub === 'update') {
          const idOrIdentifier = iRest[0] ?? flagString(flags, 'id');
          if (!idOrIdentifier) {
            ctx.io.stderr(`错误: 用法 ${ctx.prog} manager issue update <idOrIdentifier> [--title <t>] [--state <group>] [--priority <p>]`);
            return 1;
          }
          const params: Record<string, unknown> = { idOrIdentifier };
          const title = flagString(flags, 'title');
          const desc = flagString(flags, 'desc', 'description');
          const stateGroup = flagString(flags, 'state', 'state-group');
          const stateName = flagString(flags, 'state-name');
          const priority = flagString(flags, 'priority');
          const points = flagNumber(flags, 'points');
          const cycleId = flagString(flags, 'cycle');
          const moduleId = flagString(flags, 'module');
          const milestoneId = flagString(flags, 'milestone');
          if (title) params.title = title;
          if (desc !== undefined) params.descriptionMd = desc;
          if (stateGroup) params.stateGroup = stateGroup;
          if (stateName) params.stateName = stateName;
          if (priority) params.priority = priority;
          if (points !== undefined) params.estimatePoints = points;
          if (cycleId) params.cycleId = cycleId;
          if (moduleId) params.moduleId = moduleId;
          if (milestoneId) params.milestoneId = milestoneId;

          const { result } = await callGatewayRpc<{
            identifier: string;
            title: string;
            stateName: string;
            stateGroup: string;
          }>(conn.serverUrl, 'manager', 'issueUpdate', params, conn.token);
          if (asJson) {
            ctx.io.stdout(JSON.stringify(result, null, 2));
            return 0;
          }
          ctx.io.stdout(`Issue updated : ${result.identifier} [${result.stateName}] ${result.title}`);
          return 0;
        }

        if (iSub === 'delete') {
          const idOrIdentifier = iRest[0] ?? flagString(flags, 'id');
          if (!idOrIdentifier) {
            ctx.io.stderr(`错误: 用法 ${ctx.prog} manager issue delete <idOrIdentifier>`);
            return 1;
          }
          const { result } = await callGatewayRpc<{ id: string; deleted: boolean }>(
            conn.serverUrl,
            'manager',
            'issueDelete',
            { idOrIdentifier },
            conn.token
          );
          if (asJson) {
            ctx.io.stdout(JSON.stringify(result, null, 2));
            return 0;
          }
          ctx.io.stdout(`Issue deleted : id=${result.id} deleted=${result.deleted}`);
          return 0;
        }

        if (iSub === 'comment') {
          const issueIdOrIdentifier = iRest[0] ?? flagString(flags, 'issue');
          const bodyMd = iRest.slice(1).join(' ').trim() || flagString(flags, 'body') || '';
          if (!issueIdOrIdentifier || !bodyMd) {
            ctx.io.stderr(`错误: 用法 ${ctx.prog} manager issue comment <idOrIdentifier> <body> [--author <ref>]`);
            return 1;
          }
          const authorRef = flagString(flags, 'author') ?? 'human:cli';
          const { result } = await callGatewayRpc<{ id: string; issueId: string; authorRef: string }>(
            conn.serverUrl,
            'manager',
            'commentAdd',
            { issueIdOrIdentifier, authorRef, bodyMd },
            conn.token
          );
          if (asJson) {
            ctx.io.stdout(JSON.stringify(result, null, 2));
            return 0;
          }
          ctx.io.stdout(`Comment added : ${result.id} on ${result.issueId}`);
          return 0;
        }

        if (iSub === 'dispatch') {
          const issueIdOrIdentifier = iRest[0] ?? flagString(flags, 'issue', 'id');
          if (!issueIdOrIdentifier) {
            ctx.io.stderr(`错误: 用法 ${ctx.prog} manager issue dispatch <idOrIdentifier> [--agent <ref>] [--instructions <text>]`);
            return 1;
          }
          const params: Record<string, unknown> = { issueIdOrIdentifier };
          const agentRef = flagString(flags, 'agent');
          const instructions = flagString(flags, 'instructions');
          if (agentRef) params.agentRef = agentRef;
          if (instructions) params.instructions = instructions;
          const { result } = await callGatewayRpc<{
            ok: boolean;
            dispatched: boolean;
            issue: { identifier: string; stateName: string };
            sessionSlotId?: string;
            outcome?: string;
          }>(conn.serverUrl, 'manager', 'agentDispatch', params, conn.token);
          if (asJson) {
            ctx.io.stdout(JSON.stringify(result, null, 2));
            return 0;
          }
          ctx.io.stdout(
            `Dispatched : ${result.issue.identifier} [${result.issue.stateName}] outcome=${result.outcome ?? '-'} slot=${result.sessionSlotId ?? '-'}`
          );
          return result.ok ? 0 : 1;
        }

        ctx.io.stderr(
          `未知 manager issue 子命令: ${iSub}（支持 list|create|get|update|delete|comment|dispatch）`
        );
        return 1;
      }

      case 'cycle': {
        const cSub = rest[0] ?? 'list';
        const cRest = rest.slice(1);
        if (cSub === 'list') {
          const projectIdOrKey = flagString(flags, 'project') ?? cRest[0];
          const { result } = await callGatewayRpc<
            Array<{ id: string; projectKey: string; name: string; status: string; startDate: string; endDate: string }>
          >(
            conn.serverUrl,
            'manager',
            'cycleList',
            projectIdOrKey ? { projectIdOrKey } : {},
            conn.token
          );
          if (asJson) {
            ctx.io.stdout(JSON.stringify(result, null, 2));
            return 0;
          }
          ctx.io.stdout(
            formatAsciiTable(
              result.map((c) => ({
                id: c.id,
                project: c.projectKey,
                name: c.name,
                status: c.status,
                window: `${c.startDate}..${c.endDate}`,
              }))
            )
          );
          return 0;
        }
        if (cSub === 'create') {
          const projectIdOrKey = flagString(flags, 'project') ?? cRest[0];
          const name = flagString(flags, 'name') ?? (flagString(flags, 'project') ? cRest[0] : cRest[1]);
          const startDate = flagString(flags, 'start', 'start-date');
          const endDate = flagString(flags, 'end', 'end-date');
          if (!projectIdOrKey || !name || !startDate || !endDate) {
            ctx.io.stderr(
              `错误: 用法 ${ctx.prog} manager cycle create <projectKey> <name> --start <YYYY-MM-DD> --end <YYYY-MM-DD> [--goal <g>] [--status upcoming|active|completed]`
            );
            return 1;
          }
          const params: Record<string, unknown> = { projectIdOrKey, name, startDate, endDate };
          const goal = flagString(flags, 'goal');
          const status = flagString(flags, 'status');
          if (goal) params.goal = goal;
          if (status) params.status = status;
          const { result } = await callGatewayRpc<{ id: string; name: string; status: string }>(
            conn.serverUrl,
            'manager',
            'cycleCreate',
            params,
            conn.token
          );
          if (asJson) {
            ctx.io.stdout(JSON.stringify(result, null, 2));
            return 0;
          }
          ctx.io.stdout(`Cycle created : ${result.id} (${result.name}, ${result.status})`);
          return 0;
        }
        if (cSub === 'update') {
          const id = cRest[0] ?? flagString(flags, 'id');
          if (!id) {
            ctx.io.stderr(`错误: 用法 ${ctx.prog} manager cycle update <cycleId> [--name <n>] [--status <s>]`);
            return 1;
          }
          const params: Record<string, unknown> = { id };
          const name = flagString(flags, 'name');
          const status = flagString(flags, 'status');
          const goal = flagString(flags, 'goal');
          if (name) params.name = name;
          if (status) params.status = status;
          if (goal) params.goal = goal;
          const { result } = await callGatewayRpc<{ id: string; name: string; status: string }>(
            conn.serverUrl,
            'manager',
            'cycleUpdate',
            params,
            conn.token
          );
          if (asJson) {
            ctx.io.stdout(JSON.stringify(result, null, 2));
            return 0;
          }
          ctx.io.stdout(`Cycle updated : ${result.id} (${result.name}, ${result.status})`);
          return 0;
        }
        if (cSub === 'burndown') {
          const cycleIdOrAlias = cRest[0] ?? flagString(flags, 'id', 'cycle');
          if (!cycleIdOrAlias) {
            ctx.io.stderr(`错误: 用法 ${ctx.prog} manager cycle burndown <cycleId>`);
            return 1;
          }
          const { result } = await callGatewayRpc<{
            cycle: { id: string; name: string };
            totalPoints: number;
            completedPoints: number;
            remainingPoints: number;
            totalCount: number;
            completedCount: number;
          }>(conn.serverUrl, 'manager', 'cycleBurndown', { cycleIdOrAlias }, conn.token);
          if (asJson) {
            ctx.io.stdout(JSON.stringify(result, null, 2));
            return 0;
          }
          ctx.io.stdout(
            `Burndown (${result.cycle.name}): points=${result.completedPoints}/${result.totalPoints} remaining=${result.remainingPoints} issues=${result.completedCount}/${result.totalCount}`
          );
          return 0;
        }
        ctx.io.stderr(`未知 manager cycle 子命令: ${cSub}（支持 list|create|update|burndown）`);
        return 1;
      }

      case 'module': {
        const mSub = rest[0] ?? 'list';
        const mRest = rest.slice(1);
        if (mSub === 'list') {
          const projectIdOrKey = flagString(flags, 'project') ?? mRest[0];
          const { result } = await callGatewayRpc<
            Array<{ id: string; projectKey: string; name: string; status: string }>
          >(
            conn.serverUrl,
            'manager',
            'moduleList',
            projectIdOrKey ? { projectIdOrKey } : {},
            conn.token
          );
          if (asJson) {
            ctx.io.stdout(JSON.stringify(result, null, 2));
            return 0;
          }
          ctx.io.stdout(
            formatAsciiTable(
              result.map((m) => ({
                id: m.id,
                project: m.projectKey,
                name: m.name,
                status: m.status,
              }))
            )
          );
          return 0;
        }
        if (mSub === 'create') {
          const projectIdOrKey = flagString(flags, 'project') ?? mRest[0];
          const name = flagString(flags, 'name') ?? (flagString(flags, 'project') ? mRest[0] : mRest[1]);
          if (!projectIdOrKey || !name) {
            ctx.io.stderr(`错误: 用法 ${ctx.prog} manager module create <projectKey> <name> [--status <s>]`);
            return 1;
          }
          const params: Record<string, unknown> = { projectIdOrKey, name };
          const desc = flagString(flags, 'desc', 'description');
          const status = flagString(flags, 'status');
          if (desc) params.description = desc;
          if (status) params.status = status;
          const { result } = await callGatewayRpc<{ id: string; name: string; status: string }>(
            conn.serverUrl,
            'manager',
            'moduleCreate',
            params,
            conn.token
          );
          if (asJson) {
            ctx.io.stdout(JSON.stringify(result, null, 2));
            return 0;
          }
          ctx.io.stdout(`Module created : ${result.id} (${result.name}, ${result.status})`);
          return 0;
        }
        if (mSub === 'update') {
          const id = mRest[0] ?? flagString(flags, 'id');
          if (!id) {
            ctx.io.stderr(`错误: 用法 ${ctx.prog} manager module update <moduleId> [--name <n>] [--status <s>]`);
            return 1;
          }
          const params: Record<string, unknown> = { id };
          const name = flagString(flags, 'name');
          const status = flagString(flags, 'status');
          if (name) params.name = name;
          if (status) params.status = status;
          const { result } = await callGatewayRpc<{ id: string; name: string; status: string }>(
            conn.serverUrl,
            'manager',
            'moduleUpdate',
            params,
            conn.token
          );
          if (asJson) {
            ctx.io.stdout(JSON.stringify(result, null, 2));
            return 0;
          }
          ctx.io.stdout(`Module updated : ${result.id} (${result.name}, ${result.status})`);
          return 0;
        }
        if (mSub === 'summary') {
          const moduleIdOrAlias = mRest[0] ?? flagString(flags, 'id', 'module');
          if (!moduleIdOrAlias) {
            ctx.io.stderr(`错误: 用法 ${ctx.prog} manager module summary <moduleId>`);
            return 1;
          }
          const { result } = await callGatewayRpc<{
            module: { id: string; name: string };
            totalCount: number;
            completedCount: number;
            completionPercent: number;
            blockedCount: number;
          }>(conn.serverUrl, 'manager', 'moduleSummary', { moduleIdOrAlias }, conn.token);
          if (asJson) {
            ctx.io.stdout(JSON.stringify(result, null, 2));
            return 0;
          }
          ctx.io.stdout(
            `Module (${result.module.name}): completed=${result.completedCount}/${result.totalCount} (${result.completionPercent}%) blocked=${result.blockedCount}`
          );
          return 0;
        }
        ctx.io.stderr(`未知 manager module 子命令: ${mSub}（支持 list|create|update|summary）`);
        return 1;
      }

      case 'milestone': {
        const msSub = rest[0] ?? 'list';
        const msRest = rest.slice(1);
        if (msSub === 'list') {
          const projectIdOrKey = flagString(flags, 'project') ?? msRest[0];
          const { result } = await callGatewayRpc<
            Array<{ id: string; projectKey: string; name: string; status: string; targetDate: string | null }>
          >(
            conn.serverUrl,
            'manager',
            'milestoneList',
            projectIdOrKey ? { projectIdOrKey } : {},
            conn.token
          );
          if (asJson) {
            ctx.io.stdout(JSON.stringify(result, null, 2));
            return 0;
          }
          ctx.io.stdout(
            formatAsciiTable(
              result.map((m) => ({
                id: m.id,
                project: m.projectKey,
                name: m.name,
                status: m.status,
                target: m.targetDate ?? '-',
              }))
            )
          );
          return 0;
        }
        if (msSub === 'create') {
          const projectIdOrKey = flagString(flags, 'project') ?? msRest[0];
          const name = flagString(flags, 'name') ?? (flagString(flags, 'project') ? msRest[0] : msRest[1]);
          if (!projectIdOrKey || !name) {
            ctx.io.stderr(`错误: 用法 ${ctx.prog} manager milestone create <projectKey> <name> [--target <date>] [--gate <text>]`);
            return 1;
          }
          const params: Record<string, unknown> = { projectIdOrKey, name };
          const targetDate = flagString(flags, 'target');
          const gateCriteria = flagString(flags, 'gate');
          const status = flagString(flags, 'status');
          if (targetDate) params.targetDate = targetDate;
          if (gateCriteria) params.gateCriteria = gateCriteria;
          if (status) params.status = status;
          const { result } = await callGatewayRpc<{ id: string; name: string; status: string }>(
            conn.serverUrl,
            'manager',
            'milestoneCreate',
            params,
            conn.token
          );
          if (asJson) {
            ctx.io.stdout(JSON.stringify(result, null, 2));
            return 0;
          }
          ctx.io.stdout(`Milestone created : ${result.id} (${result.name}, ${result.status})`);
          return 0;
        }
        if (msSub === 'update') {
          const id = msRest[0] ?? flagString(flags, 'id');
          if (!id) {
            ctx.io.stderr(`错误: 用法 ${ctx.prog} manager milestone update <milestoneId> [--name <n>] [--status <s>]`);
            return 1;
          }
          const params: Record<string, unknown> = { id };
          const name = flagString(flags, 'name');
          const status = flagString(flags, 'status');
          if (name) params.name = name;
          if (status) params.status = status;
          const { result } = await callGatewayRpc<{ id: string; name: string; status: string }>(
            conn.serverUrl,
            'manager',
            'milestoneUpdate',
            params,
            conn.token
          );
          if (asJson) {
            ctx.io.stdout(JSON.stringify(result, null, 2));
            return 0;
          }
          ctx.io.stdout(`Milestone updated : ${result.id} (${result.name}, ${result.status})`);
          return 0;
        }
        ctx.io.stderr(`未知 manager milestone 子命令: ${msSub}（支持 list|create|update）`);
        return 1;
      }

      case 'link': {
        const lSub = rest[0];
        const lRest = rest.slice(1);
        if (lSub === 'add') {
          const srcIdOrAlias = lRest[0] ?? flagString(flags, 'src');
          const dstIdOrAlias = lRest[1] ?? flagString(flags, 'dst');
          const relType = lRest[2] ?? flagString(flags, 'rel', 'type');
          if (!srcIdOrAlias || !dstIdOrAlias || !relType) {
            ctx.io.stderr(`错误: 用法 ${ctx.prog} manager link add <src> <dst> <relType>`);
            return 1;
          }
          const { result } = await callGatewayRpc<{
            id: string;
            srcPointerId: string;
            dstPointerId: string;
            relType: string;
          }>(
            conn.serverUrl,
            'manager',
            'linkAdd',
            { srcIdOrAlias, dstIdOrAlias, relType },
            conn.token
          );
          if (asJson) {
            ctx.io.stdout(JSON.stringify(result, null, 2));
            return 0;
          }
          ctx.io.stdout(`Link added : ${result.id} (${result.srcPointerId} -[${result.relType}]-> ${result.dstPointerId})`);
          return 0;
        }
        if (lSub === 'remove') {
          const linkId = flagString(flags, 'id');
          const params: Record<string, unknown> = {};
          if (linkId) {
            params.linkId = linkId;
          } else if (lRest[0] && lRest[1]) {
            params.srcIdOrAlias = lRest[0];
            params.dstIdOrAlias = lRest[1];
            if (lRest[2]) params.relType = lRest[2];
          } else {
            ctx.io.stderr(`错误: 用法 ${ctx.prog} manager link remove --id <linkId> | <src> <dst> [relType]`);
            return 1;
          }
          const { result } = await callGatewayRpc<{ deletedCount: number }>(
            conn.serverUrl,
            'manager',
            'linkRemove',
            params,
            conn.token
          );
          if (asJson) {
            ctx.io.stdout(JSON.stringify(result, null, 2));
            return 0;
          }
          ctx.io.stdout(`Links removed : ${result.deletedCount}`);
          return 0;
        }
        if (lSub === 'graph') {
          const idOrPtr = lRest[0] ?? flagString(flags, 'id');
          if (!idOrPtr) {
            ctx.io.stderr(`错误: 用法 ${ctx.prog} manager link graph <idOrPtr>`);
            return 1;
          }
          const { result } = await callGatewayRpc<{
            root: { id: string; label: string };
            nodes: unknown[];
            outgoing: unknown[];
            incoming: unknown[];
          }>(conn.serverUrl, 'manager', 'linkGraph', { idOrPtr }, conn.token);
          if (asJson) {
            ctx.io.stdout(JSON.stringify(result, null, 2));
            return 0;
          }
          ctx.io.stdout(
            `LinksGraph (${result.root.label}): nodes=${result.nodes.length} out=${result.outgoing.length} in=${result.incoming.length}`
          );
          return 0;
        }
        if (lSub === 'blocking') {
          const issueIdOrPtr = lRest[0] ?? flagString(flags, 'id');
          if (!issueIdOrPtr) {
            ctx.io.stderr(`错误: 用法 ${ctx.prog} manager link blocking <issueIdOrPtr> [--depth <n>]`);
            return 1;
          }
          const maxDepth = flagNumber(flags, 'depth');
          const { result } = await callGatewayRpc<{
            target: { id: string; label: string };
            upstreamBlockers: Array<{ id: string; label: string }>;
            downstreamBlocked: Array<{ id: string; label: string }>;
            hasCycle: boolean;
          }>(
            conn.serverUrl,
            'manager',
            'blockingChain',
            { issueIdOrPtr, ...(maxDepth !== undefined ? { maxDepth } : {}) },
            conn.token
          );
          if (asJson) {
            ctx.io.stdout(JSON.stringify(result, null, 2));
            return 0;
          }
          ctx.io.stdout(
            `Blocking (${result.target.label}): upstream=${result.upstreamBlockers.length} downstream=${result.downstreamBlocked.length} hasCycle=${result.hasCycle}`
          );
          return 0;
        }
        ctx.io.stderr(`未知 manager link 子命令: ${lSub ?? '(empty)'}（支持 add|remove|graph|blocking）`);
        return 1;
      }

      case 'plane': {
        const plSub = rest[0] ?? 'status';
        if (plSub === 'status') {
          const checkRemote = flagBool(flags, 'check-remote');
          const { result } = await callGatewayRpc<{
            configured: boolean;
            baseUrl?: string;
            workspaceSlug?: string;
            online?: boolean;
          }>(conn.serverUrl, 'manager', 'planeStatus', checkRemote ? { checkRemote } : {}, conn.token);
          if (asJson) {
            ctx.io.stdout(JSON.stringify(result, null, 2));
            return 0;
          }
          ctx.io.stdout(
            `Plane Status : configured=${result.configured}${result.workspaceSlug ? ` workspace=${result.workspaceSlug}` : ''}${result.online !== undefined ? ` online=${result.online}` : ''}`
          );
          return 0;
        }
        if (plSub === 'configure') {
          const baseUrl = flagString(flags, 'url');
          const workspaceSlug = flagString(flags, 'workspace');
          const apiToken = flagString(flags, 'api-token', 'token');
          const webhookSecret = flagString(flags, 'webhook-secret');
          if (!baseUrl || !workspaceSlug || !apiToken) {
            ctx.io.stderr(
              `错误: 用法 ${ctx.prog} manager plane configure --url <baseUrl> --workspace <slug> --api-token <tok> [--webhook-secret <s>]`
            );
            return 1;
          }
          const { result } = await callGatewayRpc<Record<string, unknown>>(
            conn.serverUrl,
            'manager',
            'planeConfigure',
            {
              baseUrl,
              workspaceSlug,
              apiToken,
              ...(webhookSecret ? { webhookSecret } : {}),
            },
            conn.token
          );
          if (asJson) {
            ctx.io.stdout(JSON.stringify(result, null, 2));
            return 0;
          }
          ctx.io.stdout(`Plane configured : workspace=${String(result.workspaceSlug)} url=${String(result.baseUrl)}`);
          return 0;
        }
        if (plSub === 'sync') {
          const params: Record<string, unknown> = {};
          const projectKey = flagString(flags, 'project');
          const direction = flagString(flags, 'direction');
          if (projectKey) params.projectKey = projectKey;
          if (direction) params.direction = direction;
          if (flagBool(flags, 'dry-run')) params.dryRun = true;
          const { result } = await callGatewayRpc<{
            ok: boolean;
            configured: boolean;
            pulledCount: number;
            pushedCount: number;
            skippedCount: number;
          }>(conn.serverUrl, 'manager', 'planeSync', params, conn.token);
          if (asJson) {
            ctx.io.stdout(JSON.stringify(result, null, 2));
            return 0;
          }
          ctx.io.stdout(
            `Plane Sync : ok=${result.ok} pulled=${result.pulledCount} pushed=${result.pushedCount} skipped=${result.skippedCount}`
          );
          return result.ok ? 0 : 1;
        }
        ctx.io.stderr(`未知 manager plane 子命令: ${plSub}（支持 status|configure|sync）`);
        return 1;
      }

      case 'bake': {
        const projectIdOrKey = rest[0] ?? flagString(flags, 'project');
        if (!projectIdOrKey) {
          ctx.io.stderr(
            `错误: 用法 ${ctx.prog} manager bake <projectKey> [--kind report|burndown|release-notes] [--cycle <id>] [--module <id>] [--milestone <id>] [--out <dir>]`
          );
          return 1;
        }
        const kind = flagString(flags, 'kind') ?? 'report';
        const params: Record<string, unknown> = { projectIdOrKey, kind };
        const cycleId = flagString(flags, 'cycle');
        const moduleId = flagString(flags, 'module');
        const milestoneId = flagString(flags, 'milestone');
        const title = flagString(flags, 'title');
        const outDir = flagString(flags, 'out');
        if (cycleId) params.cycleId = cycleId;
        if (moduleId) params.moduleId = moduleId;
        if (milestoneId) params.milestoneId = milestoneId;
        if (title) params.title = title;
        if (outDir) params.outDir = outDir;

        const { result } = await callGatewayRpc<{
          kind: string;
          projectKey: string;
          files: Array<{ outRelPath: string; format: string }>;
          strippedPointerCount: number;
        }>(conn.serverUrl, 'manager', 'bake', params, conn.token);
        if (asJson) {
          ctx.io.stdout(JSON.stringify(result, null, 2));
          return 0;
        }
        ctx.io.stdout(
          `Manager Baked : project=${result.projectKey} kind=${result.kind} files=${result.files.length} strippedRefs=${result.strippedPointerCount}`
        );
        return 0;
      }

      default:
        ctx.io.stderr(
          `未知 manager 子命令: ${sub}（支持 health|project|issue|cycle|module|milestone|link|plane|bake）`
        );
        return 1;
    }
  } catch (e) {
    ctx.io.stderr(`manager ${sub} 失败: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

async function cmdSwitch(
  ctx: Ctx,
  flags: Record<string, string | boolean>,
  positionals: string[]
): Promise<number> {
  const rawTarget = positionals[0] ?? flagString(flags, 'workspace', 'vault');
  if (!rawTarget) {
    ctx.io.stderr(
      `错误: 用法 ${ctx.prog} switch <path> [--materials <path>] [--product <path>] [--name <name>] [--json]`
    );
    return 1;
  }
  const targetPath = path.resolve(expandHome(rawTarget));
  const materialsArg =
    flagString(flags, 'materials') ??
    (process.env.UNI_MATERIALS_ROOT?.trim() || undefined);
  const materialsRoot =
    materialsArg !== undefined ? path.resolve(expandHome(materialsArg)) : undefined;
  const productArg = flagString(flags, 'product');
  const productRoot = productArg !== undefined ? path.resolve(expandHome(productArg)) : undefined;
  const name = flagString(flags, 'name');

  const conn = await requireConnection(ctx, flags);
  if (!conn) return 1;

  try {
    const params: Record<string, unknown> = { path: targetPath };
    if (materialsRoot) params.materialsRoot = materialsRoot;
    if (productRoot) params.productRoot = productRoot;
    if (name) params.name = name;

    const { result } = await callGatewayRpc<{
      root: string;
      workspaceRoot?: string;
      materialsRoot?: string;
      productRoot?: string;
      name: string;
      mapCount: number;
    }>(conn.serverUrl, 'vault', 'switchVault', params, conn.token);

    if (flagBool(flags, 'json')) {
      ctx.io.stdout(JSON.stringify(result, null, 2));
      return 0;
    }
    ctx.io.stdout(`Vault Switched : ${result.name} (${result.root})`);
    if (result.materialsRoot) ctx.io.stdout(`  Materials : ${result.materialsRoot}`);
    ctx.io.stdout(`  Workspace : ${result.workspaceRoot ?? result.root}`);
    if (result.productRoot) ctx.io.stdout(`  Product   : ${result.productRoot}`);
    ctx.io.stdout(`  Maps      : ${result.mapCount}`);
    return 0;
  } catch (e) {
    ctx.io.stderr(`switch 失败: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

// ---------- 生命周期路由 ----------

async function dispatchLifecycle(
  ctx: Ctx,
  sub: string | undefined,
  flags: Record<string, string | boolean>,
  rest: string[],
  prefix: string
): Promise<number> {
  switch (sub) {
    case 'start':
      return cmdStart(ctx, flags, rest);
    case 'stop':
      return cmdStop(ctx, rest);
    case 'restart':
      return cmdRestart(ctx, flags, rest);
    case 'list':
    case 'ls':
      return cmdList(ctx, flags);
    case 'use':
      return cmdUse(ctx, rest);
    case 'status':
      return cmdStatus(ctx, flags);
    case 'logs':
      return cmdLogs(ctx, flags, rest);
    default:
      ctx.io.stderr(`未知子命令: ${prefix} ${sub ?? '(空)'}\n${buildUsage(ctx.prog)}`);
      return 1;
  }
}

// ---------- 主入口 ----------

export async function runCli(argv: string[], io: CliIo = {}): Promise<number> {
  const prog = io.progName && io.progName.trim().length > 0 ? io.progName.trim() : 'uni';
  const ctx: Ctx = {
    io: {
      stdout: io.stdout ?? ((l: string) => console.log(l)),
      stderr: io.stderr ?? ((l: string) => console.error(l)),
    },
    prog,
    signal: io.signal,
    registry: createServerRegistry(),
    dshSpawn: io.dshSpawn,
    isTTY: io.isTTY,
    confirm: io.confirm,
  };
  // `dsh` 命令组：exec 原样透传后续参数；其余子命令中 --version 作为取值标志（update --version <v>）
  if (argv[0] === 'dsh') {
    if (argv[1] === 'exec') {
      const raw = argv.slice(2);
      return runDshExec(ctx, raw[0] === '--' ? raw.slice(1) : raw);
    }
    const parsed = parseArgs(argv.slice(1), { valueFlags: new Set(['version']) });
    return cmdDsh(ctx, parsed.flags, parsed.positionals);
  }
  const { flags, positionals } = parseArgs(argv);
  const command = positionals[0];
  const rest = positionals.slice(1);

  if (command === 'version' || flagBool(flags, 'version', 'v')) {
    ctx.io.stdout(`${prog} v${UNI_CLI_VERSION} (UniDataEngine ${UNI_ENGINE_VERSION}; ${process.platform})`);
    return 0;
  }
  if (command === undefined || command === 'help' || flagBool(flags, 'help', 'h')) {
    ctx.io.stdout(buildUsage(prog));
    return 0;
  }

  switch (command) {
    case 'server':
      return dispatchLifecycle(ctx, rest[0], flags, rest.slice(1), `${prog} server`);
    case 'start':
    case 'stop':
    case 'restart':
    case 'list':
    case 'ls':
    case 'use':
    case 'status':
    case 'logs':
      return dispatchLifecycle(ctx, command, flags, rest, prog);
    case 'switch':
      return cmdSwitch(ctx, flags, rest);
    case 'health':
      return cmdHealth(ctx, flags);
    case 'sync':
      return cmdSync(ctx, flags);
    case 'cypher':
      return cmdCypher(ctx, flags, rest);
    case 'sql':
      return cmdSql(ctx, flags, rest);
    case 'rpc':
      return cmdRpc(ctx, flags, rest);
    case 'canonical':
      return cmdCanonical(ctx, flags, rest);
    case 'categorize':
      return cmdCategorize(ctx, flags, rest);
    case 'project':
      return cmdProject(ctx, flags, rest);
    case 'bake':
      return cmdBake(ctx, flags, rest);
    case 'products':
      return cmdProducts(ctx, flags, rest);
    case 'anki':
      return cmdAnki(ctx, flags, rest);
    case 'lab':
      return cmdLab(ctx, flags, rest);
    case 'design':
      return cmdDesign(ctx, flags, rest);
    case 'manager':
      return cmdManager(ctx, flags, rest);
    case 'material':
      return cmdMaterial(ctx, flags, rest);
    case 'storage':
      return cmdStorage(ctx, flags, rest);
    case 'search':
      return cmdSearch(ctx, flags, rest);
    case 'browser':
      return cmdBrowser(ctx, flags, rest);
    case 'unidit':
      return cmdUnidit(ctx, flags, rest);
    case 'meta':
      return cmdMeta(ctx, flags, rest);
    case 'agent':
      return cmdAgent(ctx, flags, rest);
    case 'dsh':
      return cmdDsh(ctx, flags, rest);
    default:
      ctx.io.stderr(`未知命令: ${command}\n${buildUsage(prog)}`);
      return 1;
  }
}
