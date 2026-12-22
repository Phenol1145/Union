#!/usr/bin/env node
/**
 * verify-dashboard.mjs — 双域 UI 自动化验证（Activity Bar 对话侧边栏 + 中央核心控制面板）
 *
 * 覆盖面：
 * 1. 静态合规校验：acquireVsCodeApi 精确大小写、零内联事件属性、零 alert/confirm/prompt、零彩色 Unicode Emoji
 * 2. 侧边栏对话视图（chatSidebarHtml）：空态引导、离线态与重连、Slot 树形下拉切换、消息卡片与折叠思考/工具块、
 *    ptr:... 指针召回、Enter/Shift+Enter/IME (isComposing & keyCode=229) 守卫、3 级紧急度发送、
 *    RUNNING 态停止按钮与运行中插队、快捷压缩/分叉、直达中央控制面板联动
 * 3. 中央核心控制面板（dashboardHtml）：左侧垂直导航切换（meta / settings / telemetry / archive）、
 *    PID 0 看门狗、Actor 监督树与「在侧边栏对话」联动、3 级紧急度调度/停机、transform、fork、指针召回、
 *    模型与服务设置（含 SecretStorage 密钥零泄露与就绪自检）、遥测与记忆图谱、归档与恢复
 */
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as vm from 'node:vm';
import * as esbuild from 'esbuild';

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = join(__dirname, '..');

let passed = 0;
function check(name, cond) {
  if (!cond) {
    throw new Error(`[FAIL] 验证失败: ${name}`);
  }
  passed += 1;
  console.log(`  [PASS] ${name}`);
}

async function loadHtmlFactory(relPath, exportName) {
  const built = await esbuild.build({
    entryPoints: [join(root, relPath)],
    bundle: true,
    format: 'iife',
    globalName: '__mod__',
    platform: 'browser',
    write: false,
    loader: { '.ts': 'ts' },
  });
  const js = built.outputFiles[0].text;
  const mod = {};
  return new Function('__mod__', `${js}\nreturn __mod__.${exportName};`)(mod);
}

// ---------- 极简 DOM Shim（支持 closest 事件委托） ----------

function tokenizeHtml(htmlStr) {
  const tokens = [];
  const re = /<(\/?)([a-zA-Z][\w-]*)((?:\s+[\w:-]+(?:="[^"]*")?)*)\s*(\/?)>|([^<]+)/g;
  let m;
  while ((m = re.exec(htmlStr)) !== null) {
    if (m[2]) {
      const isClose = m[1] === '/';
      const attrs = {};
      if (!isClose) {
        const attrRe = /([\w:-]+)(?:="([^"]*)")?/g;
        let am;
        while ((am = attrRe.exec(m[3] || '')) !== null) {
          attrs[am[1]] = am[2] ?? '';
        }
      }
      tokens.push({ tag: m[2], isClose, attrs, selfClose: m[4] === '/' });
    } else if (m[5]) {
      tokens.push({ text: m[5] });
    }
  }
  return tokens;
}

const VOID_TAGS = new Set(['input', 'br', 'hr', 'img', 'meta', 'link', 'path', 'circle', 'rect']);

class ShimElement {
  constructor(tag) {
    this.tagName = tag.toUpperCase();
    this.children = [];
    this.parentNode = null;
    this._listeners = {};
    this._attrs = {};
    this._classes = new Set();
    this.style = { display: '', height: '' };
    this.value = '';
    this.type = '';
    this.checked = false;
    this.disabled = false;
    this.scrollTop = 0;
    this.scrollHeight = 44;
    this._innerHTML = '';
    this._innerText = '';
  }

  get id() { return this._attrs.id ?? ''; }
  set id(v) { this._attrs.id = v; }
  get className() { return Array.from(this._classes).join(' '); }
  set className(v) {
    this._classes = new Set(String(v).split(/\s+/).filter(Boolean));
  }
  get classList() {
    const self = this;
    return {
      add: (...cs) => cs.forEach(c => self._classes.add(c)),
      remove: (...cs) => cs.forEach(c => self._classes.delete(c)),
      contains: c => self._classes.has(c),
    };
  }
  get innerHTML() { return this._innerHTML; }
  set innerHTML(v) {
    this._innerHTML = String(v);
    this.children = [];
    const stack = [this];
    for (const tok of tokenizeHtml(this._innerHTML)) {
      const parent = stack[stack.length - 1] || this;
      if (tok.tag) {
        const lower = tok.tag.toLowerCase();
        if (tok.isClose) {
          if (stack.length > 1) stack.pop();
          continue;
        }
        const el = new ShimElement(tok.tag);
        for (const [k, val] of Object.entries(tok.attrs)) {
          if (k === 'id') el.id = val;
          else if (k === 'class') el.className = val;
          else if (k === 'value') el.value = val;
          else if (k === 'type') el.type = val;
          else el._attrs[k] = val;
        }
        el.parentNode = parent;
        parent.children.push(el);
        if (!tok.selfClose && !VOID_TAGS.has(lower)) {
          stack.push(el);
        }
      } else if (tok.text && parent !== this) {
        parent._innerText += tok.text;
      }
    }
  }
  get innerText() { return this._innerText; }
  set innerText(v) { this._innerText = String(v); }
  setAttribute(k, v) { this._attrs[k] = String(v); }
  getAttribute(k) { return this._attrs[k] ?? null; }
  appendChild(child) {
    child.parentNode = this;
    this.children.push(child);
    return child;
  }
  removeChild(child) {
    const idx = this.children.indexOf(child);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      child.parentNode = null;
    }
    return child;
  }
  remove() {
    if (this.parentNode && typeof this.parentNode.removeChild === 'function') {
      this.parentNode.removeChild(this);
    }
  }
  addEventListener(type, handler) {
    (this._listeners[type] ??= []).push(handler);
  }
  matches(selector) {
    const attrEq = selector.match(/^\[([\w-]+)="([^"]*)"\]$/);
    if (attrEq) return this.getAttribute(attrEq[1]) === attrEq[2];
    const attrOnly = selector.match(/^\[([\w-]+)\]$/);
    if (attrOnly) return this.getAttribute(attrOnly[1]) !== null;
    if (selector.startsWith('.')) return this._classes.has(selector.slice(1));
    if (selector.startsWith('#')) return this.id === selector.slice(1);
    return this.tagName.toLowerCase() === selector.toLowerCase();
  }
  closest(selector) {
    let cur = this;
    while (cur) {
      if (typeof cur.matches === 'function' && cur.matches(selector)) return cur;
      cur = cur.parentNode;
    }
    return null;
  }
  querySelector(selector) {
    for (const child of this.children) {
      if (child.matches(selector)) return child;
      const found = child.querySelector(selector);
      if (found) return found;
    }
    return null;
  }
  querySelectorAll(selector, acc = []) {
    for (const child of this.children) {
      if (child.matches(selector)) acc.push(child);
      child.querySelectorAll(selector, acc);
    }
    return acc;
  }
  dispatch(type, event = {}) {
    const ev = {
      preventDefault() {},
      stopPropagation() {},
      target: this,
      currentTarget: this,
      ...event,
    };
    // 向上冒泡以支持容器级事件委托
    let cur = this;
    while (cur) {
      ev.currentTarget = cur;
      for (const h of cur._listeners[type] ?? []) {
        h(ev);
      }
      cur = cur.parentNode;
    }
  }
  click() { this.dispatch('click'); }
  keydown(event) { this.dispatch('keydown', event); }
}

function createWebviewHarness(html, filename) {
  const scriptMatch = html.match(/<script\b[^>]*>([\s\S]*?)<\/script>/);
  if (!scriptMatch) throw new Error(`${filename} 未找到 <script> 区块`);
  const script = scriptMatch[1];

  const byId = new Map();
  const staticTagRe = /<([a-zA-Z][\w-]*)\b([^>]*)>/g;
  let m;
  while ((m = staticTagRe.exec(html.slice(0, scriptMatch.index))) !== null) {
    const attrs = m[2];
    const idm = attrs.match(/\sid="([\w-]+)"/);
    if (!idm) continue;
    const el = new ShimElement(m[1]);
    el.id = idm[1];
    const typem = attrs.match(/\stype="([^"]*)"/);
    if (typem) el.type = typem[1];
    const valm = attrs.match(/\svalue="([^"]*)"/);
    if (valm) el.value = valm[1];
    const tabm = attrs.match(/\stabindex="([^"]*)"/);
    if (tabm) el.setAttribute('tabindex', tabm[1]);
    byId.set(el.id, el);
  }

  // 解析静态 <select> 中的默认选中 <option>
  const selectRe = /<select\b[^>]*\sid="([\w-]+)"[^>]*>([\s\S]*?)<\/select>/g;
  let sm;
  while ((sm = selectRe.exec(html.slice(0, scriptMatch.index))) !== null) {
    const el = byId.get(sm[1]);
    if (!el) continue;
    const selOpt = sm[2].match(/<option\b[^>]*value="([^"]*)"[^>]*selected/) || sm[2].match(/<option\b[^>]*value="([^"]*)"/);
    if (selOpt) el.value = selOpt[1];
  }

  const documentShim = {
    _byId: byId,
    body: new ShimElement('body'),
    getElementById(id) {
      return byId.get(id) ?? null;
    },
    createElement(tag) {
      return new ShimElement(tag);
    },
  };

  const postedMessages = [];
  const vscodeApi = {
    postMessage(msg) {
      postedMessages.push(JSON.parse(JSON.stringify(msg)));
    },
    getState: () => ({}),
    setState: () => {},
  };

  const windowListeners = { message: [] };
  const windowShim = {
    addEventListener(type, handler) {
      (windowListeners[type] ??= []).push(handler);
    },
  };

  const sandbox = {
    document: documentShim,
    window: windowShim,
    acquireVsCodeApi: () => vscodeApi,
    Date,
    Math,
    JSON,
    console,
    parseInt,
    parseFloat,
    isNaN,
    Number,
    String,
    Object,
    Array,
    RegExp,
    Set,
    Map,
  };

  vm.createContext(sandbox);
  vm.runInContext(script, sandbox, { filename });

  return {
    doc: documentShim,
    postedMessages,
    postToWebview(msg) {
      for (const h of windowListeners.message) {
        h({ data: JSON.parse(JSON.stringify(msg)) });
      }
    },
    lastPosted: () => postedMessages[postedMessages.length - 1],
    posted: (command) => [...postedMessages].reverse().find(x => x.command === command),
  };
}

// ---------- 1. 编译加载双域 HTML ----------

const getChatSidebarHtml = await loadHtmlFactory('src/chatSidebarHtml.ts', 'getChatSidebarHtml');
const getDashboardHtml = await loadHtmlFactory('src/dashboardHtml.ts', 'getDashboardHtml');

const sidebarHtml = getChatSidebarHtml();
const dashboardHtml = getDashboardHtml('meta');

console.log('=== 1. 静态合规与零 Emoji 校验 ===');
const EMOJI_RE = /\p{Extended_Pictographic}/u;

