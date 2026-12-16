import * as vscode from 'vscode';
import { getChatSidebarHtml } from './chatSidebarHtml';
import { rankCandidates } from './composerSyntax';
import {
  fetchDshProviders,
  parseProviderModel,
  readActiveProfileId,
  readDefaultDshModel,
  readModelProfiles,
  writeDefaultDshModel,
  type DshProviderInfo,
} from './settingsStore';
import { gatewayClient } from './telemetryStore';
import type { TelemetrySnapshot } from './types';

export type ChatSidebarMessageHandler = (msg: Record<string, unknown>) => void | Promise<void>;

interface SkillItem { name: string; description?: string; source?: string }
interface PresetItem { id: string; name?: string; description?: string; [key: string]: unknown }
interface ComposerReference { kind: string; value: string; slotId?: string }

const FILE_EXCLUDE = '**/{node_modules,.git,out,dist,build,.worktrees,.next,coverage}/**';
const FILE_INDEX_TTL_MS = 60_000;
const CATALOG_TTL_MS = 30_000;
const FILE_EXCERPT_CHARS = 6000;
const AGENT_EXCERPT_CHARS = 1500;

function makeNonce(): string {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  let out = '';
  for (let i = 0; i < 32; i++) out += chars.charAt(Math.floor(Math.random() * chars.length));
  return out;
}

function errText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * Activity Bar 专注对话侧边栏（Kilo Code Chat View 风格）
 * - 使用 WebviewViewProvider + retainContextWhenHidden: true
 * - 与中央控制面板共享 activeMetaSlotId 与状态广播
 * - 复合输入舱结构化语法（/ 命令、@ 引用、$ 技能）的候选检索与引用解析在宿主侧完成，
 *   解析后的消息再转交 extension.ts 既有的 metaDeliver / metaTransform 处理链
 */
export class ChatSidebarProvider implements vscode.WebviewViewProvider {
  public static readonly viewType = 'uniagents.chatView';

  private view: vscode.WebviewView | undefined;
  private lastTelemetryPayload: Record<string, unknown> | null = null;
  private fileIndex: { at: number; paths: string[] } | null = null;
  private fileIndexPending: Promise<string[]> | null = null;
  private catalogCache: { at: number; payload: Record<string, unknown> } | null = null;
  private presetCache: PresetItem[] = [];
  private dshProvidersCache: DshProviderInfo[] = [];
  private defaultThinkingLevel: 'off' | 'low' | 'medium' | 'high' = 'medium';

  constructor(private readonly onMessage: ChatSidebarMessageHandler) {}

  public invalidateCatalogCache(): void {
    this.catalogCache = null;
  }

  public resolveWebviewView(
    webviewView: vscode.WebviewView,
    _context: vscode.WebviewViewResolveContext,
    _token: vscode.CancellationToken
  ): void {
    this.view = webviewView;
    webviewView.webview.options = {
      enableScripts: true,
    };

    // 先注册消息监听，再注入 HTML，避免 ready 消息竞态丢失
    webviewView.webview.onDidReceiveMessage(msg => {
      if (msg && typeof msg === 'object') {
        void this.handleMessage(msg as Record<string, unknown>);
      }
    });

    webviewView.webview.html = getChatSidebarHtml(makeNonce(), webviewView.webview.cspSource);

    webviewView.onDidDispose(() => {
      if (this.view === webviewView) {
        this.view = undefined;
      }
    });
  }

  public hasView(): boolean {
    return Boolean(this.view);
  }

  public isVisible(): boolean {
    return Boolean(this.view && this.view.visible);
  }

  public postMessage(message: unknown): void {
    if (!this.view) return;
    void this.view.webview.postMessage(message);
  }

