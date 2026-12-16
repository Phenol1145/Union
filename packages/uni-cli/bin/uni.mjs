#!/usr/bin/env node
/**
 * ue / uniengine / uni - UniEngine 全局控制面 CLI 可执行入口
 *
 * 通过 fs.realpathSync 解析软链接真实绝对路径后再定位 ../dist/cli.js，
 * 确保从 ~/.local/bin/ue、uniengine、uni 任意软链入口启动均可准确加载，
 * 并将调用程序名透传给 help / version 输出。
 * daemon 子进程（UNI_CLI_DAEMON_CHILD=1）亦经由本入口复入前台启动路径。
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const rawProg = path.basename(process.argv[1] || 'ue');
const progName = rawProg.endsWith('.mjs') ? rawProg.slice(0, -4) : rawProg;

try {
  const realScriptPath = fs.realpathSync(fileURLToPath(import.meta.url));
  const cliEntryPath = path.resolve(path.dirname(realScriptPath), '../dist/cli.js');
  const { runCli } = await import(pathToFileURL(cliEntryPath).href);
  const code = await runCli(process.argv.slice(2), { progName });
  process.exit(code);
} catch (e) {
  console.error(`${progName} 内部错误: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
  process.exit(1);
}
