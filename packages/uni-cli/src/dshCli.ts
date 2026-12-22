/**
 * ue dsh <subcommand> — @deepseek-ai/dsh 微内核管理面（dshCli.ts）
 *
 * 绝大多数子命令经由活跃 UniGateway 实例的 agents.dsh.* RPC 执行；
 * `ue dsh exec -- <args...>` 为纯本地透传（不依赖 daemon），直接拉起活跃槽位的 dsh 二进制。
 *
 * 全部子命令支持 --json；人类可读输出保持精简、无 Emoji。
 */
import { spawn as nodeSpawn } from 'node:child_process';
import * as fsSync from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as readline from 'node:readline';
import type { ServerRegistry } from './registry.js';
import { callGatewayRpc, resolveConnectionTarget } from './rpcClient.js';
import type { ConnectionTarget } from './rpcClient.js';

// ---------- 类型 ----------

type Flags = Record<string, string | boolean>;

/** 本地透传执行函数（可注入以便测试）；返回子进程退出码 */
export type DshSpawnFn = (
  command: string,
  args: string[],
  options: { env: NodeJS.ProcessEnv; stdio: 'inherit' }
) => Promise<number>;

export interface DshCliCtx {
  io: { stdout: (l: string) => void; stderr: (l: string) => void };
  prog: string;
  registry: ServerRegistry;
  /** 注入：本地透传 spawn（默认 child_process.spawn，stdio inherit） */
  dshSpawn?: DshSpawnFn;
  /** 注入：是否交互式终端（默认 stdin/stdout 均为 TTY） */
  isTTY?: boolean;
  /** 注入：交互确认（默认 readline y/N 提问） */
  confirm?: (question: string) => Promise<boolean>;
}

type DshSlotId = 'slot-a' | 'slot-b';
const SLOT_IDS: DshSlotId[] = ['slot-a', 'slot-b'];

interface DshSlotProbe {
  slot?: string;
  healthy: boolean;
  version?: string;
  binaryPath?: string;
  error?: string;
}

interface DshStatusPayload {
  engine: string;
  dshVersion?: string;
  activeSlot: string;
  profile: string;
  dshHome: string;
  binaryPath?: string;
  healthy: boolean;
  slots?: Record<string, DshSlotProbe>;
  lastProbeAt?: number;
  forceBuiltin?: boolean;
  patchPath?: string;
}

interface DshSwitchResult {
  ok: boolean;
  rolledBack: boolean;
  activeSlot: string;
  targetSlot: string;
  error?: string;
}

interface DshDoctorResult {
  ok: boolean;
  checks: Array<{ name: string; ok: boolean; detail?: string }>;
}

interface DshOpResult {
  ok: boolean;
  log?: string;
  error?: string;
}

interface DshPreset {
  id: string;
  name: string;
  description?: string;
  model?: string;
  skills?: string[];
  plugins?: string[];
  mcpServers?: string[];
  tools?: string[];
}

interface DshUpdateResult {
  ok: boolean;
  currentVersion?: string;
  targetVersion?: string;
  channel?: string;
  upToDate: boolean;
  updateAvailable: boolean;
  checkOnly?: boolean;
  slot?: string;
  installed?: boolean;
  activated?: boolean;
  failedStep?: string;
  doctor?: DshDoctorResult;
  switch?: DshSwitchResult;
  log?: string;
  error?: string;
  rollbackHint?: string;
}

/** `ue dsh update --check` 发现可用更新时的退出码 */
export const DSH_UPDATE_AVAILABLE_EXIT = 10;

const LONG_TIMEOUT_MS = 10 * 60_000;
const DEFAULT_PROFILE_PATCH = 'union-micro-kernel.cordis.patch.yml';

// ---------- 帮助 ----------

