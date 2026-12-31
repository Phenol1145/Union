import { DEFAULT_UNIGATEWAY_SERVER_URL } from '@uni/gateway-client'
import { runUniMcpCli } from '@uni/uni-mcp'

// The installed bridge runs as its own Node process. Do not load VS Code,
// discover other Vaults, inherit administrative credentials or forward flags.
async function main() {
  if (process.argv.length !== 2) {
    process.stderr.write('UniMCP 不接受命令行参数。请用 UNION_GATEWAY_URL 选择本机网关。\n')
    return 2
  }
  const endpoint = process.env.UNION_GATEWAY_URL ?? DEFAULT_UNIGATEWAY_SERVER_URL
  const match = /^http:\/\/127\.0\.0\.1:([1-9]\d{0,4})\/?$/.exec(endpoint)
  if (!match || Number(match[1]) > 65535) {
    process.stderr.write('UniMCP 仅连接 http://127.0.0.1:<端口> 形式的本机 UniGateway。\n')
    return 2
  }
  const url = 'http://127.0.0.1:' + match[1]
  const response = await fetch(url + '/health', {redirect:'error', signal:AbortSignal.timeout(4000)})
  const health = response.ok ? await response.json() as {
    ok?: boolean; serviceId?: string; services?: {id?: string}[]
  } : undefined
  if (health?.ok !== true || health.serviceId !== 'unigateway' ||
      !Array.isArray(health.services) || !health.services.some(item => item?.id === 'unidataengine')) {
    process.stderr.write('UniMCP 未找到就绪的 UniGateway 和 UniDataEngine，请检查本机端口和资料库服务。\n')
    return 1
  }
  const token = process.env.UNION_AGENT_TOKEN
  const args = ['--url', url, '--allow', 'dataset']
  if (token === undefined) args.push('--read-only')
  // An explicitly empty/invalid credential must fail, never drop into legacy mode.
  return runUniMcpCli(args, {env: {
    UNION_AGENT_TOKEN: token,
    UNI_MCP_READ_ONLY: process.env.UNI_MCP_READ_ONLY,
  }})
}

main().then(code => { process.exitCode = code }).catch(() => {
  process.stderr.write('UniMCP 启动失败，请确认本机 UniGateway、UniDataEngine 和代理授权可用。\n')
  process.exitCode = 1
})
