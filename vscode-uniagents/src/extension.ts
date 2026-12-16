import * as vscode from 'vscode';
import { ChatSidebarProvider } from './chatSidebarProvider';
import { getDashboardHtml } from './dashboardHtml';
import {
  CLIENT_ID,
  MEMORY_GRAPH_CYPHER,
  computeFileHeatmap,
  computeWordCloud,
  fetchDshStatus,
  fetchPersistedMemories,
  fetchTelemetrySnapshot,
  gatewayClient,
  queryPersistedMemoryGraph,
  resetGatewayClient,
  serverUrlFromConfig,
} from './telemetryStore';
import {
  DEFAULT_MODEL_PROFILES,
  PROVIDER_PRESETS,
  apiKeySecretKey,
  dshApiKeySecretKey,
  fetchDshProviders,
  maskApiKey,
  nextProfileId,
  normalizeModelProfile,
  parseProviderModel,
  probeProviderEndpoint,
  readActiveProfileId,
  readDefaultDshModel,
  readModelProfiles,
  resolveApiKey,
  resolveLocalProviderApiKey,
  runReadinessCheck,
  writeActiveProfileId,
  writeDefaultDshModel,
  writeModelProfiles,
  type ModelProfile,
  type ModelProfileMasked,
} from './settingsStore';
import type {
  KernelPolicy,
  LabKernelInfo,
  MemoryGraphRow,
  PersistedMemoryEntryView,
  TelemetrySnapshot,
} from './types';

/**
 * UniAgents 双域控制台（Kilo Code 风格）：
 * - Activity Bar 侧边栏（ChatSidebarProvider）：专注多轮对话、3 级紧急度插队/打断与快捷压缩/分叉
 * - 中央控制面板（WebviewPanel）：专注元操作与监督树（meta）、模型与服务设置（settings）、
 *   遥测与记忆图谱（telemetry）与归档恢复（archive）
 * - 双向联动：共享 activeMetaSlotId 与统一广播函数 broadcastMetaState()
 */

type ControlSection = 'meta' | 'metaops' | 'settings' | 'presets' | 'telemetry' | 'archive';

const CONNECTED_SLOTS_KEY = 'uniagents.connectedSlotIds';

let extensionContextRef: vscode.ExtensionContext | null = null;
let chatSidebarProvider: ChatSidebarProvider | null = null;
let dashboardPanel: vscode.WebviewPanel | null = null;
let latestSnapshot: TelemetrySnapshot | null = null;
let memoryGraphChannel: vscode.OutputChannel | null = null;
let activeSidebarSlotId: string | undefined = undefined;
let inspectedDashboardSlotId: string | undefined = undefined;
let connectedSlotIds: string[] = [];
let connectedSlotsInitialized = false;
const slotModelCache = new Map<string, { provider?: string; modelId?: string }>();
let metaFastPollTimer: ReturnType<typeof setInterval> | null = null;
let metaFastPollRemaining = 0;
let broadcastInFlight: Promise<void> | null = null;
let pendingBroadcast: {
  focusSlotId?: string;
  options: { notice?: string; silent?: boolean; dashboardSlotId?: string };
} | null = null;

function persistConnectedSlotIds(): void {
  if (!extensionContextRef) return;
  void extensionContextRef.workspaceState.update(CONNECTED_SLOTS_KEY, connectedSlotIds);
}

function connectSlotInSidebar(slotId?: string | null): void {
  const sid = typeof slotId === 'string' ? slotId.trim() : '';
  if (!sid) return;
  connectedSlotsInitialized = true;
  if (!connectedSlotIds.includes(sid)) {
    connectedSlotIds.push(sid);
    persistConnectedSlotIds();
  }
  activeSidebarSlotId = sid;
  inspectedDashboardSlotId = sid;
}

function disconnectSlotFromSidebar(slotId?: string | null): string | undefined {
  const sid = typeof slotId === 'string' ? slotId.trim() : '';
  if (!sid) return activeSidebarSlotId;
  connectedSlotsInitialized = true;
  const idx = connectedSlotIds.indexOf(sid);
  if (idx >= 0) {
    connectedSlotIds.splice(idx, 1);
    persistConnectedSlotIds();
  }
  if (activeSidebarSlotId === sid) {
    const nextIdx = Math.min(idx >= 0 ? idx : 0, connectedSlotIds.length - 1);
    activeSidebarSlotId = connectedSlotIds[nextIdx] ?? undefined;
  }
  return activeSidebarSlotId;
}

function getMemoryGraphChannel(): vscode.OutputChannel {
  if (!memoryGraphChannel) {
    memoryGraphChannel = vscode.window.createOutputChannel('UniAgents Memory Graph');
  }
  return memoryGraphChannel;
}