  /** 遥测快照 -> 侧边栏行为甘特图数据（仅保留甘特所需字段） */
  public postTelemetry(snapshot: TelemetrySnapshot | null | undefined): void {
    if (!snapshot) return;
    const payload = {
      type: 'sidebarTelemetry',
      online: snapshot.online,
      sessions: (snapshot.sessions ?? []).map(s => ({
        agentId: s.agentId,
        displayName: s.displayName,
        status: s.status,
        totalTokens: s.totalTokens,
        ganttSpans: (s.ganttSpans ?? []).slice(-200),
      })),
    };
    this.lastTelemetryPayload = payload;
    if (this.isVisible()) this.postMessage(payload);
  }

  public async reveal(preserveFocus = false): Promise<void> {
    if (this.view) {
      this.view.show(preserveFocus);
      return;
    }
    try {
      await vscode.commands.executeCommand('uniagents.chatView.focus');
    } catch {
      try {
        await vscode.commands.executeCommand('workbench.view.extension.uniagents');
      } catch {
        // 宿主环境无对应命令时静默忽略
      }
    }
  }

  // ---------- 消息分流：结构化语法相关命令就地处理，其余转交 extension.ts ----------

  private async handleMessage(msg: Record<string, unknown>): Promise<void> {
    try {
      switch (msg.command) {
        case 'ready':
          if (this.lastTelemetryPayload) this.postMessage(this.lastTelemetryPayload);
          await this.onMessage(msg);
          return;
        case 'composerFiles':
          await this.replyFiles(msg);
          return;
        case 'composerCatalog':
          await this.replyCatalog(msg.force === true);
          return;
        case 'chatApplyPreset':
          await this.applyPreset(msg);
          return;
        case 'chatApplyModelProfile':
          await this.applyModelProfile(msg);
          return;
        case 'chatSetThinkingLevel':
          await this.setThinkingLevel(msg);
          return;
        case 'copyText':
          if (typeof msg.text === 'string' && msg.text) {
            await vscode.env.clipboard.writeText(msg.text);
          }
          return;
        case 'metaDeliver':
        case 'chatStarterPrompt':
          if (Array.isArray(msg.references) && msg.references.length > 0) {
            const content = await this.resolveReferences(String(msg.content || ''), msg.references as ComposerReference[]);
            const forwarded: Record<string, unknown> = { ...msg, content };
            delete forwarded.references;
            await this.onMessage(forwarded);
            return;
          }
          await this.onMessage(msg);
          return;
        default:
          await this.onMessage(msg);
      }
    } catch (err) {
      this.postMessage({ type: 'metaToast', level: 'error', message: errText(err) });
    }
  }

  private async loadFileIndex(): Promise<string[]> {
    if (this.fileIndex && Date.now() - this.fileIndex.at < FILE_INDEX_TTL_MS) return this.fileIndex.paths;
    if (this.fileIndexPending) return this.fileIndexPending;
    this.fileIndexPending = (async () => {
      try {
        const uris = await vscode.workspace.findFiles('**/*', FILE_EXCLUDE, 5000);
        const paths = uris.map(u => vscode.workspace.asRelativePath(u, false)).sort();
        this.fileIndex = { at: Date.now(), paths };
        return paths;
      } catch {
        return [];
      } finally {
        this.fileIndexPending = null;
      }
    })();
    return this.fileIndexPending;
  }

  private async replyFiles(msg: Record<string, unknown>): Promise<void> {
    const query = typeof msg.query === 'string' ? msg.query : '';
    const paths = await this.loadFileIndex();
    const ranked = rankCandidates(query, paths.map(p => ({ path: p })), { keys: ['path'], limit: 30 });
    this.postMessage({
      type: 'composerFiles',
      requestId: msg.requestId ?? null,
      query,
      items: ranked.map(r => {
        const idx = r.path.lastIndexOf('/');
        return { path: r.path, label: idx >= 0 ? r.path.slice(idx + 1) : r.path, detail: idx >= 0 ? r.path.slice(0, idx) : '' };
      }),
    });
  }