export function buildDshUsage(prog: string): string {
  return `${prog} dsh - @deepseek-ai/dsh 微内核管理（经活跃 UniGateway 实例 agents.dsh.* RPC；exec 为本地透传）

内核状态与槽位:
  ${prog} dsh status [--force] [--json]                     版本、dshHome、活跃槽位、profile、patch 路径与双槽探测
  ${prog} dsh probe [slot-a|slot-b] [--force] [--json]      探测指定槽位（缺省为活跃槽位）
  ${prog} dsh switch <slot-a|slot-b> [--json]               切换活跃槽位（目标不健康则自动回滚）
  ${prog} dsh rollback [--json]                             回滚到另一槽位（仅当其探测健康）
  ${prog} dsh doctor [--json]                               自检清单；任一项失败返回非零退出码

安装与更新（只装入非活跃槽位）:
  ${prog} dsh install <version|tag> [--slot <id>] [--activate] [--json]
  ${prog} dsh update [--tag <dist-tag>|--version <v>] [--check] [--yes] [--json]
      --check  只检查：有更新退出码 ${DSH_UPDATE_AVAILABLE_EXIT}，已是最新退出码 0
      --yes    非交互确认激活；非 TTY 或 --json 未带 --yes 时只安装不激活

Patch:
  ${prog} dsh patch [show|path|reset] [--all] [--json]       查看/重置 Union 管理的 cordis patch（--all 连同预设一起重置）

预设 / 插件 / 技能:
  ${prog} dsh presets list [--json]
  ${prog} dsh presets add --id <id> [--name <n>] [--description <d>] [--model <m>] [--skills a,b] [--plugins a,b] [--mcp a,b] [--tools a,b]
  ${prog} dsh presets edit <id> [同 add 的字段标志，与现有值合并]
  ${prog} dsh presets rm <id>
  ${prog} dsh presets default [<id>|--clear]
  ${prog} dsh plugins list [--json]
  ${prog} dsh plugins install <spec> | rm <name> | enable <name> | disable <name> [--verbose]
  ${prog} dsh skills list [--workspace <root>] [--json]

本地透传（不经 daemon）:
  ${prog} dsh exec -- <args...>
      在活跃槽位运行 dsh；未显式传 --profile 时自动前置
      --profile headless --patch <dshHome>/profiles/${DEFAULT_PROFILE_PATCH}
      dshHome = $UNI_DSH_HOME 或 ~/.union/dsh

  ${prog} dsh help                                          显示本帮助`;
}

// ---------- 通用工具 ----------

function flagString(flags: Flags, ...names: string[]): string | undefined {
  for (const name of names) {
    const v = flags[name];
    if (typeof v === 'string' && v.length > 0) return v;
  }
  return undefined;
}

function flagBool(flags: Flags, ...names: string[]): boolean {
  return names.some((n) => flags[n] === true);
}