function formatMemoryGraphReport(params: {
  serverUrl: string;
  rows: MemoryGraphRow[];
  memories: PersistedMemoryEntryView[];
  errors: string[];
}): string {
  const { serverUrl, rows, memories, errors } = params;
  const grouped = new Map<string, MemoryGraphRow[]>();
  for (const row of rows) {
    const key = row.groupLabel || '(未分组)';
    const list = grouped.get(key) ?? [];
    list.push(row);
    grouped.set(key, list);
  }

  const lines: string[] = [
    '# UniAgents 持久化记忆图谱 (Phase 3C · Pointer Cypher)',
    '',
    `- **UniEngine Server**: \`${serverUrl}\``,
    `- **Cypher 查询**: \`${MEMORY_GRAPH_CYPHER}\``,
    `- **记忆分组数 (\`agent.memory_group\`)**: ${grouped.size}`,
    `- **图谱归属边数 (\`CONTAINS\`)**: ${rows.length}`,
    `- **持久化记忆条目 (\`db.queryMemory\`)**: ${memories.length}`,
    `- **检视时间**: ${new Date().toLocaleString()}`,
    '',
  ];

  if (errors.length > 0) {
    lines.push('## 诊断信息', '');
    for (const err of errors) lines.push(`- ${err}`);
    lines.push('');
  }

  lines.push('## 1. Pointer 记忆分组图谱 (`agent.memory_group -[:CONTAINS]-> agent.memory`)', '');
  if (grouped.size === 0) {
    lines.push('> 暂未检索到 `agent.memory_group -> agent.memory` 图谱记录（服务端可能尚未写入 Agent 记忆，或尚未连接 UniEngine Server）。', '');
  } else {
    for (const [groupLabel, members] of grouped.entries()) {
      lines.push(`### ${groupLabel} (${members.length})`);
      lines.push('');
      for (const m of members) {
        lines.push(`- \`${m.memoryId}\` — ${m.memoryLabel || '（无摘要）'}`);
      }
      lines.push('');
    }
  }

  lines.push('## 2. 持久化历史记忆明细 (`db.queryMemory`)', '');
  if (memories.length === 0) {
    lines.push('> 当前无活跃持久化历史记忆条目。', '');
  } else {
    for (const entry of memories.slice(0, 50)) {
      const ts = entry.createdAt ? new Date(entry.createdAt).toLocaleString() : '-';
      const snippet = entry.content.replace(/\s+/g, ' ').trim();
      const preview = snippet.length > 160 ? `${snippet.slice(0, 160)}...` : snippet;
      lines.push(
        `- **[${entry.topic}]** \`${entry.id}\` · sender=\`${entry.senderId}\` · status=\`${entry.status}\`${entry.visibility ? ` · visibility=\`${entry.visibility}\`` : ''} · ${ts}`
      );
      if (preview) lines.push(`  - ${preview}`);
    }
    lines.push('');
  }

  return lines.join('\n');
}

async function inspectMemoryGraphCommand(): Promise<void> {
  const client = gatewayClient();
  const errors: string[] = [];
  let rows: MemoryGraphRow[] = [];
  let memories: PersistedMemoryEntryView[] = [];

  try {
    rows = await queryPersistedMemoryGraph();
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    errors.push(`pointer.cypher 查询失败：${msg}`);
    void vscode.window.showWarningMessage(`UniAgents 记忆图谱查询失败: ${msg}`);
  }

  try {
    memories = await fetchPersistedMemories();
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    errors.push(`db.queryMemory 查询失败：${msg}`);
  }

  const report = formatMemoryGraphReport({
    serverUrl: client.currentServerUrl,
    rows,
    memories,
    errors,
  });

  const channel = getMemoryGraphChannel();
  channel.clear();
  channel.appendLine(report);

  const doc = await vscode.workspace.openTextDocument({
    content: report,
    language: 'markdown',
  });
  await vscode.window.showTextDocument(doc, {
    preview: true,
    viewColumn: vscode.ViewColumn.Beside,
  });
}

const FALLBACK_KERNELS: LabKernelInfo[] = [
  {
    id: 'python-default',
    name: 'python-default',
    language: 'python',
    persistentSession: true,
    allowBash: true,
    allowNetwork: false,
    allowFileWrite: true,
    builtin: true,
  },
  {
    id: 'python-sandbox',
    name: 'python-sandbox',
    language: 'python',
    persistentSession: false,
    allowBash: false,
    allowNetwork: false,
    allowFileWrite: false,
    builtin: true,
  },
];

/** 从 UniLab 网关拉取可用内核清单；离线或未安装 UniLab 时降级为内置列表 */
async function fetchAvailableKernels(): Promise<LabKernelInfo[]> {
  try {
    const res = await gatewayClient().call<{ kernels?: LabKernelInfo[] }>('lab', 'kernels.list', {});
    if (Array.isArray(res?.kernels) && res.kernels.length > 0) {
      return res.kernels
        .filter(k => k && typeof k.id === 'string' && k.id.trim())
        .map(k => ({
          id: k.id.trim(),
          name: typeof k.name === 'string' && k.name.trim() ? k.name.trim() : k.id.trim(),
          language: typeof k.language === 'string' ? k.language : undefined,
          persistentSession: k.persistentSession,
          allowBash: k.allowBash,
          allowNetwork: k.allowNetwork,
          allowFileWrite: k.allowFileWrite,
          builtin: k.builtin,
        }));
    }
  } catch {
    // 降级为内置兜底内核列表
  }
  return FALLBACK_KERNELS.slice();
}

/** 从活跃模型档案与 SecretStorage/环境变量解析回退 LLM 调用配置（仅在 Slot 无自身模型时使用） */
async function resolveActiveLlmConfig(
  context: vscode.ExtensionContext
): Promise<{
  provider: string;
  baseUrl: string;
  model: string;
  apiKey?: string;
  apiKeyEnvVar?: string;
} | undefined> {
  try {
    const defaultModel = readDefaultDshModel();
    const parsedDefault = parseProviderModel(defaultModel);
    if (parsedDefault) {
      const localKey = await resolveLocalProviderApiKey(context, parsedDefault.provider);
      const preset = PROVIDER_PRESETS[parsedDefault.provider];
      return {
        provider: parsedDefault.provider,
        baseUrl: preset?.baseUrl || '',
        model: parsedDefault.modelId,
        ...(localKey ? { apiKey: localKey } : {}),
        ...(preset?.apiKeyEnvVar ? { apiKeyEnvVar: preset.apiKeyEnvVar } : {}),
      };
    }
    const profiles = readModelProfiles();
    const activeId = readActiveProfileId();
    const profile = profiles.find(p => p.id === activeId) ?? profiles[0];
    if (!profile) return undefined;
    const cred = await resolveApiKey(context, profile);
    return {
      provider: profile.provider,
      baseUrl: profile.baseUrl,
      model: profile.model,
      ...(cred.key ? { apiKey: cred.key } : {}),
      ...(profile.apiKeyEnvVar ? { apiKeyEnvVar: profile.apiKeyEnvVar } : {}),
    };
  } catch {
    return undefined;
  }
}

/**
 * 为 metaDeliver 解析 llmConfig：
 * - 若 Slot 已有 activeEpoch.spec.model，绝不覆写 provider / modelId / baseUrl！
 *   仅在本地 SecretStorage 为该 exact provider 存有回退密钥时透传 apiKey，其余交由 UniEngine 使用 DSH 凭证执行 Slot 自身模型。
 * - 仅当 Slot 没有任何模型配置时才回落到 resolveActiveLlmConfig(context)。
 */
async function resolveSlotLlmConfig(
  context: vscode.ExtensionContext,
  slotId: string
): Promise<Record<string, unknown> | undefined> {
  let slotModel = slotModelCache.get(slotId);
  if (!slotModel) {
    try {
      const detail = await gatewayClient().agents.metaGetSlot({ slotId });
      const m = (detail as unknown as { activeEpoch?: { spec?: { model?: { provider?: string; modelId?: string } } } })
        ?.activeEpoch?.spec?.model;
      if (m && (m.provider || m.modelId)) {
        slotModel = { provider: m.provider, modelId: m.modelId };
        slotModelCache.set(slotId, slotModel);
      }
    } catch {
      // 查询失败时保持 undefined
    }
  }
  if (slotModel && (slotModel.provider || slotModel.modelId)) {
    const provider = (slotModel.provider || '').trim();
    if (provider) {
      const localKey = await resolveLocalProviderApiKey(context, provider);
      if (localKey) return { apiKey: localKey };
    }
    return undefined;
  }
  return resolveActiveLlmConfig(context);
}

async function pickDispatchPreset(): Promise<{ presetId: string; typeName: string } | undefined> {
  let items: Array<vscode.QuickPickItem & { presetId: string; typeName: string }> = [
    {
      label: '$(robot) UnionAgent (default-union)',
      description: '默认预设（内置兜底）',
      detail: '使用 Union 默认通用 Agent 预设调度任务',
      presetId: 'default-union',
      typeName: 'UnionAgent',
    },
  ];
  try {
    const res = await gatewayClient().call<{ presets?: DshPreset[]; defaultId?: string }>('agents.dsh.presets', 'list', {});
    const presets = Array.isArray(res?.presets) ? res.presets.filter(p => p && typeof p.id === 'string' && p.id) : [];
    if (presets.length > 0) {
      items = presets.map(p => ({
        label: `$(robot) ${p.name || p.id}`,
        description: p.id === res?.defaultId ? `${p.id} · 默认` : p.builtin ? `${p.id} · 内置兜底` : p.id,
        detail: p.description || (p.model ? `模型: ${p.model}` : undefined),
        presetId: p.id,
        typeName: p.id === 'default-union' ? 'UnionAgent' : p.id,
      }));
    }
  } catch {
    // 离线回落内置默认预设 default-union / UnionAgent
  }
  const picked = await vscode.window.showQuickPick(items, {
    placeHolder: '选择要调度的 Agent 预设（默认 default-union / UnionAgent）',
  });
  return picked ? { presetId: picked.presetId, typeName: picked.typeName } : undefined;
}

type ThinkingLevel = 'off' | 'low' | 'medium' | 'high';
let defaultThinkingLevel: ThinkingLevel = 'medium';

/** 根据模型标识（支持 `provider/modelId` 原生格式或旧版 profileId）构造新建 Slot 的模型规格 */
function spawnSpecFromProfile(
  profileId?: string
): { model: { provider: string; modelId: string; thinking: ThinkingLevel } } | null {
  if (profileId && profileId.trim()) {
    const parsed = parseProviderModel(profileId.trim());
    if (parsed) {
      const provider = parsed.provider === 'zhipuai-coding-plan' ? 'zai-coding-cn' : parsed.provider;
      return { model: { provider, modelId: parsed.modelId, thinking: defaultThinkingLevel } };
    }
  }
  const profiles = readModelProfiles();
  let chosen: ModelProfile | undefined;
  if (profileId && profileId.trim()) {
    const key = profileId.trim();
    const lower = key.toLowerCase();
    chosen =
      profiles.find(p => p.id === key) ??
      profiles.find(p => p.id.toLowerCase() === lower || p.name.toLowerCase() === lower || p.model.toLowerCase() === lower);
    if (!chosen) return null;
  } else {
    const activeId = readActiveProfileId();
    chosen = profiles.find(p => p.id === activeId) ?? profiles[0];
  }
  const provider = chosen?.provider || 'zai-coding-cn';
  const modelId = chosen?.model || 'glm-4.7';
  const rv = chosen?.reasoningVariant;
  const thinking: ThinkingLevel =
    rv === 'off' ? 'off' : rv === 'low' ? 'low' : rv === 'high' || rv === 'max' ? 'high' : defaultThinkingLevel;
  return { model: { provider, modelId, thinking } };
}

/** 根据当前默认模型档案构造新建 Slot 的默认模型规格（同步兜底） */
function defaultSpawnSpecFromProfile(): { model: { provider: string; modelId: string; thinking: ThinkingLevel } } {
  const defaultModel = parseProviderModel(readDefaultDshModel());
  if (defaultModel) {
    return { model: { provider: defaultModel.provider, modelId: defaultModel.modelId, thinking: defaultThinkingLevel } };
  }
  return spawnSpecFromProfile() ?? { model: { provider: 'zai-coding-cn', modelId: 'glm-4.7', thinking: defaultThinkingLevel } };
}

/** 新建会话默认模型解析：优先用户配置的 defaultModel -> 第一个已配置 DSH 凭证的 Provider 默认模型 -> 本地兜底 */
async function resolveDefaultSpawnSpec(
  context?: vscode.ExtensionContext
): Promise<{ model: { provider: string; modelId: string; thinking: ThinkingLevel } }> {
  const defaultModel = parseProviderModel(readDefaultDshModel());
  if (defaultModel) {
    return { model: { provider: defaultModel.provider, modelId: defaultModel.modelId, thinking: defaultThinkingLevel } };
  }
  try {
    const { providers } = await fetchDshProviders(context);
    const configured = providers.find(p => p.configured && (p.defaultModel || p.models[0]?.id));
    if (configured) {
      return {
        model: {
          provider: configured.id,
          modelId: configured.defaultModel || configured.models[0].id,
          thinking: defaultThinkingLevel,
        },
      };
    }
  } catch {
    // 离线回退
  }
  return defaultSpawnSpecFromProfile();
}

/** 在侧边栏自动新建根 Slot 并聚焦对话视图 */
async function spawnRootSlotInSidebar(
  options?: string | { name?: string; presetId?: string; modelProfileId?: string }
): Promise<string | undefined> {
  const opts = typeof options === 'string' ? { name: options } : (options ?? {});
  const presetId = opts.presetId?.trim() || undefined;
  const modelProfileId = opts.modelProfileId?.trim() || undefined;
  let spec: { model: { provider: string; modelId: string; thinking: ThinkingLevel } } | undefined;
  if (modelProfileId) {
    const resolved = spawnSpecFromProfile(modelProfileId);
    if (!resolved) {
      postMetaError(`未找到模型「${modelProfileId}」`);
      return undefined;
    }
    spec = resolved;
  } else if (!presetId || presetId === 'default-union') {
    spec = await resolveDefaultSpawnSpec(extensionContextRef ?? undefined);
  }
  try {
    let existingCount = 0;
    try {
      const list = await gatewayClient().agents.metaListSlots({});
      existingCount = list.slots?.length ?? 0;
    } catch {
      existingCount = 0;
    }
    const name = (opts.name || '').trim() || `对话会话 #${existingCount + 1}`;
    const res = await gatewayClient().agents.metaSpawnSlot({
      name,
      ...(presetId ? { presetId } : {}),
      ...(spec ? { spec } : {}),
    } as never);
    connectSlotInSidebar(res.slot.slotId);
    await chatSidebarProvider?.reveal(false);
    const metaTags = [
      presetId ? `preset:${presetId}` : '',
      modelProfileId ? `model:${modelProfileId}` : '',
    ].filter(Boolean);
    const tagSuffix = metaTags.length > 0 ? ` [${metaTags.join(' · ')}]` : '';
    await broadcastMetaState(res.slot.slotId, {
      notice: `已新建根会话「${res.slot.name}」${tagSuffix} (Epoch #${res.epoch.epochNumber})`,
    });
    return res.slot.slotId;
  } catch (err) {
    const msg = `新建对话失败: ${err instanceof Error ? err.message : String(err)}`;
    postMetaError(msg);
    void vscode.window.showErrorMessage(msg);
    return undefined;
  }
}

/** 标题栏新建会话：一步 QuickPick 仅选择 DSH 预设（default-union / 默认预设优先） */
async function newChatSessionWithQuickPick(): Promise<string | undefined> {
  let presets: DshPreset[] = [];
  let defaultPresetId = '';
  try {
    const res = await gatewayClient().call<{ presets?: DshPreset[]; defaultId?: string }>('agents.dsh.presets', 'list', {});
    presets = Array.isArray(res?.presets) ? res.presets.filter(p => p && typeof p.id === 'string' && p.id) : [];
    defaultPresetId = typeof res?.defaultId === 'string' ? res.defaultId : '';
  } catch {
    presets = [];
  }
  if (presets.length === 0) {
    presets = [
      {
        id: 'default-union',
        name: 'UnionAgent',
        description: '默认通用 Agent 预设（内置兜底）',
        builtin: true,
      },
    ];
  }
  const ordered = [...presets].sort((a, b) => {
    const rank = (p: DshPreset) => (p.id === defaultPresetId ? 0 : p.id === 'default-union' ? 1 : p.builtin ? 2 : 3);
    return rank(a) - rank(b);
  });
  const presetItems: Array<vscode.QuickPickItem & { presetId: string }> = ordered.map(p => ({
    label: p.name || p.id,
    description: p.id === defaultPresetId ? `${p.id} · 默认` : p.builtin ? `${p.id} · 内置` : p.id,
    detail: p.description || (p.model ? `模型: ${p.model}` : undefined),
    presetId: p.id,
  }));
  const pickedPreset = await vscode.window.showQuickPick(presetItems, {
    title: '新建对话 · 选择预设',
    placeHolder: '选择 DSH 预设启动会话（预设决定模型与 Kernel 策略）',
  });
  if (!pickedPreset) return undefined;

  return spawnRootSlotInSidebar({
    presetId: pickedPreset.presetId,
  });
}

export function activate(context: vscode.ExtensionContext) {
  extensionContextRef = context;
  const savedConnected = context.workspaceState.get<string[]>(CONNECTED_SLOTS_KEY);
  if (Array.isArray(savedConnected)) {
    connectedSlotIds = savedConnected.filter(id => typeof id === 'string' && id.trim().length > 0);
    connectedSlotsInitialized = true;
    if (connectedSlotIds.length > 0) {
      activeSidebarSlotId = connectedSlotIds[0];
      inspectedDashboardSlotId = connectedSlotIds[0];
    }
  }
  chatSidebarProvider = new ChatSidebarProvider(msg => {
    void handleWebviewMessage(context, msg, 'sidebar');
  });

  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(ChatSidebarProvider.viewType, chatSidebarProvider, {
      webviewOptions: { retainContextWhenHidden: true },
    })
  );

  let statusItem: vscode.StatusBarItem | null = null;

  const refreshAll = async (forceMemorySync = false) => {
    const snapshot = await fetchTelemetrySnapshot({ forceMemorySync });
    latestSnapshot = snapshot;
    chatSidebarProvider?.postTelemetry(snapshot);
    if (statusItem) {
      statusItem.text = snapshot.online
        ? `$(organization) UniAgents · ${snapshot.stats.activeSessionCount} 活跃`
        : '$(plug) UniAgents 离线';
      statusItem.tooltip = snapshot.online
        ? `UniEngine Server：${snapshot.serverUrl}\n会话：${snapshot.stats.totalSessionCount}\nToken 总量：${snapshot.stats.totalTokens}\n持久化记忆：${snapshot.persistedMemoryCount ?? 0} 条`
        : `无法连接 ${snapshot.serverUrl}（配置 uniagents.serverUrl 或 unimap.serverUrl）`;
    }
    if (dashboardPanel && dashboardPanel.visible) {
      sendTelemetryUpdate(dashboardPanel.webview);
    }
    if ((dashboardPanel && dashboardPanel.visible) || chatSidebarProvider?.isVisible()) {
      void broadcastMetaState(activeSidebarSlotId, { silent: true });
    }
  };

  let wsRefreshTimer: ReturnType<typeof setTimeout> | null = null;
  const scheduleWsRefresh = () => {
    if (wsRefreshTimer) clearTimeout(wsRefreshTimer);
    wsRefreshTimer = setTimeout(() => {
      wsRefreshTimer = null;
      void refreshAll(false);
    }, 300);
  };

  const isReadOnlyAgentMethod = (method: unknown): boolean => {
    if (typeof method !== 'string' || !method) return true;
    const lower = method.toLowerCase();
    return (
      lower === 'health' ||
      lower === 'info' ||
      lower === 'status' ||
      lower === 'dshinfo' ||
      lower === 'gettelemetry' ||
      lower === 'listarchived' ||
      lower === 'listtypes' ||
      lower === 'listkernels' ||
      lower === 'metalistslots' ||
      lower === 'metagetslot' ||
      lower === 'metapid0status' ||
      lower.startsWith('get') ||
      lower.startsWith('list') ||
      lower.startsWith('export') ||
      lower.endsWith('.get') ||
      lower.endsWith('.list') ||
      lower.endsWith('.status') ||
      lower.endsWith('.info') ||
      lower.includes('get') ||
      lower.includes('list') ||
      lower.includes('status') ||
      lower.includes('info') ||
      lower.includes('inspect') ||
      lower.includes('probe') ||
      lower.includes('doctor') ||
      lower.includes('preview') ||
      lower.includes('decompose') ||
      lower.includes('catalog')
    );
  };

  const unsubGateway = gatewayClient().onEvent(ev => {
    const rawEv = ev as unknown as Record<string, unknown>;
    if (rawEv.type === 'agents.stream.delta') {
      const payload = {
        type: 'streamDelta',
        slotId: typeof rawEv.slotId === 'string' ? rawEv.slotId : '',
        epochId: typeof rawEv.epochId === 'string' ? rawEv.epochId : '',
        kind: rawEv.kind === 'thinking' ? 'thinking' : 'text',
        delta: typeof rawEv.delta === 'string' ? rawEv.delta : '',
        done: rawEv.done === true,
      };
      chatSidebarProvider?.postMessage(payload);
      if (dashboardPanel && dashboardPanel.visible) {
        void dashboardPanel.webview.postMessage(payload);
      }
      if (rawEv.done === true) {
        void broadcastMetaState(activeSidebarSlotId, { silent: true });
        scheduleWsRefresh();
      }
      return;
    }
    if (ev.type === 'vault-switched') {
      scheduleWsRefresh();
      return;
    }
    if (typeof ev.type === 'string' && ev.type.startsWith('agents.')) {
      scheduleWsRefresh();
      return;
    }
    if (ev.type === 'rpc') {
      if (
        ev.ok &&
        (ev.ns === 'agents' || ev.ns === 'agents.meta') &&
        !isReadOnlyAgentMethod(ev.method)
      ) {
        scheduleWsRefresh();
      }
    }
  });
  context.subscriptions.push({
    dispose: () => {
      unsubGateway();
      if (wsRefreshTimer) {
        clearTimeout(wsRefreshTimer);
        wsRefreshTimer = null;
      }
    },
  });

  // 仅在存在活跃执行中的 Agent 会话或用户正在查看控制面板时按 2.5s 轮询，完全空闲时 0 RPC 空转
  const timer = setInterval(() => {
    const hasActive = (latestSnapshot?.stats.activeSessionCount ?? 0) > 0;
    const panelVisible = Boolean(dashboardPanel && dashboardPanel.visible);
    if (!hasActive && !panelVisible) return;
    void refreshAll(false);
  }, 2500);
  context.subscriptions.push({ dispose: () => clearInterval(timer) });

  statusItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 39);
  statusItem.text = '$(organization) UniAgents...';
  statusItem.command = 'uniagents.openMetaOps';
  statusItem.show();
  context.subscriptions.push(statusItem);

  void refreshAll(true);

  context.subscriptions.push(
    vscode.commands.registerCommand('uniagents.refreshSessions', () => {
      void refreshAll(true);
      void broadcastMetaState(activeSidebarSlotId, { silent: false });
    }),

    vscode.commands.registerCommand('uniagents.reconnectServer', () => {
      resetGatewayClient();
      void refreshAll(true);
      void broadcastMetaState(activeSidebarSlotId, { silent: false });
    }),

    vscode.commands.registerCommand('uniagents.inspectMemoryGraph', () => {
      void inspectMemoryGraphCommand();
    }),

    vscode.commands.registerCommand('uniagents.newChatSession', () => {
      void newChatSessionWithQuickPick();
    }),

    vscode.commands.registerCommand('uniagents.openDashboard', () => {
      openOrRevealDashboard(context, { section: 'meta' });
    }),

    vscode.commands.registerCommand(
      'uniagents.openMetaOps',
      (arg?: { section?: ControlSection; focus?: string; slotId?: string }) => {
        openOrRevealDashboard(context, {
          section: arg?.section ?? 'meta',
          focus: arg?.focus,
          slotId: arg?.slotId,
        });
      }
    ),

    vscode.commands.registerCommand('uniagents.openSettings', () => {
      openOrRevealDashboard(context, { section: 'settings' });
    }),

    vscode.commands.registerCommand('uniagents.openLostBuffer', () => {
      openOrRevealDashboard(context, { section: 'archive' });
    }),

    vscode.commands.registerCommand('uniagents.openPresets', () => {
      openOrRevealDashboard(context, { section: 'presets' });
    }),

    // 向后兼容命令：rename / terminate / archive / dispatch
    vscode.commands.registerCommand('uniagents.renameSession', async (item?: { sessionData?: { agentId?: string }; agentId?: string }) => {
      const agentId = item?.sessionData?.agentId || item?.agentId;
      if (!agentId || agentId === '__lost_buffer__') return;
      const currentName = latestSnapshot?.sessions.find(s => s.agentId === agentId)?.displayName ?? agentId;
      const displayName = await vscode.window.showInputBox({
        prompt: `重命名会话「${currentName}」`,
        value: currentName,
      });
      if (!displayName || displayName.trim() === '' || displayName === currentName) return;
      try {
        const res = await gatewayClient().agents.renameSession({ agentId, displayName: displayName.trim() });
        void vscode.window.showInformationMessage(`会话已重命名为「${res.displayName}」`);
        void refreshAll();
      } catch (err) {
        void vscode.window.showErrorMessage(`重命名失败: ${err instanceof Error ? err.message : String(err)}`);
      }
    }),

    vscode.commands.registerCommand('uniagents.dispatchAgent', async () => {
      const picked = await pickDispatchPreset();
      if (!picked) return;
      const objective = await vscode.window.showInputBox({ prompt: `输入 ${picked.typeName} 的任务目标` });
      try {
        const res = await gatewayClient().agents.dispatch({
          typeName: picked.typeName,
          objective: objective || undefined,
        });
        void vscode.window.showInformationMessage(`已调度 ${res.displayName}（${res.agentId}）`);
        void refreshAll();
      } catch (err) {
        void vscode.window.showErrorMessage(`调度失败: ${err instanceof Error ? err.message : String(err)}`);
      }
    }),

    vscode.commands.registerCommand('uniagents.terminateSession', async (item?: { sessionData?: { agentId?: string }; agentId?: string }) => {
      const agentId = item?.sessionData?.agentId || item?.agentId;
      if (!agentId) return;
      try {
        await gatewayClient().agents.terminate({ agentId });
        void vscode.window.showWarningMessage(`Agent 会话「${agentId}」已被紧急终止并转入丢失缓冲区。`);
        void refreshAll();
      } catch (err) {
        void vscode.window.showErrorMessage(`终止失败: ${err instanceof Error ? err.message : String(err)}`);
      }
    }),

    vscode.commands.registerCommand('uniagents.archiveSession', async (item?: { sessionData?: { agentId?: string }; agentId?: string }) => {
      const agentId = item?.sessionData?.agentId || item?.agentId;
      if (!agentId) return;
      const retentionPick = await vscode.window.showQuickPick(
        [
          { label: '默认保留期（7 天）', value: undefined },
          { label: '3 天', value: 3 * 24 * 3600 * 1000 },
          { label: '1 天', value: 24 * 3600 * 1000 },
          { label: '1 小时', value: 3600 * 1000 },
          { label: '10 分钟', value: 10 * 60 * 1000 },
        ],
        { placeHolder: `选择会话「${agentId}」在丢失缓冲区中的保留期` }
      );
      if (retentionPick === undefined) return;
      try {
        const res = await gatewayClient().agents.archive({
          agentId,
          retentionMs: retentionPick.value,
        });
        if (!res.ok) {
          void vscode.window.showWarningMessage(`归档失败：会话「${agentId}」不存在或已在丢失缓冲区中。`);
        } else {
          void vscode.window.showInformationMessage(
            `会话「${agentId}」已归档入丢失缓冲区，${new Date(res.expireAt ?? Date.now()).toLocaleString()} 前可恢复。`
          );
        }
        void refreshAll();
      } catch (err) {
        void vscode.window.showErrorMessage(`归档失败: ${err instanceof Error ? err.message : String(err)}`);
      }
    }),

    vscode.workspace.onDidChangeConfiguration(e => {
      if (e.affectsConfiguration('uniagents.serverUrl') || e.affectsConfiguration('unimap.serverUrl')) {
        resetGatewayClient();
        void refreshAll(true);
        void broadcastMetaState(activeSidebarSlotId, { silent: true });
      }
    })
  );

  console.log(`[UniAgents] Dual-domain control center activated (server: ${serverUrlFromConfig()}).`);
}