  private async replyCatalog(force: boolean): Promise<void> {
    if (!force && this.catalogCache && Date.now() - this.catalogCache.at < CATALOG_TTL_MS) {
      this.postMessage(this.catalogCache.payload);
      return;
    }
    const client = gatewayClient();
    const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    // agents.dsh.* 方法缺失或离线时优雅降级
    const [skillsRes, presetsRes, dshProvidersRes] = await Promise.all([
      client.call<{ skills?: SkillItem[] }>('agents.dsh.skills', 'list', workspaceRoot ? { workspaceRoot } : {}).catch(() => null),
      client.call<{ presets?: PresetItem[]; defaultId?: string }>('agents.dsh.presets', 'list', {}).catch(() => null),
      fetchDshProviders().catch(() => ({ providers: [] as DshProviderInfo[], fromDsh: false })),
    ]);
    const skills = (Array.isArray(skillsRes?.skills) ? skillsRes.skills : [])
      .filter(s => s && typeof s.name === 'string' && s.name)
      .map(s => ({ name: s.name, description: s.description ?? '', source: s.source ?? '' }));
    const presets = (Array.isArray(presetsRes?.presets) ? presetsRes.presets : [])
      .filter(p => p && typeof p.id === 'string' && p.id);
    this.presetCache = presets;
    const dshProviders = Array.isArray(dshProvidersRes?.providers) ? dshProvidersRes.providers : [];
    this.dshProvidersCache = dshProviders;

    // 构造 /model 候选：已配置凭证的 DSH Provider 模型排在最前，使用 provider/modelId 原生格式
    const modelCandidates: Array<{
      id: string;
      name: string;
      provider: string;
      model: string;
      configured?: boolean;
    }> = [];
    const seenModelIds = new Set<string>();
    const pushDshModel = (providerId: string, modelId: string, label: string | undefined, configured: boolean) => {
      const fullId = `${providerId}/${modelId}`;
      if (seenModelIds.has(fullId)) return;
      seenModelIds.add(fullId);
      modelCandidates.push({
        id: fullId,
        name: label && label !== modelId ? `${fullId} (${label})` : fullId,
        provider: providerId,
        model: modelId,
        configured,
      });
    };
    // 1. 已配置凭证的 DSH Providers 优先
    for (const p of dshProviders.filter(x => x.configured)) {
      for (const m of p.models) {
        pushDshModel(p.id, m.id, m.name, true);
      }
      if (p.models.length === 0 && p.defaultModel) {
        pushDshModel(p.id, p.defaultModel, p.defaultModel, true);
      }
    }
    // 2. 其余未配置凭证的 DSH Providers
    for (const p of dshProviders.filter(x => !x.configured)) {
      for (const m of p.models) {
        pushDshModel(p.id, m.id, m.name, false);
      }
      if (p.models.length === 0 && p.defaultModel) {
        pushDshModel(p.id, p.defaultModel, p.defaultModel, false);
      }
    }
    // 3. 兼容旧版自定义 modelProfiles（去重）
    let activeProfileId: string | null = null;
    let defaultModel: string | null = null;
    try {
      defaultModel = readDefaultDshModel() || null;
      activeProfileId = readActiveProfileId();
      for (const p of readModelProfiles()) {
        const fullId = `${p.provider}/${p.model}`;
        if (p.provider && p.model && !seenModelIds.has(fullId)) {
          seenModelIds.add(fullId);
          modelCandidates.push({
            id: fullId,
            name: p.name ? `${fullId} · ${p.name}` : fullId,
            provider: p.provider,
            model: p.model,
            configured: false,
          });
        }
      }
    } catch {
      // 忽略本地配置读取异常
    }
    const payload = {
      type: 'composerCatalog',
      skills,
      presets: presets.map(p => ({ id: p.id, name: p.name || p.id, description: typeof p.description === 'string' ? p.description : '' })),
      defaultPresetId: presetsRes?.defaultId ?? null,
      modelProfiles: modelCandidates,
      activeProfileId: defaultModel || activeProfileId,
      defaultModel,
      defaultThinking: this.defaultThinkingLevel,
    };
    this.catalogCache = { at: Date.now(), payload };
    this.postMessage(payload);
  }