/** 逗号列表标志：未传 → undefined；`--x=` 显式空串 → []（用于 edit 清空） */
function flagList(flags: Flags, name: string): string[] | undefined {
  const v = flags[name];
  if (typeof v !== 'string') return undefined;
  return v
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function isSlotId(raw: string | undefined): raw is DshSlotId {
  return raw === 'slot-a' || raw === 'slot-b';
}

function printJson(ctx: DshCliCtx, value: unknown): void {
  ctx.io.stdout(JSON.stringify(value, null, 2));
}

function printLog(ctx: DshCliCtx, log: string | undefined, toStderr: boolean): void {
  if (!log || !log.trim()) return;
  const out = toStderr ? ctx.io.stderr : ctx.io.stdout;
  out('--- log ---');
  for (const line of log.replace(/\s+$/, '').split(/\r?\n/)) out(line);
}

function renderTable(header: string[], rows: string[][]): string[] {
  const widths = header.map((h, col) => Math.max(h.length, ...rows.map((r) => Math.min((r[col] ?? '').length, 48))));
  const line = (cells: string[]) =>
    cells
      .map((c, i) => (i === cells.length - 1 ? c : c.padEnd(widths[i]!)))
      .join('  ')
      .trimEnd();
  return [line(header), widths.map((w) => '-'.repeat(w)).join('  '), ...rows.map(line)];
}

async function connect(ctx: DshCliCtx, flags: Flags): Promise<ConnectionTarget | null> {
  const target = await resolveConnectionTarget(ctx.registry, {
    url: flagString(flags, 'url'),
    token: flagString(flags, 'token'),
  });
  if (!target) {
    ctx.io.stderr(`错误: 当前没有活跃的 UniGateway 实例（请先执行 ${ctx.prog} start 或指定 --url <url>）`);
    return null;
  }
  return target;
}

async function rpc<T>(
  conn: ConnectionTarget,
  ns: string,
  method: string,
  params: Record<string, unknown> = {},
  timeoutMs?: number
): Promise<T> {
  const { result } = await callGatewayRpc<T>(conn.serverUrl, ns, method, params, conn.token, timeoutMs);
  return result;
}

function describeProbe(probe: DshSlotProbe | undefined): string {
  if (!probe) return 'unknown';
  if (probe.healthy) return `healthy  ${probe.version ?? '-'}`;
  return `unhealthy${probe.error ? `  ${probe.error}` : ''}`;
}

function rollbackHint(ctx: DshCliCtx, hint?: string): string {
  return `回滚: ${hint && hint.trim() ? hint : `${ctx.prog} dsh rollback`}`;
}

// ---------- 子命令 ----------

async function fetchStatus(conn: ConnectionTarget, force: boolean): Promise<DshStatusPayload> {
  try {
    return await rpc<DshStatusPayload>(conn, 'agents.dsh', 'status', force ? { force: true } : {});
  } catch (e) {
    if (!/METHOD_NOT_FOUND/.test(errMsg(e))) throw e;
    // 旧版引擎兼容：回退 agents.meta.dshInfo
    return rpc<DshStatusPayload>(conn, 'agents.meta', 'dshInfo', {});
  }
}

async function dshStatus(ctx: DshCliCtx, conn: ConnectionTarget, flags: Flags): Promise<number> {
  const result = await fetchStatus(conn, flagBool(flags, 'force'));
  if (flagBool(flags, 'json')) {
    printJson(ctx, result);
    return 0;
  }
  const out = ctx.io.stdout;
  out(`Engine      : ${result.engine}${result.forceBuiltin ? ' (forced builtin)' : ''}`);
  out(`DSH Version : ${result.dshVersion ?? '-'}`);
  out(`Active Slot : ${result.activeSlot} (healthy=${result.healthy})`);
  out(`Profile     : ${result.profile}`);
  out(`DSH Home    : ${result.dshHome}`);
  if (result.binaryPath) out(`Binary Path : ${result.binaryPath}`);
  out(`Patch Path  : ${result.patchPath ?? path.join(result.dshHome, 'profiles', DEFAULT_PROFILE_PATCH)}`);
  out('Slots       :');
  for (const id of SLOT_IDS) {
    const marker = id === result.activeSlot ? '*' : ' ';
    out(`  ${marker} ${id}  ${describeProbe(result.slots?.[id])}`);
  }
  return 0;
}

async function dshProbe(ctx: DshCliCtx, conn: ConnectionTarget, flags: Flags, args: string[]): Promise<number> {
  const slot = args[0];
  if (slot !== undefined && !isSlotId(slot)) {
    ctx.io.stderr(`无效槽位: ${slot}（支持 slot-a|slot-b）`);
    return 1;
  }
  const params: Record<string, unknown> = {};
  if (slot) params.slot = slot;
  if (flagBool(flags, 'force')) params.force = true;
  const result = await rpc<{ ok: boolean; slot: string; probe?: DshSlotProbe }>(conn, 'agents.dsh', 'probe', params);
  if (flagBool(flags, 'json')) {
    printJson(ctx, result);
    return result.ok ? 0 : 1;
  }
  ctx.io.stdout(`${result.slot}: ${describeProbe(result.probe)}`);
  if (result.probe?.binaryPath) ctx.io.stdout(`  binary: ${result.probe.binaryPath}`);
  return result.ok ? 0 : 1;
}

function reportSwitch(ctx: DshCliCtx, flags: Flags, label: string, result: DshSwitchResult): number {
  if (flagBool(flags, 'json')) {
    printJson(ctx, result);
    return result.ok ? 0 : 1;
  }
  if (result.ok) {
    ctx.io.stdout(`${label}成功: 活跃槽位 = ${result.activeSlot}`);
    return 0;
  }
  ctx.io.stderr(
    `${label}失败: ${result.error ?? 'unknown error'}（活跃槽位 = ${result.activeSlot}${result.rolledBack ? '，已自动回滚' : ''}）`
  );
  return 1;
}

async function dshSwitch(ctx: DshCliCtx, conn: ConnectionTarget, flags: Flags, args: string[]): Promise<number> {
  const target = args[0];
  if (!isSlotId(target)) {
    ctx.io.stderr(`用法: ${ctx.prog} dsh switch <slot-a|slot-b>`);
    return 1;
  }
  const result = await rpc<DshSwitchResult>(conn, 'agents.dsh', 'switchSlot', { targetSlot: target });
  return reportSwitch(ctx, flags, '切换', result);
}

async function dshRollback(ctx: DshCliCtx, conn: ConnectionTarget, flags: Flags): Promise<number> {
  const result = await rpc<DshSwitchResult>(conn, 'agents.dsh', 'rollback', {});
  return reportSwitch(ctx, flags, '回滚', result);
}

async function dshInstall(ctx: DshCliCtx, conn: ConnectionTarget, flags: Flags, args: string[]): Promise<number> {
  const version = args[0] ?? flagString(flags, 'version');
  if (!version) {
    ctx.io.stderr(`用法: ${ctx.prog} dsh install <version|tag> [--slot <id>] [--activate]`);
    return 1;
  }
  const slot = flagString(flags, 'slot');
  if (slot !== undefined && !isSlotId(slot)) {
    ctx.io.stderr(`无效槽位: ${slot}（支持 slot-a|slot-b）`);
    return 1;
  }
  const params: Record<string, unknown> = { version };
  if (slot) params.slot = slot;
  if (flagBool(flags, 'activate')) params.activate = true;
  const result = await rpc<{
    ok: boolean;
    slot: string;
    version: string;
    installedVersion?: string;
    probe?: DshSlotProbe;
    activated: boolean;
    switch?: DshSwitchResult;
    log?: string;
    error?: string;
  }>(conn, 'agents.dsh', 'install', params, LONG_TIMEOUT_MS);
  if (flagBool(flags, 'json')) {
    printJson(ctx, result);
    return result.ok ? 0 : 1;
  }
  if (result.ok) {
    ctx.io.stdout(`已安装 ${result.installedVersion ?? result.version} -> ${result.slot}（probe: ${describeProbe(result.probe)}）`);
    ctx.io.stdout(result.activated ? `已激活 ${result.slot}` : `未激活（使用 ${ctx.prog} dsh switch ${result.slot} 激活）`);
    if (flagBool(flags, 'verbose')) printLog(ctx, result.log, false);
  } else {
    ctx.io.stderr(`安装失败 (${result.slot}): ${result.error ?? 'unknown error'}`);
    printLog(ctx, result.log, true);
  }
  ctx.io.stdout(rollbackHint(ctx));
  return result.ok ? 0 : 1;
}

function defaultConfirm(question: string): Promise<boolean> {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.question(`${question} [y/N] `, (answer) => {
      rl.close();
      resolve(/^y(es)?$/i.test(answer.trim()));
    });
  });
}