function registerDashboardPage(section: ControlSection, focus?: string): void {
  void gatewayClient()
    .call('system', 'registerPage', {
      id: 'uniagents.dashboard',
      plugin: 'uniagents',
      viewType: 'uniagents.dashboard',
      command: 'uniagents.openMetaOps',
      args: [
        {
          section,
          ...(focus ? { focus } : {}),
          ...(inspectedDashboardSlotId ? { slotId: inspectedDashboardSlotId } : {}),
        },
      ],
      title: 'UniAgents 控制中心',
    })
    .catch(() => {});
}

function unregisterDashboardPage(): void {
  void gatewayClient()
    .call('system', 'unregisterPage', {
      id: 'uniagents.dashboard',
    })
    .catch(() => {});
}

function openOrRevealDashboard(
  context: vscode.ExtensionContext,
  options: { section?: ControlSection; focus?: string; slotId?: string } = {}
): void {
  const rawSection: ControlSection = options.section ?? 'meta';
  const section: ControlSection = rawSection === 'archive' ? 'metaops' : rawSection;
  const focus = rawSection === 'archive' ? (options.focus ?? 'archived') : options.focus;
  if (options.slotId) {
    inspectedDashboardSlotId = options.slotId;
  }

  if (dashboardPanel) {
    dashboardPanel.reveal(dashboardPanel.viewColumn ?? vscode.ViewColumn.One);
    registerDashboardPage(rawSection, focus);
    void dashboardPanel.webview.postMessage({
      type: 'openSection',
      section,
      focus: focus ?? null,
    });
    if (latestSnapshot) sendTelemetryUpdate(dashboardPanel.webview);
    if (section === 'meta') {
      void broadcastMetaState(undefined, { dashboardSlotId: inspectedDashboardSlotId, silent: true });
      void pushSettingsState(context);
    }
    if (section === 'metaops') {
      void broadcastMetaState(undefined, { dashboardSlotId: inspectedDashboardSlotId, silent: true });
      void pushMetaopsSessions({ includeArchived: true });
      pushLostBufferUpdate();
    }
    if (section === 'telemetry') {
      void fetchTelemetrySnapshot({ forceMemorySync: false }).then(s => {
        latestSnapshot = s;
        chatSidebarProvider?.postTelemetry(s);
        if (dashboardPanel) sendTelemetryUpdate(dashboardPanel.webview);
      });
    }
    if (section === 'settings') void pushSettingsState(context);
    if (section === 'presets') void pushPresetsState();
    return;
  }

  dashboardPanel = vscode.window.createWebviewPanel(
    'uniagents.dashboard',
    'UniAgents 控制中心',
    vscode.ViewColumn.One,
    {
      enableScripts: true,
      retainContextWhenHidden: true,
    }
  );
  registerDashboardPage(rawSection, focus);

  const pendingFocus = focus ?? null;
  dashboardPanel.webview.onDidReceiveMessage(msg => {
    if (msg && typeof msg === 'object') {
      const m = msg as Record<string, unknown>;
      if (m.command === 'ready' && pendingFocus) {
        void dashboardPanel?.webview.postMessage({
          type: 'openSection',
          section,
          focus: pendingFocus,
        });
      }
      void handleWebviewMessage(context, m, 'dashboard');
    }
  });

  // 新建面板时以 initialSection 直接渲染目标页（如 presets / archive），webview 启动后自行请求该页数据
  dashboardPanel.webview.html = getDashboardHtml(rawSection as Parameters<typeof getDashboardHtml>[0]);

  const createdPanel = dashboardPanel;
  dashboardPanel.onDidDispose(() => {
    if (dashboardPanel === createdPanel) {
      dashboardPanel = null;
      unregisterDashboardPage();
    }
    if (!chatSidebarProvider?.hasView()) {
      stopMetaFastPoll();
    }
  });

  if (latestSnapshot) sendTelemetryUpdate(dashboardPanel.webview);
}

