import { build } from 'esbuild'
import { createRequire } from 'module'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { fileURLToPath, pathToFileURL } from 'url'
import path from 'path'
import vm from 'node:vm'

/**
 * UniAnki Webview HTML 校验脚本：
 * [0] @uni/unicards 内核 KaTeX MathML 公式渲染（$..$ / $$..$$ / \(..\) / \[..\] / Cloze 内嵌）
 * [1] Review / Browser / Stats HTML 静态结构断言（关键控件 / 快捷键 / 协议消息）
 * [2] 最小 DOM shim + Node vm 实测关键前端流（渲染状态机 / 快速编辑 / 评分防抖 / 完形填空包裹 / 热力图 SVG）
 * [3] 打包与扩展契约（unianki.* 命令 / 视图 / 配置回落 / apkg 与引擎信息接线）
 */

const require = createRequire(import.meta.url)
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

const outdir = mkdtempSync(path.join(tmpdir(), 'unicards-verify-'))
process.once('exit', () => rmSync(outdir, { recursive: true, force: true }))

await build({
  entryPoints: [
    path.join(root, 'src/reviewHtml.ts'),
    path.join(root, 'src/browserHtml.ts'),
    path.join(root, 'src/statsHtml.ts'),
    path.join(root, 'src/deckTree.ts'),
    path.join(root, 'src/cardStripHtml.ts'),
    path.join(root, 'src/templateStudioHtml.ts'),
  ],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  outdir,
  logLevel: 'silent',
})

const { renderReviewHtml } = require(path.join(outdir, 'reviewHtml.js'))
const { renderBrowserHtml } = require(path.join(outdir, 'browserHtml.js'))
const { renderStatsHtml, buildHeatmapSvg, buildBreakdownSvg } = require(path.join(outdir, 'statsHtml.js'))
const { buildDeckTree, buildLectureTree } = require(path.join(outdir, 'deckTree.js'))
const { renderCardStripHtml } = require(path.join(outdir, 'cardStripHtml.js'))
const { renderTemplateStudioHtml } = require(path.join(outdir, 'templateStudioHtml.js'))
const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'))

let failures = 0
function check(name, cond) {
  if (cond) console.log(`  PASS  ${name}`)
  else { failures++; console.log(`  FAIL  ${name}`) }
}

// ============================================================
// [0] @uni/unicards 内核：KaTeX MathML 公式渲染
// ============================================================

console.log('\n[0] UniAnki / @uni/unicards 内核 KaTeX MathML 公式渲染')

const unicardsDist = path.resolve(root, '../packages/unicards/dist/src/index.js')
let uc = null
try { uc = await import(pathToFileURL(unicardsDist).href) } catch { uc = null }
check('内核 dist 已构建（先在 packages/unicards 执行 npm run build）', !!uc)
if (uc) {
  const inline = uc.mdLiteToHtml('结果 $\\frac{a}{b} + \\sqrt{2}$ 成立')
  check('MathML: $..$ 行内公式 → 原生 <math> + <mfrac>/<msqrt>', inline.includes('<span class="uc-math">')
    && inline.includes('<math xmlns="http://www.w3.org/1998/Math/MathML">') && inline.includes('<mfrac>') && inline.includes('<msqrt>'))
  const inlineParen = uc.mdLiteToHtml('欧拉 \\(e^{i\\pi}=-1\\) 公式')
  check('MathML: \\(..\\) 行内定界符', inlineParen.includes('<span class="uc-math">') && inlineParen.includes('<msup>'))
  const block = uc.mdLiteToHtml('前文\n$$\n\\int_0^1 x\\,dx = \\frac{1}{2}\n$$\n后文')
  check('MathML: $$..$$ 块级公式（跨行）→ uc-math-block + display="block"', block.includes('<div class="uc-math-block">')
    && block.includes('display="block"') && block.includes('<p>前文</p>') && block.includes('<p>后文</p>'))
  const blockBracket = uc.mdLiteToHtml('\\[\\sum_{k=1}^{n} k\\]')
  check('MathML: \\[..\\] 块级定界符 → <munderover>', blockBracket.includes('<div class="uc-math-block">') && blockBracket.includes('<munderover>'))
  const clozeNote = { id: 'n1', modelId: 'cloze', deckId: 'd1', fields: { Text: '{{c1::$e^{i\\pi}=-1$}}', Extra: '' }, tags: [], createdAt: 0, updatedAt: 0 }
  const clozeBack = uc.renderCardSide(clozeNote, uc.CLOZE_MODEL, 1, 'back')
  check('MathML: Cloze 揭示位内嵌公式同样渲染', clozeBack.includes('<span class="cloze-reveal"><span class="uc-math">')
    && clozeBack.includes('<math xmlns="http://www.w3.org/1998/Math/MathML">') && clozeBack.includes('e^{i\\pi}=-1'))
  const katexDep = JSON.parse(readFileSync(path.join(root, '../packages/unicards/package.json'), 'utf8'))
  check('MathML: unicards 依赖 katex ^0.16.27', katexDep.dependencies && katexDep.dependencies.katex === '^0.16.27')
}
const uiSharedSrc = readFileSync(path.join(root, 'src/uiShared.ts'), 'utf8')
check('MathML: uiShared 提供 .uc-math-block / math 样式（零外部 CSS/字体）', uiSharedSrc.includes('.uc-cardface .uc-math-block')
  && uiSharedSrc.includes('.uc-cardface math') && uiSharedSrc.includes('.uc-cardface .uc-math {'))

// ============================================================
// [1] 静态结构断言
// ============================================================

console.log('\n[1] Review / Browser / Stats HTML 静态结构')

const reviewItem = {
  cardId: 'c1', noteId: 'n1',
  front: '<p>什么是<span class="cloze-blank">[…]</span>？</p>',
  back: '<p><span class="cloze-reveal">图灵测试</span></p>',
  sourcePointer: 'src/notes/turing.md', flag: 1, ord: 1,
  modelId: 'basic', deckId: 'd1',
  lectureIds: ['lec1', 'lec2'],
  lectureNames: ['CS101::Lecture 01', 'AI::Ethics'],
  fields: { Front: '什么是图灵测试？', Back: '图灵测试' },
  tags: ['cs', 'ai'], modelFields: ['Front', 'Back'],
  previews: {
    '1': { intervalText: '1m', nextState: 'learning' },
    '2': { intervalText: '5m', nextState: 'learning' },
    '3': { intervalText: '10m', nextState: 'learning' },
    '4': { intervalText: '15d', nextState: 'review' },
  },
}
const reviewFixtures = {
  decks: [{ id: 'd1', name: '核心概念::计算机' }, { id: 'd2', name: '英语::高频词' }],
  models: [
    { id: 'basic', name: 'Basic', type: 'standard', fields: ['Front', 'Back'] },
    { id: 'cloze', name: 'Cloze', type: 'cloze', fields: ['Text', 'Extra'] },
  ],
}
/** 会话统计构造器（使用模式三阶段状态机 fixture） */
const mkSession = (over = {}) => Object.assign({
  phase: 'start', total: 0, done: 0, remaining: 0,
  ratings: { 1: 0, 2: 0, 3: 0, 4: 0 }, buried: 0, suspended: 0, startedAt: null, finishedAt: null,
}, over)
const reviewHtml = renderReviewHtml({
  deckName: '核心概念::计算机',
  counts: { new: 3, learning: 1, due: 2 },
  ...reviewFixtures,
  queueCount: 6,
  totalInDeck: 12,
  item: reviewItem,
  flipped: false,
  canUndo: true,
  session: mkSession({ phase: 'reviewing', total: 6, done: 2, remaining: 4, startedAt: 1, ratings: { 1: 1, 2: 0, 3: 1, 4: 0 } }),
})
check('Review: 牌组名与队列计数渲染（boot JSON 注入）', reviewHtml.includes('"deckName":"核心概念::计算机"') && reviewHtml.includes('"new":3') && reviewHtml.includes('"due":2') && reviewHtml.includes('"queueCount":6'))
check('Review: 模式切换条（使用模式 / 编辑模式）', ['ucModeBar', 'ucModeUse', 'ucModeEdit'].every(id => reviewHtml.includes(`id="${id}"`))
  && reviewHtml.includes('使用模式') && reviewHtml.includes('编辑模式'))
check('Review: 模式切换协议（switchMode mode:edit / switchToEdit）', reviewHtml.includes("type: 'switchMode'") && reviewHtml.includes("mode: 'edit'") && reviewHtml.includes("type: 'switchToEdit'"))
check('Review: 开始页面（开始学习 / 复习 + startSession 协议）', reviewHtml.includes('id="ucStartBtn"') && reviewHtml.includes('开始学习 / 复习') && reviewHtml.includes("type: 'startSession'"))
check('Review: 开始页面计数（新卡/学习中/待复习/本轮待学/共 N 张）', ['新卡 ', '学习中 ', '待复习 ', '本轮待学', '共 '].every(t => reviewHtml.includes(t)) && ['ucPillNew', 'ucPillLearn', 'ucPillDue', 'ucPillQueue', 'ucPillTotal'].every(id => reviewHtml.includes(`id="${id}"`)))
check('Review: 空队列空态引导（演示牌组/新建 Lecture/进入编辑模式）', reviewHtml.includes('导入演示牌组') && reviewHtml.includes('新建 Lecture') && reviewHtml.includes('进入编辑模式') && reviewHtml.includes('id="ucStartEmpty"'))
check('Review: 复习卡多 Lecture 归属条（ucCardLectures + uc-lec-pill）', reviewHtml.includes('id="ucCardLectures"') && reviewHtml.includes('uc-lec-pill'))
check('Review: 顶部进度条（ucProgressTrack/ucProgressFill）', reviewHtml.includes('id="ucProgressTrack"') && reviewHtml.includes('id="ucProgressFill"') && reviewHtml.includes('（剩余 '))
check('Review: 撤销/埋藏/暂停中止/编辑/旗帜/结束本轮控件', ['ucUndoBtn', 'ucBuryBtn', 'ucSuspendBtn', 'ucEditBtn', 'ucFlagSel', 'ucEndBtn'].every(id => reviewHtml.includes(`id="${id}"`))
  && reviewHtml.includes('暂停/中止') && reviewHtml.includes('结束本轮'))
check('Review: 会话协议（endSession/restartSession/backToStart/openStats）', ["type: 'endSession'", "type: 'restartSession'", "type: 'backToStart'", "type: 'openStats'"].every(t => reviewHtml.includes(t)))
check('Review: 结束页面（本轮学习完成 + 统计摘要 + 动作按钮）', reviewHtml.includes('id="ucFinished"') && reviewHtml.includes('本轮学习完成')
  && reviewHtml.includes('已完成') && reviewHtml.includes('用时') && reviewHtml.includes('评分分布') && reviewHtml.includes('埋藏 / 暂停')
  && reviewHtml.includes('再来一轮') && reviewHtml.includes('返回开始页') && reviewHtml.includes('查看统计'))