function reportUpdateFailure(ctx: DshCliCtx, result: DshUpdateResult): void {
  ctx.io.stderr(`更新失败 (failedStep=${result.failedStep ?? 'unknown'}): ${result.error ?? 'unknown error'}`);
  if (result.doctor && !result.doctor.ok) {
    for (const c of result.doctor.checks.filter((x) => !x.ok)) {
      ctx.io.stderr(`  [FAIL] ${c.name}${c.detail ? `  ${c.detail}` : ''}`);
    }
  }
  printLog(ctx, result.log, true);
}

async function dshUpdate(ctx: DshCliCtx, conn: ConnectionTarget, flags: Flags): Promise<number> {
  const asJson = flagBool(flags, 'json');
  const base: Record<string, unknown> = {};
  const tag = flagString(flags, 'tag');
  const version = flagString(flags, 'version');
  if (tag) base.tag = tag;
  if (version) base.version = version;

  const plan = await rpc<DshUpdateResult>(conn, 'agents.dsh', 'update', { ...base, checkOnly: true }, LONG_TIMEOUT_MS);

  if (!plan.ok && !plan.upToDate && !plan.updateAvailable) {
    if (asJson) printJson(ctx, plan);
    else reportUpdateFailure(ctx, plan);
    return 1;
  }

  if (flagBool(flags, 'check')) {
    if (asJson) {
      printJson(ctx, plan);
    } else if (plan.upToDate || !plan.updateAvailable) {
      ctx.io.stdout(`已是最新: ${plan.currentVersion ?? '-'}（channel ${plan.channel ?? '-'}）`);
    } else {
      ctx.io.stdout(`可更新: ${plan.currentVersion ?? '-'} -> ${plan.targetVersion ?? '-'}（channel ${plan.channel ?? '-'}）`);
    }
    return plan.updateAvailable && !plan.upToDate ? DSH_UPDATE_AVAILABLE_EXIT : 0;
  }

  if (plan.upToDate || !plan.updateAvailable) {
    if (asJson) printJson(ctx, { plan, result: null });
    else ctx.io.stdout(`已是最新: ${plan.currentVersion ?? '-'}（channel ${plan.channel ?? '-'}）`);
    return 0;
  }

  if (!asJson) {
    ctx.io.stdout(`当前版本: ${plan.currentVersion ?? '-'}`);
    ctx.io.stdout(`目标版本: ${plan.targetVersion ?? '-'}（channel ${plan.channel ?? '-'}）`);
    if (plan.slot) ctx.io.stdout(`安装槽位: ${plan.slot}（非活跃槽位）`);
  }

  let activate: boolean;
  if (flagBool(flags, 'yes', 'y')) {
    activate = true;
  } else if (asJson || !(ctx.isTTY ?? Boolean(process.stdin.isTTY && process.stdout.isTTY))) {
    activate = false;
    if (!asJson) ctx.io.stdout('非交互模式且未指定 --yes: 仅安装，不激活');
  } else {
    const confirm = ctx.confirm ?? defaultConfirm;
    activate = await confirm(`安装并激活 ${plan.targetVersion ?? '-'}?`);
    if (!activate) ctx.io.stdout('仅安装，不激活');
  }

  const result = await rpc<DshUpdateResult>(conn, 'agents.dsh', 'update', { ...base, activate }, LONG_TIMEOUT_MS);
  if (asJson) {
    printJson(ctx, { plan, result });
    return result.ok ? 0 : 1;
  }
  if (result.ok) {
    ctx.io.stdout(
      `已安装 ${result.targetVersion ?? plan.targetVersion ?? '-'} -> ${result.slot ?? plan.slot ?? '-'}` +
        (result.activated ? '（已激活）' : `（未激活，使用 ${ctx.prog} dsh switch ${result.slot ?? plan.slot ?? '<slot>'} 激活）`)
    );
    if (flagBool(flags, 'verbose')) printLog(ctx, result.log, false);
  } else {
    reportUpdateFailure(ctx, result);
  }
  ctx.io.stdout(rollbackHint(ctx, result.rollbackHint));
  return result.ok ? 0 : 1;
}