async function handleWebviewMessage(
  context: vscode.ExtensionContext,
  msg: Record<string, unknown>,
  source: 'sidebar' | 'dashboard'
): Promise<void> {
  switch (msg.command) {
    case 'ready': {
      if (source === 'dashboard') {
        if (latestSnapshot && dashboardPanel) {
          sendTelemetryUpdate(dashboardPanel.webview);
        } else {
          void fetchTelemetrySnapshot({ forceMemorySync: true }).then(s => {
            latestSnapshot = s;
            if (dashboardPanel) sendTelemetryUpdate(dashboardPanel.webview);
          });
        }
        void pushSettingsState(context);
      }
      await broadcastMetaState(activeSidebarSlotId, { silent: true });
      break;
    }

    case 'reconnectServer': {
      resetGatewayClient();
      const s = await fetchTelemetrySnapshot({ forceMemorySync: true });
      latestSnapshot = s;
      if (dashboardPanel) sendTelemetryUpdate(dashboardPanel.webview);
      await broadcastMetaState(activeSidebarSlotId, { silent: false });
      break;
    }

    // ---------- 侧边栏与中央面板双向联动 ----------
    case 'openControlCenter': {
      const sectionRaw = msg.section;
      const section: ControlSection =
        sectionRaw === 'metaops' ||
        sectionRaw === 'settings' ||
        sectionRaw === 'presets' ||
        sectionRaw === 'telemetry' ||
        sectionRaw === 'archive'
          ? sectionRaw
          : 'meta';
      const slotId = typeof msg.slotId === 'string' && msg.slotId ? msg.slotId : (activeSidebarSlotId ?? inspectedDashboardSlotId);
      const focus = typeof msg.focus === 'string' ? msg.focus : undefined;
      openOrRevealDashboard(context, { section, focus, slotId });
      break;
    }

    // ---------- 元操作会话库浏览、剪裁、区间压缩、定点分叉与恢复 ----------
    case 'metaopsListSessions': {
      await pushMetaopsSessions({
        query: typeof msg.query === 'string' ? msg.query : undefined,
        includeArchived: msg.includeArchived === true,
        limit: typeof msg.limit === 'number' ? msg.limit : 80,
        cursor: typeof msg.cursor === 'string' ? msg.cursor : undefined,
      });
      break;
    }

    case 'metaopsGetSession': {
      const slotId = typeof msg.slotId === 'string' && msg.slotId ? msg.slotId : undefined;
      const epochId = typeof msg.epochId === 'string' && msg.epochId ? msg.epochId : undefined;
      if (!slotId && !epochId) break;
      await pushMetaopsSessionDetail({ slotId, epochId });
      break;
    }

    case 'metaopsTrim': {
      const slotId = typeof msg.slotId === 'string' ? msg.slotId : inspectedDashboardSlotId;
      if (!slotId) break;
      try {
        const dropRaw =
          msg.dropRange && typeof msg.dropRange === 'object'
            ? (msg.dropRange as { fromId?: unknown; toId?: unknown })
            : undefined;
        const res = await gatewayClient().agents.metaTrim({
          slotId,
          keepUntilMessageId:
            typeof msg.keepUntilMessageId === 'string' && msg.keepUntilMessageId
              ? msg.keepUntilMessageId
              : undefined,
          dropRange:
            dropRaw && typeof dropRaw.fromId === 'string' && typeof dropRaw.toId === 'string'
              ? { fromId: dropRaw.fromId, toId: dropRaw.toId }
              : undefined,
          reason: typeof msg.reason === 'string' ? msg.reason : undefined,
        });
        inspectedDashboardSlotId = slotId;
        await Promise.all([
          pushMetaopsSessions({ includeArchived: true }),
          pushMetaopsSessionDetail({ slotId }),
          broadcastMetaState(undefined, {
            dashboardSlotId: slotId,
            notice: `已剪裁会话生成 Epoch #${res.activeEpoch.epochNumber}（保留 ${res.keptCount} 条，移除 ${res.droppedCount} 条）`,
          }),
        ]);
      } catch (err) {
        postMetaError(`剪裁失败: ${err instanceof Error ? err.message : String(err)}`);
      }
      break;
    }

    case 'metaopsCompactRange': {
      const slotId = typeof msg.slotId === 'string' ? msg.slotId : inspectedDashboardSlotId;
      if (!slotId) break;
      try {
        const strategy =
          msg.strategy === 'identity' || msg.strategy === 'agentic' || msg.strategy === 'pointer_fold'
            ? msg.strategy
            : 'agentic';
        const dryRun = msg.dryRun === true;
        const res = await gatewayClient().agents.metaCompactRange({
          slotId,
          fromId: typeof msg.fromId === 'string' && msg.fromId ? msg.fromId : undefined,
          toId: typeof msg.toId === 'string' && msg.toId ? msg.toId : undefined,
          strategy,
          instruction: typeof msg.instruction === 'string' ? msg.instruction : undefined,
          dryRun,
        });
        if (dryRun) {
          void dashboardPanel?.webview.postMessage({
            type: 'metaopsCompactPreview',
            preview: res,
          });
        } else {
          inspectedDashboardSlotId = slotId;
          await Promise.all([
            pushMetaopsSessions({ includeArchived: true }),
            pushMetaopsSessionDetail({ slotId }),
            broadcastMetaState(undefined, {
              dashboardSlotId: slotId,
              notice: `区间压缩完成 Epoch #${res.activeEpoch?.epochNumber ?? '-'}（${res.strategy}，${res.tokensBefore} → ${res.tokensAfter} tok）`,
            }),
          ]);
        }
      } catch (err) {
        postMetaError(`区间压缩失败: ${err instanceof Error ? err.message : String(err)}`);
      }
      break;
    }

    case 'metaopsForkAt': {
      const slotId = typeof msg.slotId === 'string' ? msg.slotId : inspectedDashboardSlotId;
      const messageId = typeof msg.messageId === 'string' ? msg.messageId : '';
      if (!slotId || !messageId) break;
      try {
        const res = await gatewayClient().agents.metaForkAt({
          slotId,
          epochId: typeof msg.epochId === 'string' && msg.epochId ? msg.epochId : undefined,
          messageId,
          name: typeof msg.name === 'string' && msg.name.trim() ? msg.name.trim() : undefined,
          compactStrategy:
            msg.compactStrategy === 'identity' ||
            msg.compactStrategy === 'agentic' ||
            msg.compactStrategy === 'pointer_fold'
              ? msg.compactStrategy
              : 'identity',
        });
        connectSlotInSidebar(res.slot.slotId);
        await Promise.all([
          pushMetaopsSessions({ includeArchived: true }),
          pushMetaopsSessionDetail({ slotId: res.slot.slotId }),
          broadcastMetaState(res.slot.slotId, {
            dashboardSlotId: res.slot.slotId,
            notice: `已从所选消息分叉新会话「${res.slot.name}」（保留 ${res.keptMessageCount} 条）`,
          }),
        ]);
      } catch (err) {
        postMetaError(`定点分叉失败: ${err instanceof Error ? err.message : String(err)}`);
      }
      break;
    }

    case 'metaopsResume': {
      const slotId = typeof msg.slotId === 'string' ? msg.slotId : inspectedDashboardSlotId;
      if (!slotId) break;
      try {
        const res = await gatewayClient().agents.sessions.resume({ slotId });
        connectSlotInSidebar(res.slot.slotId);
        await chatSidebarProvider?.reveal(false);
        await Promise.all([
          pushMetaopsSessions({ includeArchived: true }),
          pushMetaopsSessionDetail({ slotId: res.slot.slotId }),
          broadcastMetaState(res.slot.slotId, {
            dashboardSlotId: res.slot.slotId,
            notice: res.restored
              ? `已恢复归档会话「${res.slot.name}」并连接到侧边栏`
              : `已将「${res.slot.name}」激活到侧边栏`,
          }),
        ]);
        pushLostBufferUpdate();
      } catch (err) {
        postMetaError(`恢复会话失败: ${err instanceof Error ? err.message : String(err)}`);
      }
      break;
    }

    case 'openSlotInSidebar': {
      const slotId = typeof msg.slotId === 'string' && msg.slotId ? msg.slotId : inspectedDashboardSlotId;
      if (slotId) connectSlotInSidebar(slotId);
      await chatSidebarProvider?.reveal(false);
      await broadcastMetaState(activeSidebarSlotId, { dashboardSlotId: inspectedDashboardSlotId, silent: true });
      break;
    }

    case 'disconnectSlotFromSidebar': {
      const slotId = typeof msg.slotId === 'string' && msg.slotId ? msg.slotId : activeSidebarSlotId;
      if (slotId) {
        const nextFocus = disconnectSlotFromSidebar(slotId);
        await broadcastMetaState(nextFocus, {
          dashboardSlotId: inspectedDashboardSlotId,
          silent: true,
          notice: '已断开该会话与侧边栏的连接（转为静默）',
        });
      }
      break;
    }

    // ---------- 元操作与多轮对话（Meta Slot / Epoch） ----------
    case 'metaRefresh': {
      const focusId = typeof msg.slotId === 'string' && msg.slotId ? msg.slotId : undefined;
      if (source === 'dashboard') {
        if (focusId) inspectedDashboardSlotId = focusId;
        await broadcastMetaState(undefined, { dashboardSlotId: inspectedDashboardSlotId });
      } else {
        await broadcastMetaState(focusId ?? activeSidebarSlotId);
      }
      break;
    }

    case 'metaSelectSlot': {
      if (typeof msg.slotId === 'string' && msg.slotId) {
        if (source === 'sidebar') {
          connectSlotInSidebar(msg.slotId);
          await broadcastMetaState(msg.slotId, { dashboardSlotId: inspectedDashboardSlotId });
        } else {
          // 严格隔离：在监督树/控制面板中点击节点仅检视该节点，不越权切入侧边栏或自动激活静默会话
          inspectedDashboardSlotId = msg.slotId;
          await broadcastMetaState(undefined, { dashboardSlotId: msg.slotId });
        }
      }
      break;
    }

    case 'metaSpawnSlot': {
      try {
        const presetId = typeof msg.presetId === 'string' && msg.presetId.trim() ? msg.presetId.trim() : undefined;
        const modelProfileId =
          typeof msg.modelProfileId === 'string' && msg.modelProfileId.trim() ? msg.modelProfileId.trim() : undefined;
        let spec: unknown;
        if (msg.spec && typeof msg.spec === 'object') {
          spec = msg.spec;
        } else if (modelProfileId) {
          const resolved = spawnSpecFromProfile(modelProfileId);
          if (!resolved) {
            postMetaError(`未找到模型「${modelProfileId}」`);
            break;
          }
          spec = resolved;
        } else if (!presetId || presetId === 'default-union') {
          spec = await resolveDefaultSpawnSpec(context);
        }
        const res = await gatewayClient().agents.metaSpawnSlot({
          name: String(msg.name || 'Root Session').trim() || 'Root Session',
          parentSlotId: typeof msg.parentSlotId === 'string' && msg.parentSlotId ? msg.parentSlotId : undefined,
          ...(presetId ? { presetId } : {}),
          ...(spec ? { spec } : {}),
          restartPolicy: msg.restartPolicy && typeof msg.restartPolicy === 'object' ? (msg.restartPolicy as never) : undefined,
        } as never);
        const spawnedModel = (res.epoch as unknown as { spec?: { model?: { provider?: string; modelId?: string } } })?.spec?.model;
        if (spawnedModel && (spawnedModel.provider || spawnedModel.modelId)) {
          slotModelCache.set(res.slot.slotId, { provider: spawnedModel.provider, modelId: spawnedModel.modelId });
        }
        connectSlotInSidebar(res.slot.slotId);
        await broadcastMetaState(res.slot.slotId, {
          notice: `已创建会话槽位「${res.slot.name}」(${res.slot.slotId} · Epoch #${res.epoch.epochNumber})`,
        });
      } catch (err) {
        postMetaError(`创建会话失败: ${err instanceof Error ? err.message : String(err)}`);
      }
      break;
    }

    case 'chatStarterPrompt': {
      const content = typeof msg.content === 'string' ? msg.content.trim() : '';
      if (!content) break;
      const urgency =
        msg.urgency === 'immediate' || msg.urgency === 'step' || msg.urgency === 'turn'
          ? msg.urgency
          : 'step';
      try {
        let targetSlotId = activeSidebarSlotId;
        if (!targetSlotId) {
          const defaultSpec = await resolveDefaultSpawnSpec(context);
          const spawned = await gatewayClient().agents.metaSpawnSlot({
            name: content.slice(0, 18) || '新对话会话',
            spec: defaultSpec,
          });
          targetSlotId = spawned.slot.slotId;
          slotModelCache.set(targetSlotId, {
            provider: defaultSpec.model.provider,
            modelId: defaultSpec.model.modelId,
          });
          connectSlotInSidebar(targetSlotId);
        }
        const llmConfig = await resolveSlotLlmConfig(context, targetSlotId);
        await gatewayClient().agents.metaDeliver({
          slotId: targetSlotId,
          content,
          urgency,
          ...(llmConfig ? { llmConfig } : {}),
        } as never);
        await broadcastMetaState(targetSlotId);
        triggerMetaFastPoll();
      } catch (err) {
        postMetaError(`发送快捷起步提示失败: ${err instanceof Error ? err.message : String(err)}`);
      }
      break;
    }

    case 'metaDeliver': {
      const slotId = typeof msg.slotId === 'string' ? msg.slotId : '';
      const content = typeof msg.content === 'string' ? msg.content.trim() : '';
      if (!slotId || !content) break;
      try {
        const urgency =
          msg.urgency === 'immediate' || msg.urgency === 'step' || msg.urgency === 'turn'
            ? msg.urgency
            : 'turn';
        const llmConfig = await resolveSlotLlmConfig(context, slotId);
        const res = await gatewayClient().agents.metaDeliver({
          slotId,
          content,
          urgency,
          stepDelayMs: typeof msg.stepDelayMs === 'number' ? msg.stepDelayMs : undefined,
          ...(llmConfig ? { llmConfig } : {}),
        } as never);
        if (source === 'sidebar') {
          connectSlotInSidebar(slotId);
        } else {
          inspectedDashboardSlotId = slotId;
        }
        await broadcastMetaState(source === 'sidebar' ? slotId : undefined, {
          dashboardSlotId: source === 'dashboard' ? slotId : undefined,
          notice: `已按 [${urgency}] 投递（disposition=${res.disposition}）`,
        });
        triggerMetaFastPoll();
      } catch (err) {
        postMetaError(`投递失败: ${err instanceof Error ? err.message : String(err)}`);
      }
      break;
    }

    case 'metaStop': {
      const slotId = typeof msg.slotId === 'string' ? msg.slotId : '';
      if (!slotId) break;
      try {
        const urgency =
          msg.urgency === 'immediate' || msg.urgency === 'step' || msg.urgency === 'turn'
            ? msg.urgency
            : 'step';
        const res = await gatewayClient().agents.metaStop({
          slotId,
          urgency,
          reason: typeof msg.reason === 'string' ? msg.reason : 'ui_stop',
        });
        if (source === 'dashboard') inspectedDashboardSlotId = slotId;
        await broadcastMetaState(source === 'sidebar' ? slotId : undefined, {
          dashboardSlotId: source === 'dashboard' ? slotId : undefined,
          notice: `已执行 [${urgency}] 停机（status=${res.status}）`,
        });
      } catch (err) {
        postMetaError(`停机失败: ${err instanceof Error ? err.message : String(err)}`);
      }
      break;
    }

    case 'chatSetDefaultThinkingLevel': {
      const raw = typeof msg.thinking === 'string' ? msg.thinking.trim().toLowerCase() : '';
      if (raw === 'off' || raw === 'low' || raw === 'medium' || raw === 'high') {
        defaultThinkingLevel = raw;
      }
      break;
    }

    case 'metaTransform': {
      const slotId = typeof msg.slotId === 'string' ? msg.slotId : '';
      if (!slotId) break;
      try {
        const res = await gatewayClient().agents.metaTransform({
          slotId,
          specPatch: msg.specPatch && typeof msg.specPatch === 'object' ? (msg.specPatch as never) : {},
          stopUrgency: msg.stopUrgency as never,
          compactStrategy: msg.compactStrategy as never,
          compactInstructions:
            typeof msg.compactInstructions === 'string' && msg.compactInstructions.trim()
              ? msg.compactInstructions.trim()
              : undefined,
          actor: msg.actor as never,
          approved: msg.approved === true,
        });
        const transformedModel = (res.activeEpoch as unknown as { spec?: { model?: { provider?: string; modelId?: string } } })?.spec?.model;
        if (transformedModel && (transformedModel.provider || transformedModel.modelId)) {
          slotModelCache.set(slotId, { provider: transformedModel.provider, modelId: transformedModel.modelId });
        }
        if (source === 'dashboard') inspectedDashboardSlotId = slotId;
        const modelSuffix =
          transformedModel && (transformedModel.provider || transformedModel.modelId)
            ? ` · 模型 ${transformedModel.provider ? transformedModel.provider + '/' : ''}${transformedModel.modelId || ''}`
            : '';
        await broadcastMetaState(source === 'sidebar' ? slotId : undefined, {
          dashboardSlotId: source === 'dashboard' ? slotId : undefined,
          notice: `属性变换完成：Epoch #${res.previousEpoch.epochNumber} → #${res.activeEpoch.epochNumber}${modelSuffix}（compact=${res.compact.strategy}，排空邮箱 ${res.drainedMailboxCount} 条）`,
        });
        if (res.drainedMailboxCount > 0) triggerMetaFastPoll();
      } catch (err) {
        postMetaError(`属性变换被拦截或失败: ${err instanceof Error ? err.message : String(err)}`);
      }
      break;
    }

    case 'metaQuickCompact': {
      const slotId = typeof msg.slotId === 'string' ? msg.slotId : activeSidebarSlotId || '';
      if (!slotId) break;
      const strategy =
        msg.compactStrategy === 'agentic' || msg.compactStrategy === 'identity' || msg.compactStrategy === 'pointer_fold'
          ? msg.compactStrategy
          : 'pointer_fold';
      try {
        const res = await gatewayClient().agents.metaTransform({
          slotId,
          specPatch: {},
          stopUrgency: 'step',
          compactStrategy: strategy,
          actor: 'user',
        });
        await broadcastMetaState(source === 'sidebar' ? slotId : undefined, {
          dashboardSlotId: source === 'dashboard' ? slotId : undefined,
          notice: `上下文已压缩：Epoch #${res.previousEpoch.epochNumber} → #${res.activeEpoch.epochNumber}（${strategy}）`,
        });
      } catch (err) {
        postMetaError(`快速压缩失败: ${err instanceof Error ? err.message : String(err)}`);
      }
      break;
    }

    case 'metaQuickFork': {
      const sourceId = typeof msg.sourceId === 'string' ? msg.sourceId : activeSidebarSlotId || '';
      if (!sourceId) break;
      try {
        const res = await gatewayClient().agents.metaFork({
          sourceId,
          compactStrategy: 'identity',
        });
        connectSlotInSidebar(res.slot.slotId);
        await broadcastMetaState(res.slot.slotId, {
          dashboardSlotId: res.slot.slotId,
          notice: `已无损分叉新会话「${res.slot.name}」`,
        });
      } catch (err) {
        postMetaError(`快速分叉失败: ${err instanceof Error ? err.message : String(err)}`);
      }
      break;
    }

    case 'metaFork': {
      const sourceId = typeof msg.sourceId === 'string' ? msg.sourceId : '';
      if (!sourceId) break;
      try {
        const res = await gatewayClient().agents.metaFork({
          sourceId,
          name: typeof msg.name === 'string' && msg.name.trim() ? msg.name.trim() : undefined,
          parentSlotId: typeof msg.parentSlotId === 'string' && msg.parentSlotId ? msg.parentSlotId : undefined,
          compactStrategy: msg.compactStrategy as never,
          compactInstructions:
            typeof msg.compactInstructions === 'string' && msg.compactInstructions.trim()
              ? msg.compactInstructions.trim()
              : undefined,
        });
        if (source === 'sidebar') {
          connectSlotInSidebar(res.slot.slotId);
        } else {
          inspectedDashboardSlotId = res.slot.slotId;
        }
        await broadcastMetaState(source === 'sidebar' ? res.slot.slotId : undefined, {
          dashboardSlotId: res.slot.slotId,
          notice: `已无损复制新会话「${res.slot.name}」（源于 ${res.sourceEpochId}）`,
        });
      } catch (err) {
        postMetaError(`复制会话失败: ${err instanceof Error ? err.message : String(err)}`);
      }
      break;
    }

    case 'metaSimulateCrash': {
      const slotId = typeof msg.slotId === 'string' ? msg.slotId : '';
      if (!slotId) break;
      try {
        const res = await gatewayClient().agents.metaSimulateCrash({
          slotId,
          reason: typeof msg.reason === 'string' && msg.reason.trim() ? msg.reason.trim() : 'ui_simulated_crash',
        });
        inspectedDashboardSlotId = slotId;
        await broadcastMetaState(undefined, {
          dashboardSlotId: slotId,
          notice: `崩溃演练结果：action=${res.action}（窗口重启 ${res.restartCountInWindow} 次${res.parentNotified ? '，已投递 EXIT 至父进程' : ''}）`,
        });
      } catch (err) {
        postMetaError(`模拟崩溃失败: ${err instanceof Error ? err.message : String(err)}`);
      }
      break;
    }

    case 'metaPid0Repair': {
      const slotId = typeof msg.slotId === 'string' ? msg.slotId : '';
      if (!slotId) break;
      try {
        const action = msg.action === 'rollback' || msg.action === 'reset_env' ? msg.action : 'recover';
        const res = await gatewayClient().agents.metaPid0Repair({
          slotId,
          action,
          reason: 'ui_pid0_repair',
        });
        inspectedDashboardSlotId = slotId;
        await broadcastMetaState(undefined, {
          dashboardSlotId: slotId,
          notice: `PID 0 检修完成（action=${res.action} → Epoch #${res.activeEpoch.epochNumber}，status=${res.slot.status}）`,
        });
      } catch (err) {
        postMetaError(`PID 0 检修失败: ${err instanceof Error ? err.message : String(err)}`);
      }
      break;
    }

    case 'metaDecomposePointer': {
      const pointerId = typeof msg.pointerId === 'string' ? msg.pointerId : '';
      if (!pointerId) break;
      try {
        const result = await gatewayClient().pointer.decompose({ idOrAlias: pointerId, depth: 1 });
        const payload = { type: 'metaPointerDecomposeResult', pointerId, result };
        if (source === 'sidebar') {
          chatSidebarProvider?.postMessage(payload);
        } else {
          dashboardPanel?.webview.postMessage(payload);
        }
      } catch (err) {
        postMetaError(`Pointer 展开失败 (${pointerId}): ${err instanceof Error ? err.message : String(err)}`);
      }
      break;
    }

    case 'promptRenameSlot': {
      const slotId =
        (typeof msg.slotId === 'string' && msg.slotId.trim()) ||
        (source === 'sidebar' ? activeSidebarSlotId : inspectedDashboardSlotId) ||
        '';
      if (!slotId) break;
      let currentName = typeof msg.currentName === 'string' ? msg.currentName.trim() : '';
      if (!currentName) {
        try {
          const list = await gatewayClient().agents.metaListSlots({});
          const hit = (list.slots ?? []).find(s => s.slot.slotId === slotId);
          currentName = hit?.slot.name || slotId;
        } catch {
          currentName = slotId;
        }
      }
      const nextName = await vscode.window.showInputBox({
        title: '重命名会话',
        prompt: `为会话「${currentName}」输入新名称`,
        value: currentName,
        valueSelection: [0, currentName.length],
        validateInput: v => (v.trim().length === 0 ? '会话名称不能为空' : null),
      });
      if (!nextName || nextName.trim() === '' || nextName.trim() === currentName) break;
      try {
        const updated = await gatewayClient().agents.meta.renameSlot({ slotId, name: nextName.trim() });
        await broadcastMetaState(
          source === 'sidebar' ? updated.slotId : undefined,
          {
            dashboardSlotId: source === 'dashboard' ? updated.slotId : undefined,
            notice: `已重命名会话「${updated.name}」`,
          }
        );
      } catch (err) {
        postMetaError(`重命名会话失败: ${err instanceof Error ? err.message : String(err)}`);
      }
      break;
    }

    case 'meta.renameSlot':
    case 'metaRenameSlot': {
      const slotId = typeof msg.slotId === 'string' ? msg.slotId.trim() : '';
      const name = typeof msg.name === 'string' ? msg.name.trim() : '';
      if (!slotId || !name) {
        postMetaError('重命名失败：槽位 ID 与新名称不能为空');
        break;
      }
      try {
        const updated = await gatewayClient().agents.meta.renameSlot({ slotId, name });
        if (source === 'dashboard') inspectedDashboardSlotId = updated.slotId;
        await broadcastMetaState(source === 'sidebar' ? updated.slotId : undefined, {
          dashboardSlotId: source === 'dashboard' ? updated.slotId : undefined,
          notice: `已重命名会话「${updated.name}」`,
        });
      } catch (err) {
        postMetaError(`重命名会话失败: ${err instanceof Error ? err.message : String(err)}`);
      }
      break;
    }

    case 'meta.reparentSlot':
    case 'metaReparentSlot': {
      const slotId = typeof msg.slotId === 'string' ? msg.slotId.trim() : '';
      if (!slotId) break;
      const parentSlotId =
        typeof msg.parentSlotId === 'string' && msg.parentSlotId.trim()
          ? msg.parentSlotId.trim()
          : null;
      try {
        const updated = await gatewayClient().agents.meta.reparentSlot({ slotId, parentSlotId });
        inspectedDashboardSlotId = updated.slotId;
        await broadcastMetaState(undefined, {
          dashboardSlotId: updated.slotId,
          notice: updated.parentSlotId
            ? `已将「${updated.name}」归属调整至 ${updated.parentSlotId}`
            : `已将「${updated.name}」升级为顶层根会话`,
        });
      } catch (err) {
        postMetaError(`调整监督树层级失败: ${err instanceof Error ? err.message : String(err)}`);
      }
      break;
    }

    case 'meta.exportUm':
    case 'metaExportUm': {
      try {
        const res = await gatewayClient().agents.meta.exportSupervisionUm({});
        const payload = { type: 'umSnapshot', umText: res.umText, slotCount: res.slotCount };
        if (source === 'sidebar') {
          chatSidebarProvider?.postMessage(payload);
        } else {
          void dashboardPanel?.webview.postMessage(payload);
        }
        if (msg.copyToClipboard === true) {
          await vscode.env.clipboard.writeText(res.umText);
          const toast = {
            type: 'metaToast',
            level: 'info',
            message: `已复制 ${res.slotCount} 个槽位的 .um 大纲至剪贴板`,
          };
          if (source === 'sidebar') chatSidebarProvider?.postMessage(toast);
          else void dashboardPanel?.webview.postMessage(toast);
        }
      } catch (err) {
        postMetaError(`导出 .um 监督树大纲失败: ${err instanceof Error ? err.message : String(err)}`);
      }
      break;
    }

    case 'meta.copyUm':
    case 'metaCopyUm': {
      try {
        let umText = typeof msg.umText === 'string' ? msg.umText : '';
        if (!umText.trim()) {
          const res = await gatewayClient().agents.meta.exportSupervisionUm({});
          umText = res.umText;
        }
        await vscode.env.clipboard.writeText(umText);
        const toast = { type: 'metaToast', level: 'info', message: '已复制 .um 监督树大纲到剪贴板' };
        if (source === 'sidebar') chatSidebarProvider?.postMessage(toast);
        else void dashboardPanel?.webview.postMessage(toast);
      } catch (err) {
        postMetaError(`复制 .um 大纲失败: ${err instanceof Error ? err.message : String(err)}`);
      }
      break;
    }

    case 'meta.syncUm':
    case 'metaSyncFromUm': {
      const umText = typeof msg.umText === 'string' ? msg.umText : '';
      try {
        const res = await gatewayClient().agents.meta.syncSupervisionFromUm({ umText });
        const createdCount = res.created?.length ?? 0;
        const updatedCount = res.updated?.length ?? 0;
        const reparentedCount = res.reparented?.length ?? 0;
        await broadcastMetaState(activeSidebarSlotId, {
          dashboardSlotId: inspectedDashboardSlotId,
          notice: `从 .um 同步完成：新建 ${createdCount}，重命名 ${updatedCount}，调层 ${reparentedCount}`,
        });
      } catch (err) {
        postMetaError(`从 .um 同步监督树失败: ${err instanceof Error ? err.message : String(err)}`);
      }
      break;
    }

    case 'meta.dshProbe':
    case 'metaDshProbe': {
      try {
        const slot = msg.slot === 'slot-a' || msg.slot === 'slot-b' ? msg.slot : undefined;
        const res = await gatewayClient().agents.meta.dshProbe({ slot, force: true });
        const ver = res.status.dshVersion || 'builtin';
        await broadcastMetaState(activeSidebarSlotId, {
          dashboardSlotId: inspectedDashboardSlotId,
          notice: `DSH 探活完成：engine=${res.status.engine} (${ver}) · active=${res.status.activeSlot} · healthy=${res.ok ? 'true' : 'false'}`,
        });
      } catch (err) {
        postMetaError(`DSH 探活失败: ${err instanceof Error ? err.message : String(err)}`);
      }
      break;
    }

    case 'meta.dshSwitchSlot':
    case 'metaDshSwitchSlot': {
      try {
        let targetSlot: 'slot-a' | 'slot-b' | null =
          msg.targetSlot === 'slot-a' || msg.targetSlot === 'slot-b' ? msg.targetSlot : null;
        if (!targetSlot) {
          const info = await gatewayClient().agents.meta.dshInfo({});
          targetSlot = info.activeSlot === 'slot-a' ? 'slot-b' : 'slot-a';
        }
        const res = await gatewayClient().agents.meta.dshSwitchSlot({ targetSlot });
        if (res.rolledBack) {
          const reason = res.error ? `：${res.error}` : '';
          void vscode.window.showWarningMessage(
            `DSH 切换至 ${res.targetSlot} 探活失败，已自动回滚至 ${res.activeSlot}${reason}`
          );
          await broadcastMetaState(activeSidebarSlotId, { dashboardSlotId: inspectedDashboardSlotId });
          postMetaError(
            `DSH 槽位切换至 ${res.targetSlot} 失败并已自动回滚至 ${res.activeSlot}${reason}`
          );
        } else {
          await broadcastMetaState(activeSidebarSlotId, {
            dashboardSlotId: inspectedDashboardSlotId,
            notice: `DSH 微内核槽位已切换至 ${res.activeSlot}（engine=${res.status.engine}）`,
          });
        }
      } catch (err) {
        postMetaError(`DSH 切换槽位失败: ${err instanceof Error ? err.message : String(err)}`);
      }
      break;
    }

    // ---------- 归档与恢复 ----------
    case 'archiveSession': {
      const agentId =
        (typeof msg.slotId === 'string' && msg.slotId.trim()) ||
        (typeof msg.agentId === 'string' && msg.agentId.trim()) ||
        '';
      if (!agentId) break;
      try {
        const archivedSet = new Set<string>([agentId]);
        let displayName = agentId;
        try {
          const list = await gatewayClient().agents.metaListSlots({});
          const slots = list.slots ?? [];
          const hit = slots.find(s => s.slot.slotId === agentId);
          if (hit?.slot.name) displayName = hit.slot.name;
          const childrenByParent = new Map<string, string[]>();
          for (const item of slots) {
            const pid = item.slot.parentSlotId;
            if (pid) {
              const kids = childrenByParent.get(pid) ?? [];
              kids.push(item.slot.slotId);
              childrenByParent.set(pid, kids);
            }
          }
          const queue: string[] = [agentId];
          while (queue.length > 0) {
            const cur = queue.shift()!;
            for (const kid of childrenByParent.get(cur) ?? []) {
              if (!archivedSet.has(kid)) {
                archivedSet.add(kid);
                queue.push(kid);
              }
            }
          }
        } catch {
          // best-effort local descendant collection
        }

        const res = (await gatewayClient().agents.archive({ agentId })) as {
          ok: boolean;
          agentId: string;
          expireAt?: number;
          archivedSlotIds?: string[];
        };
        if (res.ok) {
          if (Array.isArray(res.archivedSlotIds)) {
            for (const id of res.archivedSlotIds) {
              if (typeof id === 'string' && id.trim()) archivedSet.add(id.trim());
            }
          }
          let nextFocus = activeSidebarSlotId;
          for (const id of archivedSet) {
            nextFocus = disconnectSlotFromSidebar(id);
          }
          if (inspectedDashboardSlotId && archivedSet.has(inspectedDashboardSlotId)) {
            inspectedDashboardSlotId = nextFocus;
          }
          const cascadedChildCount = Math.max(0, archivedSet.size - 1);
          const notice =
            cascadedChildCount > 0
              ? `会话「${displayName}」及其 ${cascadedChildCount} 个子会话已静默并归档`
              : `会话「${displayName}」已静默并归档`;
          await broadcastMetaState(nextFocus, {
            dashboardSlotId: inspectedDashboardSlotId,
            notice,
          });
        } else {
          postMetaError(`归档失败：会话「${displayName}」不存在或已归档`);
        }
        await pushMetaopsSessions({ includeArchived: true });
        pushLostBufferUpdate();
        void vscode.commands.executeCommand('uniagents.refreshSessions');
      } catch (err) {
        postMetaError(`归档失败: ${err instanceof Error ? err.message : String(err)}`);
      }
      break;
    }

    case 'listArchived':
    case 'loadLostBuffer': {
      pushLostBufferUpdate();
      break;
    }

    case 'restoreSession': {
      const agentId = typeof msg.agentId === 'string' ? msg.agentId : '';
      if (!agentId) break;
      try {
        const res = await gatewayClient().agents.restore({ agentId });
        if (res.ok) {
          void vscode.window.showInformationMessage(`会话「${agentId}」已从丢失缓冲区恢复。`);
          void broadcastMetaState(activeSidebarSlotId, {
            dashboardSlotId: inspectedDashboardSlotId,
            notice: `会话「${agentId}」已从丢失缓冲区恢复`,
          });
        } else {
          void vscode.window.showWarningMessage(`恢复失败：会话「${agentId}」不在丢失缓冲区中。`);
        }
        pushLostBufferUpdate();
        void pushMetaopsSessions({ includeArchived: true });
        void vscode.commands.executeCommand('uniagents.refreshSessions');
      } catch (err) {
        void vscode.window.showErrorMessage(`恢复失败: ${err instanceof Error ? err.message : String(err)}`);
      }
      break;
    }

    case 'destroySession':
    case 'purgeSession': {
      const agentId = typeof msg.agentId === 'string' ? msg.agentId : '';
      if (!agentId) break;
      try {
        const res = await gatewayClient().agents.purge({ agentId });
        if (res.purgedCount > 0) {
          void vscode.window.showWarningMessage(`归档会话「${agentId}」已被彻底销毁。`);
        } else {
          void vscode.window.showWarningMessage(`销毁失败：会话「${agentId}」不在丢失缓冲区中。`);
        }
        pushLostBufferUpdate();
        void pushMetaopsSessions({ includeArchived: true });
        void vscode.commands.executeCommand('uniagents.refreshSessions');
      } catch (err) {
        void vscode.window.showErrorMessage(`销毁失败: ${err instanceof Error ? err.message : String(err)}`);
      }
      break;
    }

    case 'purgeExpired': {
      try {
        const res = await gatewayClient().agents.purge({});
        void vscode.window.showInformationMessage(
          res.purgedCount > 0
            ? `已清理 ${res.purgedCount} 个过期归档会话。`
            : '没有已到期的归档会话需要清理。'
        );
        pushLostBufferUpdate();
        void pushMetaopsSessions({ includeArchived: true });
      } catch (err) {
        void vscode.window.showErrorMessage(`清理失败: ${err instanceof Error ? err.message : String(err)}`);
      }
      break;
    }

    // ---------- 遥测与记忆图谱 ----------
    case 'getWordCloud': {
      const words = computeWordCloud(
        latestSnapshot?.sessions ?? [],
        (msg.options as { agentFilter?: string[]; timeHorizonMs?: number; monitoredWords?: string[] }) ?? {}
      );
      dashboardPanel?.webview.postMessage({ type: 'wordCloudResult', words });
      break;
    }

    case 'getFileHeatmap': {
      const files = computeFileHeatmap(
        latestSnapshot?.sessions ?? [],
        Array.isArray(msg.agentFilter) ? (msg.agentFilter as string[]) : ['*']
      );
      dashboardPanel?.webview.postMessage({ type: 'heatmapResult', files });
      break;
    }

    case 'openUniLabWorkbench': {
      try {
        await vscode.commands.executeCommand('unilab.openWorkbench');
      } catch {
        void vscode.window.showInformationMessage('UniLab 扩展未安装或未激活，暂无法直接打开变更柱状图。');
      }
      break;
    }

    case 'inspectMemoryGraph': {
      void inspectMemoryGraphCommand();
      break;
    }

    case 'refreshTelemetry': {
      const s = await fetchTelemetrySnapshot({ forceMemorySync: false });
      latestSnapshot = s;
      chatSidebarProvider?.postTelemetry(s);
      if (dashboardPanel) sendTelemetryUpdate(dashboardPanel.webview);
      break;
    }

    case 'refreshMemories': {
      try {
        await fetchPersistedMemories();
        const s = await fetchTelemetrySnapshot({ forceMemorySync: true });
        latestSnapshot = s;
        if (dashboardPanel) sendTelemetryUpdate(dashboardPanel.webview);
      } catch (err) {
        void vscode.window.showWarningMessage(
          `拉取持久化记忆失败: ${err instanceof Error ? err.message : String(err)}`
        );
      }
      break;
    }

    // ---------- 模型与服务设置 ----------
    case 'settingsRequestState': {
      await pushSettingsState(context);
      break;
    }

    case 'saveServerUrl': {
      const url = typeof msg.serverUrl === 'string' ? msg.serverUrl.trim() : '';
      await vscode.workspace
        .getConfiguration('uniagents')
        .update('serverUrl', url || 'auto', vscode.ConfigurationTarget.Global);
      resetGatewayClient();
      void vscode.commands.executeCommand('uniagents.refreshSessions');
      await pushSettingsState(context);
      break;
    }

    case 'saveModelProfile': {
      const profile = normalizeModelProfile(msg.profile);
      if (!profile) break;
      const profiles = readModelProfiles();
      const idx = profiles.findIndex(p => p.id === profile.id);
      if (idx >= 0) profiles[idx] = profile;
      else profiles.push(profile);
      await writeModelProfiles(profiles);
      await pushSettingsState(context, profile.id);
      break;
    }

    case 'newModelProfile': {
      const profiles = readModelProfiles();
      const preset = PROVIDER_PRESETS['openai-compatible'];
      const fresh: ModelProfile = {
        id: nextProfileId(profiles),
        name: `新配置 ${profiles.length + 1}`,
        provider: 'openai-compatible',
        baseUrl: preset.baseUrl,
        model: preset.model,
        reasoningVariant: 'off',
        maxTokens: 4096,
        temperature: 0.7,
        apiKeyEnvVar: preset.apiKeyEnvVar,
        systemPrompt: '',
      };
      profiles.push(fresh);
      await writeModelProfiles(profiles);
      await pushSettingsState(context, fresh.id);
      break;
    }

    case 'deleteModelProfile': {
      const profileId = String(msg.profileId || '');
      if (!profileId) break;
      let profiles = readModelProfiles().filter(p => p.id !== profileId);
      if (profiles.length === 0) {
        profiles = JSON.parse(JSON.stringify(DEFAULT_MODEL_PROFILES)) as ModelProfile[];
      }
      if (readActiveProfileId() === profileId) {
        await writeActiveProfileId(profiles[0].id);
      }
      await context.secrets.delete(apiKeySecretKey(profileId));
      await writeModelProfiles(profiles);
      await pushSettingsState(context, profiles[0].id);
      break;
    }

    case 'setActiveProfile': {
      const profileId = String(msg.profileId || '');
      if (!profileId) break;
      await writeActiveProfileId(profileId);
      await pushSettingsState(context, profileId);
      break;
    }

    case 'saveApiKey': {
      const profileId = String(msg.profileId || '');
      const apiKey = String(msg.apiKey || '').trim();
      if (!profileId || !apiKey) break;
      await context.secrets.store(apiKeySecretKey(profileId), apiKey);
      await pushSettingsState(context, profileId);
      break;
    }

    case 'clearApiKey': {
      const profileId = String(msg.profileId || '');
      if (!profileId) break;
      await context.secrets.delete(apiKeySecretKey(profileId));
      await pushSettingsState(context, profileId);
      break;
    }

    case 'dshRefreshProviders': {
      chatSidebarProvider?.invalidateCatalogCache();
      await pushSettingsState(
        context,
        typeof msg.provider === 'string' && msg.provider.trim() ? msg.provider.trim() : undefined
      );
      break;
    }

    case 'dshSetCredential': {
      const provider = typeof msg.provider === 'string' ? msg.provider.trim() : '';
      const apiKey = typeof msg.apiKey === 'string' ? msg.apiKey.trim() : '';
      if (!provider || !apiKey) {
        dashboardPanel?.webview.postMessage({
          type: 'dshOpResult',
          op: 'setCredential',
          ok: false,
          provider,
          error: 'Provider 与 API Key 不能为空',
        });
        break;
      }
      try {
        const res = await gatewayClient().call<{ ok?: boolean; error?: string; message?: string }>(
          'agents.dsh',
          'setCredential',
          { provider, apiKey }
        );
        const ok = res?.ok !== false;
        if (ok) {
          chatSidebarProvider?.invalidateCatalogCache();
          dashboardPanel?.webview.postMessage({
            type: 'dshOpResult',
            op: 'setCredential',
            ok: true,
            provider,
            message: res?.message || `已保存 ${provider} 凭证至 DSH 凭证库`,
          });
          await pushSettingsState(context, provider);
        } else {
          dashboardPanel?.webview.postMessage({
            type: 'dshOpResult',
            op: 'setCredential',
            ok: false,
            provider,
            error: res?.error || '保存 DSH 凭证失败',
          });
        }
      } catch (err) {
        const msgText = err instanceof Error ? err.message : String(err);
        const code = err && typeof err === 'object' && 'code' in err ? String((err as { code?: unknown }).code ?? '') : '';
        if (code === 'METHOD_NOT_FOUND' || code === 'NOT_IMPLEMENTED' || /METHOD_NOT_FOUND|unknown method/i.test(msgText)) {
          await context.secrets.store(dshApiKeySecretKey(provider), apiKey);
          chatSidebarProvider?.invalidateCatalogCache();
          dashboardPanel?.webview.postMessage({
            type: 'dshOpResult',
            op: 'setCredential',
            ok: true,
            provider,
            message: `当前引擎未提供 agents.dsh.setCredential，已安全保存 ${provider} 凭证至 VSCode SecretStorage`,
          });
          await pushSettingsState(context, provider);
        } else {
          dashboardPanel?.webview.postMessage({
            type: 'dshOpResult',
            op: 'setCredential',
            ok: false,
            provider,
            error: describeDshError(err),
          });
        }
      }
      break;
    }

    case 'dshProbeProvider': {
      const provider = typeof msg.provider === 'string' ? msg.provider.trim() : '';
      const modelId = typeof msg.modelId === 'string' ? msg.modelId.trim() : '';
      const baseUrl = typeof msg.baseUrl === 'string' ? msg.baseUrl.trim() : '';
      if (!provider) break;
      try {
        const res = await gatewayClient().call<{
          ok?: boolean;
          status?: number;
          latencyMs?: number;
          detail?: string;
          message?: string;
          error?: string;
        }>('agents.dsh', 'probeProvider', {
          provider,
          ...(modelId ? { modelId, model: modelId } : {}),
        });
        const ok = res?.ok !== false;
        dashboardPanel?.webview.postMessage({
          type: 'dshProbeResult',
          provider,
          modelId,
          ok,
          latencyMs: typeof res?.latencyMs === 'number' ? res.latencyMs : undefined,
          detail: res?.detail || res?.message || (ok ? '连通性测试通过' : ''),
          error: ok ? undefined : (res?.error || res?.message || '连通性测试失败'),
        });
      } catch (err) {
        const msgText = err instanceof Error ? err.message : String(err);
        const code = err && typeof err === 'object' && 'code' in err ? String((err as { code?: unknown }).code ?? '') : '';
        if (code === 'METHOD_NOT_FOUND' || code === 'NOT_IMPLEMENTED' || /METHOD_NOT_FOUND|unknown method/i.test(msgText)) {
          const localKey = await resolveLocalProviderApiKey(context, provider);
          const preset = PROVIDER_PRESETS[provider];
          const envKey = preset?.apiKeyEnvVar ? process.env[preset.apiKeyEnvVar]?.trim() || null : null;
          const step = await probeProviderEndpoint(baseUrl || preset?.baseUrl || '', provider, localKey || envKey);
          dashboardPanel?.webview.postMessage({
            type: 'dshProbeResult',
            provider,
            modelId,
            ok: step.status === 'PASS',
            detail: step.detail,
            error: step.status === 'PASS' ? undefined : step.detail,
          });
        } else {
          dashboardPanel?.webview.postMessage({
            type: 'dshProbeResult',
            provider,
            modelId,
            ok: false,
            error: describeDshError(err),
          });
        }
      }
      break;
    }

    case 'dshSetDefaultModel': {
      const provider = typeof msg.provider === 'string' ? msg.provider.trim() : '';
      const modelId = typeof msg.modelId === 'string' ? msg.modelId.trim() : '';
      const rawModel = typeof msg.model === 'string' ? msg.model.trim() : '';
      const fullModel = rawModel || (provider && modelId ? `${provider}/${modelId}` : '');
      if (!fullModel) break;
      await writeDefaultDshModel(fullModel);
      chatSidebarProvider?.invalidateCatalogCache();
      dashboardPanel?.webview.postMessage({
        type: 'dshOpResult',
        op: 'setDefaultModel',
        ok: true,
        provider,
        model: fullModel,
        message: `默认模型已设为 ${fullModel}`,
      });
      await pushSettingsState(context, provider || undefined);
      break;
    }

    case 'runReadinessCheck': {
      const reqProvider = typeof msg.provider === 'string' && msg.provider.trim() ? msg.provider.trim() : '';
      const reqModelId = typeof msg.modelId === 'string' && msg.modelId.trim() ? msg.modelId.trim() : '';
      const reqBaseUrl = typeof msg.baseUrl === 'string' && msg.baseUrl.trim() ? msg.baseUrl.trim() : '';
      const reqEnvVar = typeof msg.envVar === 'string' && msg.envVar.trim() ? msg.envVar.trim() : '';
      let target = {
        provider: reqProvider,
        modelId: reqModelId || undefined,
        baseUrl: reqBaseUrl || undefined,
        envVar: reqEnvVar || undefined,
      };
      if (!target.provider) {
        const parsed = parseProviderModel(readDefaultDshModel());
        if (parsed) {
          target = { provider: parsed.provider, modelId: parsed.modelId, baseUrl: undefined, envVar: undefined };
        } else {
          const profiles = readModelProfiles();
          const active = profiles.find(p => p.id === readActiveProfileId()) ?? profiles[0];
          target = {
            provider: active?.provider || 'zai-coding-cn',
            modelId: active?.model || 'glm-4.7',
            baseUrl: active?.baseUrl,
            envVar: active?.apiKeyEnvVar,
          };
        }
      }
      const result = await runReadinessCheck(context, target);
      dashboardPanel?.webview.postMessage({ type: 'settingsCheckResult', result });
      break;
    }

    // ---------- DSH 预设与插件 (agents.dsh.presets / plugins / skills) ----------
    case 'presetsRequestState': {
      await pushPresetsState();
      break;
    }

    case 'presetUpsert': {
      const preset = normalizeDshPreset(msg.preset);
      if (!preset) {
        postPresetsOpResult({ op: 'upsert', ok: false, error: '预设 ID 无效（仅限小写字母、数字与连字符）' });
        break;
      }
      try {
        const res = await gatewayClient().call<{ preset?: DshPreset }>('agents.dsh.presets', 'upsert', { preset });
        postPresetsOpResult({ op: 'upsert', ok: true, target: preset.id });
        await pushPresetsState(res?.preset?.id ?? preset.id);
      } catch (err) {
        postPresetsOpResult({ op: 'upsert', ok: false, target: preset.id, error: describeDshError(err) });
      }
      break;
    }

    case 'presetDelete': {
      const id = typeof msg.id === 'string' ? msg.id.trim() : '';
      if (!id) break;
      const pick = await vscode.window.showWarningMessage(`删除预设「${id}」？`, { modal: true }, '删除');
      if (pick !== '删除') break;
      try {
        await gatewayClient().call('agents.dsh.presets', 'delete', { id });
        postPresetsOpResult({ op: 'delete', ok: true, target: id });
      } catch (err) {
        postPresetsOpResult({ op: 'delete', ok: false, target: id, error: describeDshError(err) });
      }
      await pushPresetsState();
      break;
    }

    case 'presetSetDefault': {
      const id = typeof msg.id === 'string' ? msg.id.trim() : '';
      try {
        await gatewayClient().call('agents.dsh.presets', 'setDefault', { id });
        postPresetsOpResult({ op: 'setDefault', ok: true, target: id });
      } catch (err) {
        postPresetsOpResult({ op: 'setDefault', ok: false, target: id, error: describeDshError(err) });
      }
      await pushPresetsState();
      break;
    }

    case 'pluginInstall': {
      const spec = typeof msg.spec === 'string' ? msg.spec.trim() : '';
      if (!spec) {
        postPresetsOpResult({ op: 'install', ok: false, error: '请输入插件包名或路径' });
        break;
      }
      await runDshPluginOp('install', spec, { spec });
      break;
    }

    case 'pluginRemove': {
      const name = typeof msg.name === 'string' ? msg.name.trim() : '';
      if (!name) break;
      const pick = await vscode.window.showWarningMessage(`移除插件「${name}」？`, { modal: true }, '移除');
      if (pick !== '移除') break;
      await runDshPluginOp('remove', name, { name });
      break;
    }

    case 'pluginSetEnabled': {
      const name = typeof msg.name === 'string' ? msg.name.trim() : '';
      if (!name) break;
      await runDshPluginOp('setEnabled', name, { name, enabled: msg.enabled === true });
      break;
    }
  }
}

