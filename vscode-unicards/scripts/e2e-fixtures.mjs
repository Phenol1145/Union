import { build } from 'esbuild'
import { createRequire } from 'module'
import { mkdirSync, writeFileSync } from 'fs'
import { fileURLToPath, pathToFileURL } from 'url'
import path from 'path'

/**
 * Playwright E2E 夹具生成：构建三份 Webview HTML 到 /tmp/unicards-e2e/
 * 与 scripts/verify-html.mjs 共用同一 esbuild 产物目录（/tmp/unicards-verify）
 */

const require = createRequire(import.meta.url)
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const outDir = '/tmp/unicards-e2e'
mkdirSync(outDir, { recursive: true })

await build({
  entryPoints: [
    path.join(root, 'src/reviewHtml.ts'),
    path.join(root, 'src/browserHtml.ts'),
    path.join(root, 'src/statsHtml.ts'),
  ],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  outdir: '/tmp/unicards-verify',
  logLevel: 'silent',
})

const { renderReviewHtml } = require('/tmp/unicards-verify/reviewHtml.js')
const { renderBrowserHtml } = require('/tmp/unicards-verify/browserHtml.js')
const { renderStatsHtml } = require('/tmp/unicards-verify/statsHtml.js')

const decks = [{ id: 'd1', name: '核心概念::计算机' }, { id: 'd2', name: '英语::高频词' }]
const models = [
  { id: 'basic', name: 'Basic', type: 'standard', fields: ['Front', 'Back'] },
  { id: 'cloze', name: 'Cloze', type: 'cloze', fields: ['Text', 'Extra'] },
]

writeFileSync(path.join(outDir, 'review.html'), renderReviewHtml({
  deckName: '核心概念::计算机', counts: { new: 2, learning: 1, due: 1 },
  decks, models, queueCount: 4, totalInDeck: 4,
  item: null, flipped: false, canUndo: false,
  session: { phase: 'start', total: 0, done: 0, remaining: 0, ratings: { 1: 0, 2: 0, 3: 0, 4: 0 }, buried: 0, suspended: 0, startedAt: null, finishedAt: null },
}))

writeFileSync(path.join(outDir, 'browser.html'), renderBrowserHtml({
  query: '',
  decks, models,
  rows: [
    {
      cardId: 'c1', noteId: 'n1', deckName: '核心概念::计算机', state: 'review',
      suspended: false, buried: false, intervalDays: 3, stability: 2.6, lapses: 1, flag: 1,
      dueText: '已到期', frontPreview: '<p>卡片 1 正面</p>',
    },
    {
      cardId: 'c2', noteId: 'n2', deckName: '英语::高频词', state: 'new',
      suspended: false, buried: false, intervalDays: 0, stability: 0, lapses: 0, flag: 0,
      dueText: '今天', frontPreview: '<p>The manager <span class="cloze-blank">[称赞]</span> her…</p>',
    },
  ],
  total: 2, selectedNoteId: null, selectedCardIds: [], editor: null,
}))

writeFileSync(path.join(outDir, 'stats.html'), renderStatsHtml({
  todayReviewed: 12, retention: 91.7,
  breakdown: { new: 5, learning: 2, review: 8, suspended: 1, buried: 1, total: 17 },
  heatmap: Array.from({ length: 30 }, (_, i) => ({ date: `2026-10-${String(i + 1).padStart(2, '0')}`, count: i === 29 ? 12 : i % 3 })),
}))

console.log(`fixtures written to ${outDir}`)
console.log(pathToFileURL(outDir).href)