async function dshPatch(ctx: DshCliCtx, conn: ConnectionTarget, flags: Flags, args: string[]): Promise<number> {
  const sub = args[0] ?? 'show';
  const asJson = flagBool(flags, 'json');
  if (sub === 'show' || sub === 'path') {
    const result = await rpc<{ path: string; content: string; hasPresets: boolean }>(conn, 'agents.dsh.patch', 'get', {});
    if (asJson) {
      printJson(ctx, sub === 'path' ? { path: result.path } : result);
      return 0;
    }
    if (sub === 'path') {
      ctx.io.stdout(result.path);
      return 0;
    }
    ctx.io.stdout(`# ${result.path}${result.hasPresets ? ' (contains presets)' : ''}`);
    ctx.io.stdout(result.content.replace(/\s+$/, ''));
    return 0;
  }
  if (sub === 'reset') {
    const all = flagBool(flags, 'all');
    const result = await rpc<{ path: string; content: string; presetsKept: boolean }>(
      conn,
      'agents.dsh.patch',
      'reset',
      all ? { all: true } : {}
    );
    if (asJson) {
      printJson(ctx, result);
      return 0;
    }
    ctx.io.stdout(`已重置 ${result.path}（预设${result.presetsKept ? '已保留' : '已清除'}）`);
    return 0;
  }
  ctx.io.stderr(`未知 patch 子命令: ${sub}（支持 show|path|reset）`);
  return 1;
}

async function dshDoctor(ctx: DshCliCtx, conn: ConnectionTarget, flags: Flags): Promise<number> {
  const result = await rpc<DshDoctorResult>(conn, 'agents.dsh', 'doctor', {}, LONG_TIMEOUT_MS);
  const checks = Array.isArray(result.checks) ? result.checks : [];
  const ok = result.ok && checks.every((c) => c.ok);
  if (flagBool(flags, 'json')) {
    printJson(ctx, result);
    return ok ? 0 : 1;
  }
  for (const c of checks) {
    ctx.io.stdout(`[${c.ok ? 'PASS' : 'FAIL'}] ${c.name}${c.detail ? `  ${c.detail}` : ''}`);
  }
  const failed = checks.filter((c) => !c.ok).length;
  ctx.io.stdout(ok ? `doctor: ${checks.length} 项全部通过` : `doctor: ${failed}/${checks.length} 项失败`);
  return ok ? 0 : 1;
}

function presetFromFlags(flags: Flags, base: Partial<DshPreset>): Partial<DshPreset> {
  const next: Partial<DshPreset> = { ...base };
  const name = flagString(flags, 'name');
  if (name !== undefined) next.name = name;
  if (typeof flags.description === 'string') next.description = flags.description;
  if (typeof flags.model === 'string') next.model = flags.model;
  const skills = flagList(flags, 'skills');
  if (skills !== undefined) next.skills = skills;
  const plugins = flagList(flags, 'plugins');
  if (plugins !== undefined) next.plugins = plugins;
  const mcp = flagList(flags, 'mcp') ?? flagList(flags, 'mcp-servers');
  if (mcp !== undefined) next.mcpServers = mcp;
  const tools = flagList(flags, 'tools');
  if (tools !== undefined) next.tools = tools;
  return next;
}