// ---------- DSH 预设与插件（经通用 gatewayClient().call 调用 agents.dsh.*，不依赖类型化客户端方法） ----------

interface DshPreset {
  id: string;
  name: string;
  description?: string;
  model?: string;
  skills?: string[];
  plugins?: string[];
  mcpServers?: string[];
  tools?: string[];
  builtin?: boolean;
  kernelPolicy?: KernelPolicy;
}

interface DshPluginEntry {
  name: string;
  version?: string;
  enabled: boolean;
  source: 'bundle' | 'package';
  description?: string;
  children?: string[];
  tools?: string[];
  official?: boolean;
  category?: string;
}

interface DshSkillEntry {
  name: string;
  description?: string;
  source: string;
  path?: string;
}

interface DshOpResult {
  ok: boolean;
  log?: string;
  error?: string;
}

const DSH_PRESET_ID_RE = /^[a-z0-9][a-z0-9-]*$/;

function toStringList(value: unknown): string[] {
  const raw = Array.isArray(value) ? value : typeof value === 'string' ? value.split(/[,，]/) : [];
  const out: string[] = [];
  for (const item of raw) {
    const s = typeof item === 'string' ? item.trim() : '';
    if (s && !out.includes(s)) out.push(s);
  }
  return out;
}

function normalizeKernelPolicy(value: unknown): KernelPolicy | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const v = value as Record<string, unknown>;
  const kernelId = typeof v.kernelId === 'string' && v.kernelId.trim() ? v.kernelId.trim() : undefined;
  return {
    enabled: Boolean(v.enabled),
    ...(kernelId ? { kernelId } : {}),
    persistentSession: v.persistentSession !== false,
    allowBash: Boolean(v.allowBash),
    allowNetwork: Boolean(v.allowNetwork),
    allowFileWrite: v.allowFileWrite !== false,
  };
}