check('Review: 翻面按钮 + 四档评分间隔文本注入', reviewHtml.includes('显示答案') && reviewHtml.includes('15d') && reviewHtml.includes('10m'))
check('Review: 快捷键 Space/1-4/z/b/s/e 注册', ['z', 'b', 's', 'e'].every(k => reviewHtml.includes(`'${k}'`)) && reviewHtml.includes("'1','2','3','4'"))
check('Review: sourcePointer 跳转链接协议', reviewHtml.includes("type: 'source'"))
check('Review: Cloze 空位/揭示样式钩子', reviewHtml.includes('cloze-blank') && reviewHtml.includes('cloze-reveal'))
check('Review: CSP 收紧（default-src none）', reviewHtml.includes("default-src 'none'"))
check('Review: CSP nonce 脚本（script-src nonce- + <script nonce> 成对 + 无 unsafe-inline script）',
  /script-src 'nonce-[A-Za-z0-9+/=]{8,}'/.test(reviewHtml) && /<script nonce="[^"]+">/.test(reviewHtml)
  && !/script-src[^"]*'unsafe-inline'/.test(reviewHtml)
  && /content="[^"]*script-src 'nonce-([^'"]+)'/.exec(reviewHtml)?.[1] === /<script nonce="([^"]+)">/.exec(reviewHtml)?.[1])
check('Review: nonce 可注入（确定性测试）+ 随机缺省（两次渲染 nonce 不同）',
  renderReviewHtml({ deckName: 'X', counts: { new: 0, learning: 0, due: 0 }, decks: [], models: [], item: null, flipped: false, canUndo: false }, 'TESTNONCE1234').includes("script-src 'nonce-TESTNONCE1234';")
  && renderReviewHtml({ deckName: 'X', counts: { new: 0, learning: 0, due: 0 }, decks: [], models: [], item: null, flipped: false, canUndo: false }, 'TESTNONCE1234').includes('<script nonce="TESTNONCE1234">')
  && (() => { const a = /nonce-([^'"]+)'/.exec(renderReviewHtml({ deckName: 'X', counts: { new: 0, learning: 0, due: 0 }, decks: [], models: [], item: null, flipped: false, canUndo: false })); const b = /nonce-([^'"]+)'/.exec(renderReviewHtml({ deckName: 'X', counts: { new: 0, learning: 0, due: 0 }, decks: [], models: [], item: null, flipped: false, canUndo: false })); return !!a && !!b && a[1] !== b[1] })())
check('Review: 无内联事件属性（onclick=/onchange= 等，绑定全部在 nonce 脚本内）',
  !/\son(click|change|input|load|error|keydown|keyup|submit|mouseover)="/.test(reviewHtml))
check('Review: readyState 安全引导（ucBoot + loading/else 双路径）', reviewHtml.includes('function ucBoot()')
  && reviewHtml.includes("if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', ucBoot); else ucBoot();"))
check('Review: window message 监听（宿主 postMessage → 渲染）', reviewHtml.includes("window.addEventListener('message'") && reviewHtml.includes("msg.type === 'state'"))
check('Review: 快速编辑抽屉（保存并刷新 / 浏览器打开 / 取消 Esc）', reviewHtml.includes('id="ucQuickEdit"') && reviewHtml.includes('保存并刷新')
  && reviewHtml.includes('在卡片浏览器中打开') && reviewHtml.includes('取消 (Esc)') && reviewHtml.includes("type: 'quickSave'"))
check('Review: 评分按钮四档文案（重来/困难/良好/简单）', reviewHtml.includes('重来') && reviewHtml.includes('困难')
  && reviewHtml.includes('良好') && reviewHtml.includes('简单') && reviewHtml.includes('data-rate='))
check('Review: 布局防溢出（#ucStage min-height/#ucCardBox margin auto/页脚换行/评分按钮自适应）', reviewHtml.includes('min-height: 0')
  && reviewHtml.includes('#ucCardBox { max-width: 760px; width: 100%; margin: auto; }')
  && reviewHtml.includes('flex-wrap: wrap; flex-shrink: 0;') && reviewHtml.includes('min-width: 105px; max-width: 175px; flex: 1 1 110px;'))
check('Review: 消息横幅（#ucMsg 非空时可见）', reviewHtml.includes('#ucMsg:not(:empty)'))
check('Review: 评分双击防抖 + 翻面防误触（文本选择/嵌套交互元素）', reviewHtml.includes('rateBusy') && reviewHtml.includes("closest('a, button, input, textarea, select')") && reviewHtml.includes('getSelection'))
check('Review: #ucFlipBtn 无参调用 doFlip（绕过交互元素守卫；卡片点击仍走守卫）', reviewHtml.includes("el('ucFlipBtn').onclick = () => doFlip()") && reviewHtml.includes("el('ucCard').onclick = doFlip"))

const browserHtml = renderBrowserHtml({
  query: 'is:due -is:suspended',
  lectureId: 'lec1',
  lectureName: 'CS101::Lecture 01',
  lectures: [{ id: 'lec1', name: 'CS101::Lecture 01' }, { id: 'lec2', name: 'AI::Ethics' }],
  decks: [{ id: 'd1', name: '英语::高频词' }],
  models: [{ id: 'cloze', name: 'Cloze', type: 'cloze', fields: ['Text', 'Extra'], builtin: true }],
  rows: [{
    cardId: 'c1', noteId: 'n1', deckName: '英语::高频词', lectureIds: ['lec1'], lectureNames: ['CS101::Lecture 01'],
    state: 'review', suspended: false, buried: false,
    intervalDays: 3, stability: 2.6, lapses: 1, flag: 1, dueText: '已到期',
    frontPreview: '<p>The manager <span class="cloze-blank">[称赞]</span> her…</p>',
  }],
  total: 1, selectedNoteId: null, selectedCardIds: [],
  editor: {
    noteId: null, modelId: 'cloze', deckId: 'd1', lectureIds: ['lec1'], fields: { Text: '{{c1::alpha}}', Extra: '' },
    tags: '', sourcePointer: '', ord: 1, previewFront: '<p>…</p>', previewBack: '<p>…</p>', dirty: true,
  },
})
check('Browser: 检索框 DSL placeholder（含 lecture:）', browserHtml.includes('lecture:CS101') && browserHtml.includes('-is:suspended'))
check('Browser: 模式切换条（使用模式 / 编辑模式 当前高亮）', ['ucModeBar', 'ucModeUse', 'ucModeEdit'].every(id => browserHtml.includes(`id="${id}"`))
  && browserHtml.includes('使用模式') && browserHtml.includes('编辑模式') && browserHtml.includes("type: 'switchMode'") && browserHtml.includes("mode: 'use'"))
check('Browser: 检索 chips（is:due/is:new/is:suspended/is:leech）', ['is:due', 'is:new', 'is:suspended', 'is:leech'].every(t => browserHtml.includes(`data-token="${t}"`)))
check('Browser: 表格列（正面/Lectures/状态/间隔/稳定性/失误/旗帜）', ['Lectures', '间隔', '稳定性', '失误'].every(t => browserHtml.includes(t)))
check('Browser: 行动作（暂停/埋藏/编辑）', browserHtml.includes('data-act="suspend"') && browserHtml.includes('data-act="bury"') && browserHtml.includes('data-act="edit"'))
check('Browser: Multi-Lecture Pill Picker + 内联新建 Lecture + 管理模板 + 自动保存状态',
  ['ucLecturePicker', 'ucOpenTemplatesBtn', 'ucEditModelInlineBtn', 'ucAutoSaveStatus', 'ucModelSel', 'ucTags', 'ucSource', 'ucPreview'].every(id => browserHtml.includes(`id="${id}"`)))
check('Browser: 独立模板工坊解耦（移除内嵌 #ucTemplateStudio 遮罩，点击发 openTemplateStudio）',
  !browserHtml.includes('id="ucTemplateStudio"')
  && browserHtml.includes("post({ type: 'openTemplateStudio'"))
check('Browser: 完形填空包裹按钮 + ⌘⇧C', browserHtml.includes('{{c1::…}}') && browserHtml.includes('包裹完形填空'))
check('Browser: 保存协议 + 自动保存协议 + ⌘S', browserHtml.includes("type: 'saveNote'") && browserHtml.includes("autoSave: true") && browserHtml.includes("msg.type === 'autoSaved'") && browserHtml.toLowerCase().includes("key.tolowercase() === 's'"))
check('Browser: 实时预览协议 previewNote', browserHtml.includes("type: 'preview'"))
check('Browser: 顶栏新建 Lecture 按钮 + createLecture 协议', browserHtml.includes('id="ucNewDeckBtn"') && browserHtml.includes('新建 Lecture') && browserHtml.includes("type: 'createLecture'"))
check('Browser: 新建卡片按钮 + newNote 协议（与 rows 无关）', browserHtml.includes('id="ucNewBtn"') && browserHtml.includes("el('ucNewBtn').onclick = () =>") && browserHtml.includes("type: 'newNote'"))
check('Browser: window message 监听 + 轻量 preview 消息', browserHtml.includes("window.addEventListener('message'") && browserHtml.includes("msg.type === 'state'") && browserHtml.includes("msg.type === 'preview'"))
check('Browser: 标签/来源输入即时写回 state.editor（防全量刷新回跳丢字）', browserHtml.includes('state.editor.tags = el(\'ucTags\').value') && browserHtml.includes('state.editor.sourcePointer = el(\'ucSource\').value'))
check('Browser: #ucDrawer flex-shrink:0 + max-width:48vw（窄窗口不吞表格动作列）', browserHtml.includes('flex-shrink: 0') && browserHtml.includes('max-width: 48vw'))
check('Browser: CSP nonce 脚本（script-src nonce- + <script nonce> 成对 + 无 unsafe-inline script）',
  /script-src 'nonce-[A-Za-z0-9+/=]{8,}'/.test(browserHtml) && /<script nonce="[^"]+">/.test(browserHtml)
  && !/script-src[^"]*'unsafe-inline'/.test(browserHtml)
  && /content="[^"]*script-src 'nonce-([^'"]+)'/.exec(browserHtml)?.[1] === /<script nonce="([^"]+)">/.exec(browserHtml)?.[1])
check('Browser: 无内联事件属性 + readyState 安全引导（ucBoot）',
  !/\son(click|change|input|load|error|keydown|keyup|submit|mouseover)="/.test(browserHtml)
  && browserHtml.includes('function ucBoot()') && browserHtml.includes("if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', ucBoot); else ucBoot();"))
check('Browser: 专注编辑工作室控件（位置计数器/上下张/表格切换/底栏卡片条/保存并下一张/FSRS遥测/公式代码工具栏）',
  ['ucPosPill', 'ucPrevCardBtn', 'ucNextCardBtn', 'ucToggleTableBtn', 'ucFocusStripBtn', 'ucSaveNextBtn', 'ucTelemetryBar', 'ucMathInlineBtn', 'ucMathBlockBtn', 'ucCodeInlineBtn'].every(id => browserHtml.includes(`id="${id}"`))
  && browserHtml.includes('uc-layout-focused') && browserHtml.includes('uc-layout-table')
  && browserHtml.includes("type: 'stepCard'") && browserHtml.includes("type: 'toggleViewMode'") && browserHtml.includes("type: 'focusStrip'"))

const stripHtml = renderCardStripHtml({
  lectureId: 'lec1',
  lectureName: 'CS101::Lecture 01',
  deckId: 'd1',
  deckName: 'CS101::Lecture 01',
  query: 'is:due',
  rows: [{
    cardId: 'c1', noteId: 'n1', deckName: '英语::高频词', lectureIds: ['lec1', 'lec2'], lectureNames: ['CS101::L1', 'AI::L2'],
    state: 'review',
    suspended: false, buried: false, intervalDays: 5, stability: 4.2, lapses: 0,
    flag: 1, dueText: '2d', frontPreview: '<p>Question</p>', snippet: 'Question',
  }],
  total: 1,
  activeIndex: 0,
  selectedNoteId: 'n1',
  selectedCardId: 'c1',
  isNewDraft: false,
  viewMode: 'focused',
  message: '',
})
check('CardStrip: 头部控件（Lecture 徽章/DSL搜索/lecture: chip/新建卡片/绿色位置计数器）',
  ['ucStripDeck', 'ucStripSearch', 'ucStripChips', 'ucStripNewBtn', 'ucStripPos', 'ucStripViewport'].every(id => stripHtml.includes(`id="${id}"`))
  && ['#22C55E', 'is:due', 'is:new', 'is:suspended', 'is:leech', 'lecture:'].every(t => stripHtml.includes(t)))
check('CardStrip: M:N 共享卡片展示 N Lectures 徽章', stripHtml.includes('shared-lec-badge') && stripHtml.includes('Lectures'))
check('CardStrip: 单行横向缩略条布局与活跃态高亮',
  stripHtml.includes('flex-direction: row') && stripHtml.includes('flex-wrap: nowrap') && stripHtml.includes('.thumb-card.active'))
check('CardStrip: 键盘守卫 + 中英文方括号切换 + window.__ucStrip API',
  stripHtml.includes('isEditableElement') && stripHtml.includes("e.key === '['") && stripHtml.includes("e.key === '【'")
  && stripHtml.includes('window.__ucStrip') && stripHtml.includes("type: 'SELECT_CARD'") && stripHtml.includes("type: 'STEP_CARD'"))
check('CardStrip: CSP nonce 脚本（script-src nonce- + <script nonce> 成对 + 无 unsafe-inline script）',
  /script-src 'nonce-[A-Za-z0-9+/=]{8,}'/.test(stripHtml) && /<script nonce="[^"]+">/.test(stripHtml)
  && !/script-src[^"]*'unsafe-inline'/.test(stripHtml)
  && /content="[^"]*script-src 'nonce-([^'"]+)'/.exec(stripHtml)?.[1] === /<script nonce="([^"]+)">/.exec(stripHtml)?.[1])
check('CardStrip: 无内联事件属性 + readyState 安全引导（ucBoot）',
  !/\son(click|change|input|load|error|keydown|keyup|submit|mouseover)="/.test(stripHtml)
  && stripHtml.includes('function ucBoot()') && stripHtml.includes("if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', ucBoot); else ucBoot();"))

const statsHtml = renderStatsHtml({
  todayReviewed: 12, retention: 91.7,
  breakdown: { new: 5, learning: 2, review: 8, suspended: 1, buried: 1, total: 17 },
  heatmap: Array.from({ length: 30 }, (_, i) => ({ date: `2026-10-${String(i + 1).padStart(2, '0')}`, count: i === 29 ? 12 : i % 3 })),
})
check('Stats: KPI（今日复习/保留率/总数/活跃）', ['今日复习', '保留率', '总卡片数', '活跃卡片'].every(t => statsHtml.includes(t)))
check('Stats: SVG 热力图 + 状态分布钩子', statsHtml.includes('__buildHeatmapSvg') && statsHtml.includes('__buildBreakdownSvg'))
check('Stats: 状态图例（新卡/学习中/复习中/已暂停/已埋藏）', ['新卡', '学习中', '复习中', '已暂停', '已埋藏'].every(t => statsHtml.includes(t)))
check('Stats: window message 监听（宿主 postMessage → 渲染）', statsHtml.includes("window.addEventListener('message'") && statsHtml.includes("msg.type === 'state'"))
check('Stats: CSP nonce 脚本（script-src nonce- + <script nonce> 成对 + 无 unsafe-inline script）',
  /script-src 'nonce-[A-Za-z0-9+/=]{8,}'/.test(statsHtml) && /<script nonce="[^"]+">/.test(statsHtml)
  && !/script-src[^"]*'unsafe-inline'/.test(statsHtml)
  && /content="[^"]*script-src 'nonce-([^'"]+)'/.exec(statsHtml)?.[1] === /<script nonce="([^"]+)">/.exec(statsHtml)?.[1])
check('Stats: 无内联事件属性 + readyState 安全引导（ucBoot）',
  !/\son(click|change|input|load|error|keydown|keyup|submit|mouseover)="/.test(statsHtml)
  && statsHtml.includes('function ucBoot()') && statsHtml.includes("if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', ucBoot); else ucBoot();"))

const templateStudioUatHtml = renderTemplateStudioHtml({
  mode: 'uat',
  templates: [
    {
      id: 'basic', name: 'Basic', type: 'standard', fields: ['Front', 'Back'],
      templates: [{ name: 'Card 1', qfmt: '{{Front}}', afmt: '{{FrontSide}}<hr>{{Back}}' }],
      css: '.card { font-size: 15px; }', builtin: true,
    },
    {
      id: 'custom-tpl', name: '概念与推导', type: 'standard', fields: ['概念', '推导'],
      templates: [{ name: 'Card 1', qfmt: '<h2>{{概念}}</h2>', afmt: '{{FrontSide}}<hr>{{推导}}' }],
      css: '.card { font-size: 15px; }', filePath: '/vault/.unianki/templates/custom-tpl.uat', builtin: false,
    },
  ],
  presets: [
    {
      id: 'default', name: '默认复习预设', description: '均衡曲线', defaultTemplateId: 'basic',
      dailyNewLimit: 20, dailyReviewLimit: 200, desiredRetention: 0.9, tags: ['core'],
      filePath: '/vault/.unianki/presets/default.uap', builtin: true,
    },
  ],
  activeTemplate: {
    id: 'custom-tpl', name: '概念与推导', type: 'standard', fields: ['概念', '推导'],
    templates: [{ name: 'Card 1', qfmt: '<h2>{{概念}}</h2>', afmt: '{{FrontSide}}<hr>{{推导}}' }],
    css: '.card { font-size: 15px; }', filePath: '/vault/.unianki/templates/custom-tpl.uat', builtin: false,
  },
  activePreset: null,
  isNew: false,
})
const templateStudioUapHtml = renderTemplateStudioHtml({
  mode: 'uap',
  templates: [
    {
      id: 'basic', name: 'Basic', type: 'standard', fields: ['Front', 'Back'],
      templates: [{ name: 'Card 1', qfmt: '{{Front}}', afmt: '{{Back}}' }],
      css: '', builtin: true,
    },
  ],
  presets: [
    {
      id: 'exam-sprint', name: '考前冲刺', description: '高频强化', defaultTemplateId: 'basic',
      dailyNewLimit: 40, dailyReviewLimit: 400, desiredRetention: 0.94, tags: ['exam', 'sprint'],
      filePath: '/vault/.unianki/presets/exam-sprint.uap', builtin: false,
    },
  ],
  activeTemplate: null,
  activePreset: {
    id: 'exam-sprint', name: '考前冲刺', description: '高频强化', defaultTemplateId: 'basic',
    dailyNewLimit: 40, dailyReviewLimit: 400, desiredRetention: 0.94, tags: ['exam', 'sprint'],
    filePath: '/vault/.unianki/presets/exam-sprint.uap', builtin: false,
  },
  isNew: false,
})

const COLOR_EMOJI_RE = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u
check('TemplateStudio: .uat 模板编辑控件 + 2 栏布局 + 单主按钮（保存模板 (.uat)）',
  ['tsUatView', 'tsUatLeft', 'tsUatRight', 'tsTplName', 'tsTplType', 'tsTplFieldsList', 'tsTplFacesList', 'tsTplCss', 'tsTplPreviewFront', 'tsTplPreviewBack', 'tsTplSampleInputs', 'tsTplSaveBtn', 'tsTplExtractBtn', 'tsTplCloneBtn', 'tsTplDeleteBtn'].every(id => templateStudioUatHtml.includes(`id="${id}"`))
  && templateStudioUatHtml.includes('保存模板 (.uat)')
  && templateStudioUatHtml.includes('提取为 UniDit (.ud)'))
check('TemplateStudio: .uap 预设编辑控件 + 单主按钮（保存预设 (.uap)）',
  ['tsUapView', 'tsPresetName', 'tsPresetDesc', 'tsPresetDefaultTpl', 'tsPresetNewLimit', 'tsPresetReviewLimit', 'tsPresetRetention', 'tsPresetTags', 'tsPresetSaveBtn', 'tsPresetDeleteBtn'].every(id => templateStudioUapHtml.includes(`id="${id}"`))
  && templateStudioUapHtml.includes('保存预设 (.uap)'))
check('TemplateStudio: 悬停显示行操作（.ts-field-actions opacity: 0 -> :hover/:focus-within opacity: 1）',
  templateStudioUatHtml.includes('.ts-field-row:hover .ts-field-actions')
  && templateStudioUatHtml.includes('.ts-field-row:focus-within .ts-field-actions'))
check('TemplateStudio: CSP nonce 脚本（script-src nonce- + <script nonce> 成对 + 无 unsafe-inline script）',
  /script-src 'nonce-[A-Za-z0-9+/=]{8,}'/.test(templateStudioUatHtml) && /<script nonce="[^"]+">/.test(templateStudioUatHtml)
  && !/script-src[^"]*'unsafe-inline'/.test(templateStudioUatHtml)
  && /content="[^"]*script-src 'nonce-([^'"]+)'/.exec(templateStudioUatHtml)?.[1] === /<script nonce="([^"]+)">/.exec(templateStudioUatHtml)?.[1])
check('TemplateStudio: 无内联事件属性 + readyState 安全引导（ucBoot） + 零彩色 emoji',
  !/\son(click|change|input|load|error|keydown|keyup|submit|mouseover)="/.test(templateStudioUatHtml)
  && templateStudioUatHtml.includes('function ucBoot()')
  && templateStudioUatHtml.includes("if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', ucBoot); else ucBoot();")
  && !COLOR_EMOJI_RE.test(templateStudioUatHtml))
check('TemplateStudio: V8 vm.Script 语法无错', (() => {
  const m = templateStudioUatHtml.match(/<script nonce="[^"]*">([\s\S]*?)<\/script>/)
  if (!m) return false
  new vm.Script(m[1], { filename: 'templateStudio.js' })
  return true
})())

// 跨五端 Webview 桥接与沙箱回归硬断言（P0 acquireVsCodeApi 大小写 + P1 禁原生弹窗 + bootData 转义）
for (const [label, html] of [['Review', reviewHtml], ['Browser', browserHtml], ['Stats', statsHtml], ['CardStrip', stripHtml], ['TemplateStudio', templateStudioUatHtml]]) {
  check(`${label}: 正确拼写 acquireVsCodeApi 且不含错误拼写 acquireVscodeApi`,
    html.includes('acquireVsCodeApi') && !html.includes('acquireVscodeApi'))
  const scriptBody = (html.match(/<script nonce="[^"]*">([\s\S]*?)<\/script>/) || [])[1] || ''
  check(`${label}: 无 VSCode Webview 沙箱禁用的 confirm/alert/prompt 调用`,
    !/\b(confirm|alert|prompt)\s*\(/.test(scriptBody) && !/\b(confirm|alert|prompt)\s*\(/.test(html))
}
{
  const evil = '</script>-->\u2028\u2029'
  const safeReview = renderReviewHtml({
    deckName: evil, counts: { new: 0, learning: 0, due: 0 }, decks: [], models: [], item: null, flipped: false, canUndo: false,
  })
  const safeBrowser = renderBrowserHtml({
    query: evil, decks: [], models: [], rows: [], total: 0, selectedNoteId: null, selectedCardIds: [], editor: null,
  })
  const safeStats = renderStatsHtml({
    todayReviewed: 0, retention: 0, breakdown: { new: 0, learning: 0, review: 0, suspended: 0, buried: 0, total: 0 },
    heatmap: [{ date: evil, count: 1 }],
  })
  const safeStrip = renderCardStripHtml({
    deckName: evil, query: evil, rows: [], total: 0, activeIndex: -1,
    selectedNoteId: null, selectedCardId: null, isNewDraft: false, viewMode: 'focused', message: '',
  })
  const safeStudio = renderTemplateStudioHtml({
    mode: 'uat', templates: [], presets: [],
    activeTemplate: { id: 'x', name: evil, type: 'standard', fields: ['Front'], templates: [{ name: 'C1', qfmt: evil, afmt: evil }], css: '' },
    activePreset: null, isNew: false,
  })
  for (const [label, html] of [['Review', safeReview], ['Browser', safeBrowser], ['Stats', safeStats], ['CardStrip', safeStrip], ['TemplateStudio', safeStudio]]) {
    check(`${label}: bootData 安全转义 <、>、U+2028、U+2029（防破坏内联 script）`,
      html.includes('\\u003c/script\\u003e--\\u003e\\u2028\\u2029')
      && !html.includes('\u2028') && !html.includes('\u2029')
      && (html.match(/<\/script>/g) || []).length === 1)
  }
}

// ============================================================
// [2] DOM shim + vm 实测关键前端流
// ============================================================

console.log('\n[2] DOM shim 实测：渲染状态机 / 快速编辑 / 评分防抖 / 完形填空包裹 / SVG 构建')

function makeDomStub() {
  const elements = new Map()
  /** 选择器拆分：'a, button' → ['a', 'button'] */
  const selParts = (selector) => String(selector).split(',').map((s) => s.trim()).filter(Boolean)
  /** 与真实 Element 一致：closest 从自身开始匹配（stub 无父链 → 等价于"匹配自身"） */
  function matchesSelf(elm, selector) {
    return selParts(selector).some((part) => {
      if (!part) return false
      if (part.startsWith('#')) return elm.id === part.slice(1)
      if (part.startsWith('.')) return elm.classList.contains(part.slice(1))
      return String(elm.tagName || '').toLowerCase() === part.toLowerCase()
    })
  }
  /** innerHTML 中的带 id 子标签：<button ... id="ucFlipBtn" ...> → ('ucFlipBtn', 'BUTTON') */
  const ID_TAG_RE = /<([a-zA-Z][a-zA-Z0-9-]*)[^>]*?\sid="([^"]+)"[^>]*>/g
  const makeEl = (id, datasetOverrides, tagName = 'DIV') => {
    const listeners = {}
    const classes = new Set()
    let innerHTML = ''
    let ownedIds = []
    const elm = {
      id, tagName,
      textContent: '', value: '', style: {}, disabled: false,
      dataset: datasetOverrides || {},
      selectionStart: 0, selectionEnd: 0,
      classList: {
        add(c) { classes.add(c) },
        remove(c) { classes.delete(c) },
        toggle(c, force) {
          const on = force === undefined ? !classes.has(c) : !!force
          if (on) classes.add(c); else classes.delete(c)
          return on
        },
        contains(c) { return classes.has(c) },
      },
      onclick: null, oninput: null, onchange: null,
      addEventListener(type, fn) { listeners[type] = fn },
      closest(selector) { return matchesSelf(elm, selector) ? elm : null },
      get innerHTML() { return innerHTML },
      set innerHTML(v) {
        innerHTML = String(v == null ? '' : v)
        // 真实 DOM 语义：innerHTML 重建子树 → 子 id 元素按真实标签注册/注销（身份保留，模拟按 id 重新查询）
        const next = []
        for (const m of innerHTML.matchAll(ID_TAG_RE)) next.push([m[2], m[1].toUpperCase()])
        for (const oid of ownedIds) {
          if (!next.some(([nid]) => nid === oid)) {
            const cur = elements.get(oid)
            if (cur && cur._owner === elm) elements.delete(oid)
          }
        }
        for (const [nid, tag] of next) {
          const child = elements.get(nid) || makeEl(nid, {}, tag)
          child.tagName = tag
          child._owner = elm
          elements.set(nid, child)
        }
        ownedIds = next.map(([nid]) => nid)
        elm._qsCache = {}
      },
      // 轻量 innerHTML 解析：按当前 innerHTML 解析出可交互元素并缓存（同一份 HTML 返回同一批对象）
      querySelectorAll(selector) {
        const html = String(this.innerHTML || '')
        const cacheKey = `${selector}::${html}`
        this._qsCache = this._qsCache || {}
        if (this._qsCache[cacheKey]) return this._qsCache[cacheKey]
        let items = []
        if (selector === 'button[data-rate]') {
          for (const m of html.matchAll(/<button[^>]*data-rate="(\d+)"[^>]*>/g)) {
            items.push(makeEl(`rate-${m[1]}`, { rate: m[1] }, 'BUTTON'))
          }
        } else if (selector === 'textarea') {
          for (const m of html.matchAll(/<textarea\b([^>]*)>/g)) {
            const attrs = m[1]
            const field = (attrs.match(/data-field="([^"]*)"/) || [])[1]
            if (field === undefined) continue
            const idm = attrs.match(/\sid="([^"]+)"/)
            let item
            if (idm && elements.has(idm[1])) {
              item = elements.get(idm[1])
              item.dataset = { field }
            } else {
              item = makeEl(idm ? idm[1] : `ta-${field}`, { field }, 'TEXTAREA')
              if (idm) { item._owner = this; elements.set(idm[1], item) }
            }
            items.push(item)
          }
        } else if (selector === 'button.uc-lec-pill-btn') {
          for (const m of html.matchAll(/<button[^>]*data-lecture-id="([^"]*)"[^>]*>/g)) {
            const full = m[0]
            const item = makeEl(`lec-btn-${m[1]}`, { lectureId: m[1] }, 'BUTTON')
            if (full.includes('uc-lec-pill-btn on')) item.classList.add('on')
            items.push(item)
          }
        } else if (selector === 'button.uc-tpl-preset-btn') {
          for (const m of html.matchAll(/<button[^>]*data-preset="([^"]*)"[^>]*>/g)) {
            items.push(makeEl(`preset-${m[1]}`, { preset: m[1] }, 'BUTTON'))
          }
        } else if (selector === 'button.uc-tpl-model-btn') {
          for (const m of html.matchAll(/<button[^>]*data-model-id="([^"]*)"[^>]*>/g)) {
            const item = makeEl(`tpl-item-${m[1]}`, { modelId: m[1] }, 'BUTTON')
            if (m[0].includes(' on')) item.classList.add('on')
            items.push(item)
          }
        } else if (selector === 'button.uc-tpl-insert-chip') {
          for (const m of html.matchAll(/<button[^>]*data-insert="([^"]*)"[^>]*>/g)) {
            items.push(makeEl(`tpl-ins-${items.length}`, { insert: m[1] }, 'BUTTON'))
          }
        } else if (selector === '.thumb-card') {
          for (const m of html.matchAll(/<div class="thumb-card([^"]*)"([^>]*)>/g)) {
            const cls = m[1] || ''
            const attrs = m[2] || ''
            const cardId = (attrs.match(/data-card="([^"]*)"/) || [])[1] || ''
            const noteId = (attrs.match(/data-note="([^"]*)"/) || [])[1] || ''
            const idx = (attrs.match(/data-index="([^"]*)"/) || [])[1] || '0'
            const item = makeEl(`thumb-${idx}`, { card: cardId, note: noteId, index: idx }, 'DIV')
            if (cls.includes('active')) item.classList.add('active')
            item.offsetLeft = Number(idx) * 174
            item.offsetWidth = 164
            item.scrollIntoView = (opts) => { item._scrolledIntoView = opts }
            items.push(item)
          }
        }
        this._qsCache[cacheKey] = items
        return items
      },
      querySelector(selector) {
        if (selector === '.thumb-card.active') {
          const all = this.querySelectorAll('.thumb-card')
          return all.find((it) => it.classList.contains('active')) || null
        }
        return null
      },
      focus() { this._focused = true },
      setSelectionRange(start, end) { this.selectionStart = start; this.selectionEnd = end },
      scrollTo(opts) { this._lastScrollTo = opts; if (opts && typeof opts.left === 'number') this.scrollLeft = opts.left },
      clientWidth: 600,
      scrollWidth: 1200,
      scrollLeft: 0,
      _listeners: listeners,
      _owner: null,
    }
    return elm
  }
  const document = {
    _elements: elements,
    activeElement: null,
    readyState: 'loading', // vm 加载时模拟文档仍在解析（触发 ucBoot 注册 DOMContentLoaded）
    getElementById(id) {
      if (!elements.has(id)) elements.set(id, makeEl(id))
      return elements.get(id)
    },
    querySelectorAll: (selector) => {
      if (selector === '.uc-tpl-preset-btn') {
        const list = []
        for (const k of ['concept-example-derivation', 'term-mnemonic-context', 'basic-qa', 'cloze']) {
          list.push(makeEl(`preset-${k}`, { preset: k }, 'BUTTON'))
        }
        return list
      }
      return []
    },
    addEventListener(type, fn) { (this._docListeners ||= {})[type] = fn },
    _docListeners: {},
    createElement: () => makeEl('anon'),
  }
  return document
}

function runWebview(html, name) {
  const document = makeDomStub()
  const presetBlock = html.match(/<div[^>]*id="ucTplPresetList"[^>]*>([\s\S]*?)<\/div>/)
  if (presetBlock) {
    document.getElementById('ucTplPresetList').innerHTML = presetBlock[1]
  }
  const sent = []
  const winListeners = {}
  let acquireCount = 0
  const sandbox = {
    window: {},
    document,
    // 严格注入 VSCode 真实全局函数名 acquireVsCodeApi（不注入错误拼写，不注入沙箱禁用的 confirm/alert/prompt）
    acquireVsCodeApi: () => {
      acquireCount += 1
      return { postMessage: (m) => sent.push(m) }
    },
    setTimeout, clearTimeout, console, Math, Number, String, Object, JSON, Array, Date,
    getSelection: () => ({ toString: () => '' }),
    addEventListener(type, fn) { winListeners[type] = fn },
    removeEventListener() {},
  }
  sandbox.window = sandbox
  const scriptMatch = html.match(/<script nonce="[^"]*">([\s\S]*?)<\/script>/)
  if (!scriptMatch) throw new Error(`${name}: 未找到 <script nonce="...">`)
  vm.runInNewContext(scriptMatch[1], sandbox, { filename: `${name}.js` })
  return {
    sandbox, document, sent,
    getAcquireCount: () => acquireCount,
    dispatchMessage(msg) { if (winListeners['message']) winListeners['message']({ data: msg }) },
  }
}

// Review：使用模式开始页面（pills + 开始按钮 + 空态引导 + 卡片按钮禁用）
{
  const { sandbox, document, sent } = runWebview(renderReviewHtml({
    deckName: '英语::高频词', counts: { new: 3, learning: 1, due: 2 }, ...reviewFixtures,
    queueCount: 6, totalInDeck: 12, item: null, flipped: false, canUndo: false,
    session: mkSession({ phase: 'start' }),
  }), 'review')
  document._docListeners['DOMContentLoaded']()
  check('Review(vm): start 阶段显示开始页面（卡片/结束页隐藏）', document.getElementById('ucStart').style.display === '' && document.getElementById('ucCardBox').style.display === 'none' && document.getElementById('ucFinished').style.display === 'none')
  check('Review(vm): 开始页面计数（新卡 3 / 学习中 1 / 待复习 2 / 本轮待学 6 / 共 12 张）', document.getElementById('ucPillNew').textContent === '新卡 3' && document.getElementById('ucPillLearn').textContent === '学习中 1' && document.getElementById('ucPillDue').textContent === '待复习 2' && document.getElementById('ucPillQueue').textContent === '6' && document.getElementById('ucPillTotal').textContent === '共 12 张')
  check('Review(vm): start 阶段卡片级按钮禁用（埋藏/暂停/编辑/旗帜）', document.getElementById('ucBuryBtn').disabled === true && document.getElementById('ucSuspendBtn').disabled === true && document.getElementById('ucEditBtn').disabled === true && document.getElementById('ucFlagSel').disabled === true)
  check('Review(vm): start 阶段进度条隐藏', document.getElementById('ucProgress').style.display === 'none')
  check('Review(vm): 开始页面标题 = 牌组名', document.getElementById('ucStartDeck').textContent === '英语::高频词')
  document.getElementById('ucStartBtn').onclick()
  check('Review(vm): 点击 开始学习 / 复习 → startSession', sent.some(m => m.type === 'startSession'))
  document.getElementById('ucModeEdit').onclick()
  check('Review(vm): 点击 编辑模式 → switchMode mode:edit', sent.some(m => m.type === 'switchMode' && m.mode === 'edit'))
  document.getElementById('ucStartEditBtn').onclick()
  check('Review(vm): 点击 切换到编辑模式 → switchToEdit', sent.some(m => m.type === 'switchToEdit'))
  // 空队列：空态引导 + 开始按钮禁用
  sandbox.__ucReview.setState({ deckName: '英语::高频词', counts: { new: 0, learning: 0, due: 0 }, ...reviewFixtures, queueCount: 0, totalInDeck: 0, item: null, flipped: false, canUndo: false, session: mkSession({ phase: 'start' }) })
  check('Review(vm): 空队列 → 空态引导可见 + 开始按钮禁用', document.getElementById('ucStartEmpty').style.display === '' && document.getElementById('ucStartBtn').disabled === true)
  document.getElementById('ucSeedBtn').onclick()
  document.getElementById('ucNewDeckBtn').onclick()
  document.getElementById('ucEmptyEditBtn').onclick()
  check('Review(vm): 空态动作（seedDemo / createDeck / switchToEdit）', sent.some(m => m.type === 'seedDemo') && sent.some(m => m.type === 'createDeck') && sent.filter(m => m.type === 'switchToEdit').length === 2)
}

// Review：复习中（ready 握手 + 进度条 + 翻面 + 键盘评分）
{
  const { sandbox, document, sent } = runWebview(renderReviewHtml({
    deckName: 'X', counts: { new: 1, learning: 0, due: 0 }, ...reviewFixtures, queueCount: 1,
    item: reviewItem, flipped: false, canUndo: false,
    session: mkSession({ phase: 'reviewing', total: 3, done: 0, remaining: 3, startedAt: Date.now() }),
  }), 'review')
  document._docListeners['DOMContentLoaded']()
  const api = sandbox.__ucReview
  check('Review(vm): DOMContentLoaded 后 ready 消息', sent.some(m => m.type === 'ready'))
  check('Review(vm): 复习中显示卡片 + 开始页/结束页隐藏', document.getElementById('ucCardBox').style.display === '' && document.getElementById('ucStart').style.display === 'none' && document.getElementById('ucFinished').style.display === 'none')
  check('Review(vm): 正面渲染注入 cloze-blank', document.getElementById('ucFront').innerHTML.includes('cloze-blank'))
  check('Review(vm): 进度文本 进度 0 / 3（剩余 3 张）', document.getElementById('ucProgressText').textContent === '进度 0 / 3（剩余 3 张）')
  check('Review(vm): 卡片级按钮可用（埋藏/暂停/编辑/旗帜/结束本轮）', document.getElementById('ucBuryBtn').disabled === false && document.getElementById('ucSuspendBtn').disabled === false && document.getElementById('ucEditBtn').disabled === false && document.getElementById('ucFlagSel').disabled === false && document.getElementById('ucEndBtn').disabled === false)
  // 本地翻面
  api.setState({ deckName: 'X', counts: { new: 1, learning: 0, due: 0 }, ...reviewFixtures, queueCount: 1, item: reviewItem, flipped: true, canUndo: true, session: mkSession({ phase: 'reviewing', total: 3, done: 1, remaining: 2, startedAt: 1 }) })
  check('Review(vm): 翻面后背面注入 cloze-reveal', document.getElementById('ucBackFace').innerHTML.includes('cloze-reveal'))
  // 键盘评分 1-4（翻面后）
  document._docListeners['keydown']({ key: '3', target: { tagName: 'BODY' }, preventDefault() {} })
  check('Review(vm): 键盘 3 → rate Good', sent.some(m => m.type === 'rate' && m.rating === 3))
}

// Review：宿主 postMessage → window message 事件 → 渲染（真实 VSCode 数据通道）
{
  const { document, dispatchMessage } = runWebview(renderReviewHtml({
    deckName: '全部牌组', counts: { new: 0, learning: 0, due: 0 }, ...reviewFixtures, queueCount: 0, item: null, flipped: false, canUndo: false,
    session: mkSession({ phase: 'start' }),
  }), 'review')
  document._docListeners['DOMContentLoaded']()
  check('Review(vm): 初始 start 阶段为开始页面', document.getElementById('ucStart').style.display === '' && document.getElementById('ucCardBox').style.display === 'none')
  dispatchMessage({ type: 'state', state: { deckName: '英语::高频词', counts: { new: 1, learning: 0, due: 2 }, ...reviewFixtures, queueCount: 3, item: reviewItem, flipped: false, canUndo: true, session: mkSession({ phase: 'reviewing', total: 3, done: 0, remaining: 3, startedAt: 1 }) } })
  check('Review(vm): postMessage state → 开始页面切换为复习卡片', document.getElementById('ucStart').style.display === 'none' && document.getElementById('ucCardBox').style.display === '' && document.getElementById('ucFront').innerHTML.includes('cloze-blank'))
  check('Review(vm): postMessage state → 牌组名与队列计数更新', document.getElementById('ucDeckName').textContent === '英语::高频词' && document.getElementById('ucCounts').textContent.includes('复 2'))
}

// Review：评分按钮点击 + 进度条百分比 + 双击防抖 + 键盘 1-4 + 输入控件防抢键
{
  const { sandbox, document, sent, dispatchMessage } = runWebview(renderReviewHtml({
    deckName: 'X', counts: { new: 1, learning: 0, due: 0 }, ...reviewFixtures, queueCount: 3, item: reviewItem, flipped: true, canUndo: false,
    session: mkSession({ phase: 'reviewing', total: 3, done: 1, remaining: 2, startedAt: 1 }),
  }), 'review')
  document._docListeners['DOMContentLoaded']()
  check('Review(vm): 进度 1/3 → 文本 + 33% 宽度', document.getElementById('ucProgressText').textContent === '进度 1 / 3（剩余 2 张）' && document.getElementById('ucProgressFill').style.width === '33%')
  const footer = document.getElementById('ucFooter')
  check('Review(vm): 翻面后页脚渲染 4 个评分按钮（data-rate=1-4）', footer.innerHTML.includes('data-rate="1"') && footer.innerHTML.includes('data-rate="4"') && footer.innerHTML.includes('良好'))
  const btns = footer.querySelectorAll('button[data-rate]')
  check('Review(vm): 评分按钮可点击（onclick 绑定成功）', btns.length === 4 && typeof btns[0].onclick === 'function')
  // 双击防抖：连续两次点击只发出一条 rate
  btns[0].onclick()
  btns[0].onclick()
  check('Review(vm): 双击防抖 → 仅发出一条 rate', sent.filter(m => m.type === 'rate').length === 1 && sent.find(m => m.type === 'rate').rating === 1)
  // 新 state 到达解除锁定后再评
  dispatchMessage({ type: 'state', state: { deckName: 'X', counts: { new: 1, learning: 0, due: 0 }, ...reviewFixtures, queueCount: 3, item: reviewItem, flipped: true, canUndo: true, session: mkSession({ phase: 'reviewing', total: 3, done: 1, remaining: 2, startedAt: 1 }) } })
  btns[3].onclick()
  check('Review(vm): 新 state 解除评分锁定 → 可再次评分', sent.filter(m => m.type === 'rate').length === 2 && sent.find(m => m.type === 'rate' && m.rating === 4))
  // 键盘 1-4（先以新 state 复位评分锁）
  dispatchMessage({ type: 'state', state: { deckName: 'X', counts: { new: 1, learning: 0, due: 0 }, ...reviewFixtures, queueCount: 3, item: reviewItem, flipped: true, canUndo: true, session: mkSession({ phase: 'reviewing', total: 3, done: 1, remaining: 2, startedAt: 1 }) } })
  document._docListeners['keydown']({ key: '2', target: { tagName: 'BODY' }, preventDefault() {} })
  check('Review(vm): 键盘 2 → rate Hard', sent.some(m => m.type === 'rate' && m.rating === 2))
  // 输入控件内不触发全局快捷键
  const before = sent.length
  document._docListeners['keydown']({ key: '1', target: { tagName: 'INPUT' }, preventDefault() {} })
  document._docListeners['keydown']({ key: ' ', target: { tagName: 'TEXTAREA' }, preventDefault() {} })
  check('Review(vm): INPUT/TEXTAREA 内按键不触发评分/翻面', sent.length === before)
  // 复习中反馈动作：埋藏 / 暂停（中止） / 结束本轮
  document.getElementById('ucBuryBtn').onclick()
  document.getElementById('ucSuspendBtn').onclick()
  document.getElementById('ucEndBtn').onclick()
  check('Review(vm): 埋藏 / 暂停 / 结束本轮 消息协议', sent.some(m => m.type === 'bury') && sent.some(m => m.type === 'suspend') && sent.some(m => m.type === 'endSession'))
}

// Review：结束页面（统计摘要 + 再来一轮 / 返回开始页 / 查看统计 / 切换编辑）
{
  const { document, sent } = runWebview(renderReviewHtml({
    deckName: 'X', counts: { new: 0, learning: 0, due: 0 }, ...reviewFixtures, queueCount: 0, item: null, flipped: false, canUndo: true,
    session: mkSession({ phase: 'finished', total: 5, done: 4, remaining: 0, ratings: { 1: 1, 2: 0, 3: 2, 4: 1 }, buried: 1, suspended: 0, startedAt: 1000000, finishedAt: 1062000 }),
  }), 'review')
  document._docListeners['DOMContentLoaded']()
  check('Review(vm): finished 阶段显示结束页面（卡片/开始页隐藏）', document.getElementById('ucFinished').style.display === '' && document.getElementById('ucCardBox').style.display === 'none' && document.getElementById('ucStart').style.display === 'none')
  const grid = document.getElementById('ucFinGrid').innerHTML
  check('Review(vm): 结束摘要（已完成 4/5 · 用时 1 分 2 秒）', grid.includes('已完成') && grid.includes('4 / 5 张') && grid.includes('用时') && grid.includes('1 分 2 秒'))
  check('Review(vm): 结束摘要（评分分布 重来 1 · 良好 2 · 简单 1）', grid.includes('评分分布') && grid.includes('重来 1') && grid.includes('良好 2') && grid.includes('简单 1'))
  check('Review(vm): 结束摘要（埋藏 / 暂停 1 / 0）', grid.includes('埋藏 / 暂停') && grid.includes('1 / 0'))
  check('Review(vm): finished 阶段卡片级按钮禁用', document.getElementById('ucBuryBtn').disabled === true && document.getElementById('ucSuspendBtn').disabled === true && document.getElementById('ucEditBtn').disabled === true && document.getElementById('ucFlagSel').disabled === true)
  document.getElementById('ucRestartBtn').onclick()
  document.getElementById('ucBackStartBtn').onclick()
  document.getElementById('ucStatsBtn').onclick()
  document.getElementById('ucFinEditBtn').onclick()
  check('Review(vm): 结束页动作（restartSession / backToStart / openStats / switchToEdit）', sent.some(m => m.type === 'restartSession') && sent.some(m => m.type === 'backToStart') && sent.some(m => m.type === 'openStats') && sent.some(m => m.type === 'switchToEdit'))
}

// Review：快速编辑抽屉（open → 编辑字段 → quickSave → Escape 关闭）
{
  const { sandbox, document, sent } = runWebview(renderReviewHtml({
    deckName: 'X', counts: { new: 1, learning: 0, due: 0 }, ...reviewFixtures, queueCount: 1, item: reviewItem, flipped: false, canUndo: false,
    session: mkSession({ phase: 'reviewing', total: 3, done: 0, remaining: 3, startedAt: 1 }),
  }), 'review')
  document._docListeners['DOMContentLoaded']()
  const drawer = document.getElementById('ucQuickEdit')
  // E 键打开抽屉
  document._docListeners['keydown']({ key: 'e', target: { tagName: 'BODY' }, preventDefault() {} })
  check('Review(vm): E 键打开快速编辑抽屉', drawer.classList.contains('open') === true)
  const qeFields = document.getElementById('ucQeFields')
  check('Review(vm): 抽屉按 modelFields 渲染字段输入框', qeFields.innerHTML.includes('data-field="Front"') && qeFields.innerHTML.includes('data-field="Back"'))
  check('Review(vm): 抽屉填充当前笔记字段/标签', qeFields.innerHTML.includes('什么是图灵测试？') && document.getElementById('ucQeTags').value === 'cs ai')
  // 编辑 Front 字段 + 标签
  const tas = qeFields.querySelectorAll('textarea')
  tas[0].value = '新正面 $\\frac{a}{b}$'
  tas[0].oninput()
  document.getElementById('ucQeTags').value = '数学 公式'
  // 抽屉打开时全局快捷键被屏蔽
  const before = sent.length
  document._docListeners['keydown']({ key: '1', target: { tagName: 'BODY' }, preventDefault() {} })
  document._docListeners['keydown']({ key: 'z', target: { tagName: 'BODY' }, preventDefault() {} })
  check('Review(vm): 抽屉打开时屏蔽全局复习快捷键', sent.length === before)
  // 保存 → quickSave 消息 + 抽屉关闭
  document.getElementById('ucQeSave').onclick()
  const quickSaved = sent.find(m => m.type === 'quickSave')
  check('Review(vm): 保存并刷新 → quickSave（noteId/字段/标签）', !!quickSaved && quickSaved.editor.noteId === 'n1'
    && quickSaved.editor.fields.Front === '新正面 $\\frac{a}{b}$' && quickSaved.editor.tags === '数学 公式')
  check('Review(vm): 保存后抽屉关闭', drawer.classList.contains('open') === false)
  // Escape 关闭：重新打开后按 Esc
  document._docListeners['keydown']({ key: 'e', target: { tagName: 'BODY' }, preventDefault() {} })
  check('Review(vm): 重新打开抽屉', drawer.classList.contains('open') === true)
  document._docListeners['keydown']({ key: 'Escape', target: { tagName: 'INPUT' }, preventDefault() {} })
  check('Review(vm): Escape 关闭抽屉（输入框内也生效）', drawer.classList.contains('open') === false)
  // 在卡片浏览器中打开 → edit 协议
  document._docListeners['keydown']({ key: 'e', target: { tagName: 'BODY' }, preventDefault() {} })
  document.getElementById('ucQeBrowserBtn').onclick()
  check('Review(vm): 在卡片浏览器中打开 → edit 协议且关闭抽屉', sent.some(m => m.type === 'edit') && drawer.classList.contains('open') === false)
}

// Review：翻面防误触（文本选择 / 嵌套交互元素）—— closest 语义走 stub 真实实现
{
  const { sandbox, document } = runWebview(renderReviewHtml({
    deckName: 'X', counts: { new: 1, learning: 0, due: 0 }, ...reviewFixtures, queueCount: 1, item: reviewItem, flipped: false, canUndo: false,
    session: mkSession({ phase: 'reviewing', total: 3, done: 0, remaining: 3, startedAt: 1 }),
  }), 'review')
  document._docListeners['DOMContentLoaded']()
  const card = document.getElementById('ucCard')
  card.onclick({ target: card })
  check('Review(vm): 点击卡面正常翻面', card.classList.contains('flipped') === true)
  // 新卡（未翻面）+ 嵌套交互元素 → 不翻面（ucSrcLink 由 render 注册为真实 <a> 元素）
  sandbox.__ucReview.setState({ deckName: 'X', counts: { new: 1, learning: 0, due: 0 }, ...reviewFixtures, queueCount: 1, item: reviewItem, flipped: false, canUndo: false, session: mkSession({ phase: 'reviewing', total: 3, done: 0, remaining: 3, startedAt: 1 }) })
  const srcLink = document.getElementById('ucSrcLink')
  check('Review(vm): stub 注册卡内来源链接为真实 A 元素（closest 自匹配）', srcLink.tagName === 'A' && srcLink.closest('a, button, input, textarea, select') === srcLink)
  card.onclick({ target: srcLink })
  check('Review(vm): 点击卡面内链接等交互元素不翻面', card.classList.contains('flipped') === false)
  // 正在选中文本 → 不翻面
  sandbox.getSelection = () => ({ toString: () => '选中的文本' })
  card.onclick({ target: card })
  check('Review(vm): 选中文本时点击卡面不翻面', card.classList.contains('flipped') === false)
}

// Review：#ucFlipBtn 点击必翻面（回归：按钮自身命中 closest('button') 不得拦截翻面）
{
  const { document, sent } = runWebview(renderReviewHtml({
    deckName: 'X', counts: { new: 1, learning: 0, due: 0 }, ...reviewFixtures, queueCount: 1, item: reviewItem, flipped: false, canUndo: false,
    session: mkSession({ phase: 'reviewing', total: 3, done: 0, remaining: 3, startedAt: 1 }),
  }), 'review')
  document._docListeners['DOMContentLoaded']()
  const footer = document.getElementById('ucFooter')
  const flipBtn = document.getElementById('ucFlipBtn')
  check('Review(vm): 未翻面 → 页脚渲染 #ucFlipBtn（stub 按真实标签解析为 BUTTON）',
    footer.innerHTML.includes('id="ucFlipBtn"') && flipBtn.tagName === 'BUTTON' && typeof flipBtn.onclick === 'function')
  // 真实点击：MouseEvent.target 就是按钮自身 → closest('a, button, …') 命中自身
  flipBtn.onclick({ target: flipBtn })
  check('Review(vm): 点击 #ucFlipBtn（target=按钮自身）必翻面', document.getElementById('ucCard').classList.contains('flipped') === true)
  check('Review(vm): 翻面后页脚渲染 1-4 全部评分按钮',
    ['1', '2', '3', '4'].every((r) => footer.innerHTML.includes(`data-rate="${r}"`)) && footer.querySelectorAll('button[data-rate]').length === 4)
}

// Browser：完形填空包裹自动递增 cN
{
  const state = {
    query: '', decks: [{ id: 'd1', name: 'D' }],
    models: [{ id: 'cloze', name: 'Cloze', type: 'cloze', fields: ['Text', 'Extra'] }],
    rows: [], total: 0, selectedNoteId: null, selectedCardIds: [],
    editor: { noteId: null, modelId: 'cloze', deckId: 'd1', fields: { Text: '已有 {{c1::甲}}，再加', Extra: '' }, tags: '', sourcePointer: '', ord: 1, previewFront: '', previewBack: '', dirty: false },
  }
  const { sandbox, document, sent } = runWebview(renderBrowserHtml(state), 'browser')
  document._docListeners['DOMContentLoaded']()
  // 模式切换：编辑模式 → 使用模式（复习面板）
  document.getElementById('ucModeUse').onclick()
  check('Browser(vm): 点击 使用模式 → switchMode mode:use', sent.some(m => m.type === 'switchMode' && m.mode === 'use'))
  document.getElementById('ucModeEdit').onclick()
  check('Browser(vm): 点击当前 编辑模式为空操作', !sent.some(m => m.type === 'switchMode' && m.mode === 'edit'))
  // DOM shim 不解析 <option selected>：手动同步 select.value（真实浏览器自动完成）
  document.getElementById('ucModelSel').value = 'cloze'
  const ta = document.getElementById('ucField-Text')
  ta.value = state.editor.fields.Text
  ta.selectionStart = 13; ta.selectionEnd = 15 // 选中「再加」
  document.getElementById('ucClozeBtn').onclick()
  const vmState = sandbox.__ucBrowser.getState()
  check('Browser(vm): 完形填空包裹选中文字并自动递增 c2', ta.value.includes('{{c2::再加}}') && vmState.editor.fields.Text === ta.value)
  // 防抖预览排队
  await new Promise(resolve => setTimeout(resolve, 320))
  check('Browser(vm): 包裹后 dirty + 预览请求排队', vmState.editor.dirty && sent.some(m => m.type === 'preview' && m.fields && m.fields.Text === ta.value))
}

// Browser：宿主 postMessage → state/preview 消息（新建卡片 / 新建牌组数据通道）
{
  const emptyState = { query: '', decks: [], models: [], rows: [], total: 0, selectedNoteId: null, selectedCardIds: [], editor: null }
  const { sandbox, document, dispatchMessage } = runWebview(renderBrowserHtml(emptyState), 'browser')
  document._docListeners['DOMContentLoaded']()
  check('Browser(vm): 初始空状态抽屉关闭', document.getElementById('ucDrawer').style.display === 'none')
  const liveState = {
    query: '',
    lectures: [{ id: 'lec8', name: '英语' }, { id: 'lec9', name: '英语::高频词' }],
    decks: [{ id: 'd8', name: '英语' }, { id: 'd9', name: '英语::高频词' }],
    models: [{ id: 'basic', name: 'Basic', type: 'basic', fields: ['Front', 'Back'] }],
    rows: [], total: 0, selectedNoteId: null, selectedCardIds: [],
    editor: { noteId: null, modelId: 'basic', deckId: 'd9', lectureIds: ['lec9'], fields: { Front: '', Back: '' }, tags: '', sourcePointer: '', ord: 0, previewFront: '', previewBack: '', dirty: false },
  }
  dispatchMessage({ type: 'state', state: liveState })
  check('Browser(vm): postMessage state（editor 非空）→ #ucDrawer 打开', document.getElementById('ucDrawer').style.display === '')
  check('Browser(vm): postMessage state → 新建 Lecture 渲染进 #ucLecturePicker', document.getElementById('ucLecturePicker').innerHTML.includes('英语::高频词'))
  check('Browser(vm): postMessage state → 模型字段渲染输入框', document.getElementById('ucFields').innerHTML.includes('ucField-Front') && document.getElementById('ucFields').innerHTML.includes('ucField-Back'))
  dispatchMessage({ type: 'preview', previewFront: '<p>轻量正面</p>', previewBack: '<p>轻量背面</p>' })
  check('Browser(vm): 轻量 preview 消息 → 仅更新预览区', document.getElementById('ucPreview').innerHTML.includes('轻量正面') && document.getElementById('ucPreview').innerHTML.includes('轻量背面'))
  const ta = document.getElementById('ucField-Front')
  document.activeElement = ta
  ta.value = '正在输入'
  ta.selectionStart = 2
  ta.selectionEnd = 2
  dispatchMessage({ type: 'state', state: sandbox.__ucBrowser.getState() })
  check('Browser(vm): 输入中收到全量 state → 焦点与光标保留', ta._focused === true && ta.selectionStart === 2 && ta.selectionEnd === 2)
  document.activeElement = null
}

// Browser：编辑模式自动开编辑器（宿主 ensureEditorOpen 后 state.editor 非空 → #ucDrawer 立即可见）
{
  const { sandbox, document } = runWebview(browserHtml, 'browser-editmode')
  document._docListeners['DOMContentLoaded']()
  check('Browser(vm): 编辑模式初始 state.editor 非空 → #ucDrawer 立即打开（编辑器可见）', document.getElementById('ucDrawer').style.display === '' && sandbox.__ucBrowser.getState().editor !== null && document.getElementById('ucFields').innerHTML.includes('ucField-Text'))
}

// Browser：专注编辑工作室（uc-layout-focused / 切卡 / 保存并下一张 / 表格切换）
{
  const focusedState = {
    query: '',
    decks: [{ id: 'd1', name: '英语::高频词' }],
    models: [{ id: 'basic', name: 'Basic', type: 'standard', fields: ['Front', 'Back'] }],
    rows: [
      { cardId: 'c1', noteId: 'n1', deckName: '英语::高频词', state: 'new', suspended: false, buried: false, intervalDays: 0, stability: 0, lapses: 0, flag: 0, dueText: '已到期', frontPreview: '<p>Card 1</p>' },
      { cardId: 'c2', noteId: 'n2', deckName: '英语::高频词', state: 'review', suspended: false, buried: false, intervalDays: 4, stability: 3.1, lapses: 0, flag: 1, dueText: '4d', frontPreview: '<p>Card 2</p>' },
    ],
    total: 2,
    selectedNoteId: 'n1',
    selectedCardIds: ['c1'],
    viewMode: 'focused',
    activeIndex: 0,
    deckName: '英语::高频词',
    editor: { noteId: 'n1', modelId: 'basic', deckId: 'd1', fields: { Front: 'Q1', Back: 'A1' }, tags: 't1', sourcePointer: '', ord: 0, previewFront: '<p>Q1</p>', previewBack: '<p>A1</p>', dirty: false },
  }
  const { document, sent } = runWebview(renderBrowserHtml(focusedState), 'browser-focused')
  document._docListeners['DOMContentLoaded']()
  check('Browser(vm): 专注编辑模式隐藏表格并应用 uc-layout-focused',
    document.getElementById('ucMain').classList.contains('uc-layout-focused')
    && document.getElementById('ucTableWrap').style.display === 'none'
    && document.getElementById('ucPosPill').textContent === '1 / 2')
  document.getElementById('ucNextCardBtn').onclick()
  document.getElementById('ucToggleTableBtn').onclick()
  document.getElementById('ucFocusStripBtn').onclick()
  document.getElementById('ucSaveNextBtn').onclick()
  check('Browser(vm): 专注工作室按钮发送 stepCard / toggleViewMode / focusStrip / saveNote(advanceAfter)',
    sent.some(m => m.type === 'stepCard' && m.delta === 1)
    && sent.some(m => m.type === 'toggleViewMode')
    && sent.some(m => m.type === 'focusStrip')
    && sent.some(m => m.type === 'saveNote' && m.advanceAfter === true))
  const beforeKey = sent.length
  document._docListeners['keydown']({ key: ']', target: { tagName: 'BODY' }, preventDefault() {} })
  check('Browser(vm): 非输入焦点下按 ] 发送 stepCard delta:+1',
    sent.length > beforeKey && sent[sent.length - 1].type === 'stepCard' && sent[sent.length - 1].delta === 1)
  const beforeInputKey = sent.length
  document._docListeners['keydown']({ key: '[', target: { tagName: 'TEXTAREA' }, preventDefault() {} })
  check('Browser(vm): TEXTAREA 内按 [ 不劫持切卡', sent.length === beforeInputKey)
}

// CardStrip：底部横向缩略条状态渲染 + 点击选卡 + 键盘翻页 + 居中滚动
{
  const stripInit = {
    deckId: 'd1',
    deckName: '英语::高频词',
    query: '',
    rows: [
      { cardId: 'c1', noteId: 'n1', deckName: '英语::高频词', state: 'new', suspended: false, buried: false, intervalDays: 0, stability: 0, lapses: 0, flag: 0, dueText: '已到期', frontPreview: '<p>One</p>', snippet: 'One' },
      { cardId: 'c2', noteId: 'n2', deckName: '英语::高频词', state: 'review', suspended: false, buried: false, intervalDays: 7, stability: 5.0, lapses: 0, flag: 2, dueText: '7d', frontPreview: '<p>Two</p>', snippet: 'Two' },
    ],
    total: 2,
    activeIndex: 1,
    selectedNoteId: 'n2',
    selectedCardId: 'c2',
    isNewDraft: false,
    viewMode: 'focused',
    message: '',
  }
  const { sandbox, document, sent } = runWebview(renderCardStripHtml(stripInit), 'cardstrip')
  document._docListeners['DOMContentLoaded']()
  check('CardStrip(vm): READY 握手 + 绿色位置计数器显示 2 / 2',
    sent.some(m => m.type === 'READY') && document.getElementById('ucStripPos').textContent === '2 / 2')
  const cards = document.getElementById('ucStripViewport').querySelectorAll('.thumb-card')
  check('CardStrip(vm): 渲染 2 张缩略卡且第 2 张激活',
    cards.length === 2 && !cards[0].classList.contains('active') && cards[1].classList.contains('active'))
  cards[0].onclick()
  check('CardStrip(vm): 点击第 1 张卡 → SELECT_CARD (n1, c1)',
    sent.some(m => m.type === 'SELECT_CARD' && m.noteId === 'n1' && m.cardId === 'c1'))
  document._docListeners['keydown']({ key: '【', target: { tagName: 'BODY' }, preventDefault() {} })
  check('CardStrip(vm): 中文 【 键 → STEP_CARD delta:-1',
    sent.some(m => m.type === 'STEP_CARD' && m.delta === -1))
  const beforeInput = sent.length
  document.activeElement = document.getElementById('ucStripSearch')
  document.activeElement.tagName = 'INPUT'
  document._docListeners['keydown']({ key: ']', target: document.activeElement, preventDefault() {} })
  check('CardStrip(vm): 搜索框聚焦时按 ] 不触发 STEP_CARD', sent.length === beforeInput)
  document.activeElement = null
  sandbox.__ucStrip.setState({ ...stripInit, isNewDraft: true, activeIndex: -1 })
  check('CardStrip(vm): 新建草稿态位置计数器显示 新建草稿', document.getElementById('ucStripPos').textContent === '新建草稿')
  const draftCards = document.getElementById('ucStripViewport').querySelectorAll('.thumb-card.active')
  check('CardStrip(vm): 新建草稿态无任何激活卡片', draftCards.length === 0)

  // 回归：同 Note 相邻两卡（如 Cloze c1/c2）+ 陈旧 activeIndex，保证至多 1 张激活且不双选
  const sameNoteRows = [
    { cardId: 'c1', noteId: 'n1', deckName: '生物::细胞', state: 'new', suspended: false, buried: false, intervalDays: 0, stability: 0, lapses: 0, flag: 0, dueText: '已到期', frontPreview: '<p>Cloze 1</p>', snippet: 'Cloze 1' },
    { cardId: 'c2', noteId: 'n1', deckName: '生物::细胞', state: 'new', suspended: false, buried: false, intervalDays: 0, stability: 0, lapses: 0, flag: 0, dueText: '已到期', frontPreview: '<p>Cloze 2</p>', snippet: 'Cloze 2' },
    { cardId: 'c3', noteId: 'n2', deckName: '生物::细胞', state: 'review', suspended: false, buried: false, intervalDays: 5, stability: 4.0, lapses: 0, flag: 0, dueText: '5d', frontPreview: '<p>Other</p>', snippet: 'Other' },
  ]
  sandbox.__ucStrip.setState({
    ...stripInit,
    rows: sameNoteRows,
    total: 3,
    activeIndex: 0,
    selectedNoteId: 'n1',
    selectedCardId: 'c2',
    isNewDraft: false,
  })
  const sameNoteCards = document.getElementById('ucStripViewport').querySelectorAll('.thumb-card')
  const activeCount = sameNoteCards.filter(c => c.classList.contains('active')).length
  check('CardStrip(vm): 同 Note 相邻卡 + 陈旧 activeIndex 仅高亮唯一卡片 c2（零双选）',
    activeCount === 1
    && !sameNoteCards[0].classList.contains('active')
    && sameNoteCards[1].classList.contains('active')
    && !sameNoteCards[2].classList.contains('active')
    && document.getElementById('ucStripPos').textContent === '2 / 3')
}

// Stats：SVG 构建器纯函数
{
  const svg = buildHeatmapSvg([{ date: '2026-11-14', count: 5 }, { date: '2026-11-15', count: 0 }])
  check('Stats(纯函数): 热力图 rect 携带 data-date/count', svg.includes('data-date="2026-11-14"') && svg.includes('data-count="5"'))
  const bd = buildBreakdownSvg({ new: 2, learning: 1, review: 3, suspended: 1, buried: 0, total: 7 })
  check('Stats(纯函数): 分布条覆盖 review/learning/new/suspended', ['review', 'learning', 'new', 'suspended'].every(s => bd.includes(`data-state="${s}"`)) && !bd.includes('data-state="buried"'))
}

// Stats：宿主 postMessage → KPI 更新
{
  const zero = { todayReviewed: 0, retention: 0, breakdown: { new: 0, learning: 0, review: 0, suspended: 0, buried: 0, total: 0 }, heatmap: [] }
  const { sandbox, document, sent, getAcquireCount, dispatchMessage } = runWebview(renderStatsHtml(zero), 'stats')
  document._docListeners['DOMContentLoaded']()
  check('Stats(vm): acquireVsCodeApi().postMessage 真实送达 ready（未回退 window.__ucSent）',
    getAcquireCount() === 1 && sandbox.__ucSent === undefined && sent.some(m => m.type === 'ready'))
  check('Stats(vm): 初始 KPI 为 0', document.getElementById('ucToday').textContent === '0' && document.getElementById('ucTotal').textContent === '0')
  dispatchMessage({ type: 'state', state: { todayReviewed: 42, retention: 88.8, breakdown: { new: 3, learning: 1, review: 9, suspended: 0, buried: 0, total: 13 }, heatmap: [{ date: '2026-11-15', count: 7 }] } })
  check('Stats(vm): postMessage state → KPI 全量更新', document.getElementById('ucToday').textContent === '42' && document.getElementById('ucTotal').textContent === '13' && document.getElementById('ucRetention').textContent === '88.8%' && document.getElementById('ucActive').textContent === '13')
}

// 桥接与删除动作硬回归（acquireVsCodeApi 真实通路 + #ucDeleteNoteBtn 直发 delete 不走 confirm）
{
  // Review: 真实 acquireVsCodeApi 通道（未回退 __ucSent）
  const r = runWebview(reviewHtml, 'review-bridge')
  r.document._docListeners['DOMContentLoaded']()
  r.document.getElementById('ucEndBtn').onclick()
  check('Review(vm): acquireVsCodeApi().postMessage 真实送达 ready 与按钮动作（未回退 __ucSent）',
    r.getAcquireCount() === 1 && r.sandbox.__ucSent === undefined
    && r.sent.some(m => m.type === 'ready') && r.sent.some(m => m.type === 'endSession'))

  // Browser: 真实 acquireVsCodeApi 通道 + 点击 #ucDeleteNoteBtn 直接发 delete（沙箱无 confirm）
  const delState = {
    query: '',
    lectures: [{ id: 'lec1', name: 'CS101::L1' }],
    decks: [{ id: 'd1', name: 'D' }],
    models: [{ id: 'basic', name: 'Basic', type: 'standard', fields: ['Front', 'Back'], builtin: true }],
    rows: [], total: 0, selectedNoteId: 'n42', selectedCardIds: [],
    editor: {
      noteId: 'n42', modelId: 'basic', deckId: 'd1', lectureIds: ['lec1'],
      fields: { Front: 'Q </script>\u2028', Back: 'A -->\u2029' },
      tags: '', sourcePointer: '', ord: 0, previewFront: '', previewBack: '', dirty: false,
    },
  }
  const b = runWebview(renderBrowserHtml(delState), 'browser-bridge-delete')
  b.document._docListeners['DOMContentLoaded']()
  b.document.getElementById('ucModelSel').value = 'basic'
  b.document.getElementById('ucNewBtn').onclick()
  b.document.getElementById('ucDeleteNoteBtn').onclick()
  check('Browser(vm): acquireVsCodeApi().postMessage 真实送达 ready 与按钮动作（未回退 __ucSent）',
    b.getAcquireCount() === 1 && b.sandbox.__ucSent === undefined
    && b.sent.some(m => m.type === 'ready') && b.sent.some(m => m.type === 'newNote'))
  check('Browser(vm): 点击 #ucDeleteNoteBtn 不依赖 confirm()，直接发送 action:delete + noteIds',
    b.sent.some(m => m.type === 'action' && m.action === 'delete' && Array.isArray(m.noteIds) && m.noteIds.length === 1 && m.noteIds[0] === 'n42'))
  check('Browser(vm): bootData 含 </script>/-->/U+2028/U+2029 在 vm 中无损还原',
    b.sandbox.__ucBrowser.getState().editor.fields.Front === 'Q </script>\u2028'
    && b.sandbox.__ucBrowser.getState().editor.fields.Back === 'A -->\u2029')
}

// Browser(vm): Multi-Lecture Pill Picker + 700ms 防抖自动保存（空白防刷 + 静默 autoSaved 保光标）+ Template Studio
{
  const autoState = {
    query: '',
    lectureId: 'lec1',
    lectureName: 'CS101::L1',
    lectures: [{ id: 'lec1', name: 'CS101::L1' }, { id: 'lec2', name: 'AI::L2' }],
    decks: [{ id: 'd1', name: 'Default' }],
    models: [
      { id: 'basic', name: 'Basic', type: 'standard', fields: ['Front', 'Back'], templates: [{ name: 'Card 1', front: '{{Front}}', back: '{{FrontSide}}<hr id=answer>{{Back}}' }] },
      { id: 'custom1', name: 'Custom QA', type: 'standard', fields: ['Q', 'A'], templates: [{ name: 'Card 1', front: '{{Q}}', back: '{{A}}' }] },
    ],
    rows: [], total: 0, selectedNoteId: null, selectedCardIds: [],
    editor: {
      noteId: null, modelId: 'basic', deckId: 'd1', lectureIds: ['lec1'],
      fields: { Front: '', Back: '' }, tags: '', sourcePointer: '', ord: 0, previewFront: '', previewBack: '', dirty: false,
    },
  }
  const { sandbox, document, sent, dispatchMessage } = runWebview(renderBrowserHtml(autoState), 'browser-autosave-studio')
  document._docListeners['DOMContentLoaded']()
  document.getElementById('ucModelSel').value = 'basic'

  // 1) 空白草稿不触发自动创建
  check('Browser(vm): 空白新草稿状态显示 草稿未填内容（不自动创建）',
    document.getElementById('ucAutoSaveStatus').textContent === '草稿未填内容（不自动创建）')
  const taFront = document.getElementById('ucField-Front')
  taFront.value = '   '
  taFront.oninput()
  await new Promise(resolve => setTimeout(resolve, 780))
  check('Browser(vm): 仅空白字符不发送静默 autoSave saveNote',
    !sent.some(m => m.type === 'saveNote' && m.autoSave === true))

  // 2) Multi-Lecture Pill 切换
  const lecBtns = document.getElementById('ucLecturePicker').querySelectorAll('button.uc-lec-pill-btn')
  check('Browser(vm): #ucLecturePicker 渲染 2 个 Lecture 切换按钮', lecBtns.length === 2)
  lecBtns[1].onclick()
  check('Browser(vm): 点击第 2 个 Lecture pill → editor.lectureIds 包含 lec1 和 lec2',
    sandbox.__ucBrowser.getState().editor.lectureIds.includes('lec1') && sandbox.__ucBrowser.getState().editor.lectureIds.includes('lec2'))

  // 3) 输入有效内容 → 700ms 防抖自动保存 + autoSaved 静默更新（不重建 #ucFields，保留光标与焦点）
  document.activeElement = taFront
  taFront.value = 'What is FSRS-5?'
  taFront.selectionStart = 7
  taFront.selectionEnd = 7
  taFront.oninput()
  check('Browser(vm): 输入后状态立即显示 待保存...', document.getElementById('ucAutoSaveStatus').textContent === '待保存...')
  await new Promise(resolve => setTimeout(resolve, 780))
  const autoReq = sent.find(m => m.type === 'saveNote' && m.autoSave === true)
  check('Browser(vm): 700ms 后发出静默 autoSave saveNote 且携带 lectureIds',
    !!autoReq && autoReq.editor.fields.Front === 'What is FSRS-5?' && autoReq.editor.lectureIds.includes('lec2'))

  const fieldsContainer = document.getElementById('ucFields')
  const htmlBeforeAutoSaved = fieldsContainer.innerHTML
  dispatchMessage({
    type: 'autoSaved',
    ok: true,
    revision: autoReq.revision,
    noteId: 'n_auto_1',
    cardIds: ['c_auto_1'],
    lectureIds: ['lec1', 'lec2'],
    lectureNames: ['CS101::L1', 'AI::L2'],
    savedAt: Date.now(),
    rows: [{ cardId: 'c_auto_1', noteId: 'n_auto_1', deckName: 'Default', lectureIds: ['lec1', 'lec2'], lectureNames: ['CS101::L1', 'AI::L2'], state: 'new', suspended: false, buried: false, intervalDays: 0, stability: 0, lapses: 0, flag: 0, dueText: '已到期', frontPreview: '<p>What is FSRS-5?</p>' }],
    total: 1,
    activeIndex: 0,
  })
  check('Browser(vm): autoSaved 静默更新 noteId/状态为 已自动保存 HH:MM:SS 且保留焦点光标不重建 #ucFields',
    sandbox.__ucBrowser.getState().editor.noteId === 'n_auto_1'
    && document.getElementById('ucAutoSaveStatus').textContent.startsWith('已自动保存 ')
    && document.activeElement === taFront
    && taFront.selectionStart === 7
    && fieldsContainer.innerHTML === htmlBeforeAutoSaved)

  // 4) 点击 模板工坊 / 管理 → 发送 openTemplateStudio 打开独立编辑器面板（不再内嵌遮罩）
  document.getElementById('ucOpenTemplatesBtn').onclick()
  document.getElementById('ucEditModelInlineBtn').onclick()
  check('Browser(vm): 点击 模板工坊 / 管理 → 发送 openTemplateStudio 打开独立面板',
    sent.some(m => m.type === 'openTemplateStudio' && m.modelId === undefined)
    && sent.some(m => m.type === 'openTemplateStudio' && m.modelId === 'basic'))
  document.activeElement = null
}

// TemplateStudio(vm): .uat 模板编辑（实时预览 / 克隆 / 保存 / 提取）+ .uap 预设编辑
{
  const uat = runWebview(templateStudioUatHtml, 'template-studio-uat')
  uat.document._docListeners['DOMContentLoaded']()
  check('TemplateStudio(vm/.uat): ready 握手 + 显示 .uat 视图（隐藏 .uap）',
    uat.sent.some(m => m.type === 'ready')
    && uat.document.getElementById('tsUatView').style.display === ''
    && uat.document.getElementById('tsUapView').style.display === 'none'
    && uat.document.getElementById('tsTplName').value === '概念与推导')
  check('TemplateStudio(vm/.uat): 正背面实时预览包含示例字段内容',
    uat.document.getElementById('tsTplPreviewFront').innerHTML.includes('[示例 概念]')
    && uat.document.getElementById('tsTplPreviewBack').innerHTML.includes('[示例 推导]'))
  uat.document.getElementById('tsTplSaveBtn').onclick()
  check('TemplateStudio(vm/.uat): 点击 保存模板 (.uat) → 发送 saveTemplate',
    uat.sent.some(m => m.type === 'saveTemplate' && m.artifact && m.artifact.name === '概念与推导'))
  uat.document.getElementById('tsTplExtractBtn').onclick()
  check('TemplateStudio(vm/.uat): 点击 提取为 UniDit (.ud) → 发送 extractToUnidit',
    uat.sent.some(m => m.type === 'extractToUnidit' && m.filePath === '/vault/.unianki/templates/custom-tpl.uat'))
  uat.document.getElementById('tsTplCloneBtn').onclick()
  check('TemplateStudio(vm/.uat): 点击 克隆 → 清空 id 且名称追加 (副本)',
    uat.sandbox.__ucTemplateStudio.getDraft().id === ''
    && uat.document.getElementById('tsTplName').value === '概念与推导 (副本)')

  const uap = runWebview(templateStudioUapHtml, 'template-studio-uap')
  uap.document._docListeners['DOMContentLoaded']()
  check('TemplateStudio(vm/.uap): 显示 .uap 表单（保留率 / 每日上限 / 标签）',
    uap.document.getElementById('tsUapView').style.display === ''
    && uap.document.getElementById('tsUatView').style.display === 'none'
    && uap.document.getElementById('tsPresetName').value === '考前冲刺'
    && uap.document.getElementById('tsPresetRetention').value === '0.94')
  uap.document.getElementById('tsPresetSaveBtn').onclick()
  check('TemplateStudio(vm/.uap): 点击 保存预设 (.uap) → 发送 savePreset',
    uap.sent.some(m => m.type === 'savePreset' && m.artifact && m.artifact.name === '考前冲刺' && m.artifact.desiredRetention === 0.94))
}

// DecksView：层级树分组（缺失祖先合成虚拟分组 + rollup + 展开态）
{
  const mk = (name, n, l, d, t) => ({
    id: `id-${name}`, name, dailyNewLimit: 20, dailyReviewLimit: 200, desiredRetention: 0.9,
    createdAt: 1, updatedAt: 1, newCount: n, learningCount: l, dueCount: d, totalCount: t,
  })
  const tree = buildDeckTree([
    mk('核心概念::计算机', 2, 1, 3, 6),
    mk('核心概念::计算机::网络', 1, 0, 0, 1), // 嵌套真实子代：不得重复累计
    mk('英语', 0, 0, 0, 0),
    mk('英语::高频词', 4, 0, 2, 6),
    mk('物理化学', 0, 0, 0, 3),
  ])
  const names = tree.map((n) => n.deck.name)
  check('DeckTree: 根节点 = 核心概念 / 英语 / 物理化学（缺失祖先已合成）', ['核心概念', '英语', '物理化学'].every((n) => names.includes(n)) && names.length === 3)
  const concept = tree.find((n) => n.deck.name === '核心概念')
  check('DeckTree: 核心概念为虚拟分组且可展开（children + expanded）', concept.virtual === true && concept.children.length > 0 && concept.collapsibleState === 'expanded')
  check('DeckTree: 核心概念::计算机 挂在 核心概念 之下（真实牌组）', concept.children.some((c) => c.deck.name === '核心概念::计算机' && c.virtual === false))
  check('DeckTree: 虚拟分组 rollup 后代计数（嵌套不重复累计：朴素求和=7，去重后=6）', concept.deck.totalCount === 6 && concept.deck.newCount === 2 && concept.deck.dueCount === 3)
  const chem = tree.find((n) => n.deck.name === '物理化学')
  check('DeckTree: 物理化学 为叶子（none / 无 children）', chem.collapsibleState === 'none' && chem.children.length === 0 && chem.virtual === false)
  const english = tree.find((n) => n.deck.name === '英语')
  check('DeckTree: 真实祖先 英语 保留自身记录并可展开子牌组', english.virtual === false && english.collapsibleState === 'expanded' && english.children.some((c) => c.deck.name === '英语::高频词'))

  // LectureTree：M:N 共享卡片与层级 rollup（不得出现负数）
  const lectureTree = buildLectureTree([
    { ...mk('CS101', 1, 0, 0, 1), description: 'Course', noteCount: 1 },
    { ...mk('CS101::L1', 1, 0, 0, 1), description: 'L1', noteCount: 1 },
    { ...mk('CS101::L2', 1, 0, 0, 1), description: 'L2', noteCount: 1 },
  ])
  check('LectureTree: 构建 CS101 层级树并保留非负计数与 lecture 元数据',
    lectureTree.length === 1 && lectureTree[0].lecture?.noteCount === 1
    && lectureTree[0].children.length === 2
    && lectureTree[0].deck.totalCount === 1)

  // DecksView 源码：collapsibleState 由 children 驱动 + listLectures + 虚拟分组 contextValue
  const decksViewSrc = readFileSync(path.join(root, 'src/decksView.ts'), 'utf8')
  check('DecksView: TreeItemCollapsibleState 按 children 设置（Expanded/None）', decksViewSrc.includes('node.children.length > 0 ? vscode.TreeItemCollapsibleState.Expanded : vscode.TreeItemCollapsibleState.None'))
  check('DecksView: 调用 client.cards.listLectures()', decksViewSrc.includes('listLectures()'))
  check('DecksView: 虚拟分组 contextValue = unianki.deckGroup', decksViewSrc.includes("'unianki.deckGroup'") && decksViewSrc.includes("'unianki.deck'"))
  check('DecksView: pickLecture 提供 新建 Lecture… 入口', decksViewSrc.includes('新建 Lecture…'))
  // browserPanel：createLecture/createDeck + autoSaveNote + Template Studio
  const browserPanelSrc = readFileSync(path.join(root, 'src/browserPanel.ts'), 'utf8')
  check('BrowserPanel: createLecture/createDeck 处理（upsertLecture + unianki.refresh）', (browserPanelSrc.includes("case 'createLecture'") && browserPanelSrc.includes('upsertLecture') && browserPanelSrc.includes("executeCommand('unianki.refresh')")))
  check('BrowserPanel: ready 握手（迟到挂载补推状态）', browserPanelSrc.includes("case 'ready'"))
  const openFnSrc = browserPanelSrc.slice(browserPanelSrc.indexOf('public static async open'), browserPanelSrc.indexOf('private constructor'))
  const reloadIdx = openFnSrc.indexOf('await current.reload()')
  check('BrowserPanel: open() 复用分支 reload 先于 ensureEditorOpen（lectures/models 新鲜）', reloadIdx >= 0 && reloadIdx < openFnSrc.indexOf('await current.ensureEditorOpen(options)') && openFnSrc.includes('options.editMode') && openFnSrc.includes('options.focusNoteId') && openFnSrc.includes('options.openBlank') && openFnSrc.includes('options.blankForDeckId'))
  check('BrowserPanel: init 编辑模式标记 + 标题更新', browserPanelSrc.includes('this.editMode = !!options.editMode') && browserPanelSrc.includes('private updateTitle'))
  check('BrowserPanel: reload listCards 按 lectureId/deckId 过滤', browserPanelSrc.includes('lectureId: this.lectureId') && browserPanelSrc.includes('limit: 300'))
  check('BrowserPanel: 编辑模式标题 UniAnki · 编辑模式（含 Lecture 名）', browserPanelSrc.includes('UniAnki · 编辑模式'))
  check('BrowserPanel: ensureEditorOpen —— focusNoteId → openBlank → 首卡 → 空范围空白（dirty 保护）', browserPanelSrc.includes('private async ensureEditorOpen')
    && browserPanelSrc.includes('if (this.editor?.dirty) return')
    && browserPanelSrc.includes('this.openBlankEditor(options.blankForLectureId ?? this.lectureId, options.blankForDeckId ?? this.deckId)')
    && browserPanelSrc.includes('await this.openEditorForNote(first.note.id)')
    && browserPanelSrc.includes('this.openBlankEditor(this.lectureId, this.deckId)'))
  check('BrowserPanel: newNote 先补 reload + 模型为空告警', browserPanelSrc.includes('if (this.models.length === 0') && browserPanelSrc.includes('showWarningMessage'))
  check('BrowserPanel: saveNote(autoSave) / setNoteLectures / saveModel / deleteModel 处理器完备',
    ["case 'saveNote'", "case 'setNoteLectures'", "case 'saveModel'", "case 'deleteModel'", "case 'previewTemplate'"].every(t => browserPanelSrc.includes(t))
    && browserPanelSrc.includes('autoSaved'))
  check('BrowserPanel: createLecture 后 pushState + 兄弟面板联动刷新', /case 'createDeck'[\s\S]*?this\.pushState\(\)/.test(browserPanelSrc) && browserPanelSrc.includes('ReviewPanel.current?.reload()') && browserPanelSrc.includes('StatsPanel.current?.reload()'))
  check('BrowserPanel: 轻量 preview 推送（不重建编辑器 DOM）', browserPanelSrc.includes("type: 'preview'") && browserPanelSrc.includes('refreshPreview(true)'))
  check('BrowserPanel: openEditorForNote 过滤外兜底（listCards limit 2000）', browserPanelSrc.includes('private async openEditorForNote') && browserPanelSrc.includes('listCards({ limit: 2000 })'))
  check('BrowserPanel: saveNote 后复习/统计/侧栏联动刷新', /ReviewPanel\.current\?\.reload\(\)[\s\S]*?StatsPanel\.current\?\.reload\(\)[\s\S]*?executeCommand\('unianki\.refresh'\)/.test(browserPanelSrc))
  check('BrowserPanel: reload 保留未保存编辑器（dirty 不被外部重载清空）', browserPanelSrc.includes('this.editor && this.editor.dirty ? this.editor : null') && browserPanelSrc.includes('if (dirtyEditor) this.editor = dirtyEditor'))
  check('BrowserPanel: switchToReview → ReviewPanel.open({ lectureId, ... })', browserPanelSrc.includes("case 'switchToReview'") && browserPanelSrc.includes('ReviewPanel.open({'))
  check('BrowserPanel: switchMode(mode:use) 复用 switchToReview 路径 + lectureId 范围跟踪', /case 'switchToReview':\s*\n\s*case 'switchMode':/.test(browserPanelSrc) && browserPanelSrc.includes('this.lectureId = options.lectureId'))
  // reviewPanel：createDeck 后重载
  const reviewPanelSrc = readFileSync(path.join(root, 'src/reviewPanel.ts'), 'utf8')
  check('ReviewPanel: queue/stats/counts 支持 lectureId 作用域', reviewPanelSrc.includes('lectureId: this.lectureId') && reviewPanelSrc.includes('item.lectureNames'))
  check('ReviewPanel: createDeck 消息走 unianki.createDeck 并 reload', reviewPanelSrc.includes("case 'createDeck'") && reviewPanelSrc.includes("'unianki.createDeck'"))
  check('ReviewPanel: ready 握手 + newNote 带 openBlank（空队列也开空编辑器）', reviewPanelSrc.includes("case 'ready'") && reviewPanelSrc.includes('openBlank: true'))
  check('ReviewPanel: quickSave → upsertNote + 自身/浏览器/统计/侧栏刷新', reviewPanelSrc.includes("case 'quickSave'") && reviewPanelSrc.includes('upsertNote') && /case 'quickSave'[\s\S]*?this\.reload\(\)[\s\S]*?BrowserPanel\.current\?\.reload\(\)[\s\S]*?StatsPanel\.current\?\.reload\(\)[\s\S]*?executeCommand\('unianki\.refresh'\)/.test(reviewPanelSrc))
  check('ReviewPanel: state 携带笔记元数据（fields/tags/modelId/deckId/lectureNames/modelFields）', reviewPanelSrc.includes('modelId: item.note.modelId') && reviewPanelSrc.includes('deckId: item.note.deckId') && reviewPanelSrc.includes('fields: item.note.fields') && reviewPanelSrc.includes('lectureNames:') && reviewPanelSrc.includes('modelFields: model ? model.fields : Object.keys(item.note.fields)'))
  check('ReviewPanel: 三阶段会话消息（startSession/endSession/restartSession/backToStart）', ['startSession', 'endSession', 'restartSession', 'backToStart'].every(t => reviewPanelSrc.includes(`case '${t}'`)))
  check('ReviewPanel: 模式切换（switchToEdit/switchMode/openStats）', ["case 'switchToEdit'", "case 'switchMode'", "case 'openStats'"].every(t => reviewPanelSrc.includes(t)))
  check('ReviewPanel: switchToEdit/switchMode → 编辑模式直开编辑器（当前卡 focusNoteId / 空队列 openBlank 双路径）', /case 'switchToEdit':[\s\S]*?const focusNoteId = this\.queue\[0\]\?\.note\.id[\s\S]*?editMode: true[\s\S]*?focusNoteId[\s\S]*?openBlank: true/.test(reviewPanelSrc))
  check('ReviewPanel: startSession → reviewing + total 快照 + startedAt（beginSession）', /case 'startSession'[\s\S]*?beginSession\(\)/.test(reviewPanelSrc) && /phase: 'reviewing',\s*\n\s*total: this\.queue\.length,\s*\n\s*startedAt: Date\.now\(\)/.test(reviewPanelSrc))
  check('ReviewPanel: 打开 Lecture 重置为开始页面', reviewPanelSrc.includes('ReviewPanel.current.session = freshSession()'))
  check('ReviewPanel: state 携带 session（remaining/queueCount/totalInDeck）', reviewPanelSrc.includes('remaining: Math.max(0, this.session.total - this.session.done)') && reviewPanelSrc.includes('queueCount: this.queue.length') && reviewPanelSrc.includes('totalInDeck: this.totalInDeck'))
  check('ReviewPanel: rate → session.done + ratings[rating] + refillOrFinish', /case 'rate'[\s\S]*?this\.session\.done \+= 1[\s\S]*?this\.session\.ratings\[rating\] \+= 1[\s\S]*?await this\.refillOrFinish\(\)/.test(reviewPanelSrc))
  check('ReviewPanel: 队列耗尽 → 服务端补拉或进入 finished（finishedAt）', reviewPanelSrc.includes('private async refillOrFinish') && reviewPanelSrc.includes("this.session.phase = 'finished'") && reviewPanelSrc.includes('this.session.finishedAt = Date.now()'))
  check('ReviewPanel: bury/suspend 刷新计数 + session 统计 + 即时反馈文案', /case 'bury':[\s\S]*?已埋藏，明天再见[\s\S]*?await this\.refreshCounts\(\)[\s\S]*?refillOrFinish/.test(reviewPanelSrc) && reviewPanelSrc.includes('已暂停（中止）该卡片') && reviewPanelSrc.includes('this.session.buried += 1') && reviewPanelSrc.includes('this.session.suspended += 1') && /case 'bury'[\s\S]*?this\.refreshSiblings\(\)/.test(reviewPanelSrc))
  check('ReviewPanel: 会话外卡片动作拒绝（rate/bury/suspend 需 reviewing）', reviewPanelSrc.includes("if (!current || this.session.phase !== 'reviewing') return"))
  // extension：createDeck/createLecture/deleteLecture/manageTemplates + 全量刷新树 + 三面板 + apkg / backendInfo / serverUrl 回落
  const extensionSrc = readFileSync(path.join(root, 'src/extension.ts'), 'utf8')
  const gatewaySrc = readFileSync(path.join(root, 'src/gateway.ts'), 'utf8')
  check('Extension: createLecture/deleteLecture/manageTemplates 注册 + 结构变化刷新三面板',
    extensionSrc.includes('unianki.createSubDeck')
    && extensionSrc.includes('unianki.createLecture')
    && extensionSrc.includes('unianki.deleteLecture')
    && extensionSrc.includes('unianki.manageTemplates')
    && extensionSrc.includes('BrowserPanel.current?.reload()')
    && extensionSrc.includes('ReviewPanel.current?.reload()')
    && extensionSrc.includes('StatsPanel.current?.reload()'))
  check('Extension: unianki.newNote 命令带 openBlank', extensionSrc.includes('openBlank: true'))
  check('Extension: unianki.openEditMode 命令注册（编辑模式入口）', extensionSrc.includes("registerCommand('unianki.openEditMode'") && extensionSrc.includes('editMode: true'))
  check('Extension: 注册 unianki.bottomCards WebviewViewProvider + focusCardStrip / prevCard / nextCard',
    extensionSrc.includes('CardStripViewProvider.viewId')
    && extensionSrc.includes("registerCommand('unianki.focusCardStrip'")
    && extensionSrc.includes("registerCommand('unianki.prevCard'")
    && extensionSrc.includes("registerCommand('unianki.nextCard'"))
  check('BrowserPanel: 无阻塞切卡自动 flush + unianki.editorActive 上下文键 + bottomCards 自动聚焦',
    browserPanelSrc.includes('flushPendingEdits')
    && !browserPanelSrc.includes('当前卡片有未保存修改，是否先保存再切换？')
    && browserPanelSrc.includes("'unianki.editorActive'")
    && browserPanelSrc.includes("'unianki.bottomCards.focus'"))
  check('Extension: unianki.inspectCardLineage 命令注册（Phase 5 Pointer Lineage）', extensionSrc.includes("registerCommand('unianki.inspectCardLineage'"))
  check('Extension: importApkg / exportApkg / backendInfo 命令注册与 client.anki 接线',
    extensionSrc.includes("registerCommand('unianki.importApkg'")
    && extensionSrc.includes("registerCommand('unianki.exportApkg'")
    && extensionSrc.includes("registerCommand('unianki.backendInfo'")
    && extensionSrc.includes('.anki.importApkg(')
    && extensionSrc.includes('.anki.exportApkg(')
    && extensionSrc.includes('.anki.backendInfo()'))
  check('Gateway: unianki.serverUrl -> unicards.serverUrl -> unimap.serverUrl -> auto 回落链',
    gatewaySrc.includes("getConfiguration('unianki')")
    && gatewaySrc.includes("getConfiguration('unicards')")
    && gatewaySrc.includes("getConfiguration('unimap')"))
  check('ReviewPanel & BrowserPanel: inspectLineage 协议复用 inspectCardLineage', reviewPanelSrc.includes("case 'inspectLineage'") && browserPanelSrc.includes("case 'inspectLineage'") && reviewHtml.includes('id="ucLineageLink"') && browserHtml.includes('id="ucLineageBtn"'))
}

// ============================================================
// [3] 打包契约
// ============================================================

console.log('\n[3] 打包契约')
const studioPanelSrc = readFileSync(path.join(root, 'src/templateStudioPanel.ts'), 'utf8')
check('TemplateStudioPanel: onDidReceiveMessage 先于 webview.html 赋值',
  studioPanelSrc.indexOf('onDidReceiveMessage') > 0
  && studioPanelSrc.indexOf('onDidReceiveMessage') < studioPanelSrc.indexOf('.webview.html ='))
check('package.json 元信息（union.unianki@2.0.0 / displayName UniAnki）',
  pkg.name === 'unianki' && pkg.displayName === 'UniAnki' && pkg.publisher === 'union' && pkg.version === '2.0.0')
check('package.json 注册 .uat (unianki-template) 与 .uap (unianki-preset) 语言',
  (pkg.contributes.languages || []).some(l => l.id === 'unianki-template' && (l.extensions || []).includes('.uat'))
  && (pkg.contributes.languages || []).some(l => l.id === 'unianki-preset' && (l.extensions || []).includes('.uap')))
check('package.json 侧边栏声明 unianki.templates（模板与预设）视图及菜单',
  (pkg.contributes.views['unianki-sidebar'] || []).some(v => v.id === 'unianki.templates' && v.name === '模板与预设')
  && ['unianki.templates.create', 'unianki.presets.create', 'unianki.templates.importFromUnidit', 'unianki.templates.refresh']
    .every(cmd => (pkg.contributes.menus['view/title'] || []).some(m => m.command === cmd && m.when === 'view == unianki.templates'))
  && ['unianki.templates.openEditor', 'unianki.templates.extractToUnidit', 'unianki.templates.openSource', 'unianki.templates.deleteItem']
    .every(cmd => (pkg.contributes.menus['view/item/context'] || []).some(m => m.command === cmd && m.when.includes('unianki.templateItem')))
  && ['unianki.templates.openEditor', 'unianki.templates.openSource', 'unianki.templates.deleteItem']
    .every(cmd => (pkg.contributes.menus['view/item/context'] || []).some(m => m.command === cmd && m.when.includes('unianki.presetItem'))))
check('package.json 命令集齐全（含 manageTemplates / openTemplateStudio / templates.* / presets.create）', [
  'unianki.reviewDeck', 'unianki.createDeck', 'unianki.createSubDeck', 'unianki.deleteDeck',
  'unianki.createLecture', 'unianki.deleteLecture', 'unianki.manageTemplates',
  'unianki.openTemplateStudio', 'unianki.templates.create', 'unianki.presets.create',
  'unianki.templates.importFromUnidit', 'unianki.templates.refresh',
  'unianki.templates.openEditor', 'unianki.templates.extractToUnidit',
  'unianki.templates.openSource', 'unianki.templates.deleteItem',
  'unianki.newNote', 'unianki.openBrowser', 'unianki.openEditMode', 'unianki.openStats',
  'unianki.inspectCardLineage', 'unianki.seedDemo', 'unianki.importApkg', 'unianki.exportApkg',
  'unianki.backendInfo', 'unianki.refresh', 'unianki.checkServer', 'unianki.setServerUrl',
  'unianki.focusCardStrip', 'unianki.prevCard', 'unianki.nextCard',
].every(cmd => pkg.contributes.commands.some(c => c.command === cmd)))
check('Panel BottomPanel 容器与视图声明（unianki-panel / unianki.bottomCards）',
  (pkg.contributes.viewsContainers.panel || []).some(c => c.id === 'unianki-panel' && c.title === 'UniAnki 卡片条')
  && (pkg.contributes.views['unianki-panel'] || []).some(v => v.id === 'unianki.bottomCards' && v.type === 'webview'))
check('快捷键 alt+[ / alt+] 绑定（when: unianki.editorActive）',
  (pkg.contributes.keybindings || []).some(k => k.command === 'unianki.prevCard' && k.key === 'alt+[' && k.when === 'unianki.editorActive')
  && (pkg.contributes.keybindings || []).some(k => k.command === 'unianki.nextCard' && k.key === 'alt+]' && k.when === 'unianki.editorActive'))
check('inspectCardLineage 命令（Pointer Lineage + $(references) 图标）', pkg.contributes.commands.some(c => c.command === 'unianki.inspectCardLineage' && c.title.includes('Pointer Lineage') && c.icon === '$(references)'))
check('openEditMode 命令（UniAnki: 打开编辑模式 + $(edit) 图标）', pkg.contributes.commands.some(c => c.command === 'unianki.openEditMode' && c.title.includes('打开编辑模式') && c.icon === '$(edit)'))
check('openEditMode 挂 view/title + deck/deckGroup 右键菜单', pkg.contributes.menus['view/title'].some(m => m.command === 'unianki.openEditMode' && m.when.includes('view == unianki.decks'))
  && ['unianki.deck', 'unianki.deckGroup'].every(cv => pkg.contributes.menus['view/item/context'].some(m => m.command === 'unianki.openEditMode' && m.when.includes(`viewItem == ${cv}`))))
check('createSubDeck 挂在 deck / deckGroup 右键菜单', ['unianki.deck', 'unianki.deckGroup'].every(cv =>
  pkg.contributes.menus['view/item/context'].some(m => m.command === 'unianki.createSubDeck' && m.when.includes(`viewItem == ${cv}`))))
check('ActivityBar 容器 + 侧边栏视图（unianki-sidebar / unianki.decks = UniAnki Lectures 与队列）',
  pkg.contributes.viewsContainers.activitybar.some(c => c.id === 'unianki-sidebar' && c.title === 'UniAnki')
  && (pkg.contributes.views['unianki-sidebar'] || []).some(v => v.id === 'unianki.decks' && v.name === 'UniAnki Lectures 与队列'))
check('配置项 unianki.serverUrl 声明（含回落说明）', Boolean(pkg.contributes.configuration?.properties?.['unianki.serverUrl']) && !pkg.contributes.configuration?.properties?.['unicards.serverUrl'])
check('Webview HTML 标题为 UniAnki',
  reviewHtml.includes('<title>UniAnki 复习</title>')
  && browserHtml.includes('<title>UniAnki 卡片浏览器</title>')
  && statsHtml.includes('<title>UniAnki 学习统计</title>'))
check('图标资源（svg + png）声明', pkg.icon === 'media/unicards-128.png')

console.log(failures === 0 ? '\n全部校验通过 [PASS]' : `\n${failures} 项校验失败 [FAIL]`)
process.exit(failures === 0 ? 0 : 1)