async function dshPresets(ctx: DshCliCtx, conn: ConnectionTarget, flags: Flags, args: string[]): Promise<number> {
  const sub = args[0] ?? 'list';
  const asJson = flagBool(flags, 'json');
  const ns = 'agents.dsh.presets';
  const listPresets = () => rpc<{ presets: DshPreset[]; defaultId?: string; patchPath: string }>(conn, ns, 'list', {});

  switch (sub) {
    case 'list':
    case 'ls': {
      const result = await listPresets();
      if (asJson) {
        printJson(ctx, result);
        return 0;
      }
      const presets = Array.isArray(result.presets) ? result.presets : [];
      if (presets.length === 0) {
        ctx.io.stdout('(0 presets)');
        return 0;
      }
      const lines = renderTable(
        ['DEFAULT', 'ID', 'NAME', 'MODEL', 'SKILLS', 'PLUGINS'],
        presets.map((p) => [
          p.id === result.defaultId ? '*' : '',
          p.id,
          p.name,
          p.model ?? '-',
          (p.skills ?? []).join(',') || '-',
          (p.plugins ?? []).join(',') || '-',
        ])
      );
      for (const l of lines) ctx.io.stdout(l);
      return 0;
    }
    case 'add':
    case 'edit': {
      const id = args[1] ?? flagString(flags, 'id');
      if (!id) {
        ctx.io.stderr(`用法: ${ctx.prog} dsh presets ${sub} ${sub === 'add' ? '--id <id>' : '<id>'} [--name ...] [--skills a,b] ...`);
        return 1;
      }
      let base: Partial<DshPreset> = { id };
      if (sub === 'edit') {
        const existing = (await listPresets()).presets?.find((p) => p.id === id);
        if (!existing) {
          ctx.io.stderr(`预设不存在: ${id}`);
          return 1;
        }
        base = { ...existing };
      }
      const preset = presetFromFlags(flags, base);
      if (!preset.name) preset.name = id;
      const result = await rpc<{ preset: DshPreset }>(conn, ns, 'upsert', { preset });
      if (asJson) {
        printJson(ctx, result);
        return 0;
      }
      ctx.io.stdout(`${sub === 'add' ? '已添加' : '已更新'}预设 ${result.preset?.id ?? id}`);
      return 0;
    }
    case 'rm':
    case 'remove':
    case 'delete': {
      const id = args[1] ?? flagString(flags, 'id');
      if (!id) {
        ctx.io.stderr(`用法: ${ctx.prog} dsh presets rm <id>`);
        return 1;
      }
      const result = await rpc<{ ok: boolean }>(conn, ns, 'delete', { id });
      if (asJson) printJson(ctx, result);
      else ctx.io.stdout(result.ok ? `已删除预设 ${id}` : `删除预设失败: ${id}`);
      return result.ok ? 0 : 1;
    }
    case 'default': {
      const id = args[1] ?? flagString(flags, 'id');
      if (!id && !flagBool(flags, 'clear')) {
        const result = await listPresets();
        if (asJson) printJson(ctx, { defaultId: result.defaultId ?? null });
        else ctx.io.stdout(result.defaultId ? `默认预设: ${result.defaultId}` : '默认预设: (未设置)');
        return 0;
      }
      const result = await rpc<{ ok: boolean }>(conn, ns, 'setDefault', { id: id ?? '' });
      if (asJson) printJson(ctx, result);
      else ctx.io.stdout(result.ok ? (id ? `默认预设已设为 ${id}` : '已清除默认预设') : '设置默认预设失败');
      return result.ok ? 0 : 1;
    }
    default:
      ctx.io.stderr(`未知 presets 子命令: ${sub}（支持 list|add|edit|rm|default）`);
      return 1;
  }
}