  private findPreset(presetId: string): PresetItem | undefined {
    const lower = presetId.toLowerCase();
    return this.presetCache.find(p => p.id === presetId) ??
      this.presetCache.find(p => p.id.toLowerCase() === lower || String(p.name || '').toLowerCase() === lower);
  }

  /** 预设 -> specPatch（兼容 model 对象/字符串、平铺 provider/modelId、env 列表与 systemPrompt） */
  private presetToSpecPatch(preset: PresetItem): Record<string, unknown> | null {
    const patch: Record<string, unknown> = {};
    const model: Record<string, unknown> = {};
    const src = preset as Record<string, unknown>;
    const m = src.model;
    if (m && typeof m === 'object') {
      const mo = m as Record<string, unknown>;
      if (typeof mo.provider === 'string') model.provider = mo.provider;
      if (typeof mo.modelId === 'string') model.modelId = mo.modelId;
      else if (typeof mo.id === 'string') model.modelId = mo.id;
      if (typeof mo.thinking === 'string') model.thinking = mo.thinking;
    } else if (typeof m === 'string' && m) {
      const slash = m.indexOf('/');
      if (slash > 0) { model.provider = m.slice(0, slash); model.modelId = m.slice(slash + 1); } else { model.modelId = m; }
    }
    if (typeof src.provider === 'string') model.provider = src.provider;
    if (typeof src.modelId === 'string') model.modelId = src.modelId;
    if (typeof src.thinking === 'string') model.thinking = src.thinking;
    if (Object.keys(model).length > 0) patch.model = model;
    const env: Record<string, unknown> = {};
    for (const key of ['skills', 'plugins', 'mcpServers', 'tools']) {
      const v = src[key];
      if (Array.isArray(v)) env[key] = v.filter(x => typeof x === 'string');
    }
    if (Object.keys(env).length > 0) patch.env = env;
    if (typeof src.systemPrompt === 'string' && src.systemPrompt) patch.systemPrompt = src.systemPrompt;
    if (src.kernelPolicy && typeof src.kernelPolicy === 'object') patch.kernelPolicy = src.kernelPolicy;
    return Object.keys(patch).length > 0 ? patch : null;
  }

  private async applyPreset(msg: Record<string, unknown>): Promise<void> {
    const presetId = typeof msg.presetId === 'string' ? msg.presetId.trim() : '';
    const slotId = typeof msg.slotId === 'string' ? msg.slotId : '';
    if (!presetId) return;
    if (this.presetCache.length === 0) await this.replyCatalog(true);
    const preset = this.findPreset(presetId);
    if (!preset) {
      this.postMessage({ type: 'metaToast', level: 'error', message: `未找到预设「${presetId}」` });
      return;
    }
    if (!slotId) {
      this.postMessage({ type: 'metaToast', level: 'error', message: '请先选择会话再应用预设' });
      return;
    }
    const specPatch = this.presetToSpecPatch(preset);
    if (!specPatch) {
      this.postMessage({ type: 'metaToast', level: 'error', message: `预设「${preset.name || preset.id}」没有可应用的模型或环境配置` });
      return;
    }
    await this.onMessage({
      command: 'metaTransform',
      slotId,
      specPatch,
      stopUrgency: 'step',
      compactStrategy: 'identity',
      actor: 'user',
      approved: true,
    });
  }