function normalizeDshPreset(value: unknown): DshPreset | null {
  if (!value || typeof value !== 'object') return null;
  const v = value as Record<string, unknown>;
  const id = typeof v.id === 'string' ? v.id.trim() : '';
  if (!DSH_PRESET_ID_RE.test(id)) return null;
  const name = typeof v.name === 'string' && v.name.trim() ? v.name.trim() : id;
  const preset: DshPreset = {
    id,
    name,
    skills: toStringList(v.skills),
    plugins: toStringList(v.plugins),
    mcpServers: toStringList(v.mcpServers),
    tools: toStringList(v.tools),
  };
  if (typeof v.description === 'string' && v.description.trim()) preset.description = v.description.trim();
  if (typeof v.model === 'string' && v.model.trim()) preset.model = v.model.trim();
  const kernelPolicy = normalizeKernelPolicy(v.kernelPolicy);
  if (kernelPolicy) preset.kernelPolicy = kernelPolicy;
  return preset;
}

/** 将网关错误映射为简短的行内提示（离线 / 引擎未实现 / 其他） */
function describeDshError(err: unknown): string {
  const code = err && typeof err === 'object' && 'code' in err ? String((err as { code?: unknown }).code ?? '') : '';
  const message = err instanceof Error ? err.message : String(err);
  if (code === 'NETWORK_ERROR' || code === 'TIMEOUT') return 'UniEngine Server 离线';
  if (code === 'METHOD_NOT_FOUND' || code === 'NOT_IMPLEMENTED' || /METHOD_NOT_FOUND|unknown method/i.test(message)) {
    return '当前引擎不支持 DSH 预设接口，请升级 UniEngine';
  }
  if (code === 'NOT_FOUND') return `未找到：${message}`;
  if (code === 'INVALID_PARAMS') return `参数无效：${message}`;
  return message || '操作失败';
}

