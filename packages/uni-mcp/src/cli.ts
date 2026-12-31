/**
 * @uni/uni-mcp - CLI 参数解析与 stdio 服务端启动入口
 *
 * 参数与环境变量优先级：
 * - `--url <http://...>` > `UNION_GATEWAY_URL` > `discoverActiveServer()`（`UNI_SERVER_URL` → `~/.union/active-server.json` → 默认兜底）
 * - `--token <tok>` > `UNION_GATEWAY_TOKEN` > `discovered.meta?.token`
 * - `--client <name>` > `UNI_MCP_CLIENT` > `'uni-mcp'`
 * - `--read-only` / `UNI_MCP_READ_ONLY=1|true|yes`
 * - `--allow <ns1,ns2>` / `UNI_MCP_ALLOWED_NAMESPACES`
 * - `--deny <tool1,tool2>` / `UNI_MCP_DENIED_TOOLS`
 */
import { createGatewayRemoteClient, discoverActiveServer } from '@uni/gateway-client';
import { UNI_MCP_SERVER_NAME, UNI_MCP_SERVER_VERSION, UniMcpServer } from './server.js';
import { agentDatasetTools, agentTransport } from './agentDataset.js';
import type { ServeStdioOptions } from './protocol.js';

export interface ParsedCliOptions {
  url?: string;
  token?: string;
  client: string;
  readOnly: boolean;
  allowedNamespaces: string[];
  deniedTools: string[];
  help: boolean;
  version: boolean;
}

function parseBoolEnv(raw: string | undefined): boolean {
  if (!raw) return false;
  const v = raw.trim().toLowerCase();
  return v === '1' || v === 'true' || v === 'yes' || v === 'on';
}

function splitCsv(raw: string | undefined): string[] {
  if (!raw) return [];
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

export function parseCliArgs(
  argv: string[],
  env: Record<string, string | undefined> = process.env
): ParsedCliOptions {
  let url = env.UNION_GATEWAY_URL?.trim() || undefined;
  let token = env.UNION_GATEWAY_TOKEN?.trim() || undefined;
  let client = env.UNI_MCP_CLIENT?.trim() || 'uni-mcp';
  let readOnly = parseBoolEnv(env.UNI_MCP_READ_ONLY);
  const allowedNamespaces = splitCsv(env.UNI_MCP_ALLOWED_NAMESPACES);
  const deniedTools = splitCsv(env.UNI_MCP_DENIED_TOOLS);
  let help = false;
  let version = false;

  const takeValue = (i: number, flag: string, inlineVal?: string): { value: string; nextIdx: number } => {
    if (inlineVal !== undefined) {
      return { value: inlineVal, nextIdx: i };
    }
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) {
      throw new Error(`参数 ${flag} 缺少取值`);
    }
    return { value: next, nextIdx: i + 1 };
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      help = true;
      continue;
    }
    if (arg === '-v' || arg === '--version') {
      version = true;
      continue;
    }
    if (arg === '--read-only') {
      readOnly = true;
      continue;
    }
    if (arg === '--no-read-only') {
      readOnly = false;
      continue;
    }

    const eqIdx = arg.indexOf('=');
    const flag = eqIdx === -1 ? arg : arg.slice(0, eqIdx);
    const inlineVal = eqIdx === -1 ? undefined : arg.slice(eqIdx + 1);

    if (flag === '--url') {
      const { value, nextIdx } = takeValue(i, flag, inlineVal);
      url = value.trim();
      i = nextIdx;
    } else if (flag === '--token') {
      const { value, nextIdx } = takeValue(i, flag, inlineVal);
      token = value.trim();
      i = nextIdx;
    } else if (flag === '--client') {
      const { value, nextIdx } = takeValue(i, flag, inlineVal);
      client = value.trim() || 'uni-mcp';
      i = nextIdx;
    } else if (flag === '--allow') {
      const { value, nextIdx } = takeValue(i, flag, inlineVal);
      allowedNamespaces.push(...splitCsv(value));
      i = nextIdx;
    } else if (flag === '--deny') {
      const { value, nextIdx } = takeValue(i, flag, inlineVal);
      deniedTools.push(...splitCsv(value));
      i = nextIdx;
    } else {
      throw new Error('未知参数（使用 --help 查看用法）。');
    }
  }

  return {
    url,
    token,
    client,
    readOnly,
    allowedNamespaces: Array.from(new Set(allowedNamespaces)),
    deniedTools: Array.from(new Set(deniedTools)),
    help,
    version,
  };
}

