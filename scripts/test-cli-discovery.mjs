#!/usr/bin/env node
/**
 * 端到端自证：uni-cli 实例控制面 × @uni/gateway-client 自动发现（Task 4）
 *
 * 场景链路（全部在隔离的 UNI_STATE_DIR 临时目录中进行，不污染 ~/.union）：
 *   1. `uni server start`（daemon）启动实例 A（独立 vault）
 *   2. 免配置客户端（serverUrl='auto'）→ /health 探活 + /rpc vault.info 命中 A
 *   3. daemon 启动实例 B（另一 vault）→ `uni server use <B>` 切换全局活跃指针
 *   4. 同一客户端实例不重建 → 下一次请求无缝迁移到 B（RPC 证明路由到 B 的 vault）
 *   5. `uni server stop <B>` → 注册中心自愈修复活跃指针回 A → 客户端故障后自动回切 A
 *   6. `uni server stop all` 清理全部实例与状态，临时目录移除
 *
 * 运行：node scripts/test-cli-discovery.mjs（退出码 0 = 全部通过）
 */
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { createGatewayRemoteClient } from '../packages/gateway-client/dist/index.js';
import {
  runCli,
  startDaemonServer,
} from '../packages/uni-cli/dist/index.js';

const log = (line) => console.log(`[cli-discovery] ${line}`);
const failedAssertions = [];

async function step(name, fn) {
  try {
    await fn();
    log(`✔ ${name}`);
  } catch (err) {
    failedAssertions.push(name);
    console.error(`✖ ${name}\n  ${err && err.stack ? err.stack : err}`);
  }
}

/** CLI 输出收集器（runCli io 注入） */
function cliIo() {
  const lines = [];
  return {
    lines,
    io: {
      stdout: (l) => lines.push(l),
      stderr: (l) => lines.push(l),
    },
  };
}

async function main() {
  // 隔离状态目录（真实用户 ~/.union 不受影响）
  const stateDir = await fs.mkdtemp(path.join(os.tmpdir(), 'uni-e2e-discovery-'));
  const vaultA = await fs.mkdtemp(path.join(os.tmpdir(), 'uni-e2e-vault-a-'));
  const vaultB = await fs.mkdtemp(path.join(os.tmpdir(), 'uni-e2e-vault-b-'));
  process.env.UNI_STATE_DIR = stateDir;

  const portBase = 41000 + Math.floor(Math.random() * 15000);
  const portA = portBase;
  const portB = portBase + 1;

  const client = createGatewayRemoteClient({
    serverUrl: 'auto',
    discovery: { stateDir },
    client: 'e2e-cli-discovery',
  });

  let handleA;
  let handleB;

  try {
    await step('daemon 启动实例 A（uni server start --daemon）', async () => {
      handleA = await startDaemonServer({ port: portA, vaultRoot: vaultA });
      log(`  A: ${handleA.meta.serverUrl} (pid ${handleA.pid}, vault ${handleA.meta.vaultRoot})`);
      assert.equal(handleA.meta.port, portA);
    });

    await step('免配置客户端（auto）探活 /health 命中活跃实例 A', async () => {
      const health = await client.ping();
      assert.equal(health.ok, true);
      assert.equal(health.service, 'uniengine-gateway');
      assert.equal(client.currentServerUrl, handleA.meta.serverUrl);
    });

    await step('免配置客户端 RPC（vault.info）命中 A 的 vault', async () => {
      const info = await client.vault.info({});
      assert.equal(path.resolve(info.root), path.resolve(vaultA));
    });

    await step('daemon 启动实例 B（另一 vault，自动注册）', async () => {
      handleB = await startDaemonServer({ port: portB, vaultRoot: vaultB });
      log(`  B: ${handleB.meta.serverUrl} (pid ${handleB.pid}, vault ${handleB.meta.vaultRoot})`);
      assert.equal(handleB.meta.port, portB);
    });

    await step('uni server use <B> 切换全局活跃实例', async () => {
      const { lines, io } = cliIo();
      const code = await runCli(['server', 'use', String(portB)], io);
      assert.equal(code, 0, `server use 输出: ${lines.join(' | ')}`);
    });

    await step('同一客户端不重建：下一次请求无缝迁移到 B', async () => {
      const health = await client.ping();
      assert.equal(health.ok, true);
      assert.equal(client.currentServerUrl, handleB.meta.serverUrl);
      const info = await client.vault.info({});
      assert.equal(path.resolve(info.root), path.resolve(vaultB));
    });

    await step('uni server stop <B>：注册中心自愈活跃指针回 A', async () => {
      const { lines, io } = cliIo();
      const code = await runCli(['server', 'stop', String(portB)], io);
      assert.equal(code, 0, `server stop 输出: ${lines.join(' | ')}`);
      handleB = null;
    });

    await step('客户端故障自愈：自动回切到修复后的活跃实例 A', async () => {
      const info = await client.vault.info({});
      assert.equal(client.currentServerUrl, handleA.meta.serverUrl);
      assert.equal(path.resolve(info.root), path.resolve(vaultA));
    });

    await step('uni server status 报告活跃实例 A 且健康', async () => {
      const { lines, io } = cliIo();
      const code = await runCli(['server', 'status'], io);
      assert.equal(code, 0, `server status 输出: ${lines.join(' | ')}`);
      assert.ok(lines.some(l => l.includes('UP')), '状态应包含 UP 健康标记');
      assert.ok(lines.some(l => l.includes(handleA.meta.serverUrl)), '状态应包含实例 A 地址');
    });

    client.dispose();

    await step('uni server stop all 清理全部实例', async () => {
      const { lines, io } = cliIo();
      const code = await runCli(['server', 'stop', 'all'], io);
      assert.equal(code, 0, `server stop all 输出: ${lines.join(' | ')}`);
    });

    await step('清理后状态目录无残留实例与活跃指针', async () => {
      const instanceFiles = await fs.readdir(path.join(stateDir, 'instances')).catch(() => []);
      assert.equal(instanceFiles.length, 0, `instances/ 应为空，实际: ${instanceFiles.join(',')}`);
      await assert.rejects(() => fs.access(path.join(stateDir, 'active-server.json')));
    });
  } finally {
    // 清理：停掉可能残留的测试实例 + 移除临时目录
    try {
      client.dispose();
    } catch { /* 已释放 */ }
    const { io } = cliIo();
    await runCli(['server', 'stop', 'all'], io).catch(() => undefined);
    for (const dir of [stateDir, vaultA, vaultB]) {
      await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  if (failedAssertions.length > 0) {
    console.error(`\n[cli-discovery] 失败 ${failedAssertions.length} 项: ${failedAssertions.join('; ')}`);
    process.exitCode = 1;
    return;
  }
  log('全部通过：CLI 实例控制面 × gateway-client 自动发现 × 无缝切换 × 故障自愈');
}

main().catch((err) => {
  console.error(`[cli-discovery] 脚本异常: ${err && err.stack ? err.stack : err}`);
  process.exitCode = 1;
});