function postPresetsOpResult(payload: { op: string; ok: boolean; target?: string; log?: string; error?: string }): void {
  void dashboardPanel?.webview.postMessage({ type: 'presetsOpResult', ...payload });
}

async function runDshPluginOp(
  method: 'install' | 'remove' | 'setEnabled',
  target: string,
  params: Record<string, unknown>
): Promise<void> {
  try {
    const res = await gatewayClient().call<DshOpResult>('agents.dsh.plugins', method, params);
    const ok = res?.ok !== false;
    postPresetsOpResult({ op: method, ok, target, log: res?.log, error: ok ? undefined : res?.error || '操作失败' });
  } catch (err) {
    postPresetsOpResult({ op: method, ok: false, target, error: describeDshError(err) });
  }
  await pushPresetsState();
}

async function pushPresetsState(focusPresetId?: string): Promise<void> {
  if (!dashboardPanel) return;
  const client = gatewayClient();
  const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
  const [presetsRes, pluginsRes, skillsRes, kernels] = await Promise.all([
    Promise.allSettled([
      client.call<{ presets?: DshPreset[]; defaultId?: string; patchPath?: string }>('agents.dsh.presets', 'list', {}),
    ]).then(r => r[0]),
    Promise.allSettled([
      client.call<{ profile?: string; profileDir?: string; plugins?: DshPluginEntry[] }>('agents.dsh.plugins', 'list', {}),
    ]).then(r => r[0]),
    Promise.allSettled([
      client.call<{ skills?: DshSkillEntry[] }>('agents.dsh.skills', 'list', workspaceRoot ? { workspaceRoot } : {}),
    ]).then(r => r[0]),
    fetchAvailableKernels(),
  ]);
  const errors: Record<string, string> = {};
  if (presetsRes.status === 'rejected') errors.presets = describeDshError(presetsRes.reason);
  if (pluginsRes.status === 'rejected') errors.plugins = describeDshError(pluginsRes.reason);
  if (skillsRes.status === 'rejected') errors.skills = describeDshError(skillsRes.reason);
  const presets = presetsRes.status === 'fulfilled' ? presetsRes.value : undefined;
  const plugins = pluginsRes.status === 'fulfilled' ? pluginsRes.value : undefined;
  const skills = skillsRes.status === 'fulfilled' ? skillsRes.value : undefined;
  void dashboardPanel?.webview.postMessage({
    type: 'presetsState',
    presets: Array.isArray(presets?.presets) ? presets.presets : [],
    defaultId: presets?.defaultId ?? '',
    plugins: Array.isArray(plugins?.plugins) ? plugins.plugins : [],
    profile: plugins?.profile ?? '',
    skills: Array.isArray(skills?.skills) ? skills.skills : [],
    kernels,
    errors,
    focusPresetId: focusPresetId ?? null,
  });
}