async function dshPlugins(ctx: DshCliCtx, conn: ConnectionTarget, flags: Flags, args: string[]): Promise<number> {
  const sub = args[0] ?? 'list';
  const asJson = flagBool(flags, 'json');
  const verbose = flagBool(flags, 'verbose');
  const ns = 'agents.dsh.plugins';

  const reportOp = (label: string, result: DshOpResult): number => {
    if (asJson) {
      printJson(ctx, result);
      return result.ok ? 0 : 1;
    }
    if (result.ok) {
      ctx.io.stdout(`${label}成功`);
      if (verbose) printLog(ctx, result.log, false);
      return 0;
    }
    ctx.io.stderr(`${label}失败: ${result.error ?? 'unknown error'}`);
    printLog(ctx, result.log, true);
    return 1;
  };

  switch (sub) {
    case 'list':
    case 'ls': {
      const result = await rpc<{
        profile: string;
        profileDir: string;
        plugins: Array<{ name: string; version?: string; enabled: boolean; source: string; description?: string }>;
      }>(conn, ns, 'list', {});
      if (asJson) {
        printJson(ctx, result);
        return 0;
      }
      ctx.io.stdout(`Profile: ${result.profile} (${result.profileDir})`);
      const plugins = Array.isArray(result.plugins) ? result.plugins : [];
      if (plugins.length === 0) {
        ctx.io.stdout('(0 plugins)');
        return 0;
      }
      for (const l of renderTable(
        ['NAME', 'VERSION', 'ENABLED', 'SOURCE'],
        plugins.map((p) => [p.name, p.version ?? '-', p.enabled ? 'yes' : 'no', p.source])
      )) {
        ctx.io.stdout(l);
      }
      return 0;
    }
    case 'install':
    case 'add': {
      const spec = args[1];
      if (!spec) {
        ctx.io.stderr(`用法: ${ctx.prog} dsh plugins install <spec>`);
        return 1;
      }
      return reportOp(`安装插件 ${spec} `, await rpc<DshOpResult>(conn, ns, 'install', { spec }, LONG_TIMEOUT_MS));
    }
    case 'rm':
    case 'remove': {
      const name = args[1];
      if (!name) {
        ctx.io.stderr(`用法: ${ctx.prog} dsh plugins rm <name>`);
        return 1;
      }
      return reportOp(`移除插件 ${name} `, await rpc<DshOpResult>(conn, ns, 'remove', { name }, LONG_TIMEOUT_MS));
    }
    case 'enable':
    case 'disable': {
      const name = args[1];
      if (!name) {
        ctx.io.stderr(`用法: ${ctx.prog} dsh plugins ${sub} <name>`);
        return 1;
      }
      const enabled = sub === 'enable';
      return reportOp(
        `${enabled ? '启用' : '禁用'}插件 ${name} `,
        await rpc<DshOpResult>(conn, ns, 'setEnabled', { name, enabled })
      );
    }
    default:
      ctx.io.stderr(`未知 plugins 子命令: ${sub}（支持 list|install|rm|enable|disable）`);
      return 1;
  }
}

async function dshSkills(ctx: DshCliCtx, conn: ConnectionTarget, flags: Flags, args: string[]): Promise<number> {
  const sub = args[0] ?? 'list';
  if (sub !== 'list' && sub !== 'ls') {
    ctx.io.stderr(`未知 skills 子命令: ${sub}（支持 list）`);
    return 1;
  }
  const workspaceRoot = flagString(flags, 'workspace', 'workspace-root');
  const result = await rpc<{ skills: Array<{ name: string; description?: string; source: string; path?: string }> }>(
    conn,
    'agents.dsh.skills',
    'list',
    workspaceRoot ? { workspaceRoot } : {}
  );
  if (flagBool(flags, 'json')) {
    printJson(ctx, result);
    return 0;
  }
  const skills = Array.isArray(result.skills) ? result.skills : [];
  if (skills.length === 0) {
    ctx.io.stdout('(0 skills)');
    return 0;
  }
  for (const l of renderTable(
    ['NAME', 'SOURCE', 'DESCRIPTION'],
    skills.map((s) => [s.name, s.source, (s.description ?? '').replace(/\s+/g, ' ').slice(0, 80)])
  )) {
    ctx.io.stdout(l);
  }
  return 0;
}

// ---------- 本地透传 exec ----------

export function resolveDshHome(env: NodeJS.ProcessEnv = process.env): string {
  const raw = env.UNI_DSH_HOME;
  if (raw && raw.trim()) {
    const v = raw.trim();
    return v === '~' || v.startsWith('~/') ? path.join(os.homedir(), v.slice(1)) : path.resolve(v);
  }
  return path.join(os.homedir(), '.union', 'dsh');
}

export function readActiveSlot(dshHome: string): DshSlotId {
  try {
    const parsed = JSON.parse(fsSync.readFileSync(path.join(dshHome, 'active-slot.json'), 'utf8')) as {
      activeSlot?: unknown;
    };
    if (typeof parsed.activeSlot === 'string' && isSlotId(parsed.activeSlot)) return parsed.activeSlot;
  } catch {
    // 缺失或损坏 → 默认 slot-a
  }
  return 'slot-a';
}