export function formatCliHelp(): string {
  return [
    `${UNI_MCP_SERVER_NAME} v${UNI_MCP_SERVER_VERSION} — Union 独立纯协议 MCP 前端（stdio JSON-RPC 2.0）`,
    '',
    '用法:',
    '  uni-mcp [选项]',
    '',
    '选项:',
    '  --url <http://...>    显式指定 UniEngine Gateway 地址（未指定时自动发现 ~/.union/active-server.json）',
    '  --token <tok>         Gateway 鉴权令牌',
    '  --client <name>       客户端标识（默认 uni-mcp）',
    '  --read-only           只读策略：拦截所有 write 与 execute 类工具',
    '  --allow <ns1,ns2>     命名空间白名单（pointer,vault,dataset,cards,office,agents,ptc,quote）',
    '  --deny <t1,t2>        显式禁用的工具名列表',
    '  -v, --version         输出版本号',
    '  -h, --help            显示帮助信息',
    '',
    '环境变量:',
    '  UNION_GATEWAY_URL          UniEngine Gateway 地址',
    '  UNION_AGENT_TOKEN          仅限环境变量。启用本机 Agent 表格与图协作，须指定 --url 或 UNION_GATEWAY_URL。',
    '                             无此凭据时仅提供兼容只读工具，--no-read-only 不能解除限制。',
    '  UNION_GATEWAY_TOKEN        Gateway 鉴权令牌',
    '  UNI_MCP_READ_ONLY          1 / true 开启只读模式',
    '  UNI_MCP_ALLOWED_NAMESPACES 逗号分隔允许命名空间',
    '  UNI_MCP_DENIED_TOOLS       逗号分隔禁用工具名',
    '  UNI_MCP_CLIENT             客户端标识',
  ].join('\n');
}

export interface RunCliOptions extends ServeStdioOptions {
  env?: Record<string, string | undefined>;
}

export async function runUniMcpCli(
  argv: string[],
  io: RunCliOptions = {}
): Promise<number> {
  const stderr = io.stderr ?? process.stderr;
  const env = io.env ?? process.env;
  const parsed = parseCliArgs(argv, env);

  if (parsed.help) {
    stderr.write(`${formatCliHelp()}\n`);
    return 0;
  }
  if (parsed.version) {
    stderr.write(`${UNI_MCP_SERVER_NAME} ${UNI_MCP_SERVER_VERSION}\n`);
    return 0;
  }

  const agent = env.UNION_AGENT_TOKEN === undefined
    ? undefined : agentTransport(parsed.url, env.UNION_AGENT_TOKEN);
  const fetchFn: typeof fetch = agent?.fetchFn ?? ((url, init) => fetch(url, { ...init, redirect: 'error' }));
  let serverUrl = agent?.serverUrl ?? parsed.url;
  let token = agent ? undefined : parsed.token;
  let source = 'explicit';

  if (!serverUrl || serverUrl.toLowerCase() === 'auto') {
    const discovered = await discoverActiveServer(undefined, {
      env, fetchFn,
    });
    serverUrl = discovered.url;
    source = discovered.source;
    if (!token && discovered.meta?.token) {
      token = discovered.meta.token;
    }
  }

  const client = createGatewayRemoteClient({
    serverUrl,
    token,
    fetchFn,
    client: agent ? 'uni-mcp' : parsed.client,
  });

  const lifetime = new AbortController();
  const readOnly = !agent || parsed.readOnly;
  const server = new UniMcpServer({
    client,
    ...(agent ? {
      tools: agentDatasetTools(lifetime.signal), resources: [],
      instructions: 'Use revision from read for patch/save. On CONFLICT re-read and merge. Continue changes with after=cursor.',
    } : {}),
    policy: {
      readOnly,
      allowedNamespaces: parsed.allowedNamespaces,
      deniedTools: parsed.deniedTools,
    },
  });

  stderr.write(
    `[uni-mcp] listening on stdio -> mode=${agent ? 'agentDataset' : 'legacy'} (source=${source}, readOnly=${readOnly})\n`
  );

  const running = server.serveStdio({
    input: io.input,
    output: io.output,
    waitTools: agent ? new Set(['union_dataset_changes', 'union_dataset_audit']) : undefined,
    stderr,
  });

  const onSignal = (): void => {
    running.close();
  };
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);

  try {
    await running.done;
    return 0;
  } finally {
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
    lifetime.abort();
    client.dispose();
  }
}