for (const [label, html] of [
  ['chatSidebarHtml', sidebarHtml],
  ['dashboardHtml', dashboardHtml],
]) {
  check(`${label} 使用正确大小写 acquireVsCodeApi()`, html.includes('acquireVsCodeApi()') && !html.includes('acquireVscodeApi'));
  const htmlMarkupOnly = html.slice(0, html.search(/<script\b/));
  check(`${label} 静态 HTML 零内联 on* 事件属性`, !/\son[a-z]+\s*=/i.test(htmlMarkupOnly));
  check(`${label} 全部模板零内联 onclick/onchange/oninput`, !/\son(click|change|input|keydown|submit)\s*=/i.test(html));
  check(`${label} 禁用浏览器 alert/confirm/prompt`, !/\b(alert|confirm|prompt)\s*\(/.test(html));
  check(`${label} 零彩色 Unicode Emoji`, !EMOJI_RE.test(html));
}

// 源码、测试、脚本与 package.json 同样断言零彩色 Unicode Emoji
for (const dirName of ['src', 'tests', 'scripts']) {
  const dirPath = join(root, dirName);
  const files = readdirSync(dirPath).filter(f => /\.(ts|mjs|js)$/.test(f));
  for (const file of files) {
    const content = readFileSync(join(dirPath, file), 'utf8');
    check(`${dirName}/${file} 零彩色 Unicode Emoji`, !EMOJI_RE.test(content));
  }
}
const pkgRaw = readFileSync(join(root, 'package.json'), 'utf8');
const pkg = JSON.parse(pkgRaw);
check('package.json 零彩色 Unicode Emoji', !EMOJI_RE.test(pkgRaw));
check('package.json 版本号为 2.0.0', pkg.version === '2.0.0');
{
  const dashNonceMatch = dashboardHtml.match(/script-src 'nonce-([^']+)'/);
  const dashScriptNonce = dashboardHtml.match(/<script nonce="([^"]+)">/);
  check('dashboardHtml 注入 nonce CSP 且脚本携带同一 nonce', Boolean(dashNonceMatch && dashScriptNonce && dashNonceMatch[1] === dashScriptNonce[1]));
}
check('package.json Activity Bar 视图为 webview (uniagents.chatView)', pkg.contributes?.views?.uniagents?.[0]?.type === 'webview' && pkg.contributes?.views?.uniagents?.[0]?.id === 'uniagents.chatView');
{
  const cmdIcons = new Map((pkg.contributes?.commands ?? []).map(c => [c.command, c.icon]));
  const viewTitle = pkg.contributes?.menus?.['view/title'] ?? [];
  check('view/title 所有命令均配置 codicon 图标', viewTitle.length > 0 && viewTitle.every(m => /^\$\([a-z0-9-]+\)$/.test(String(cmdIcons.get(m.command) || ''))));
}
const bundlePath = join(root, 'out', 'src', 'extension.js');
try {
  const bundleContent = readFileSync(bundlePath, 'utf8');
  check('out/src/extension.js 零 @uni/* 运行时 require', !/require\(["']@uni\//.test(bundleContent));
} catch {
  // 未构建 bundle 时跳过
}

// ---------- 2. 侧边栏对话视图（chatSidebarHtml） ----------

console.log('\n=== 2. Activity Bar 侧边栏专注对话视图验证 ===');
const sidebar = createWebviewHarness(sidebarHtml, 'chat-sidebar-webview.js');
check('侧边栏初始化发出 ready', sidebar.posted('ready') !== undefined);

// 空态引导与快捷起步提示
const emptyList = sidebar.doc.getElementById('chatMessageList');
const starterBtns = emptyList.querySelectorAll('[data-starter-prompt]');
check('空会话渲染 3 个快捷起步提示按钮', starterBtns.length === 3);
starterBtns[0].click();
check('点击快捷提示发出 chatStarterPrompt', sidebar.lastPosted()?.command === 'chatStarterPrompt' && sidebar.lastPosted()?.content === '总结当前项目架构并列出核心模块');

// 离线态与一键重连
sidebar.postToWebview({
  type: 'metaState',
  online: false,
  serverUrl: 'http://127.0.0.1:7800',
  slots: [],
  selectedSlotId: null,
  selectedSlotDetail: null,
});
check('离线时展示 UniEngine Server 离线提示横幅', sidebar.doc.getElementById('chatOfflineBanner').style.display === 'flex');
check('离线时禁用发送按钮', sidebar.doc.getElementById('btnChatSend').disabled === true);
sidebar.doc.getElementById('btnChatReconnect').click();
check('点击重新连接发出 reconnectServer', sidebar.lastPosted()?.command === 'reconnectServer');

// 在线态 Slot + 富消息流 + 折叠步骤 + ptr 召回
const sharedMetaFixture = {
  online: true,
  serverUrl: 'http://127.0.0.1:7800',
  slots: [
    {
      slot: {
        slotId: 'slot_root', name: 'Root Coordinator', activeEpochId: 'ep_2', status: 'IDLE',
        restartPolicy: { strategy: 'one_for_one', maxRestarts: 2, windowMs: 60000 },
        restartTimestamps: [], mailbox: [],
      },
      activeEpoch: {
        epochId: 'ep_2', slotId: 'slot_root', epochNumber: 2, archived: false,
        spec: {
          model: { provider: 'deepseek', modelId: 'deepseek-reasoner', thinking: 'high' },
          env: { skills: ['union-micro-kernel'], plugins: ['uniagents-meta'], mcpServers: ['uni-mcp'], tools: ['vault_read', 'ptc_execute'] },
        },
        messages: [],
      },
      epochCount: 2, archivedEpochCount: 1, childSlotIds: ['slot_child'],
    },
    {
      slot: {
        slotId: 'slot_child', name: 'Child Worker', parentSlotId: 'slot_root', activeEpochId: 'ep_c1', status: 'CRASHED',
        restartPolicy: { strategy: 'one_for_one', maxRestarts: 2, windowMs: 60000 },
        restartTimestamps: [Date.now() - 1000, Date.now() - 500], mailbox: [],
      },
      activeEpoch: {
        epochId: 'ep_c1', slotId: 'slot_child', epochNumber: 1, archived: false,
        spec: {
          model: { provider: 'deepseek', modelId: 'deepseek-chat', thinking: 'medium' },
          env: { skills: [], plugins: [], mcpServers: [], tools: [] },
        },
        messages: [],
      },
      epochCount: 1, archivedEpochCount: 0, childSlotIds: [],
    },
  ],
  selectedSlotId: 'slot_root',
  selectedSlotDetail: {
    slot: {
      slotId: 'slot_root', name: 'Root Coordinator', activeEpochId: 'ep_2', status: 'IDLE',
      restartPolicy: { strategy: 'one_for_one', maxRestarts: 2, windowMs: 60000 },
      restartTimestamps: [], mailbox: [],
    },
    activeEpoch: {
      epochId: 'ep_2', slotId: 'slot_root', epochNumber: 2, archived: false,
      supersedesEpochId: 'ep_1', compactStrategy: 'pointer_fold', compactSummary: '折叠 3 条历史消息',
      preservedPointers: ['ptr:01TESTCHUNK0000000000000001'],
      spec: {
        model: { provider: 'deepseek', modelId: 'deepseek-reasoner', thinking: 'high' },
        env: { skills: ['union-micro-kernel'], plugins: ['uniagents-meta'], mcpServers: ['uni-mcp'], tools: ['vault_read', 'ptc_execute'] },
      },
      messages: [
        { id: 'm1', role: 'system', step: 'seed', content: '[SeedContext · pointer_fold] ptr:01TESTCHUNK0000000000000001', pointerIds: ['ptr:01TESTCHUNK0000000000000001'], timestamp: 1700000001000 },
        { id: 'm2', role: 'user', urgency: 'step', content: '请检查 <script>window.__xss=1</script> 安全问题', timestamp: 1700000002000 },
        { id: 'm3', role: 'thinking', step: 'plan', content: '先分析输入转义逻辑', timestamp: 1700000003000 },
        { id: 'm4', role: 'tool', step: 'vault_read', content: '读取 src/chatSidebarHtml.ts', timestamp: 1700000004000 },
        { id: 'm5', role: 'assistant', content: '已完成处理 `escapeHtml` 与\n```ts\nconst safe = true;\n```', timestamp: 1700000005000 },
        { id: 'm6', role: 'exit', step: 'supervision', content: 'EXIT(childSlotId=slot_child, reason=oom)', timestamp: 1700000006000 },
      ],
    },
    archivedEpochs: [
      {
        epochId: 'ep_1', slotId: 'slot_root', epochNumber: 1, archived: true,
        spec: { model: { provider: 'deepseek', modelId: 'deepseek-chat', thinking: 'medium' }, env: { skills: [], plugins: [], mcpServers: [], tools: ['vault_read'] } },
        messages: [{ id: 'm0', role: 'user', content: '旧纪元任务', timestamp: 1700000000000 }],
      },
    ],
    allEpochs: [
      {
        epochId: 'ep_1', slotId: 'slot_root', epochNumber: 1, archived: true,
        spec: { model: { provider: 'deepseek', modelId: 'deepseek-chat', thinking: 'medium' }, env: { skills: [], plugins: [], mcpServers: [], tools: ['vault_read'] } },
        messages: [{ id: 'm0', role: 'user', content: '旧纪元任务', timestamp: 1700000000000 }],
      },
      {
        epochId: 'ep_2', slotId: 'slot_root', epochNumber: 2, archived: false,
        supersedesEpochId: 'ep_1', compactStrategy: 'pointer_fold', compactSummary: '折叠 3 条历史消息',
        preservedPointers: ['ptr:01TESTCHUNK0000000000000001'],
        spec: {
          model: { provider: 'deepseek', modelId: 'deepseek-reasoner', thinking: 'high' },
          env: { skills: ['union-micro-kernel'], plugins: ['uniagents-meta'], mcpServers: ['uni-mcp'], tools: ['vault_read', 'ptc_execute'] },
        },
        messages: [
          { id: 'm1', role: 'system', step: 'seed', content: '[SeedContext · pointer_fold] ptr:01TESTCHUNK0000000000000001', pointerIds: ['ptr:01TESTCHUNK0000000000000001'], timestamp: 1700000001000 },
          { id: 'm6', role: 'exit', step: 'supervision', content: 'EXIT(childSlotId=slot_child, reason=oom)', timestamp: 1700000006000 },
        ],
      },
    ],
    supervisionEvents: [
      { eventId: 'ev_1', slotId: 'slot_child', parentSlotId: 'slot_root', kind: 'EXIT_SIGNAL', summary: '已向父进程投递 EXIT', timestamp: 1700000006000 },
    ],
    childSlots: [],
  },
  pid0: {
    healthy: false, mode: 'pid0-zero-dep-watchdog', runtimeProfile: 'demo-step-runner',
    dshKernel: {
      engine: 'dsh-micro-kernel',
      dshVersion: '0.1.0',
      activeSlot: 'slot-a',
      profile: 'union-micro-kernel',
      dshHome: '/tmp/dsh',
      healthy: true,
      slots: {
        'slot-a': { slot: 'slot-a', healthy: true, version: '0.1.0', probedAt: 1700000007000 },
        'slot-b': { slot: 'slot-b', healthy: true, version: '0.1.0', probedAt: 1700000007000 },
      },
      lastProbeAt: 1700000007000,
    },
    totalSlots: 2, activeSlots: 0, idleSlots: 1, crashedSlots: 1, terminatedSlots: 0,
    totalEpochs: 3, crashedSlotIds: ['slot_child'], supervisionTree: [], recentEvents: [], checkedAt: 1700000007000,
  },
};

sidebar.postToWebview({ type: 'metaState', ...sharedMetaFixture });
check('在线态隐藏离线横幅', sidebar.doc.getElementById('chatOfflineBanner').style.display === 'none');
check('Slot 下拉包含父子节点与缩进', sidebar.doc.getElementById('chatSlotSelect').innerHTML.includes('└─ Child Worker') && sidebar.doc.getElementById('chatSlotSelect').value === 'slot_root');
check('已移除侧边栏重复头栏按钮与内联操作按钮/下拉框', [
  'btnChatNewSlot',
  'btnChatOpenMeta',
  'btnChatOpenSettings',
  'chatSpecBar',
  'chatUrgencySelect',
  'btnChatModelPill',
  'btnChatQuickCompact',
  'btnChatQuickFork',
  'btnChatStop',
].every(id => sidebar.doc.getElementById(id) === null));
check('会话选择器 tooltip 显示模型与 Epoch #2', String(sidebar.doc.getElementById('chatSlotPickerWrap').getAttribute('title') || '').includes('deepseek/deepseek-reasoner') && String(sidebar.doc.getElementById('chatSlotPickerWrap').getAttribute('title') || '').includes('Epoch #2'));
check('侧边栏显示当前激活会话的模型胶囊 (deepseek/deepseek-reasoner)', Boolean(sidebar.doc.getElementById('chatActiveModelChip')) && sidebar.doc.getElementById('chatActiveModelLabel').innerText === 'deepseek/deepseek-reasoner');

// 点击模型胶囊应触发 /model 输入与目录拉取
sidebar.doc.getElementById('chatActiveModelChip').click();
check('点击侧边栏模型胶囊自动填入 /model 并触发目录拉取', sidebar.doc.getElementById('chatInput').value === '/model ' && sidebar.posted('composerCatalog') !== undefined);
sidebar.doc.getElementById('chatInput').value = '';

// 切换模型后 metaState 推送应立即刷新侧边栏模型胶囊
const glmModelFixture = JSON.parse(JSON.stringify(sharedMetaFixture));
glmModelFixture.selectedSlotDetail.activeEpoch.spec.model = { provider: 'zai-coding-cn', modelId: 'glm-4.7', thinking: 'medium' };
sidebar.postToWebview({ type: 'metaState', ...glmModelFixture });
check('切换模型后侧边栏模型胶囊立即刷新为 zai-coding-cn/glm-4.7', sidebar.doc.getElementById('chatActiveModelLabel').innerText === 'zai-coding-cn/glm-4.7');
sidebar.postToWebview({ type: 'metaState', ...sharedMetaFixture });

const sidebarStreamHtml = sidebar.doc.getElementById('chatMessageList').innerHTML;
check('XSS 脚本标签被安全转义', !sidebarStreamHtml.includes('<script>window.__xss') && sidebarStreamHtml.includes('&lt;script&gt;'));
check('思考步骤渲染为独立可折叠 .msg-thinking-card', sidebarStreamHtml.includes('<details class="step-details msg-thinking-card"') && sidebarStreamHtml.includes('先分析输入转义逻辑'));
check('渲染上下文交接卡与 EXIT 监督卡', sidebarStreamHtml.includes('msg-card handover') && sidebarStreamHtml.includes('msg-card exit'));
check('inline code 与 pre 代码块渲染（含复制按钮）', sidebarStreamHtml.includes('<code>escapeHtml</code>') && sidebarStreamHtml.includes('<pre><code>') && sidebarStreamHtml.includes('data-copy-code="1"'));

// 内联思考强度选择器校验：同步 activeEpoch.spec.model.thinking 并在切换时发出 chatSetThinkingLevel
const thinkingSel = sidebar.doc.getElementById('chatThinkingSelect');
check('侧边栏存在思考强度选择器 #chatThinkingSelect 且同步为 high', Boolean(thinkingSel) && thinkingSel.value === 'high');
thinkingSel.value = 'low';
thinkingSel.dispatch('change');
check('切换思考强度发出 chatSetThinkingLevel(low)', sidebar.lastPosted()?.command === 'chatSetThinkingLevel' && sidebar.lastPosted()?.slotId === 'slot_root' && sidebar.lastPosted()?.thinking === 'low');

// Markdown + 离线 LaTeX 数学公式 + 内联 <think> 块提取验证
const mdMathFixture = JSON.parse(JSON.stringify(sharedMetaFixture));
mdMathFixture.selectedSlotDetail.activeEpoch.messages.push({
  id: 'm7',
  role: 'assistant',
  content: '<think>先检查公式与表格</think>\n\n## 结论\n价格 $100，公式 $E = mc^2$ 与\n$$\n\\frac{\\alpha}{\\sqrt{x}}\n$$\n\n| A | B |\n| --- | --- |\n| 1 | 2 |',
  timestamp: 1700000007000,
});
sidebar.postToWebview({ type: 'metaState', ...mdMathFixture });
const mdStreamHtml = sidebar.doc.getElementById('chatMessageList').innerHTML;
check('内联 <think> 块提取为独立 .msg-thinking-card', mdStreamHtml.includes('先检查公式与表格') && mdStreamHtml.includes('msg-thinking-card'));
check('正式回复渲染 Markdown 标题/表格与离线 LaTeX 数学公式（且 $100 不误触）',
  mdStreamHtml.includes('<h2 class="md-h2">结论</h2>') &&
  mdStreamHtml.includes('<table class="md-table">') &&
  mdStreamHtml.includes('价格 $100') &&
  mdStreamHtml.includes('class="math-inline"') &&
  mdStreamHtml.includes('class="math-block"') &&
  mdStreamHtml.includes('class="math-frac"')
);
sidebar.postToWebview({ type: 'metaState', ...sharedMetaFixture });

// Pointer 召回点击测试
const sidebarPtrBtn = sidebar.doc.getElementById('chatMessageList').querySelector('[data-pointer-id]');
check('侧边栏存在 ptr:... 内联召回胶囊', Boolean(sidebarPtrBtn));
sidebarPtrBtn.click();
check('点击 ptr 胶囊发出 metaDecomposePointer', sidebar.lastPosted()?.command === 'metaDecomposePointer' && sidebar.lastPosted()?.pointerId === 'ptr:01TESTCHUNK0000000000000001');
sidebar.postToWebview({
  type: 'metaPointerDecomposeResult',
  pointerId: 'ptr:01TESTCHUNK0000000000000001',
  result: { root: { kind: 'chat_chunk' }, members: [{ node: { props: { role: 'user', content: '历史首轮消息' } } }] },
});
check('Pointer 召回结果渲染到预览区', sidebar.doc.getElementById('chatPointerPreview').style.display === 'block' && sidebar.doc.getElementById('chatPointerPreviewBody').innerText.includes('历史首轮消息'));

// 输入发送 + IME 守卫 + Shift+Enter
const chatInput = sidebar.doc.getElementById('chatInput');

chatInput.value = 'IME 组合期间不发送';
chatInput.keydown({ key: 'Enter', shiftKey: false, isComposing: true, keyCode: 13 });
check('IME isComposing=true 阻止 Enter 发送', sidebar.lastPosted()?.content !== 'IME 组合期间不发送');

chatInput.value = 'IME keyCode 229 不发送';
chatInput.keydown({ key: 'Enter', shiftKey: false, isComposing: false, keyCode: 229 });
check('IME keyCode=229 阻止 Enter 发送', sidebar.lastPosted()?.content !== 'IME keyCode 229 不发送');

chatInput.value = 'Shift+Enter 换行不发送';
chatInput.keydown({ key: 'Enter', shiftKey: true, isComposing: false, keyCode: 13 });
check('Shift+Enter 不发送', sidebar.lastPosted()?.content !== 'Shift+Enter 换行不发送');

chatInput.value = '侧边栏步末插队消息';
chatInput.keydown({ key: 'Enter', shiftKey: false, isComposing: false, keyCode: 13 });
check('Enter 按 step 紧急度发出 metaDeliver', sidebar.lastPosted()?.command === 'metaDeliver' && sidebar.lastPosted()?.slotId === 'slot_root' && sidebar.lastPosted()?.urgency === 'step' && sidebar.lastPosted()?.content === '侧边栏步末插队消息');

// RUNNING 态：保留并启用发送按钮支持插队，输入框蓝色呼吸灯边框，停止与打断通过 /stop /interrupt 命令执行
const composerBox = sidebar.doc.getElementById('chatComposerBox');
check('IDLE 时输入框容器 #chatComposerBox 存在、无 is-running 呼吸态，且 CSS 定义 composerBorderBreathe 与 prefers-reduced-motion',
  Boolean(composerBox) &&
  !composerBox.classList.contains('is-running') &&
  sidebarHtml.includes('@keyframes composerBorderBreathe') &&
  sidebarHtml.includes('prefers-reduced-motion: reduce')
);
const runningFixture = JSON.parse(JSON.stringify(sharedMetaFixture));
runningFixture.selectedSlotDetail.slot.status = 'RUNNING';
sidebar.postToWebview({ type: 'metaState', ...runningFixture });
check('RUNNING 时输入框容器添加 .is-running 触发蓝色呼吸灯边框', composerBox.classList.contains('is-running'));
check('RUNNING 时保留并启用发送按钮支持插队', sidebar.doc.getElementById('btnChatSend').disabled === false && sidebar.doc.getElementById('btnChatSend').innerText === '插队');
chatInput.value = '/stop immediate';
sidebar.doc.getElementById('btnChatSend').click();
check('RUNNING 时 /stop immediate 发出 metaStop(immediate)', sidebar.lastPosted()?.command === 'metaStop' && sidebar.lastPosted()?.urgency === 'immediate' && sidebar.lastPosted()?.slotId === 'slot_root');
chatInput.value = '/interrupt 运行中立刻打断任务';
sidebar.doc.getElementById('btnChatSend').click();
check('RUNNING 时 /interrupt 发出 metaDeliver(immediate)', sidebar.lastPosted()?.command === 'metaDeliver' && sidebar.lastPosted()?.urgency === 'immediate' && sidebar.lastPosted()?.content === '运行中立刻打断任务');
sidebar.postToWebview({ type: 'metaState', ...sharedMetaFixture });
check('恢复 IDLE 时输入框容器移除 .is-running 恢复常亮蓝框', !composerBox.classList.contains('is-running'));

// 侧边栏重命名按钮与双击标签重命名验证
const btnRenameActive = sidebar.doc.getElementById('btnRenameActiveSlot');
check('侧边栏存在重命名按钮 #btnRenameActiveSlot 且在选中会话时启用', Boolean(btnRenameActive) && btnRenameActive.disabled === false);
btnRenameActive.click();
check('点击侧边栏重命名按钮发出 promptRenameSlot(slot_root)',
  sidebar.lastPosted()?.command === 'promptRenameSlot' &&
  sidebar.lastPosted()?.slotId === 'slot_root'
);

// 侧边栏多激活会话标签条与严格激活/静默隔离验证
sidebar.postToWebview({
  type: 'metaState',
  ...sharedMetaFixture,
  connectedSlotIds: ['slot_root', 'slot_child'],
});
const activeTabsEl = sidebar.doc.getElementById('chatActiveTabs');
check('侧边栏渲染多激活会话标签条（2 个同时激活会话）',
  Boolean(activeTabsEl) &&
  activeTabsEl.style.display === 'flex' &&
  activeTabsEl.innerHTML.includes('Root Coordinator') &&
  activeTabsEl.innerHTML.includes('Child Worker') &&
  activeTabsEl.querySelectorAll('[data-activate-tab]').length === 2
);
activeTabsEl.querySelector('[data-activate-tab="slot_root"]').dispatch('dblclick');
check('双击侧边栏激活标签发出 promptRenameSlot(slot_root)',
  sidebar.lastPosted()?.command === 'promptRenameSlot' &&
  sidebar.lastPosted()?.slotId === 'slot_root'
);
// 严格隔离：仅 slot_root 处于激活态时，即使收到 selectedSlotId=slot_child（静默会话）也不得越权切入侧边栏
sidebar.postToWebview({
  type: 'metaState',
  ...sharedMetaFixture,
  connectedSlotIds: ['slot_root'],
  selectedSlotId: 'slot_child',
});
check('严格激活/静默隔离：未激活的静默会话不会越权接管侧边栏',
  sidebar.doc.getElementById('chatSlotSelect').value === 'slot_root' &&
  activeTabsEl.querySelectorAll('[data-activate-tab]').length === 1 &&
  Boolean(activeTabsEl.querySelector('[data-activate-tab="slot_root"]'))
);
// 恢复 2 个激活标签继续测试点击与断开
sidebar.postToWebview({
  type: 'metaState',
  ...sharedMetaFixture,
  connectedSlotIds: ['slot_root', 'slot_child'],
});
activeTabsEl.querySelector('[data-activate-tab="slot_child"]').click();
check('点击侧边栏激活标签发出 metaSelectSlot(slot_child)', sidebar.lastPosted()?.command === 'metaSelectSlot' && sidebar.lastPosted()?.slotId === 'slot_child');
activeTabsEl.querySelector('[data-disconnect-slot="slot_child"]').click();
check('点击侧边栏标签 × 发出 disconnectSlotFromSidebar(slot_child)', sidebar.lastPosted()?.command === 'disconnectSlotFromSidebar' && sidebar.lastPosted()?.slotId === 'slot_child');

// Slot 下拉切换
const slotSel = sidebar.doc.getElementById('chatSlotSelect');
slotSel.value = 'slot_child';
slotSel.dispatch('change');
check('下拉切换 Slot 发出 metaSelectSlot', sidebar.lastPosted()?.command === 'metaSelectSlot' && sidebar.lastPosted()?.slotId === 'slot_child');

// ---------- 2b. 侧边栏顶部行为甘特图 + 结构化输入语法（/ @ $） ----------

console.log('\n=== 2b. 侧边栏行为甘特图与结构化输入语法验证 ===');
check('侧边栏注入 nonce CSP 且脚本携带同一 nonce', (() => {
  const metaM = sidebarHtml.match(/script-src 'nonce-([A-Za-z0-9]+)'/);
  return Boolean(metaM) && sidebarHtml.includes('<script nonce="' + metaM[1] + '">') && sidebarHtml.includes("default-src 'none'");
})());
{
  const minified = await esbuild.build({
    entryPoints: [join(root, 'src/chatSidebarHtml.ts')],
    bundle: true, format: 'iife', globalName: '__mod__', platform: 'browser', write: false, minify: true,
    loader: { '.ts': 'ts' },
  });
  const factory = new Function('__mod__', `${minified.outputFiles[0].text}\nreturn __mod__.getChatSidebarHtml;`)({});
  const minHtml = factory('NONCE123', 'vscode-resource:');
  const minScript = minHtml.match(/<script\b[^>]*>([\s\S]*?)<\/script>/)[1];
  let parsed = true;
  try { new vm.Script(minScript); } catch { parsed = false; }
  check('压缩打包后注入的 Webview 脚本（含 toString 工具工厂）语法可解析', parsed);
  const minHarness = createWebviewHarness(minHtml, 'chat-sidebar-min.js');
  check('压缩打包脚本可在 Webview 沙箱内运行并发出 ready', minHarness.posted('ready') !== undefined);
}

const sb = createWebviewHarness(sidebarHtml, 'chat-sidebar-structured.js');
sb.postToWebview({ type: 'metaState', ...sharedMetaFixture });
const ganttPanel = sb.doc.getElementById('chatGanttPanel');
const ganttChartEl = sb.doc.getElementById('chatGanttChart');
check('选中会话后顶部显示行为甘特图', ganttPanel.style.display === 'block');
check('甘特图由消息时间戳推导出推理/工具/上下文条形', ganttChartEl.innerHTML.includes('g-bar reasoning') && ganttChartEl.innerHTML.includes('g-bar tool') && ganttChartEl.innerHTML.includes('g-bar context'));
check('甘特图绘制轮次分界线', ganttChartEl.innerHTML.includes('class="g-turn"'));
check('甘特图摘要显示段数与跨度', /\d+ 段/.test(sb.doc.getElementById('chatGanttSummary').innerText));
check('IDLE 会话无进行中起点标记', !ganttChartEl.innerHTML.includes('g-live'));

const toolBarEl = ganttChartEl.querySelector('[data-gantt-msg="m4"]');
check('工具条形可映射到对应消息步骤', Boolean(toolBarEl));
toolBarEl.dispatch('mouseover');
const tipEl = sb.doc.getElementById('chatGanttTip');
check('悬停条形显示标签与耗时提示', tipEl.style.display === 'block' && tipEl.innerText.includes('vault_read') && tipEl.innerText.includes('1.0s'));
toolBarEl.click();
const stepEl = sb.doc.getElementById('chatMessageList').querySelector('[data-msg-id="m4"]');
check('点击条形定位并展开对应步骤', Boolean(stepEl) && stepEl.open === true && stepEl.classList.contains('msg-flash'));

// 相同 metaState 重复到达时不得销毁/重绘消息列表与下拉框（防闪烁与保留展开态）
const slotSelectRef = sb.doc.getElementById('chatSlotSelect');
const msgListRef = sb.doc.getElementById('chatMessageList');
const prevFirstMsgChild = msgListRef.children[0];
const prevFirstOptChild = slotSelectRef.children[0];
sb.postToWebview({ type: 'metaState', ...sharedMetaFixture });
check('相同 metaState 重复到达时跳过消息列表与下拉框 DOM 重绘',
  msgListRef.children[0] === prevFirstMsgChild &&
  slotSelectRef.children[0] === prevFirstOptChild &&
  sb.doc.getElementById('chatMessageList').querySelector('[data-msg-id="m4"]').open === true
);

const runningGantt = JSON.parse(JSON.stringify(sharedMetaFixture));
runningGantt.selectedSlotDetail.slot.status = 'RUNNING';
sb.postToWebview({ type: 'metaState', ...runningGantt });
check('RUNNING 时仅绘制进行中起点标记', ganttChartEl.innerHTML.includes('g-live') && sb.doc.getElementById('chatGanttSummary').innerText.includes('运行中'));
const liveEl = ganttChartEl.querySelector('[data-gantt-live]');
liveEl.dispatch('mouseover');
check('进行中标记提示只显示开始时间（无臆造耗时）', tipEl.innerText.includes('开始于') && !/\d+(ms|s)\b/.test(tipEl.innerText.replace(/\d{2}:\d{2}:\d{2}/, '')));

sb.postToWebview({
  type: 'sidebarTelemetry',
  sessions: [{ agentId: 'slot_root', displayName: 'Root Coordinator', status: 'running', ganttSpans: [
    { track: 'reasoning', label: '推理轮次 #1', startMs: 1700000002100, endMs: 1700000003000, details: { usage: { input: 30, output: 12 } } },
    { track: 'tool', label: 'vault_read', startMs: 1700000003100, endMs: 1700000004000 },
    { track: 'tool', label: 'ptc_execute', startMs: 1700000005500 },
  ] }],
});
check('遥测跨度优先作为甘特数据源', sb.doc.getElementById('chatGanttSummary').getAttribute('title') === '来源：遥测跨度');
const teleBar = ganttChartEl.querySelector('[data-gantt-bar="0"]');
teleBar.dispatch('mouseover');
check('遥测条形提示包含 tokens', tipEl.innerText.includes('42 tokens'));
check('遥测进行中跨度只绘制起点标记', ganttChartEl.querySelectorAll('[data-gantt-live]').length >= 1);

sb.doc.getElementById('btnChatGanttToggle').click();
check('甘特图可折叠', ganttPanel.className.includes('collapsed') && sb.doc.getElementById('btnChatGanttToggle').getAttribute('aria-expanded') === 'false');
sb.doc.getElementById('btnChatGanttToggle').click();
check('甘特图可再次展开', !ganttPanel.className.includes('collapsed'));
sb.doc.getElementById('btnChatGanttModeSteps').click();
check('侧边栏甘特支持切换至按执行步数模式', sb.doc.getElementById('btnChatGanttModeSteps').className.includes('active') && ganttChartEl.innerHTML.includes('#1'));
sb.doc.getElementById('btnChatGanttModeTime').click();
check('侧边栏甘特可切回按时间长度模式', sb.doc.getElementById('btnChatGanttModeTime').className.includes('active'));

sb.postToWebview({ type: 'metaState', ...sharedMetaFixture });
const sbInput = sb.doc.getElementById('chatInput');
const sbPopup = sb.doc.getElementById('chatComposerPopup');
function typeInto(text) {
  sbInput.value = text;
  sbInput.dispatch('input');
}
function press(key, extra = {}) {
  sbInput.keydown({ key, shiftKey: false, isComposing: false, keyCode: key === 'Enter' ? 13 : 0, ...extra });
}

typeInto('/');
check('输入 / 打开命令候选弹层', sbPopup.style.display === 'block' && sbPopup.innerHTML.includes('/fork') && sbPopup.innerHTML.includes('/preset'));
check('首个候选默认高亮', sbPopup.querySelectorAll('.active').length === 1 && sbPopup.querySelector('[data-cp-index="0"]').classList.contains('active'));
press('ArrowDown');
check('ArrowDown 移动高亮', sbPopup.querySelector('[data-cp-index="1"]').classList.contains('active'));
press('ArrowUp');
check('ArrowUp 移回高亮', sbPopup.querySelector('[data-cp-index="0"]').classList.contains('active'));
press('Escape');
check('Esc 关闭弹层', sbPopup.style.display === 'none');

typeInto('/fo');
check('命令候选按查询过滤', sbPopup.innerHTML.includes('/fork') && !sbPopup.innerHTML.includes('/clear'));
const beforeForkCount = sb.postedMessages.length;
press('Enter');
check('弹层打开时 Enter 接受候选而非发送', sbInput.value === '/fork ' && sb.postedMessages.length === beforeForkCount && sbPopup.style.display === 'none');
check('命令 token 在叠加层高亮', sb.doc.getElementById('chatInputHighlight').innerHTML.includes('tok tok-command'));
press('Enter');
check('/fork 派发 metaQuickFork', sb.lastPosted()?.command === 'metaQuickFork' && sb.lastPosted()?.sourceId === 'slot_root' && sbInput.value === '');

typeInto('/stop ');
check('/stop 参数候选列出停止紧急度', sbPopup.style.display === 'block' && sbPopup.innerHTML.includes('immediate') && sbPopup.innerHTML.includes('turn'));
typeInto('/stop immediate');
press('Enter');
check('/stop immediate 派发 metaStop(immediate)', sb.lastPosted()?.command === 'metaStop' && sb.lastPosted()?.urgency === 'immediate');
typeInto('/compact ');
check('/compact 参数候选列出压缩策略', sbPopup.style.display === 'block' && sbPopup.innerHTML.includes('pointer_fold') && sbPopup.innerHTML.includes('agentic'));
typeInto('/compact agentic');
press('Enter');
check('/compact agentic 派发 metaQuickCompact(agentic)', sb.lastPosted()?.command === 'metaQuickCompact' && sb.lastPosted()?.compactStrategy === 'agentic');
typeInto('/steer 先修复测试');
press('Enter');
check('/steer 派发插队 metaDeliver(step)', sb.lastPosted()?.command === 'metaDeliver' && sb.lastPosted()?.content === '先修复测试' && sb.lastPosted()?.urgency === 'step');
typeInto('/queue 稍后整理文档');
press('Enter');
check('/queue 派发排队 metaDeliver(turn)', sb.lastPosted()?.command === 'metaDeliver' && sb.lastPosted()?.content === '稍后整理文档' && sb.lastPosted()?.urgency === 'turn');
typeInto('/interrupt 立即切换任务');
press('Enter');
check('/interrupt 派发打断 metaDeliver(immediate)', sb.lastPosted()?.command === 'metaDeliver' && sb.lastPosted()?.content === '立即切换任务' && sb.lastPosted()?.urgency === 'immediate');
typeInto('/rename 核心重构会话');
press('Enter');
check('/rename 派发 metaRenameSlot', sb.lastPosted()?.command === 'metaRenameSlot' && sb.lastPosted()?.slotId === 'slot_root' && sb.lastPosted()?.name === '核心重构会话');
typeInto('/new 研究会话 preset:fast model:p1');
press('Enter');
check('/new 派发 metaSpawnSlot（含 presetId 与 modelProfileId）', sb.lastPosted()?.command === 'metaSpawnSlot' && sb.lastPosted()?.name === '研究会话' && sb.lastPosted()?.presetId === 'fast' && sb.lastPosted()?.modelProfileId === 'p1');
typeInto('/resume ');
check('/resume 参数候选列出会话', sbPopup.style.display === 'block' && sbPopup.innerHTML.includes('Child Worker'));
typeInto('/resume');
press('Enter');
check('/resume 打开控制面板 metaops 页', sb.lastPosted()?.command === 'openControlCenter' && sb.lastPosted()?.section === 'metaops');
typeInto('/archive');
press('Enter');
check('/archive 打开归档面板', sb.lastPosted()?.command === 'openControlCenter' && sb.lastPosted()?.section === 'archive');
typeInto('/help');
press('Enter');
check('/help 展示语法帮助', sb.doc.getElementById('chatPointerPreview').style.display === 'block' && sb.doc.getElementById('chatPointerPreviewBody').innerText.includes('/preset') && sb.doc.getElementById('chatPointerPreviewBody').innerText.includes('/compact'));
typeInto('/unknown 原样发送');
press('Enter');
check('未知命令按字面发送', sb.lastPosted()?.command === 'metaDeliver' && sb.lastPosted()?.content === '/unknown 原样发送' && sb.lastPosted()?.references === undefined);

typeInto('/clear');
press('Enter');
check('/clear 仅清空本视图', sb.doc.getElementById('chatMessageList').querySelectorAll('[data-msg-id]').length === 0 && sb.doc.getElementById('chatMessageList').innerHTML.includes('show-history'));
sb.doc.getElementById('chatMessageList').querySelector('[data-action="show-history"]').click();
check('显示历史恢复消息', sb.doc.getElementById('chatMessageList').querySelectorAll('[data-msg-id]').length > 0);

typeInto('$re');
check('$ 触发拉取技能目录', sb.posted('composerCatalog') !== undefined);
check('技能目录未就绪时显示加载占位', sbPopup.innerHTML.includes('加载中'));
sb.postToWebview({ type: 'composerCatalog', skills: [], presets: [], defaultPresetId: null, modelProfiles: [] });
check('技能 RPC 缺失时降级为空分组', sbPopup.innerHTML.includes('暂无可用技能'));
sb.postToWebview({
  type: 'composerCatalog',
  skills: [{ name: 'review', description: '代码审查', source: 'user' }, { name: 'deploy', description: '部署', source: 'builtin' }],
  presets: [{ id: 'fast', name: 'Fast', description: '' }, { id: 'deep', name: 'Deep', description: '' }],
  defaultPresetId: 'fast',
  modelProfiles: [{ id: 'p1', name: 'DeepSeek', provider: 'deepseek', model: 'deepseek-chat' }],
});
check('技能候选按查询排序', sbPopup.innerHTML.includes('$review') && !sbPopup.innerHTML.includes('$deploy'));
press('Tab');
check('Tab 接受技能候选', sbInput.value === '$review ');
check('技能 token 高亮', sb.doc.getElementById('chatInputHighlight').innerHTML.includes('tok tok-skill'));

typeInto('/pre');
press('Enter');
check('/preset 补全后进入预设参数候选', sbInput.value === '/preset ' && sbPopup.style.display === 'block' && sbPopup.innerHTML.includes('Fast') && sbPopup.innerHTML.includes('默认'));
press('ArrowDown');
press('Enter');
check('选择预设填入 id', sbInput.value === '/preset deep ');
press('Enter');
check('/preset <id> 派发 chatApplyPreset', sb.lastPosted()?.command === 'chatApplyPreset' && sb.lastPosted()?.presetId === 'deep' && sb.lastPosted()?.slotId === 'slot_root');
typeInto('/model ');
check('/model 列出模型档案', sbPopup.innerHTML.includes('DeepSeek'));
press('Enter');
press('Enter');
check('/model <profile> 派发 chatApplyModelProfile', sb.lastPosted()?.command === 'chatApplyModelProfile' && sb.lastPosted()?.profileId === 'p1');
typeInto('/new ');
check('/new 参数候选仅列出 preset:<id> 预设（不展示 model: 档案）',
  sbPopup.style.display === 'block' &&
  sbPopup.innerHTML.includes('preset:fast') &&
  !sbPopup.innerHTML.includes('model:p1')
);

typeInto('看看 @chat');
const fileReq = sb.posted('composerFiles');
check('@ 触发工作区文件检索', fileReq !== undefined && fileReq.query === 'chat');
sb.postToWebview({ type: 'composerFiles', requestId: fileReq.requestId, query: 'chat', items: [{ path: 'src/chatSidebarHtml.ts', label: 'chatSidebarHtml.ts', detail: 'src' }] });
check('@ 候选分组显示文件', sbPopup.innerHTML.includes('chatSidebarHtml.ts') && sbPopup.innerHTML.includes('文件'));
press('Enter');
check('接受文件候选插入 @file: token', sbInput.value === '看看 @file:src/chatSidebarHtml.ts ');
check('文件 token 高亮', sb.doc.getElementById('chatInputHighlight').innerHTML.includes('tok tok-file'));
sbInput.value += '和 @Child';
sbInput.dispatch('input');
check('@ 候选分组显示监督树会话', sbPopup.innerHTML.includes('Child Worker') && sbPopup.innerHTML.includes('会话'));
press('Enter');
check('接受会话候选插入带引号的 @agent: token', sbInput.value.endsWith('@agent:"Child Worker" '));
press('Enter');
const refMsg = sb.lastPosted();
check('发送时附带结构化 references（文件 + 会话）', refMsg?.command === 'metaDeliver' &&
  JSON.stringify(refMsg.references) === JSON.stringify([
    { kind: 'file', value: 'src/chatSidebarHtml.ts' },
    { kind: 'agent', value: 'Child Worker', slotId: 'slot_child' },
  ]) && refMsg.content.startsWith('看看 @file:src/chatSidebarHtml.ts'));

sbInput.value = '弹层关闭时 Shift+Enter 换行';
press('Enter', { shiftKey: true });
check('Shift+Enter 仍不发送', sb.lastPosted()?.content !== '弹层关闭时 Shift+Enter 换行');
typeInto('/fo');
const imeCount = sb.postedMessages.length;
press('Enter', { isComposing: true, keyCode: 229 });
check('IME 组合中 Enter 不接受候选也不发送', sbInput.value === '/fo' && sb.postedMessages.length === imeCount);

// ---------- 2.5 实时流式输出（streamDelta）验证 ----------
console.log('\n=== 2.5 实时流式输出（streamDelta -> .msg-streaming）验证 ===');
const streamListEl = sb.doc.getElementById('chatMessageList');
sb.postToWebview({
  type: 'streamDelta',
  slotId: 'slot_root',
  epochId: 'ep_1',
  kind: 'thinking',
  delta: '先分析流式渲染管线',
  done: false,
});
const streamBubble1 = streamListEl.querySelector('.msg-streaming');
check('收到 thinking delta 渲染 .msg-streaming 气泡与实时思考卡片',
  Boolean(streamBubble1) &&
  streamBubble1.innerHTML.includes('思考中...') &&
  streamBubble1.innerHTML.includes('先分析流式渲染管线') &&
  streamBubble1.innerHTML.includes('msg-streaming-caret')
);
sb.postToWebview({
  type: 'streamDelta',
  slotId: 'slot_root',
  epochId: 'ep_1',
  kind: 'text',
  delta: '结论：**流式输出** 已就绪，$E = mc^2$。',
  done: false,
});
const streamBubble2 = streamListEl.querySelector('.msg-streaming');
check('收到 text delta 实时渲染 Markdown 与 LaTeX 数学公式并保留光标',
  Boolean(streamBubble2) &&
  streamBubble2.innerHTML.includes('msg-streaming-body') &&
  streamBubble2.innerHTML.includes('<strong>流式输出</strong>') &&
  streamBubble2.innerHTML.includes('msg-streaming-caret')
);
sb.postToWebview({
  type: 'streamDelta',
  slotId: 'slot_root',
  epochId: 'ep_1',
  kind: 'text',
  delta: '',
  done: true,
});
sb.postToWebview({
  type: 'metaState',
  online: true,
  serverUrl: 'http://127.0.0.1:47290',
  slots: [
    { slot: { slotId: 'slot_root', name: 'Root Agent', parentSlotId: null, status: 'IDLE' } },
    { slot: { slotId: 'slot_child', name: 'Child Worker', parentSlotId: 'slot_root', status: 'IDLE' } },
  ],
  connectedSlotIds: ['slot_root'],
  selectedSlotId: 'slot_root',
  selectedSlotDetail: {
    slot: { slotId: 'slot_root', name: 'Root Agent', status: 'IDLE', activeEpochId: 'ep_1' },
    activeEpoch: {
      epochId: 'ep_1',
      epochNumber: 1,
      messages: [
        { id: 'm_done_think', role: 'thinking', step: 'thinking', content: '先分析流式渲染管线', timestamp: 1700000010000 },
        { id: 'm_done_ans', role: 'assistant', step: 'responding', content: '结论：**流式输出** 已就绪，$E = mc^2$。', timestamp: 1700000011000 },
      ],
    },
  },
});
check('流式结束并收到最终 metaState 后无缝清除 .msg-streaming 并保留持久化消息',
  streamListEl.querySelector('.msg-streaming') === null &&
  streamListEl.innerHTML.includes('先分析流式渲染管线') &&
  streamListEl.innerHTML.includes('<strong>流式输出</strong>')
);

// ---------- 3. 中央核心控制面板（dashboardHtml） ----------

console.log('\n=== 3. 中央核心控制面板验证（meta / settings / telemetry / archive） ===');
const dash = createWebviewHarness(dashboardHtml, 'dashboard-webview.js');
check('中央面板初始化发出 ready 与 metaRefresh', dash.posted('ready') !== undefined && dash.posted('metaRefresh') !== undefined);
check('默认首屏为 meta (元操作与监督树)', dash.doc.getElementById('panelMeta').style.display === 'flex');

// 元操作与监督树数据水合
dash.postToWebview({ type: 'metaState', ...sharedMetaFixture });
check('PID 0 健康栏渲染告警态与统计数', dash.doc.getElementById('metaPid0Badge').innerText.includes('告警') && dash.doc.getElementById('metaPid0Stats').innerText.includes('崩溃: 1'));
check('DSH 微内核面板渲染引擎、版本、profile 与活跃槽位',
  Boolean(dash.doc.getElementById('metaDshInfo')) &&
  dash.doc.getElementById('metaDshHealthBadge').innerText === 'dsh-micro-kernel' &&
  dash.doc.getElementById('metaDshVersion').innerText === 'v0.1.0' &&
  dash.doc.getElementById('metaDshProfile').innerText === 'union-micro-kernel' &&
  dash.doc.getElementById('metaDshActiveSlot').innerText === 'slot-a'
);
check('dashboardHtml 包含 DSH 控制按钮与 --indent-guide 缩进线', Boolean(dash.doc.getElementById('btnDshProbe')) && Boolean(dash.doc.getElementById('btnDshSwitchSlot')) && dashboardHtml.includes('--indent-guide'));

dash.doc.getElementById('btnDshProbe').click();
check('点击探活发出 meta.dshProbe', dash.lastPosted()?.command === 'meta.dshProbe');
dash.doc.getElementById('btnDshSwitchSlot').click();
check('点击切换槽位发出 meta.dshSwitchSlot(slot-b)', dash.lastPosted()?.command === 'meta.dshSwitchSlot' && dash.lastPosted()?.targetSlot === 'slot-b');

const metaTreeEl = dash.doc.getElementById('metaSlotTree');
check('Actor 监督树为可聚焦 .um 缩进大纲并渲染父子两节点与 重命名/归档 按钮（已移除 +子/对话）',
  metaTreeEl.getAttribute('tabindex') === '0' &&
  metaTreeEl.children.length === 2 &&
  metaTreeEl.children[1].getAttribute('data-depth') === '1' &&
  metaTreeEl.innerHTML.includes('Child Worker') &&
  metaTreeEl.innerHTML.includes('▾') &&
  metaTreeEl.innerHTML.includes('data-rename-slot="slot_child"') &&
  metaTreeEl.innerHTML.includes('data-archive-slot="slot_child"') &&
  !metaTreeEl.innerHTML.includes('data-spawn-child-slot') &&
  !metaTreeEl.innerHTML.includes('data-open-chat-slot')
);
check('监督树底部仅包含单条简洁快捷键提示条',
  Boolean(dash.doc.getElementById('metaTreeHintBar')) &&
  dashboardHtml.includes('Tab 子会话 · Enter 新根/平级会话 · Shift+Tab 升级 · F2 改名 · ↑↓←→ 导航/折叠') &&
  dashboardHtml.split('Tab 子会话 · Enter 新根/平级会话').length === 2
);

// 根节点上按 Enter 应创建新的根会话 (parentSlotId = null)
metaTreeEl.keydown({ key: 'Enter', isComposing: false, keyCode: 13 });
check('Enter 在根节点上发出新根会话 metaSpawnSlot(parentSlotId=null)',
  dash.lastPosted()?.command === 'metaSpawnSlot' &&
  dash.lastPosted()?.parentSlotId === null
);

// .um 大纲键盘交互：Tab 直接派生子 Agent 并在返回后自动进入行内改名
metaTreeEl.keydown({ key: 'Tab', shiftKey: false });
check('Tab 在选中节点下直接发出 metaSpawnSlot(parentSlotId=slot_root)',
  dash.lastPosted()?.command === 'metaSpawnSlot' &&
  dash.lastPosted()?.parentSlotId === 'slot_root'
);
const tabSpawnedFixture = JSON.parse(JSON.stringify(sharedMetaFixture));
tabSpawnedFixture.slots.push({
  slot: {
    slotId: 'slot_tab_sub', name: 'Root Coordinator.sub', parentSlotId: 'slot_root',
    activeEpochId: 'ep_sub1', status: 'IDLE',
    restartPolicy: { strategy: 'one_for_one', maxRestarts: 2, windowMs: 60000 },
    restartTimestamps: [], mailbox: [],
  },
  activeEpoch: {
    epochId: 'ep_sub1', slotId: 'slot_tab_sub', epochNumber: 1, archived: false,
    spec: { model: { provider: 'deepseek', modelId: 'deepseek-chat', thinking: 'medium' }, env: { skills: [], plugins: [], mcpServers: [], tools: [] } },
    messages: [],
  },
  epochCount: 1, archivedEpochCount: 0, childSlotIds: [],
});
tabSpawnedFixture.selectedSlotId = 'slot_tab_sub';
dash.postToWebview({ type: 'metaState', ...tabSpawnedFixture });
const tabInlineInp = metaTreeEl.querySelector('#metaTreeInlineInput');
check('Tab 派生新子节点后自动开启行内改名输入框', Boolean(tabInlineInp) && tabInlineInp.getAttribute('data-inline-draft') === 'rename');
tabInlineInp.value = 'Subordinate Via Tab';
tabInlineInp.keydown({ key: 'Enter', isComposing: false, keyCode: 13 });
check('行内改名确认后发出 meta.renameSlot',
  dash.lastPosted()?.command === 'meta.renameSlot' &&
  dash.lastPosted()?.slotId === 'slot_tab_sub' &&
  dash.lastPosted()?.name === 'Subordinate Via Tab'
);

// 恢复双节点基线，测 ArrowDown + Enter（平级节点）+ Shift+Tab（升级）+ F2（改名）+ 方向键折叠/展开
dash.postToWebview({ type: 'metaState', ...sharedMetaFixture });
metaTreeEl.keydown({ key: 'ArrowDown' });
check('ArrowDown 切换选中至子节点 slot_child', dash.lastPosted()?.command === 'metaSelectSlot' && dash.lastPosted()?.slotId === 'slot_child');

metaTreeEl.keydown({ key: 'Enter', isComposing: false, keyCode: 13 });
check('Enter 在子节点上发出同父节点平级 metaSpawnSlot(parentSlotId=slot_root)',
  dash.lastPosted()?.command === 'metaSpawnSlot' &&
  dash.lastPosted()?.parentSlotId === 'slot_root'
);
const enterSpawnedFixture = JSON.parse(JSON.stringify(sharedMetaFixture));
enterSpawnedFixture.slots.push({
  slot: {
    slotId: 'slot_enter_peer', name: 'Peer-3', parentSlotId: 'slot_root',
    activeEpochId: 'ep_peer1', status: 'IDLE',
    restartPolicy: { strategy: 'one_for_one', maxRestarts: 2, windowMs: 60000 },
    restartTimestamps: [], mailbox: [],
  },
  activeEpoch: {
    epochId: 'ep_peer1', slotId: 'slot_enter_peer', epochNumber: 1, archived: false,
    spec: { model: { provider: 'deepseek', modelId: 'deepseek-chat', thinking: 'medium' }, env: { skills: [], plugins: [], mcpServers: [], tools: [] } },
    messages: [],
  },
  epochCount: 1, archivedEpochCount: 0, childSlotIds: [],
});
enterSpawnedFixture.selectedSlotId = 'slot_enter_peer';
dash.postToWebview({ type: 'metaState', ...enterSpawnedFixture });
const enterInlineInp = metaTreeEl.querySelector('#metaTreeInlineInput');
check('Enter 派生平级节点后自动开启行内改名框并支持 Esc 取消', Boolean(enterInlineInp));
enterInlineInp.keydown({ key: 'Escape' });

// 回到 slot_child 测 Shift+Tab、F2 与方向键折叠
dash.postToWebview({ type: 'metaState', ...{ ...sharedMetaFixture, selectedSlotId: 'slot_child' } });
metaTreeEl.keydown({ key: 'Tab', shiftKey: true });
check('Shift+Tab 将子节点升级为顶层节点发出 meta.reparentSlot(parentSlotId=null)',
  dash.lastPosted()?.command === 'meta.reparentSlot' &&
  dash.lastPosted()?.slotId === 'slot_child' &&
  dash.lastPosted()?.parentSlotId === null
);

metaTreeEl.keydown({ key: 'F2' });
const renameInput = metaTreeEl.querySelector('#metaTreeInlineInput');
check('F2 开启内联重命名编辑框', Boolean(renameInput) && renameInput.getAttribute('data-inline-draft') === 'rename');
renameInput.value = 'Child Worker Renamed';
renameInput.keydown({ key: 'Enter', isComposing: false, keyCode: 13 });
check('F2 重命名确认发出 meta.renameSlot',
  dash.lastPosted()?.command === 'meta.renameSlot' &&
  dash.lastPosted()?.slotId === 'slot_child' &&
  dash.lastPosted()?.name === 'Child Worker Renamed'
);

metaTreeEl.keydown({ key: 'ArrowLeft' });
check('ArrowLeft 从叶节点跳回父节点 slot_root', dash.lastPosted()?.command === 'metaSelectSlot' && dash.lastPosted()?.slotId === 'slot_root');
metaTreeEl.keydown({ key: 'ArrowLeft' });
check('ArrowLeft 折叠父节点并隐藏子节点', metaTreeEl.children.length === 1 && metaTreeEl.innerHTML.includes('▸'));
metaTreeEl.keydown({ key: 'ArrowRight' });
check('ArrowRight 展开父节点恢复子节点显示', metaTreeEl.children.length === 2 && metaTreeEl.innerHTML.includes('▾'));

// .um 大纲查看 / 复制 / 同步面板
dash.doc.getElementById('btnMetaViewUm').click();
check('点击 .um 视图打开抽屉并发出 meta.exportUm',
  dash.doc.getElementById('metaUmModal').style.display === 'flex' &&
  dash.lastPosted()?.command === 'meta.exportUm'
);
dash.postToWebview({ type: 'umSnapshot', umText: 'Root Coordinator\n  Child Worker', slotCount: 2 });
check('umSnapshot 填充 .um 文本编辑器', dash.doc.getElementById('metaUmTextarea').value.includes('Child Worker'));
dash.doc.getElementById('btnMetaCopyUm').click();
check('点击复制 .um 发出 meta.copyUm', dash.lastPosted()?.command === 'meta.copyUm');
dash.doc.getElementById('metaUmTextarea').value = 'Root Coordinator\n  Child Worker\n  New Agent';
dash.doc.getElementById('btnMetaSyncUm').click();
check('点击从 .um 同步发出 meta.syncUm',
  dash.lastPosted()?.command === 'meta.syncUm' &&
  dash.lastPosted()?.umText.includes('New Agent')
);
dash.doc.getElementById('btnMetaCloseUm').click();
check('关闭 .um 抽屉', dash.doc.getElementById('metaUmModal').style.display === 'none');
check('当前 Slot 详情渲染 Epoch #2 与模型规格徽章', dash.doc.getElementById('metaSelectedEpochBadge').innerText === 'Epoch #2' && dash.doc.getElementById('metaSpecBadges').innerHTML.includes('deepseek-reasoner'));
check('纪元时间轴包含 Epoch #1 [已归档] 与 Epoch #2 [活跃]', dash.doc.getElementById('metaEpochTimeline').innerHTML.includes('[已归档]') && dash.doc.getElementById('metaEpochTimeline').innerHTML.includes('[活跃]'));
check('监督日志渲染 EXIT_SIGNAL', dash.doc.getElementById('metaSupervisionLog').innerHTML.includes('EXIT_SIGNAL'));

// 监督树每个 Slot 的「重命名」与「归档」按钮验证
const treeRenameBtn = dash.doc.getElementById('metaSlotTree').querySelector('[data-rename-slot="slot_child"]');
check('监督树子节点包含「重命名」按钮', Boolean(treeRenameBtn));
treeRenameBtn.click();
check('点击监督树「重命名」发出 promptRenameSlot(slot_child)', dash.lastPosted()?.command === 'promptRenameSlot' && dash.lastPosted()?.slotId === 'slot_child');
const treeArchiveBtn = dash.doc.getElementById('metaSlotTree').querySelector('[data-archive-slot="slot_child"]');
check('监督树子节点包含「归档」按钮', Boolean(treeArchiveBtn));
treeArchiveBtn.click();
check('点击监督树「归档」发出 archiveSession(slot_child)', dash.lastPosted()?.command === 'archiveSession' && dash.lastPosted()?.slotId === 'slot_child');
// 防御性过滤校验：archivedAt != null / status === 'ARCHIVED' / lostBufferSessions 中的槽位均不得残留在监督树中
dash.postToWebview({
  type: 'lostBufferUpdate',
  sessions: [
    { agentId: 'slot_lost_ghost', agentTypeName: 'SessionSlot', displayName: 'Lost Buffer Ghost', archivedAt: Date.now() - 1000, expireAt: Date.now() + 7200_000 },
  ],
});
dash.postToWebview({
  type: 'metaState',
  ...sharedMetaFixture,
  slots: [
    ...sharedMetaFixture.slots,
    {
      slot: {
        slotId: 'slot_archived_ghost',
        name: 'Archived Ghost',
        status: 'ARCHIVED',
        activeEpochId: 'ep_ghost_1',
        mailbox: [],
      },
      activeEpoch: {
        epochId: 'ep_ghost_1',
        epochNumber: 1,
        spec: { model: { provider: 'deepseek', modelId: 'deepseek-chat' } },
      },
      epochCount: 1,
      archivedEpochCount: 0,
      childSlotIds: [],
    },
    {
      slot: {
        slotId: 'slot_archived_at_ghost',
        name: 'ArchivedAt Ghost',
        status: 'IDLE',
        archivedAt: Date.now() - 500,
        activeEpochId: 'ep_ghost_2',
        mailbox: [],
      },
      activeEpoch: {
        epochId: 'ep_ghost_2',
        epochNumber: 1,
        spec: { model: { provider: 'deepseek', modelId: 'deepseek-chat' } },
      },
      epochCount: 1,
      archivedEpochCount: 0,
      childSlotIds: [],
    },
    {
      slot: {
        slotId: 'slot_lost_ghost',
        name: 'Lost Buffer Ghost',
        status: 'IDLE',
        activeEpochId: 'ep_ghost_3',
        mailbox: [],
      },
      activeEpoch: {
        epochId: 'ep_ghost_3',
        epochNumber: 1,
        spec: { model: { provider: 'deepseek', modelId: 'deepseek-chat' } },
      },
      epochCount: 1,
      archivedEpochCount: 0,
      childSlotIds: [],
    },
  ],
});
const treeHtmlAfterFilter = dash.doc.getElementById('metaSlotTree').innerHTML;
check(
  '监督树防御性过滤 archivedAt / status===ARCHIVED / lostBufferSessions 中的已归档会话',
  !treeHtmlAfterFilter.includes('slot_archived_ghost') &&
    !treeHtmlAfterFilter.includes('slot_archived_at_ghost') &&
    !treeHtmlAfterFilter.includes('slot_lost_ghost') &&
    dash.doc.getElementById('metaSlotTree').children.length === 2
);
dash.postToWebview({ type: 'lostBufferUpdate', sessions: [] });
// 恢复选中 slot_root 继续测元操作
dash.postToWebview({ type: 'metaState', ...sharedMetaFixture });
dash.doc.getElementById('btnMetaOpenInSidebar').click();
check('工作台头部「在侧边栏对话」发出 openSlotInSidebar(slot_root)', dash.lastPosted()?.command === 'openSlotInSidebar' && dash.lastPosted()?.slotId === 'slot_root');

// 监督树已彻底移除「调度指令」区域
check('监督树详情区已彻底移除「调度指令」输入框与投递/停止按钮',
  !dashboardHtml.includes('调度指令') &&
  dash.doc.getElementById('metaDeliverInput') === null &&
  dash.doc.getElementById('btnMetaDeliverImmediate') === null &&
  dash.doc.getElementById('btnMetaStopImmediate') === null
);

// 监督树已移除 + 根会话 / + 子会话 按钮与 #metaNewSlotName 输入框，保留单行新建默认模型选择器
check('监督树已移除 btnMetaSpawnRoot / btnMetaSpawnChild / metaNewSlotName',
  dash.doc.getElementById('btnMetaSpawnRoot') === null &&
  dash.doc.getElementById('btnMetaSpawnChild') === null &&
  dash.doc.getElementById('metaNewSlotName') === null &&
  dash.doc.getElementById('metaNewSlotModel') !== null
);
const staticModelSelectMatch = dashboardHtml.match(/<select[^>]*id="metaNewSlotModel"[^>]*>([\s\S]*?)<\/select>/);
check('新建默认模型选择器静态 HTML 无硬编码 4 模型列表，默认提示注册 Provider',
  Boolean(staticModelSelectMatch) &&
  !staticModelSelectMatch[1].includes('openai/gpt-4o-mini') &&
  !staticModelSelectMatch[1].includes('anthropic/claude-sonnet-4-5') &&
  !staticModelSelectMatch[1].includes('deepseek/deepseek-reasoner') &&
  staticModelSelectMatch[1].includes('请先在「设置」中注册 Provider')
);

// 模拟崩溃 + PID 0 检修

dash.doc.getElementById('btnMetaSimulateCrash').click();
check('模拟崩溃发出 metaSimulateCrash', dash.lastPosted()?.command === 'metaSimulateCrash' && dash.lastPosted()?.slotId === 'slot_root');
dash.doc.getElementById('btnMetaPid0Recover').click();
check('PID 0 恢复自动定位崩溃子 Slot', dash.lastPosted()?.command === 'metaPid0Repair' && dash.lastPosted()?.slotId === 'slot_child' && dash.lastPosted()?.action === 'recover');
dash.doc.getElementById('btnMetaPid0Rollback').click();
check('PID 0 回滚发出 action=rollback', dash.lastPosted()?.command === 'metaPid0Repair' && dash.lastPosted()?.action === 'rollback');
dash.doc.getElementById('btnMetaPid0ResetEnv').click();
check('PID 0 重置环境发出 action=reset_env', dash.lastPosted()?.command === 'metaPid0Repair' && dash.lastPosted()?.action === 'reset_env');

// transform（含 self 提权审批测试）与 fork
dash.doc.getElementById('metaTxModelId').value = 'deepseek-chat';
dash.doc.getElementById('metaTxSkills').value = 'skill-a, skill-b';
dash.doc.getElementById('metaTxCompactStrategy').value = 'pointer_fold';
dash.doc.getElementById('metaTxActor').value = 'self';
dash.doc.getElementById('metaTxApproved').checked = false;
dash.doc.getElementById('btnMetaTransform').click();
const txMsg = dash.lastPosted();
check('transform 发出完整 specPatch、compactStrategy 与 self 审批字段',
  txMsg?.command === 'metaTransform' &&
  txMsg?.specPatch?.model?.modelId === 'deepseek-chat' &&
  txMsg?.specPatch?.env?.skills?.length === 2 &&
  txMsg?.compactStrategy === 'pointer_fold' &&
  txMsg?.actor === 'self' &&
  txMsg?.approved === false
);

dash.doc.getElementById('metaForkSource').value = 'ep_1';
dash.doc.getElementById('metaForkCompactStrategy').value = 'agentic';
dash.doc.getElementById('metaForkName').value = 'Branch From Ep1';
dash.doc.getElementById('btnMetaFork').click();
check('fork 支持从历史归档 Epoch 独立复制',
  dash.lastPosted()?.command === 'metaFork' &&
  dash.lastPosted()?.sourceId === 'ep_1' &&
  dash.lastPosted()?.compactStrategy === 'agentic' &&
  dash.lastPosted()?.name === 'Branch From Ep1'
);

// 时间轴 ptr 召回
const dashPtrBtn = dash.doc.getElementById('metaEpochTimeline').querySelector('[data-pointer-id]');
check('纪元时间轴包含可点击 ptr:... 按钮', Boolean(dashPtrBtn));
dashPtrBtn.click();
check('时间轴点击 ptr 发出 metaDecomposePointer', dash.lastPosted()?.command === 'metaDecomposePointer' && dash.lastPosted()?.pointerId === 'ptr:01TESTCHUNK0000000000000001');
dash.postToWebview({
  type: 'metaPointerDecomposeResult',
  pointerId: 'ptr:01TESTCHUNK0000000000000001',
  result: { root: { kind: 'chat_chunk' }, members: [{ node: { props: { role: 'assistant', content: '归档摘要明细' } } }] },
});
check('时间轴 ptr 召回预览渲染', dash.doc.getElementById('metaPointerPreview').style.display === 'block' && dash.doc.getElementById('metaPointerPreview').innerText.includes('归档摘要明细'));

// ---------- 4. 中央面板：模型与服务设置 (settings · DSH Providers & Models) ----------

console.log('\n=== 4. 中央面板：模型与服务设置验证（DSH Providers & Models） ===');
check('设置页已彻底移除「实体模型」概念与 #agentTypesTable', !dashboardHtml.includes('实体模型') && dash.doc.getElementById('agentTypesTable') === null);
dash.doc.getElementById('navSettings').click();
check('左侧导航切入 settings 面板', dash.doc.getElementById('panelSettings').style.display === 'flex' && dash.doc.getElementById('panelMeta').style.display === 'none');
check('进入 settings 自动请求 settingsRequestState', dash.lastPosted()?.command === 'settingsRequestState');

const dshProvidersFixture = [
  {
    id: 'zai-coding-cn',
    label: 'Z.AI Coding Plan (CN)',
    defaultBaseURL: 'https://open.bigmodel.cn/api/coding/paas/v4',
    envVar: 'ZAI_CODING_CN_API_KEY',
    configured: true,
    credentialSource: 'dsh-auth',
    apiKeyMask: 'zai••••1234',
    defaultModel: 'glm-4.7',
    models: [
      { id: 'glm-4.7', name: 'GLM-4.7' },
      { id: 'glm-4.5', name: 'GLM-4.5' },
    ],
  },
  {
    id: 'deepseek',
    label: 'DeepSeek',
    defaultBaseURL: 'https://api.deepseek.com/v1',
    envVar: 'DEEPSEEK_API_KEY',
    configured: true,
    credentialSource: 'dsh-auth',
    defaultModel: 'deepseek-reasoner',
    models: [
      { id: 'deepseek-reasoner', name: 'DeepSeek Reasoner' },
      { id: 'deepseek-chat', name: 'DeepSeek Chat' },
    ],
  },
  {
    id: 'google',
    label: 'Google Gemini',
    defaultBaseURL: 'https://generativelanguage.googleapis.com/v1beta/openai',
    envVar: 'GEMINI_API_KEY',
    configured: false,
    defaultModel: 'gemini-2.5-pro',
    models: [
      { id: 'gemini-2.5-pro', name: 'Gemini 2.5 Pro' },
      { id: 'gemini-2.5-flash', name: 'Gemini 2.5 Flash' },
    ],
  },
];

dash.postToWebview({
  type: 'settingsState',
  serverUrl: 'auto',
  resolvedServerUrl: 'http://127.0.0.1:7800',
  online: true,
  defaultModel: 'zai-coding-cn/glm-4.7',
  dshProvidersFromServer: true,
  dshProviders: dshProvidersFixture,
  focusProviderId: null,
});
check('设置页回显 serverUrl 与在线状态', dash.doc.getElementById('settingsServerUrl').value === 'auto' && dash.doc.getElementById('serverHealthBadge').innerText === '在线');
check('设置页优先展示已配置凭证的 DSH Providers 与 [已配置] 徽标',
  dash.doc.getElementById('dshConfiguredProviders').innerHTML.includes('zai-coding-cn') &&
  dash.doc.getElementById('dshConfiguredProviders').innerHTML.includes('deepseek') &&
  dash.doc.getElementById('dshConfiguredProviders').innerHTML.includes('[已配置]') &&
  !dash.doc.getElementById('dshConfiguredProviders').innerHTML.includes('google')
);
const metaModelSel = dash.doc.getElementById('metaNewSlotModel');
check('监督树新建默认模型选择器严格与已注册 Provider 对齐并默认选中 defaultModel',
  metaModelSel.innerHTML.includes('zai-coding-cn/glm-4.7') &&
  metaModelSel.innerHTML.includes('deepseek/deepseek-reasoner') &&
  !metaModelSel.innerHTML.includes('google/gemini-2.5-pro') &&
  metaModelSel.value === 'zai-coding-cn/glm-4.7'
);
// 切回监督树按 Tab 派生子会话时携带已选注册模型 zai-coding-cn/glm-4.7
dash.doc.getElementById('navMeta').click();
dash.postToWebview({ type: 'metaState', ...sharedMetaFixture });
dash.doc.getElementById('metaSlotTree').keydown({ key: 'Tab', shiftKey: false });
check('思维导图 Tab 派生子会话使用 #metaNewSlotModel 所选已注册 Provider 模型',
  dash.lastPosted()?.command === 'metaSpawnSlot' &&
  dash.lastPosted()?.parentSlotId === 'slot_root' &&
  dash.lastPosted()?.spec?.model?.provider === 'zai-coding-cn' &&
  dash.lastPosted()?.spec?.model?.modelId === 'glm-4.7'
);
dash.doc.getElementById('navSettings').click();
check('选中 zai-coding-cn 自动加载官方 Coding Plan BaseURL 与模型列表',
  dash.doc.getElementById('dshProviderBaseUrl').innerText === 'https://open.bigmodel.cn/api/coding/paas/v4' &&
  dash.doc.getElementById('dshProviderEnvVar').innerText === 'ZAI_CODING_CN_API_KEY' &&
  dash.doc.getElementById('dshModelSelect').innerHTML.includes('glm-4.7') &&
  dash.doc.getElementById('dshModelSelect').innerHTML.includes('glm-4.5')
);

// 搜索 Provider 过滤并自动加载目标 Provider 详情
const searchInp = dash.doc.getElementById('dshProviderSearch');
searchInp.value = 'google';
searchInp.dispatch('input');
check('搜索 Provider 过滤下拉选项并自动加载 Google Gemini 官方端点与模型',
  dash.doc.getElementById('dshProviderSelect').innerHTML.includes('google') &&
  !dash.doc.getElementById('dshProviderSelect').innerHTML.includes('deepseek') &&
  dash.doc.getElementById('dshProviderBaseUrl').innerText.includes('generativelanguage.googleapis.com') &&
  dash.doc.getElementById('dshModelSelect').innerHTML.includes('gemini-2.5-pro')
);
searchInp.value = '';
searchInp.dispatch('input');
dash.doc.getElementById('dshConfiguredProviders').querySelector('[data-dsh-provider="zai-coding-cn"]').click();
check('点击已配置 Provider 胶囊快速切换回 zai-coding-cn', dash.doc.getElementById('dshProviderSelect').value === 'zai-coding-cn');

dash.doc.getElementById('btnDshSetDefaultModel').click();
check('点击设为默认模型发出 dshSetDefaultModel(zai-coding-cn/glm-4.7)',
  dash.lastPosted()?.command === 'dshSetDefaultModel' &&
  dash.lastPosted()?.provider === 'zai-coding-cn' &&
  dash.lastPosted()?.modelId === 'glm-4.7' &&
  dash.lastPosted()?.model === 'zai-coding-cn/glm-4.7'
);

dash.doc.getElementById('btnDshProbeProvider').click();
check('点击测试连通性发出 dshProbeProvider',
  dash.lastPosted()?.command === 'dshProbeProvider' &&
  dash.lastPosted()?.provider === 'zai-coding-cn' &&
  dash.lastPosted()?.modelId === 'glm-4.7'
);
dash.postToWebview({
  type: 'dshProbeResult',
  provider: 'zai-coding-cn',
  modelId: 'glm-4.7',
  ok: true,
  latencyMs: 128,
  detail: 'HTTP 200 OK',
});
check('连通性测试结果渲染 PASS 与延迟',
  dash.doc.getElementById('dshProbeResult').style.display === 'block' &&
  dash.doc.getElementById('dshProbeResult').innerText.includes('[PASS]') &&
  dash.doc.getElementById('dshProbeResult').innerText.includes('128ms')
);

const keyInput = dash.doc.getElementById('dshApiKeyInput');
keyInput.value = 'sk-raw-secret-9999';
dash.doc.getElementById('btnSaveDshApiKey').click();
check('保存 DSH 密钥发出 dshSetCredential 并立即清空输入框',
  dash.lastPosted()?.command === 'dshSetCredential' &&
  dash.lastPosted()?.provider === 'zai-coding-cn' &&
  keyInput.value === '' &&
  keyInput.type === 'password'
);
const allDashText = [...dash.doc._byId.values()].map(el => `${el.innerHTML}\n${el.value}\n${el.innerText}`).join('\n');
check('中央面板 DOM 零原始密钥泄露', !allDashText.includes('sk-raw-secret-9999'));

dash.doc.getElementById('btnRunCheck').click();
check('探活自检发出 runReadinessCheck', dash.lastPosted()?.command === 'runReadinessCheck' && dash.lastPosted()?.provider === 'zai-coding-cn');
dash.postToWebview({
  type: 'settingsCheckResult',
  result: {
    ranAtMs: 1700000000000,
    profileName: 'zai-coding-cn/glm-4.7',
    steps: [
      { id: 'server', title: 'UniEngine Server', status: 'PASS', detail: '已连接' },
      { id: 'dshProvider', title: 'DSH Provider 目录', status: 'PASS', detail: '已配置 2 个 Provider' },
      { id: 'apiKey', title: 'API Key 凭证', status: 'PASS', detail: 'DSH 已配置凭证' },
      { id: 'provider', title: 'Provider Endpoint', status: 'WARN', detail: 'HTTP 404', hint: '请检查配置' },
    ],
  },
});
check('自检四步结果清单渲染（含 DSH Provider 目录）',
  ['PASS', 'WARN'].every(s => dash.doc.getElementById('settingsCheckResult').innerHTML.includes(`check-pill ${s}`)) &&
  dash.doc.getElementById('settingsCheckResult').innerHTML.includes('DSH Provider 目录')
);

// ---------- 5. 中央面板：遥测与记忆图谱 (telemetry) & 归档恢复 (archive) ----------

console.log('\n=== 5. 中央面板：遥测记忆图谱与归档恢复验证 ===');
dash.doc.getElementById('navTelemetry').click();
check('左侧导航切入 telemetry 面板并请求实时刷新 refreshTelemetry',
  dash.doc.getElementById('panelTelemetry').style.display === 'flex' &&
  dash.lastPosted()?.command === 'refreshTelemetry'
);

dash.postToWebview({
  type: 'updateData',
  online: true,
  serverUrl: 'http://127.0.0.1:7800',
  archivedCount: 0,
  stats: { activeSessionCount: 0, totalSessionCount: 0, totalTokens: 0, totalMemoryBytes: 0 },
  sessions: [],
  persistedMemories: [],
});
check('遥测空会话列表优雅展示暂无活跃会话',
  dash.doc.getElementById('telemetrySessionList').innerHTML.includes('暂无活跃会话') &&
  dash.doc.getElementById('telemetrySessionTitle').innerText === '暂无活跃会话'
);

dash.postToWebview({
  type: 'updateData',
  online: true,
  serverUrl: 'http://127.0.0.1:7800',
  archivedCount: 1,
  stats: { activeSessionCount: 1, totalSessionCount: 2, totalTokens: 120, totalMemoryBytes: 8 * 1024 * 1024 },
  sessions: [
    {
      agentId: 'ag_1',
      agentTypeName: 'UnionAgent',
      displayName: '通用任务 1',
      status: 'BUSY',
      totalTokens: { total: 120 },
      logs: ['[ts] step 1'],
      ganttSpans: [
        { track: 'reasoning', label: 'Plan', startMs: 1700000000000, endMs: 1700000001000 },
        { track: 'tool', label: 'vault_read', startMs: 1700000001000, endMs: 1700000001100 },
        { track: 'context', label: 'compact', startMs: 1700000001100, endMs: 1700000001200 },
      ],
    },
  ],
  persistedMemories: [
    { id: 'mem_1', senderId: 'ag_1', topic: 'design', content: 'Phase 3C 持久化记忆验证条目', status: 'ACTIVE', createdAt: 1700000000000 },
  ],
});
check('遥测全局 KPI 与持久化记忆渲染', dash.doc.getElementById('statActiveCount').innerText === '1' && dash.doc.getElementById('persistedMemoryBox').innerHTML.includes('Phase 3C'));

check('遥测页已移除热力图子标签并提供 UniLab 跳转按钮', dash.doc.getElementById('subTabTelemetryHeatmap') === null && dash.doc.getElementById('btnOpenUniLabChanges') !== null);
dash.doc.getElementById('btnOpenUniLabChanges').click();
check('点击 UniLab 变更柱状图按钮发出 openUniLabWorkbench', dash.lastPosted()?.command === 'openUniLabWorkbench');

dash.doc.getElementById('subTabTelemetryGantt').click();
check('甘特子视图以 DSH SVG 渲染三轨道', dash.doc.getElementById('ganttChart').innerHTML.includes('gantt-svg') && ['推理', '工具', '上下文'].every(t => dash.doc.getElementById('ganttChart').innerHTML.includes(t)));
dash.doc.getElementById('btnDashGanttModeSteps').click();
check('遥测甘特支持切换按执行步数模式', dash.doc.getElementById('btnDashGanttModeSteps').className.includes('active') && dash.doc.getElementById('ganttChart').innerHTML.includes('按执行步数'));
dash.doc.getElementById('btnDashGanttModeTime').click();
check('遥测甘特可切回按时间长度模式', dash.doc.getElementById('btnDashGanttModeTime').className.includes('active'));

dash.doc.getElementById('subTabTelemetryCloud').click();
check('词云子视图发出 getWordCloud', dash.lastPosted()?.command === 'getWordCloud');
dash.postToWebview({
  type: 'wordCloudResult',
  words: [
    { text: '监督树', value: 10 },
    { text: 'kernel', value: 5 },
    { text: '遥测', value: 1 },
  ],
});
const cloudHtml = dash.doc.getElementById('wordCloudCanvas').innerHTML;
check('词云按词频平滑缩放字号(11px..28px)并在 tooltip 显示精确频次', cloudHtml.includes('font-size:28.0px') && cloudHtml.includes('font-size:11.0px') && cloudHtml.includes('title="出现 10 次"'));
dash.doc.getElementById('btnInspectMemoryGraph').click();
check('记忆图谱按钮发出 inspectMemoryGraph', dash.lastPosted()?.command === 'inspectMemoryGraph');

// 归档已合并至「会话操作」，验证向后兼容入口与移除独立归档页
check('已移除独立归档导航与 panelArchive', dash.doc.getElementById('navArchive') === null && dash.doc.getElementById('panelArchive') === null);
dash.postToWebview({ type: 'openLostBuffer' });
check('openLostBuffer 向后兼容切入会话操作并预选归档筛选',
  dash.doc.getElementById('panelMetaops').style.display === 'flex' &&
  dash.doc.getElementById('btnFilterArchived').className.includes('active') &&
  dash.postedMessages.some(m => m.command === 'loadLostBuffer')
);
dash.postToWebview({
  type: 'lostBufferUpdate',
  sessions: [
    { agentId: 'ag_arch_1', agentTypeName: 'CodingWorker', displayName: '归档会话 A', archivedAt: 1700000000000, expireAt: Date.now() + 7200_000 },
  ],
});
check('归档会话并入会话操作列表渲染', dash.doc.getElementById('metaopsSessionList').innerHTML.includes('归档会话 A'));
const lbRestoreBtn = dash.doc.getElementById('metaopsSessionList').querySelector('[data-session-restore="ag_arch_1"]');
lbRestoreBtn.click();
check('点击归档行恢复会话发出 restoreSession', dash.lastPosted()?.command === 'restoreSession' && dash.lastPosted()?.agentId === 'ag_arch_1');
const lbPurgeBtn = dash.doc.getElementById('metaopsSessionList').querySelector('[data-session-purge="ag_arch_1"]');
lbPurgeBtn.click();
check('点击归档行彻底清除发出 purgeSession', dash.lastPosted()?.command === 'purgeSession' && dash.lastPosted()?.agentId === 'ag_arch_1');
dash.doc.getElementById('btnPurgeExpired').click();
check('点击清理过期发出 purgeExpired', dash.lastPosted()?.command === 'purgeExpired');

// 外部命令直达测试
dash.postToWebview({ type: 'openSection', section: 'archive' });
check('openSection(archive) 向后兼容切入会话操作并预选归档筛选',
  dash.doc.getElementById('panelMetaops').style.display === 'flex' &&
  dash.doc.getElementById('btnFilterArchived').className.includes('active')
);
dash.postToWebview({ type: 'openSection', section: 'meta', focus: 'transform' });
check('openSection(meta, focus=transform) 切入会话操作并高亮 transform 卡片', dash.doc.getElementById('panelMetaops').style.display === 'flex' && dash.doc.getElementById('cardTransform').className.includes('highlight'));

// ---------- 6. 中央面板：DSH 预设与插件 (presets) ----------

console.log('\n=== 6. 中央面板：DSH 预设与插件验证 ===');
check('左侧导航存在「预设与插件」入口', dash.doc.getElementById('navPresets') !== null && dash.doc.getElementById('panelPresets') !== null);
dash.doc.getElementById('navPresets').click();
check('左侧导航切入 presets 面板并发出 presetsRequestState', dash.doc.getElementById('panelPresets').style.display === 'flex' && dash.lastPosted()?.command === 'presetsRequestState');

dash.postToWebview({
  type: 'presetsState',
  presets: [
    { id: 'default-union', name: 'UnionAgent', model: 'deepseek-reasoner', builtin: true, kernelPolicy: { enabled: true, kernelId: 'python-default', persistentSession: true, allowBash: true, allowNetwork: false, allowFileWrite: true }, skills: [], plugins: [], mcpServers: [], tools: [] },
    { id: 'coder', name: 'Coder', model: 'deepseek-chat', skills: ['tdd'], plugins: [], mcpServers: [], tools: [] },
    { id: 'reviewer', name: 'Reviewer', skills: [], plugins: [], mcpServers: [], tools: [] },
  ],
  defaultId: 'coder',
  plugins: [
    { name: '@dsh/plugin-a', version: '1.0.0', enabled: true, source: 'package', children: ['helper-sub'], tools: ['run_lint'] },
    { name: '@dsh/llm-deepseek', version: '0.2.0', enabled: true, source: 'bundle', official: true, category: 'llm-adapter' },
    { name: 'core-bundle', enabled: false, source: 'bundle' },
  ],
  profile: 'headless',
  kernels: [
    { id: 'python-default', name: 'python-default', language: 'python' },
    { id: 'python-sandbox', name: 'python-sandbox', language: 'python' },
  ],
  skills: [{ name: 'tdd', source: 'user' }, { name: 'debugging', source: 'user', description: 'Systematic debugging' }],
  errors: {},
});
const presetListEl = dash.doc.getElementById('presetList');
check('预设列表以监督树嵌套样式渲染名称、模型、默认与内置兜底标记', presetListEl.innerHTML.includes('Coder') && presetListEl.innerHTML.includes('deepseek-chat') && presetListEl.innerHTML.includes('pp-tag') && presetListEl.innerHTML.includes('pp-tag-builtin') && presetListEl.innerHTML.includes('Kernel 策略'));
presetListEl.querySelector('[data-preset-default="reviewer"]').click();
check('点击设为默认发出 presetSetDefault', dash.lastPosted()?.command === 'presetSetDefault' && dash.lastPosted()?.id === 'reviewer');
presetListEl.querySelector('[data-preset-delete="reviewer"]').click();
check('点击删除发出 presetDelete（宿主侧确认）', dash.lastPosted()?.command === 'presetDelete' && dash.lastPosted()?.id === 'reviewer');
presetListEl.querySelector('[data-preset-row="coder"]').click();
check('点击预设行打开编辑表单并回填', dash.doc.getElementById('presetForm').style.display === 'flex' && dash.doc.getElementById('presetFormId').value === 'coder' && dash.doc.getElementById('presetFormSkills').value === 'tdd');
const skillSuggest = dash.doc.getElementById('presetSkillSuggest');
check('技能建议排除已选技能', skillSuggest.innerHTML.includes('debugging') && !skillSuggest.innerHTML.includes('data-skill-suggest="tdd"'));
skillSuggest.querySelector('[data-skill-suggest="debugging"]').click();
check('点击技能建议追加到技能列表', dash.doc.getElementById('presetFormSkills').value === 'tdd, debugging');
dash.doc.getElementById('presetFormTools').value = 'vault_read, ptc_execute';
dash.doc.getElementById('presetFormKernelEnabled').checked = true;
dash.doc.getElementById('presetFormKernelId').value = 'python-sandbox';
dash.doc.getElementById('presetFormKernelPersistent').checked = false;
dash.doc.getElementById('presetFormKernelBash').checked = true;
dash.doc.getElementById('btnPresetSave').click();
const upsertMsg = dash.lastPosted();
check('保存发出 presetUpsert（含逗号列表与 kernelPolicy）', upsertMsg?.command === 'presetUpsert' && upsertMsg.preset.id === 'coder' && upsertMsg.preset.skills.length === 2 && upsertMsg.preset.tools[1] === 'ptc_execute' && upsertMsg.preset.kernelPolicy?.enabled === true && upsertMsg.preset.kernelPolicy?.kernelId === 'python-sandbox' && upsertMsg.preset.kernelPolicy?.persistentSession === false && upsertMsg.preset.kernelPolicy?.allowBash === true);
dash.doc.getElementById('btnPresetNew').click();
check('新建清空表单', dash.doc.getElementById('presetFormId').value === '' && dash.doc.getElementById('presetFormId').disabled === false);
dash.doc.getElementById('presetFormId').value = 'Bad Id';
const beforeInvalid = dash.postedMessages.length;
dash.doc.getElementById('btnPresetSave').click();
check('非法 ID 本地拦截并行内报错', dash.postedMessages.length === beforeInvalid && dash.doc.getElementById('presetsToast').style.display === 'block');

const pluginListEl = dash.doc.getElementById('pluginList');
check('插件列表以嵌套树渲染 Profile/Bundles/Packages/官方 LLM 徽标/子依赖/工具与启用开关',
  pluginListEl.innerHTML.includes('Profile (headless)') &&
  pluginListEl.innerHTML.includes('Bundles') &&
  pluginListEl.innerHTML.includes('Packages') &&
  pluginListEl.innerHTML.includes('pp-tag-official') &&
  pluginListEl.innerHTML.includes('官方 LLM') &&
  pluginListEl.innerHTML.includes('helper-sub') &&
  pluginListEl.innerHTML.includes('run_lint') &&
  pluginListEl.innerHTML.includes('@dsh/plugin-a') &&
  pluginListEl.innerHTML.includes('pp-switch on')
);
pluginListEl.querySelector('[data-plugin-toggle="core-bundle"]').click();
check('点击开关发出 pluginSetEnabled(enabled=true)', dash.lastPosted()?.command === 'pluginSetEnabled' && dash.lastPosted()?.name === 'core-bundle' && dash.lastPosted()?.enabled === true);
pluginListEl.querySelector('[data-plugin-remove="@dsh/plugin-a"]').click();
check('点击移除发出 pluginRemove', dash.lastPosted()?.command === 'pluginRemove' && dash.lastPosted()?.name === '@dsh/plugin-a');
dash.doc.getElementById('pluginSpecInput').value = '@dsh/plugin-b@2.0.0';
dash.doc.getElementById('btnPluginInstall').click();
check('安装发出 pluginInstall(spec)', dash.lastPosted()?.command === 'pluginInstall' && dash.lastPosted()?.spec === '@dsh/plugin-b@2.0.0');
dash.postToWebview({ type: 'presetsOpResult', op: 'install', ok: true, target: '@dsh/plugin-b@2.0.0', log: 'added @dsh/plugin-b' });
check('操作日志写入折叠区并恢复安装按钮', dash.doc.getElementById('pluginLog').innerText.includes('added @dsh/plugin-b') && dash.doc.getElementById('pluginLogDetails').style.display === 'block' && dash.doc.getElementById('btnPluginInstall').disabled === false);

dash.postToWebview({ type: 'presetsState', presets: [], plugins: [], skills: [], errors: { presets: 'UniEngine Server 离线', plugins: 'UniEngine Server 离线' } });
check('离线 / 引擎未实现时行内错误态', presetListEl.innerHTML.includes('pp-error') && pluginListEl.innerHTML.includes('pp-error'));

// Kernel 策略仅在「预设与插件」表单内展示，会话视图已隐藏
check('会话视图已隐藏 #metaSlotKernelBar 与 #metaTxKernelBar，#presetKernelBar 仅保留于预设表单',
  dash.doc.getElementById('metaSlotKernelBar') === null &&
  dash.doc.getElementById('metaTxKernelBar') === null &&
  dash.doc.getElementById('presetKernelBar') !== null
);

dash.postToWebview({ type: 'openSection', section: 'archive' });
dash.postToWebview({ type: 'openSection', section: 'presets' });
check('openSection(presets) 直达预设与插件页', dash.doc.getElementById('panelPresets').style.display === 'flex');
const presetsHtml = getDashboardHtml('presets');
check('getDashboardHtml(presets) 以预设页为初始页', presetsHtml.includes("let currentSection = 'presets'"));
const archiveCompatHtml = getDashboardHtml('archive');
check('getDashboardHtml(archive) 向后兼容切入 metaops 并默认归档筛选',
  archiveCompatHtml.includes("let currentSection = 'metaops'") &&
  archiveCompatHtml.includes("let metaopsStateFilter = 'archived'")
);
check('package.json 贡献 uniagents.openPresets 命令', (pkg.contributes?.commands ?? []).some(c => c.command === 'uniagents.openPresets'));
const extSrc = readFileSync(join(root, 'src', 'extension.ts'), 'utf8');
check('extension.ts 注册 uniagents.openPresets 并处理预设消息', extSrc.includes("registerCommand('uniagents.openPresets'") && ['presetsRequestState', 'presetUpsert', 'presetDelete', 'presetSetDefault', 'pluginInstall', 'pluginRemove', 'pluginSetEnabled'].every(c => extSrc.includes(`case '${c}'`)));
check('extension.ts 已移除硬编码 CodingWorker/ResearchWorker 且 metaDeliver 使用 resolveSlotLlmConfig 不覆写 Slot 模型',
  !extSrc.includes('CodingWorker') &&
  !extSrc.includes('ResearchWorker') &&
  extSrc.includes('resolveSlotLlmConfig') &&
  extSrc.includes('resolveActiveLlmConfig') &&
  extSrc.includes('llmConfig')
);
const settingsStoreSrc = readFileSync(join(root, 'src', 'settingsStore.ts'), 'utf8');
check('settingsStore.ts 中 zai-coding-cn 使用官方 Coding Plan 端点与 ZAI_CODING_CN_API_KEY',
  settingsStoreSrc.includes('https://open.bigmodel.cn/api/coding/paas/v4') &&
  settingsStoreSrc.includes('ZAI_CODING_CN_API_KEY') &&
  !settingsStoreSrc.includes('实体模型')
);
check('extension.ts 新建会话为一步仅选预设（无 2/2 模型步骤）、支持多激活会话严格隔离与 promptRenameSlot',
  extSrc.includes("title: '新建对话 · 选择预设'") &&
  !extSrc.includes('新建对话 (2/2)') &&
  extSrc.includes('connectedSlotIds') &&
  extSrc.includes('activeSidebarSlotId') &&
  extSrc.includes('inspectedDashboardSlotId') &&
  extSrc.includes("case 'promptRenameSlot'") &&
  extSrc.includes("case 'disconnectSlotFromSidebar'") &&
  extSrc.includes("case 'archiveSession'")
);

// ---------- 7. 中央面板：会话操作 (metaops · 3 态生命周期) ----------

console.log('\n=== 7. 中央面板：会话操作 (metaops · 3 态生命周期) 验证 ===');
check('左侧导航存在「会话操作」入口',
  dash.doc.getElementById('navMetaops') !== null &&
  dashboardHtml.includes('<span>会话操作</span>') &&
  dash.doc.getElementById('panelMetaops') !== null
);
dash.doc.getElementById('navMetaops').click();
dash.doc.getElementById('btnFilterAll').click();
check('点击会话操作导航切入 panelMetaops 并发出 metaopsListSessions',
  dash.doc.getElementById('panelMetaops').style.display === 'flex' &&
  dash.postedMessages.some(m => m.command === 'metaopsListSessions')
);

// 注入 2 个激活会话 + 1 个静默会话 + 1 个归档会话
dash.postToWebview({
  type: 'metaState',
  ...sharedMetaFixture,
  connectedSlotIds: ['slot_root', 'slot_active_2'],
});
dash.postToWebview({ type: 'lostBufferUpdate', sessions: [] });
dash.postToWebview({
  type: 'metaopsSessionsUpdate',
  total: 4,
  nextCursor: null,
  sessions: [
    {
      slotId: 'slot_root', name: 'Root Session', parentSlotId: null, rootSlotId: 'slot_root', depth: 0,
      status: 'IDLE', archived: false, activeEpochId: 'ep_1', activeEpochNumber: 1,
      epochCount: 2, archivedEpochCount: 1, messageCount: 3, totalTokensEstimate: 180,
      lastMessagePreview: 'Last root message preview', lastMessageAt: Date.now() - 120000,
      modelLabel: 'deepseek/deepseek-reasoner', presetId: 'coder', createdAt: Date.now() - 600000, updatedAt: Date.now() - 120000,
    },
    {
      slotId: 'slot_active_2', name: 'Active Peer', parentSlotId: null, rootSlotId: 'slot_active_2', depth: 0,
      status: 'RUNNING', archived: false, activeEpochId: 'ep_a2', activeEpochNumber: 1,
      epochCount: 1, archivedEpochCount: 0, messageCount: 2, totalTokensEstimate: 90,
      lastMessagePreview: 'Running active peer', lastMessageAt: Date.now() - 60000,
      modelLabel: 'deepseek/deepseek-chat', presetId: 'default-union', createdAt: Date.now() - 300000, updatedAt: Date.now() - 60000,
    },
    {
      slotId: 'slot_silent', name: 'Silent Session', parentSlotId: null, rootSlotId: 'slot_silent', depth: 0,
      status: 'IDLE', archived: false, activeEpochId: 'ep_s1', activeEpochNumber: 1,
      epochCount: 1, archivedEpochCount: 0, messageCount: 1, totalTokensEstimate: 50,
      lastMessagePreview: 'Silent preview', lastMessageAt: Date.now() - 900000,
      modelLabel: 'deepseek/deepseek-chat', createdAt: Date.now() - 1800000, updatedAt: Date.now() - 900000,
    },
    {
      slotId: 'slot_arch', name: 'Archived Child', parentSlotId: 'slot_root', rootSlotId: 'slot_root', depth: 1,
      status: 'TERMINATED', archived: true, activeEpochId: 'ep_arch', activeEpochNumber: 1,
      epochCount: 1, archivedEpochCount: 1, messageCount: 1, totalTokensEstimate: 40,
      lastMessagePreview: 'Archived preview', lastMessageAt: Date.now() - 3600000,
      modelLabel: 'openai/gpt-4o-mini', createdAt: Date.now() - 7200000, updatedAt: Date.now() - 3600000,
    },
  ],
});
const metaopsListEl = dash.doc.getElementById('metaopsSessionList');
check('会话操作 3 态筛选计数准确（全部 4 / 激活 2 / 静默 1 / 归档 1）',
  dash.doc.getElementById('countFilterAll').innerText === '4' &&
  dash.doc.getElementById('countFilterActive').innerText === '2' &&
  dash.doc.getElementById('countFilterSilent').innerText === '1' &&
  dash.doc.getElementById('countFilterArchived').innerText === '1'
);
check('会话操作列表渲染 3 态徽标（激活/静默/归档）与树摘要',
  metaopsListEl.innerHTML.includes('Root Session') &&
  metaopsListEl.innerHTML.includes('Active Peer') &&
  metaopsListEl.innerHTML.includes('Silent Session') &&
  metaopsListEl.innerHTML.includes('Archived Child') &&
  metaopsListEl.innerHTML.includes('state-active') &&
  metaopsListEl.innerHTML.includes('state-silent') &&
  metaopsListEl.innerHTML.includes('state-archived') &&
  metaopsListEl.innerHTML.includes('coder')
);

dash.doc.getElementById('btnFilterSilent').click();
check('筛选「静默」仅显示 Silent Session 并提供激活到侧边栏与归档操作',
  metaopsListEl.innerHTML.includes('Silent Session') &&
  !metaopsListEl.innerHTML.includes('Root Session') &&
  Boolean(metaopsListEl.querySelector('[data-session-activate="slot_silent"]')) &&
  Boolean(metaopsListEl.querySelector('[data-session-archive="slot_silent"]'))
);
metaopsListEl.querySelector('[data-session-activate="slot_silent"]').click();
check('点击静默会话「激活到侧边栏」发出 openSlotInSidebar',
  dash.lastPosted()?.command === 'openSlotInSidebar' && dash.lastPosted()?.slotId === 'slot_silent'
);
metaopsListEl.querySelector('[data-session-archive="slot_silent"]').click();
check('点击静默会话「归档」发出 archiveSession',
  dash.lastPosted()?.command === 'archiveSession' && dash.lastPosted()?.slotId === 'slot_silent'
);

dash.doc.getElementById('btnFilterActive').click();
check('筛选「激活」显示全部 2 个同时激活的会话',
  metaopsListEl.innerHTML.includes('Root Session') &&
  metaopsListEl.innerHTML.includes('Active Peer') &&
  !metaopsListEl.innerHTML.includes('Silent Session')
);
dash.doc.getElementById('btnFilterAll').click();

dash.postToWebview({
  type: 'metaopsSessionDetailUpdate',
  detail: {
    slot: { slotId: 'slot_root', name: 'Root Session', status: 'IDLE', activeEpochId: 'ep_1' },
    epoch: {
      epochId: 'ep_1', slotId: 'slot_root', epochNumber: 1, archived: false,
      spec: { model: { provider: 'deepseek', modelId: 'deepseek-reasoner', thinking: 'high' } },
    },
    isActiveEpoch: true,
    totalTokensEstimate: 180,
    messages: [
      { id: 'm1', index: 0, role: 'user', content: 'First message', preview: 'First message', timestamp: Date.now() - 300000, tokenEstimate: 30 },
      { id: 'm2', index: 1, role: 'assistant', content: 'Second reply', preview: 'Second reply', timestamp: Date.now() - 200000, tokenEstimate: 80 },
      { id: 'm3', index: 2, role: 'user', content: 'Third prompt', preview: 'Third prompt', timestamp: Date.now() - 100000, tokenEstimate: 70 },
    ],
    allEpochs: [
      { epochId: 'ep_1', epochNumber: 1, archived: false, messageCount: 3, createdAt: Date.now() - 600000 },
    ],
    supervisionEvents: [],
  },
});
const metaopsTimelineEl = dash.doc.getElementById('metaopsMessageTimeline');
check('元操作时间轴渲染消息角色、预览与 token 估算',
  metaopsTimelineEl.innerHTML.includes('First message') &&
  metaopsTimelineEl.innerHTML.includes('~80 tok') &&
  metaopsTimelineEl.innerHTML.includes('data-msg-trim-until="m2"') &&
  metaopsTimelineEl.innerHTML.includes('data-msg-fork-at="m2"')
);

metaopsTimelineEl.querySelector('[data-msg-trim-until="m2"]').click();
check('点击消息截断至此发出 metaopsTrim(keepUntilMessageId=m2)',
  dash.lastPosted()?.command === 'metaopsTrim' &&
  dash.lastPosted()?.slotId === 'slot_root' &&
  dash.lastPosted()?.keepUntilMessageId === 'm2'
);

metaopsTimelineEl.querySelector('[data-msg-fork-at="m2"]').click();
check('点击从此分叉发出 metaopsForkAt(messageId=m2)',
  dash.lastPosted()?.command === 'metaopsForkAt' &&
  dash.lastPosted()?.slotId === 'slot_root' &&
  dash.lastPosted()?.messageId === 'm2'
);

metaopsTimelineEl.querySelector('[data-msg-range-start="m1"]').click();
metaopsTimelineEl.querySelector('[data-msg-range-end="m2"]').click();
dash.doc.getElementById('metaopsCompactStrategy').value = 'pointer_fold';
dash.doc.getElementById('metaopsCompactInstruction').value = '保留核心架构';
dash.doc.getElementById('btnMetaopsCompactPreview').click();
check('点击预览压缩发出 metaopsCompactRange(dryRun=true, strategy=pointer_fold)',
  dash.lastPosted()?.command === 'metaopsCompactRange' &&
  dash.lastPosted()?.dryRun === true &&
  dash.lastPosted()?.strategy === 'pointer_fold' &&
  dash.lastPosted()?.fromId === 'm1' &&
  dash.lastPosted()?.toId === 'm2' &&
  dash.lastPosted()?.instruction === '保留核心架构'
);

dash.postToWebview({
  type: 'metaopsCompactPreview',
  preview: {
    slotId: 'slot_root',
    strategy: 'pointer_fold',
    dryRun: true,
    summary: 'Preview summary text',
    compactedCount: 2,
    tokensBefore: 180,
    tokensAfter: 90,
  },
});
check('收到压缩预览后渲染摘要与 token 对比',
  dash.doc.getElementById('metaopsCompactPreviewBox').style.display === 'flex' &&
  dash.doc.getElementById('metaopsCompactPreviewSummary').innerText.includes('Preview summary text')
);

dash.doc.getElementById('btnMetaopsCompactConfirm').click();
check('点击确认应用发出 metaopsCompactRange(dryRun=false)',
  dash.lastPosted()?.command === 'metaopsCompactRange' &&
  dash.lastPosted()?.dryRun === false
);

dash.doc.getElementById('btnMetaopsResume').click();
check('点击恢复会话发出 metaopsResume',
  dash.lastPosted()?.command === 'metaopsResume' &&
  dash.lastPosted()?.slotId === 'slot_root'
);

const metaopsHtml = getDashboardHtml('metaops');
check('getDashboardHtml(metaops) 以元操作专页为初始页', metaopsHtml.includes("let currentSection = 'metaops'"));
check('extension.ts 处理 metaops 全部消息命令',
  ['metaopsListSessions', 'metaopsGetSession', 'metaopsTrim', 'metaopsCompactRange', 'metaopsForkAt', 'metaopsResume'].every(c => extSrc.includes(`case '${c}'`))
);

console.log(`\n[PASS] verify-dashboard 全部 ${passed} 项双域断言通过`);