function sendTelemetryUpdate(webview: vscode.Webview): void {
  if (!latestSnapshot) return;
  const sessions = latestSnapshot.sessions.map(s => ({
    agentId: s.agentId,
    agentTypeName: s.agentTypeName,
    displayName: s.displayName,
    status: s.status,
    currentObjective: s.currentObjective,
    totalTokens: s.totalTokens,
    memoryBytesEst: s.memoryBytesEst,
    ganttSpans: s.ganttSpans ?? [],
    logs: s.logs,
  }));

  void webview.postMessage({
    type: 'updateData',
    sessions,
    stats: latestSnapshot.stats,
    online: latestSnapshot.online,
    serverUrl: latestSnapshot.serverUrl,
    archivedCount: latestSnapshot.archivedCount ?? 0,
    persistedMemories: latestSnapshot.persistedMemories ?? [],
    persistedMemoryCount: latestSnapshot.persistedMemoryCount ?? 0,
  });
}

function pushLostBufferUpdate(): void {
  if (!dashboardPanel) return;
  void gatewayClient()
    .agents.listArchived({})
    .then(res => {
      dashboardPanel?.webview.postMessage({ type: 'lostBufferUpdate', sessions: res.sessions ?? [] });
    })
    .catch(err => {
      dashboardPanel?.webview.postMessage({ type: 'lostBufferUpdate', sessions: [] });
      void vscode.window.showErrorMessage(`读取丢失缓冲区失败: ${err instanceof Error ? err.message : String(err)}`);
    });
}

async function pushSettingsState(context: vscode.ExtensionContext, focusProviderId?: string): Promise<void> {
  if (!dashboardPanel) return;
  const profiles = readModelProfiles();
  const masked: ModelProfileMasked[] = [];
  for (const p of profiles) {
    const key = await context.secrets.get(apiKeySecretKey(p.id));
    masked.push({ ...p, hasApiKey: Boolean(key), apiKeyMask: key ? maskApiKey(key) : '' });
  }
  const dshRes = await fetchDshProviders(context);
  void dashboardPanel.webview.postMessage({
    type: 'settingsState',
    serverUrl: serverUrlFromConfig(),
    resolvedServerUrl: latestSnapshot?.serverUrl ?? gatewayClient().currentServerUrl,
    online: (latestSnapshot?.online ?? false) || dshRes.fromDsh,
    defaultModel: readDefaultDshModel(),
    dshProviders: dshRes.providers,
    dshProvidersFromServer: dshRes.fromDsh,
    dshProvidersError: dshRes.error ?? null,
    focusProviderId: focusProviderId ?? null,
    activeProfileId: readActiveProfileId(),
    focusProfileId: focusProviderId ?? null,
    profiles: masked,
  });
}

function stopMetaFastPoll(): void {
  if (metaFastPollTimer) {
    clearInterval(metaFastPollTimer);
    metaFastPollTimer = null;
  }
  metaFastPollRemaining = 0;
}

function triggerMetaFastPoll(): void {
  metaFastPollRemaining = 12;
  if (metaFastPollTimer) return;
  metaFastPollTimer = setInterval(() => {
    if ((!dashboardPanel && !chatSidebarProvider?.hasView()) || metaFastPollRemaining <= 0) {
      stopMetaFastPoll();
      return;
    }
    metaFastPollRemaining -= 1;
    void broadcastMetaState(activeSidebarSlotId, { dashboardSlotId: inspectedDashboardSlotId, silent: true });
  }, 280);
}

function postMetaError(message: string): void {
  const payload = { type: 'metaToast', level: 'error', message };
  dashboardPanel?.webview.postMessage(payload);
  chatSidebarProvider?.postMessage(payload);
}

/** 统一广播 Meta Slot/Epoch 状态至侧边栏对话与中央控制面板（带在途合并守卫与严格激活/静默隔离） */
async function broadcastMetaState(
  focusSlotId?: string,
  options: { notice?: string; silent?: boolean; dashboardSlotId?: string } = {}
): Promise<void> {
  const hasDashboard = Boolean(dashboardPanel);
  const hasSidebar = Boolean(chatSidebarProvider?.hasView());
  if (!hasDashboard && !hasSidebar) return;

  if (broadcastInFlight) {
    pendingBroadcast = {
      focusSlotId: focusSlotId ?? pendingBroadcast?.focusSlotId,
      options: {
        notice: options.notice ?? pendingBroadcast?.options.notice,
        dashboardSlotId: options.dashboardSlotId ?? pendingBroadcast?.options.dashboardSlotId,
        silent:
          options.silent === false || pendingBroadcast?.options.silent === false
            ? false
            : options.silent ?? pendingBroadcast?.options.silent,
      },
    };
    return broadcastInFlight;
  }

  const run = (async () => {
    let nextFocus = focusSlotId;
    let nextOpts = options;
    for (;;) {
      await executeBroadcastMetaState(nextFocus, nextOpts);
      if (!pendingBroadcast) break;
      const pending = pendingBroadcast;
      pendingBroadcast = null;
      nextFocus = pending.focusSlotId;
      nextOpts = pending.options;
    }
  })();

  broadcastInFlight = run;
  try {
    await run;
  } finally {
    if (broadcastInFlight === run) {
      broadcastInFlight = null;
    }
  }
}

async function executeBroadcastMetaState(
  focusSlotId?: string,
  options: { notice?: string; silent?: boolean; dashboardSlotId?: string } = {}
): Promise<void> {
  const hasDashboard = Boolean(dashboardPanel);
  const hasSidebar = Boolean(chatSidebarProvider?.hasView());
  if (!hasDashboard && !hasSidebar) return;

  const c = gatewayClient();
  try {
    const [listRes, pid0, dshInfoRes, kernels] = await Promise.all([
      c.agents.metaListSlots({}),
      c.agents.metaPid0Status({}),
      fetchDshStatus(),
      fetchAvailableKernels(),
    ]);
    const dshKernel = dshInfoRes ?? (pid0 as { dshKernel?: unknown } | null)?.dshKernel ?? null;
    const slots = listRes.slots ?? [];
    for (const item of slots) {
      const m = (item as unknown as { activeEpoch?: { spec?: { model?: { provider?: string; modelId?: string } } } })
        ?.activeEpoch?.spec?.model;
      if (item?.slot?.slotId && m && (m.provider || m.modelId)) {
        slotModelCache.set(item.slot.slotId, { provider: m.provider, modelId: m.modelId });
      }
    }
    const liveIds = new Set(slots.map(s => s.slot.slotId));
    const pruned = connectedSlotIds.filter(id => liveIds.has(id));
    if (pruned.length !== connectedSlotIds.length) {
      connectedSlotIds = pruned;
      persistConnectedSlotIds();
    }
    if (!connectedSlotsInitialized && connectedSlotIds.length === 0 && slots.length > 0) {
      connectedSlotsInitialized = true;
      connectedSlotIds = [slots[0].slot.slotId];
      persistConnectedSlotIds();
    }

    const connectedSet = new Set(connectedSlotIds);
    // 严格隔离：侧边栏仅允许展示已激活 (connectedSlotIds) 中的会话
    const targetSidebarSlotId =
      (focusSlotId && connectedSet.has(focusSlotId) && liveIds.has(focusSlotId) ? focusSlotId : undefined) ??
      (activeSidebarSlotId && connectedSet.has(activeSidebarSlotId) && liveIds.has(activeSidebarSlotId)
        ? activeSidebarSlotId
        : undefined) ??
      connectedSlotIds[0] ??
      undefined;
    activeSidebarSlotId = targetSidebarSlotId;

    // 控制面板监督树可检视任意在线会话（含静默会话），绝不影响侧边栏激活状态
    const requestedDashboardId = options.dashboardSlotId;
    const targetDashboardSlotId =
      (requestedDashboardId && liveIds.has(requestedDashboardId) ? requestedDashboardId : undefined) ??
      (inspectedDashboardSlotId && liveIds.has(inspectedDashboardSlotId) ? inspectedDashboardSlotId : undefined) ??
      targetSidebarSlotId ??
      slots[0]?.slot.slotId ??
      undefined;
    inspectedDashboardSlotId = targetDashboardSlotId;

    const fetchSlotDetail = async (slotId?: string) => {
      if (!slotId) return null;
      try {
        const detail = await c.agents.metaGetSlot({ slotId });
        const detailModel = (
          detail as unknown as { activeEpoch?: { spec?: { model?: { provider?: string; modelId?: string } } } }
        )?.activeEpoch?.spec?.model;
        if (detailModel && (detailModel.provider || detailModel.modelId)) {
          slotModelCache.set(slotId, { provider: detailModel.provider, modelId: detailModel.modelId });
        }
        return detail;
      } catch {
        return null;
      }
    };

    let sidebarSlotDetail = null;
    let dashboardSlotDetail = null;
    if (hasSidebar && hasDashboard && targetSidebarSlotId && targetSidebarSlotId === targetDashboardSlotId) {
      const sharedDetail = await fetchSlotDetail(targetSidebarSlotId);
      sidebarSlotDetail = sharedDetail;
      dashboardSlotDetail = sharedDetail;
    } else {
      const [sbDetail, dbDetail] = await Promise.all([
        hasSidebar ? fetchSlotDetail(targetSidebarSlotId) : Promise.resolve(null),
        hasDashboard ? fetchSlotDetail(targetDashboardSlotId) : Promise.resolve(null),
      ]);
      sidebarSlotDetail = sbDetail;
      dashboardSlotDetail = dbDetail;
    }

    if (slots.some(s => s.slot.status === 'RUNNING' || s.slot.status === 'STOPPING' || s.slot.status === 'TRANSITIONING')) {
      if (!metaFastPollTimer) triggerMetaFastPoll();
    }

    const basePayload = {
      type: 'metaState',
      online: true,
      serverUrl: c.currentServerUrl,
      slots,
      activeSidebarSlotId: targetSidebarSlotId ?? null,
      connectedSlotIds: [...connectedSlotIds],
      pid0,
      dshKernel,
      kernels,
      notice: options.notice ?? null,
    };

    if (hasDashboard) {
      dashboardPanel?.webview.postMessage({
        ...basePayload,
        selectedSlotId: targetDashboardSlotId ?? null,
        focusedSlotId: targetDashboardSlotId ?? null,
        selectedSlotDetail: dashboardSlotDetail,
      });
    }
    if (hasSidebar) {
      chatSidebarProvider?.postMessage({
        ...basePayload,
        selectedSlotId: targetSidebarSlotId ?? null,
        focusedSlotId: targetSidebarSlotId ?? null,
        selectedSlotDetail: sidebarSlotDetail,
      });
    }
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    const offlinePayload = {
      type: 'metaState',
      online: false,
      serverUrl: c.currentServerUrl,
      slots: [],
      selectedSlotId: null,
      selectedSlotDetail: null,
      pid0: null,
      dshKernel: null,
      error: options.silent ? null : `读取会话元操作状态失败: ${errMsg}`,
    };
    chatSidebarProvider?.postMessage(offlinePayload);
    if (!options.silent) {
      dashboardPanel?.webview.postMessage({
        type: 'metaToast',
        level: 'error',
        message: `读取会话元操作状态失败（请确认 UniEngine Server 已启动）: ${errMsg}`,
      });
    }
  }
}

async function pushMetaopsSessions(params: {
  query?: string;
  includeArchived?: boolean;
  limit?: number;
  cursor?: string;
}): Promise<void> {
  if (!dashboardPanel) return;
  try {
    const res = await gatewayClient().agents.sessions.list(params);
    void dashboardPanel.webview.postMessage({
      type: 'metaopsSessionsUpdate',
      sessions: res.sessions ?? [],
      total: res.total ?? 0,
      nextCursor: res.nextCursor ?? null,
    });
  } catch (err) {
    void dashboardPanel.webview.postMessage({
      type: 'metaopsSessionsUpdate',
      sessions: [],
      total: 0,
      nextCursor: null,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

async function pushMetaopsSessionDetail(params: {
  slotId?: string;
  epochId?: string;
}): Promise<void> {
  if (!dashboardPanel) return;
  try {
    const detail = await gatewayClient().agents.sessions.get(params);
    void dashboardPanel.webview.postMessage({
      type: 'metaopsSessionDetailUpdate',
      detail,
    });
  } catch (err) {
    postMetaError(`加载会话时间轴失败: ${err instanceof Error ? err.message : String(err)}`);
  }
}

export function deactivate(): void {
  stopMetaFastPoll();
  dashboardPanel?.dispose();
  dashboardPanel = null;
  chatSidebarProvider = null;
  memoryGraphChannel?.dispose();
  memoryGraphChannel = null;
}