  private async applyModelProfile(msg: Record<string, unknown>): Promise<void> {
    const key = typeof msg.profileId === 'string' ? msg.profileId.trim() : '';
    const slotId = typeof msg.slotId === 'string' ? msg.slotId : '';
    if (!key) return;

    let provider = '';
    let modelId = '';
    let thinking: 'off' | 'medium' | 'high' | undefined;
    let displayLabel = key;

    // 1. 优先支持 DSH 原生 `provider/modelId` 格式（如 `zai-coding-cn/glm-4.7`）
    const parsed = parseProviderModel(key);
    if (parsed) {
      provider = parsed.provider === 'zhipuai-coding-plan' ? 'zai-coding-cn' : parsed.provider;
      modelId = parsed.modelId;
      displayLabel = `${provider}/${modelId}`;
    } else {
      // 2. 匹配 DSH Provider 目录中的 modelId 或 providerId
      if (this.dshProvidersCache.length === 0) {
        const res = await fetchDshProviders().catch(() => ({ providers: [] as DshProviderInfo[], fromDsh: false }));
        this.dshProvidersCache = res.providers;
      }
      const lower = key.toLowerCase();
      const byProvider = this.dshProvidersCache.find(p => p.id.toLowerCase() === lower);
      if (byProvider && (byProvider.defaultModel || byProvider.models[0]?.id)) {
        provider = byProvider.id;
        modelId = byProvider.defaultModel || byProvider.models[0].id;
        displayLabel = `${provider}/${modelId}`;
      } else {
        for (const p of this.dshProvidersCache) {
          const hit = p.models.find(m => m.id.toLowerCase() === lower || (m.name && m.name.toLowerCase() === lower));
          if (hit) {
            provider = p.id;
            modelId = hit.id;
            displayLabel = `${provider}/${modelId}`;
            break;
          }
        }
      }

      // 3. 向后兼容旧版 profileId（如 `default` / `zhipu-glm` / `p1`）
      if (!provider || !modelId) {
        const profiles = readModelProfiles();
        const profile = profiles.find(p => p.id === key) ??
          profiles.find(p => p.id.toLowerCase() === lower || p.name.toLowerCase() === lower || p.model.toLowerCase() === lower);
        if (!profile) {
          this.postMessage({ type: 'metaToast', level: 'error', message: `未找到模型「${key}」（请使用 provider/modelId 格式，如 zai-coding-cn/glm-4.7）` });
          return;
        }
        provider = profile.provider === 'zhipuai-coding-plan' ? 'zai-coding-cn' : profile.provider;
        modelId = profile.model;
        const rv = profile.reasoningVariant;
        thinking = rv === 'off' ? 'off' : rv === 'high' || rv === 'max' ? 'high' : 'medium';
        displayLabel = `${provider}/${modelId}`;
      }
    }

    if (!slotId) {
      await writeDefaultDshModel(`${provider}/${modelId}`);
      this.invalidateCatalogCache();
      this.postMessage({ type: 'metaToast', level: 'info', message: `默认模型已切换为 ${displayLabel}` });
      await this.replyCatalog(true);
      return;
    }

    const modelPatch: Record<string, unknown> = { provider, modelId };
    if (thinking) modelPatch.thinking = thinking;
    await this.onMessage({
      command: 'metaTransform',
      slotId,
      specPatch: { model: modelPatch },
      stopUrgency: 'step',
      compactStrategy: 'identity',
      actor: 'user',
      approved: true,
    });
  }

  private async setThinkingLevel(msg: Record<string, unknown>): Promise<void> {
    const raw = typeof msg.thinking === 'string' ? msg.thinking.trim().toLowerCase() : '';
    const thinking: 'off' | 'low' | 'medium' | 'high' =
      raw === 'off' || raw === 'low' || raw === 'medium' || raw === 'high' ? raw : 'medium';
    const slotId = typeof msg.slotId === 'string' ? msg.slotId.trim() : '';

    this.defaultThinkingLevel = thinking;
    if (!slotId) {
      await this.onMessage({ command: 'chatSetDefaultThinkingLevel', thinking });
      this.invalidateCatalogCache();
      const labelMap: Record<string, string> = { off: '关闭', low: '低', medium: '中', high: '高' };
      this.postMessage({ type: 'metaToast', level: 'info', message: `默认思考强度已切换为：${labelMap[thinking] || thinking}` });
      await this.replyCatalog(true);
      return;
    }

    await this.onMessage({
      command: 'metaTransform',
      slotId,
      specPatch: { model: { thinking } },
      stopUrgency: 'step',
      compactStrategy: 'identity',
      actor: 'user',
      approved: true,
    });
  }

