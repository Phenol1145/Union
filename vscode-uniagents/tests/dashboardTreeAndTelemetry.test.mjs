import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = join(__dirname, '..');

const dashboardSrc = readFileSync(join(root, 'src', 'dashboardHtml.ts'), 'utf8');
const extensionSrc = readFileSync(join(root, 'src', 'extension.ts'), 'utf8');
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));

test('supervision tree removes legacy spawn buttons and name input', () => {
  assert.equal(dashboardSrc.includes('btnMetaSpawnRoot'), false);
  assert.equal(dashboardSrc.includes('btnMetaSpawnChild'), false);
  assert.equal(dashboardSrc.includes('metaNewSlotName'), false);
  assert.equal(dashboardSrc.includes('id="metaNewSlotModel"'), true);
});

test('metaNewSlotModel removes hardcoded 4-model option list and uses dynamic syncMetaDefaultModelOptions', () => {
  const selectMatch = dashboardSrc.match(/<select[^>]*id="metaNewSlotModel"[^>]*>([\s\S]*?)<\/select>/);
  assert.ok(selectMatch, 'expected #metaNewSlotModel select in dashboardHtml.ts');
  const inner = selectMatch[1];
  assert.equal(inner.includes('deepseek/deepseek-reasoner'), false);
  assert.equal(inner.includes('deepseek/deepseek-chat'), false);
  assert.equal(inner.includes('openai/gpt-4o-mini'), false);
  assert.equal(inner.includes('anthropic/claude-sonnet-4-5'), false);
  assert.equal(inner.includes('请先在「设置」中注册 Provider'), true);
  assert.equal(dashboardSrc.includes('function syncMetaDefaultModelOptions()'), true);
});

test('live telemetry refresh is wired on tab switch, stream completion, and agents.meta RPC mutations', () => {
  assert.equal(dashboardSrc.includes("command: 'refreshTelemetry'"), true);
  assert.equal(dashboardSrc.includes('暂无活跃会话'), true);
  assert.equal(extensionSrc.includes("case 'refreshTelemetry':"), true);
  assert.equal(extensionSrc.includes('if (ev.client === CLIENT_ID) return;'), false);
  assert.equal(pkg.version, '2.0.0');
});

test('modified sources contain zero colored Unicode emojis', () => {
  const emojiRe = /\p{Extended_Pictographic}/u;
  assert.equal(emojiRe.test(dashboardSrc), false);
  assert.equal(emojiRe.test(extensionSrc), false);
});