/** 解析本地透传的命令行；找不到二进制时返回 null */
export function resolveDshExecCommand(
  userArgs: string[],
  env: NodeJS.ProcessEnv = process.env
): { dshHome: string; slot: DshSlotId; command: string; args: string[] } | { dshHome: string; slot: DshSlotId; error: string } {
  const dshHome = resolveDshHome(env);
  const slot = readActiveSlot(dshHome);
  const slotDir = path.join(dshHome, 'slots', slot);
  const binJs = path.join(slotDir, 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js');
  const binShim = path.join(slotDir, 'node_modules', '.bin', 'dsh');
  const hasProfile = userArgs.some((a) => a === '--profile' || a.startsWith('--profile='));
  const prefix = hasProfile
    ? []
    : ['--profile', 'headless', '--patch', path.join(dshHome, 'profiles', DEFAULT_PROFILE_PATCH)];
  if (fsSync.existsSync(binJs)) {
    return { dshHome, slot, command: process.execPath, args: [binJs, ...prefix, ...userArgs] };
  }
  if (fsSync.existsSync(binShim)) {
    return { dshHome, slot, command: binShim, args: [...prefix, ...userArgs] };
  }
  return { dshHome, slot, error: `未找到 dsh 二进制: ${binJs}（或 ${binShim}）` };
}

const defaultSpawn: DshSpawnFn = (command, args, options) =>
  new Promise<number>((resolve) => {
    const ignoreSigint = () => {
      /* 交由子进程处理 Ctrl-C */
    };
    process.on('SIGINT', ignoreSigint);
    const child = nodeSpawn(command, args, { stdio: options.stdio, env: options.env });
    const done = (code: number) => {
      process.removeListener('SIGINT', ignoreSigint);
      resolve(code);
    };
    child.on('error', (err) => {
      process.stderr.write(`dsh 启动失败: ${err.message}\n`);
      done(127);
    });
    child.on('close', (code, signal) => {
      if (typeof code === 'number') return done(code);
      const sigNum = signal ? (os.constants.signals as Record<string, number>)[signal] : undefined;
      done(sigNum ? 128 + sigNum : 1);
    });
  });

export async function runDshExec(ctx: DshCliCtx, userArgs: string[]): Promise<number> {
  const resolved = resolveDshExecCommand(userArgs);
  if ('error' in resolved) {
    ctx.io.stderr(`${resolved.error}\n（活跃槽位 ${resolved.slot}；可用 ${ctx.prog} dsh install <version> 安装）`);
    return 127;
  }
  const spawnFn = ctx.dshSpawn ?? defaultSpawn;
  return spawnFn(resolved.command, resolved.args, {
    stdio: 'inherit',
    env: { ...process.env, DSH_HOME: resolved.dshHome },
  });
}

// ---------- 入口 ----------

export async function cmdDsh(ctx: DshCliCtx, flags: Flags, positionals: string[]): Promise<number> {
  const sub = positionals[0];
  const args = positionals.slice(1);
  if (!sub || sub === 'help' || flagBool(flags, 'help', 'h')) {
    ctx.io.stdout(buildDshUsage(ctx.prog));
    return 0;
  }
  if (sub === 'exec') {
    return runDshExec(ctx, args);
  }
  const known = ['status', 'info', 'probe', 'switch', 'rollback', 'install', 'update', 'patch', 'doctor', 'presets', 'preset', 'plugins', 'plugin', 'skills'];
  if (!known.includes(sub)) {
    ctx.io.stderr(`未知 dsh 子命令: ${sub}\n${buildDshUsage(ctx.prog)}`);
    return 1;
  }
  const conn = await connect(ctx, flags);
  if (!conn) return 1;
  try {
    switch (sub) {
      case 'status':
      case 'info':
        return await dshStatus(ctx, conn, flags);
      case 'probe':
        return await dshProbe(ctx, conn, flags, args);
      case 'switch':
        return await dshSwitch(ctx, conn, flags, args);
      case 'rollback':
        return await dshRollback(ctx, conn, flags);
      case 'install':
        return await dshInstall(ctx, conn, flags, args);
      case 'update':
        return await dshUpdate(ctx, conn, flags);
      case 'patch':
        return await dshPatch(ctx, conn, flags, args);
      case 'doctor':
        return await dshDoctor(ctx, conn, flags);
      case 'presets':
      case 'preset':
        return await dshPresets(ctx, conn, flags, args);
      case 'plugins':
      case 'plugin':
        return await dshPlugins(ctx, conn, flags, args);
      case 'skills':
        return await dshSkills(ctx, conn, flags, args);
      default:
        return 1;
    }
  } catch (e) {
    ctx.io.stderr(`dsh ${sub} 失败: ${errMsg(e)}`);
    return 1;
  }
}
