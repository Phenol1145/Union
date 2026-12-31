#!/usr/bin/env node
/**
 * uni-mcp — Union 独立纯协议 MCP 前端 CLI 可执行入口
 *
 * 严格遵循 MCP stdio 契约：
 * - stdout 仅输出单行 JSON-RPC 2.0 帧
 * - 启动信息与异常日志一律走 stderr
 */
import { runUniMcpCli } from '../dist/cli.js';

try {
  const code = await runUniMcpCli(process.argv.slice(2));
  process.exitCode = code;
} catch (err) {
  process.stderr.write(
    `[uni-mcp] 启动失败: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}\n`
  );
  process.exitCode = 1;
}