  private async readWorkspaceExcerpt(relPath: string): Promise<{ text: string; truncated: boolean } | null> {
    const folders = vscode.workspace.workspaceFolders ?? [];
    const clean = relPath.replace(/^\.?\/+/, '');
    if (!clean || clean.split('/').includes('..')) return null;
    for (const folder of folders) {
      const prefix = folder.name + '/';
      const candidates = [clean];
      if (folders.length > 1 && clean.startsWith(prefix)) candidates.unshift(clean.slice(prefix.length));
      for (const c of candidates) {
        try {
          const uri = vscode.Uri.joinPath(folder.uri, c);
          const bytes = await vscode.workspace.fs.readFile(uri);
          const text = Buffer.from(bytes).toString('utf8');
          if (text.indexOf('\u0000') >= 0) return { text: '[二进制文件，未内联内容]', truncated: false };
          return text.length > FILE_EXCERPT_CHARS
            ? { text: text.slice(0, FILE_EXCERPT_CHARS), truncated: true }
            : { text, truncated: false };
        } catch {
          // 尝试下一个工作区根
        }
      }
    }
    return null;
  }

  private async agentExcerpt(ref: ComposerReference): Promise<string> {
    let slotId = ref.slotId;
    try {
      if (!slotId) {
        const list = await gatewayClient().agents.metaListSlots({});
        slotId = (list.slots ?? []).find(s => s.slot.name === ref.value || s.slot.slotId === ref.value)?.slot.slotId;
      }
      if (!slotId) return '';
      const detail = await gatewayClient().agents.metaGetSlot({ slotId });
      const epoch = (detail as unknown as { activeEpoch?: { messages?: Array<{ role?: string; content?: string }> } }).activeEpoch;
      const messages = (epoch?.messages ?? [])
        .filter(m => m.role === 'user' || m.role === 'assistant')
        .slice(-4);
      const joined = messages.map(m => `${m.role}: ${String(m.content || '')}`).join('\n');
      return joined.length > AGENT_EXCERPT_CHARS ? joined.slice(-AGENT_EXCERPT_CHARS) : joined;
    } catch {
      return '';
    }
  }

  /** 将 @file / @agent / $skill 引用解析为附加上下文块，追加在原文之后（原文 token 保持不变） */
  private async resolveReferences(content: string, refs: ComposerReference[]): Promise<string> {
    const blocks: string[] = [];
    for (const ref of refs.slice(0, 12)) {
      if (!ref || typeof ref.value !== 'string' || !ref.value) continue;
      if (ref.kind === 'file') {
        const ex = await this.readWorkspaceExcerpt(ref.value);
        if (!ex) {
          blocks.push(`[引用文件 ${ref.value}：未找到]`);
          continue;
        }
        blocks.push(`[引用文件 ${ref.value}${ex.truncated ? `（前 ${FILE_EXCERPT_CHARS} 字符）` : ''}]\n\`\`\`\n${ex.text}\n\`\`\``);
      } else if (ref.kind === 'agent') {
        const ex = await this.agentExcerpt(ref);
        blocks.push(`[引用会话 ${ref.value}]${ex ? `\n${ex}` : ''}`);
      } else if (ref.kind === 'skill') {
        blocks.push(`[调用技能 ${ref.value}]`);
      }
    }
    if (blocks.length === 0) return content;
    return `${content}\n\n---\n${blocks.join('\n\n')}`;
  }
}
