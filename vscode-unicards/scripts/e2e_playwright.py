#!/usr/bin/env python3
"""UniAnki Webview Playwright Chromium E2E.

真实 Chromium 端到端实测三份 Webview（review / browser / stats）的全部交互流，
要求 ZERO page errors / ZERO console errors。

用法：python3 scripts/e2e_playwright.py
夹具由 scripts/e2e-fixtures.mjs 生成（本脚本自动调用）。
宿主模拟：add_init_script 注入 acquireVsCodeApi 桩（消息进入 window.__ucSent），
状态回推走真实 window.postMessage({type:'state'}) 数据通道（异步派发 → 每步显式等待渲染完成）。
"""
import re
import subprocess
import sys
import time
from pathlib import Path

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
OUT = Path('/tmp/unicards-e2e')

failures = []
passed = 0


def check(name, cond, detail=''):
    global passed
    if cond:
        passed += 1
        print(f'  PASS  {name}')
    else:
        failures.append(name)
        print(f'  FAIL  {name}  {detail}')


def mk_card(i):
    return {
        'cardId': f'c{i}', 'noteId': f'n{i}',
        'front': f'<p>卡片 {i} 正面：<span class="cloze-blank">[…]</span></p>',
        'back': f'<p><span class="cloze-reveal">答案 {i}</span></p>',
        'sourcePointer': f'src/notes/card{i}.md', 'flag': 0, 'ord': 0,
        'modelId': 'basic', 'deckId': 'd1',
        'fields': {'Front': f'卡片 {i} 正面', 'Back': f'答案 {i}'},
        'tags': ['demo'], 'modelFields': ['Front', 'Back'],
        'previews': {
            '1': {'intervalText': '1m', 'nextState': 'learning'},
            '2': {'intervalText': '5m', 'nextState': 'learning'},
            '3': {'intervalText': '10m', 'nextState': 'learning'},
            '4': {'intervalText': '15d', 'nextState': 'review'},
        },
    }


DECKS = [{'id': 'd1', 'name': '核心概念::计算机'}, {'id': 'd2', 'name': '英语::高频词'}]
MODELS = [
    {'id': 'basic', 'name': 'Basic', 'type': 'standard', 'fields': ['Front', 'Back']},
    {'id': 'cloze', 'name': 'Cloze', 'type': 'cloze', 'fields': ['Text', 'Extra']},
]


def mk_session(phase='start', **over):
    s = {'phase': phase, 'total': 0, 'done': 0, 'remaining': 0,
         'ratings': {'1': 0, '2': 0, '3': 0, '4': 0}, 'buried': 0, 'suspended': 0,
         'startedAt': None, 'finishedAt': None}
    s.update(over)
    return s


def review_state(item=None, flipped=False, can_undo=True, session=None, message=None):
    st = {
        'deckName': '核心概念::计算机', 'counts': {'new': 2, 'learning': 1, 'due': 1},
        'decks': DECKS, 'models': MODELS, 'queueCount': 4, 'totalInDeck': 4,
        'item': item, 'flipped': flipped, 'canUndo': can_undo,
        'session': session or mk_session('start'),
    }
    if message is not None:
        st['message'] = message
    return st


BROWSER_ROWS = [
    {'cardId': 'c1', 'noteId': 'n1', 'deckName': '核心概念::计算机', 'state': 'review',
     'suspended': False, 'buried': False, 'intervalDays': 3, 'stability': 2.6, 'lapses': 1,
     'flag': 1, 'dueText': '已到期', 'frontPreview': '<p>卡片 1 正面</p>'},
    {'cardId': 'c2', 'noteId': 'n2', 'deckName': '英语::高频词', 'state': 'new',
     'suspended': False, 'buried': False, 'intervalDays': 0, 'stability': 0, 'lapses': 0,
     'flag': 0, 'dueText': '今天',
     'frontPreview': '<p>The manager <span class="cloze-blank">[称赞]</span> her…</p>'},
]


def browser_state(editor=None, selected_note=None, selected_cards=None, message=None):
    st = {
        'query': '', 'decks': DECKS, 'models': MODELS, 'rows': BROWSER_ROWS,
        'total': 2, 'selectedNoteId': selected_note, 'selectedCardIds': selected_cards or [],
        'editor': editor,
    }
    if message is not None:
        st['message'] = message
    return st


class Harness:
    """页面 + 宿主模拟（acquireVsCodeApi 桩 / postMessage 状态通道 / 错误收集）"""

    def __init__(self, ctx, html_name):
        self.errors = []
        self.page = ctx.new_page()
        self.page.on('pageerror', lambda e: self.errors.append(f'pageerror: {e}'))
        self.page.on('console', lambda m: self.errors.append(f'console.{m.type}: {m.text}')
                     if m.type == 'error' else None)
        self.page.add_init_script(
            'window.__ucSent = [];'
            'window.acquireVsCodeApi = function () {'
            '  return { postMessage: function (m) { window.__ucSent.push(m); } };'
            '}'
        )
        self.page.goto((OUT / html_name).as_uri())
        self.page.wait_for_load_state('load')

    def sent(self):
        return self.page.evaluate('window.__ucSent')

    def sent_count(self, type_):
        return len([m for m in self.sent() if m.get('type') == type_])

    def last_of(self, type_):
        msgs = [m for m in self.sent() if m.get('type') == type_]
        return msgs[-1] if msgs else None

    def push_state(self, state):
        self.page.evaluate('s => window.postMessage({ type: "state", state: s }, "*")', state)

    def wait(self, sel):
        self.page.wait_for_selector(sel, state='visible', timeout=5000)

    def click(self, sel):
        self.page.locator(sel).first.click()

    def assert_no_errors(self, label):
        check(f'{label}: 零 page errors / 零 console errors', not self.errors,
              '; '.join(self.errors[:5]))

    def close(self):
        self.page.close()


def wait_flipped(h):
    h.wait("button[data-rate='1']")


def run_review_e2e(ctx):
    print('\n[Review] renderReviewHtml 全交互流（Playwright Chromium）')
    h = Harness(ctx, 'review.html')
    p = h.page
    check('Review(e2e): 初始开始页可见 + ready 握手', h.sent_count('ready') == 1
          and p.locator('#ucStart').is_visible() and not p.locator('#ucCardBox').is_visible())

    # ucStartBtn → startSession → 宿主推 reviewing(card1)
    h.click('#ucStartBtn')
    check('Review(e2e): 点击 开始学习/复习 → startSession', h.last_of('startSession') is not None)
    card1, card2, card3, card4 = mk_card(1), mk_card(2), mk_card(3), mk_card(4)
    h.push_state(review_state(item=card1, session=mk_session('reviewing', total=4, done=0, remaining=4, startedAt=int(time.time() * 1000))))
    h.wait('#ucFlipBtn')
    check('Review(e2e): reviewing 态显示卡片 + 进度条', p.locator('#ucCardBox').is_visible()
          and p.locator('#ucProgress').is_visible())

    # ucBuryBtn → bury
    h.click('#ucBuryBtn')
    check('Review(e2e): 点击 埋藏 → bury', h.last_of('bury') is not None)
    h.push_state(review_state(item=card1, session=mk_session('reviewing', total=4, done=1, remaining=3, buried=1), message='已埋藏，明天再见'))
    h.wait('#ucFlipBtn')

    # ucSuspendBtn → suspend
    h.click('#ucSuspendBtn')
    check('Review(e2e): 点击 暂停/中止 → suspend', h.last_of('suspend') is not None)
    h.push_state(review_state(item=card1, session=mk_session('reviewing', total=4, done=2, remaining=2, buried=1, suspended=1), message='已暂停（中止）该卡片'))
    h.wait('#ucFlipBtn')

    # ucEditBtn → 快速编辑抽屉 → 修改字段 → ucQeSave → quickSave
    h.click('#ucEditBtn')
    h.wait('#ucQuickEdit.open')
    check('Review(e2e): 点击 编辑 → 抽屉打开', True)
    p.locator('#ucQeFields textarea').first.fill('改后的正面 $\\frac{a}{b}$')
    p.locator('#ucQeTags').fill('数学 公式')
    h.click('#ucQeSave')
    qe = h.last_of('quickSave')
    check('Review(e2e): 点击 保存并刷新 → quickSave（字段+标签）', qe is not None
          and qe['editor']['noteId'] == 'n1'
          and qe['editor']['fields']['Front'] == '改后的正面 $\\frac{a}{b}$'
          and qe['editor']['tags'] == '数学 公式')
    check('Review(e2e): 保存后抽屉关闭', p.locator('#ucQuickEdit.open').count() == 0)
    h.push_state(review_state(item=card1, session=mk_session('reviewing', total=4, done=2, remaining=2, buried=1, suspended=1)))

    # ucFlipBtn（核心回归：按钮自身是 <button>，点击必翻面）
    h.wait('#ucFlipBtn')
    h.click('#ucFlipBtn')
    wait_flipped(h)
    check('Review(e2e): 点击 #ucFlipBtn → #ucCard.flipped + 背面揭示',
          p.evaluate("document.getElementById('ucCard').classList.contains('flipped')")
          and p.locator('#ucBackFace .cloze-reveal').is_visible())
    check('Review(e2e): 翻面后 4 个评分按钮全部渲染', p.locator('button[data-rate]').count() == 4)

    # button[data-rate='1'] → rate 1 → 宿主推 card2
    h.click("button[data-rate='1']")
    check('Review(e2e): 点击 1·重来 → rate 1', (h.last_of('rate') or {}).get('rating') == 1)
    h.push_state(review_state(item=card2, session=mk_session('reviewing', total=4, done=3, remaining=1, buried=1, suspended=1,
                                                             ratings={'1': 1, '2': 0, '3': 0, '4': 0})))

    # card2：Space 键盘翻面 → rate 2
    h.wait('#ucFlipBtn')
    p.keyboard.press('Space')
    wait_flipped(h)
    check('Review(e2e): Space 键盘翻面同样生效',
          p.evaluate("document.getElementById('ucCard').classList.contains('flipped')"))
    h.click("button[data-rate='2']")
    check('Review(e2e): 点击 2·困难 → rate 2', (h.last_of('rate') or {}).get('rating') == 2)
    h.push_state(review_state(item=card3, session=mk_session('reviewing', total=4, done=4, remaining=0, buried=1, suspended=1,
                                                             ratings={'1': 1, '2': 1, '3': 0, '4': 0})))

    # card3：点卡面翻面（卡面 div，非交互元素）→ rate 3
    h.wait('#ucFlipBtn')
    p.locator('#ucCard').click(position={'x': 30, 'y': 30})
    wait_flipped(h)
    check('Review(e2e): 点击卡面空白区翻面',
          p.evaluate("document.getElementById('ucCard').classList.contains('flipped')"))
    h.click("button[data-rate='3']")
    check('Review(e2e): 点击 3·良好 → rate 3', (h.last_of('rate') or {}).get('rating') == 3)
    h.push_state(review_state(item=card4, session=mk_session('reviewing', total=4, done=4, remaining=0, buried=1, suspended=1,
                                                             ratings={'1': 1, '2': 1, '3': 1, '4': 0})))

    # card4：ucFlipBtn → rate 4 → 宿主推 finished
    h.wait('#ucFlipBtn')
    h.click('#ucFlipBtn')
    wait_flipped(h)
    h.click("button[data-rate='4']")
    check('Review(e2e): 点击 4·简单 → rate 4', (h.last_of('rate') or {}).get('rating') == 4)
    h.push_state(review_state(item=None, session=mk_session('finished', total=4, done=4, remaining=0,
                                                            ratings={'1': 1, '2': 1, '3': 1, '4': 1}, buried=1, suspended=1,
                                                            startedAt=1000000, finishedAt=1000062000)))
    h.wait('#ucFinished')
    check('Review(e2e): finished 态显示结束页摘要', '4 / 4' in p.locator('#ucFinGrid').inner_text())

    # ucRestartBtn → restartSession → reviewing → ucEndBtn → endSession → finished
    h.click('#ucRestartBtn')
    check('Review(e2e): 点击 再来一轮 → restartSession', h.last_of('restartSession') is not None)
    h.push_state(review_state(item=card1, session=mk_session('reviewing', total=4, done=0, remaining=4)))
    h.wait('#ucFlipBtn')
    h.click('#ucEndBtn')
    check('Review(e2e): 点击 结束本轮 → endSession', h.last_of('endSession') is not None)
    h.push_state(review_state(item=None, session=mk_session('finished', total=4, done=2, remaining=2,
                                                            startedAt=1000000, finishedAt=1000030000)))
    h.wait('#ucFinished')

    # ucBackStartBtn → backToStart → start
    h.click('#ucBackStartBtn')
    check('Review(e2e): 点击 返回开始页 → backToStart', h.last_of('backToStart') is not None)
    h.push_state(review_state(session=mk_session('start')))
    h.wait('#ucStartBtn')

    # ucModeEdit → switchMode edit
    h.click('#ucModeEdit')
    sm = h.last_of('switchMode')
    check('Review(e2e): 点击 编辑模式 → switchMode mode:edit', sm is not None and sm.get('mode') == 'edit')

    check('Review(e2e): 全程协议消息有序发出（rate×4 / bury / suspend / quickSave / 会话×4）',
          h.sent_count('rate') == 4 and h.sent_count('bury') == 1 and h.sent_count('suspend') == 1
          and h.sent_count('quickSave') == 1 and h.sent_count('startSession') == 1
          and h.sent_count('restartSession') == 1 and h.sent_count('endSession') == 1
          and h.sent_count('backToStart') == 1)
    h.assert_no_errors('Review(e2e)')
    h.close()


def run_browser_e2e(ctx):
    print('\n[Browser] renderBrowserHtml 全交互流（Playwright Chromium）')
    h = Harness(ctx, 'browser.html')
    p = h.page
    check('Browser(e2e): 初始表格 2 行 + 编辑器抽屉关闭', p.locator('tr[data-card]').count() == 2
          and not p.locator('#ucDrawer').is_visible())

    # 编辑模式入口：复习面板点 编辑模式 → 宿主 openBrowserPanel({editMode, focusNoteId})
    # → ensureEditorOpen 自动打开编辑器抽屉（#ucDrawer 可见 + 输入框可编辑）
    h.push_state(browser_state(
        selected_note='n1', selected_cards=['c1'],
        editor={'noteId': 'n1', 'modelId': 'basic', 'deckId': 'd1',
                'fields': {'Front': '卡片 1 正面', 'Back': '答案 1'},
                'tags': 'demo', 'sourcePointer': 'src/notes/card1.md', 'ord': 0,
                'previewFront': '<p>卡片 1 正面</p>', 'previewBack': '<p>答案 1</p>', 'dirty': False}))
    h.wait('#ucDrawer')
    check('Browser(e2e): 编辑模式自动打开编辑器抽屉（#ucDrawer 可见 + state.editor 非空）',
          p.locator('#ucDrawer').is_visible()
          and p.evaluate('window.__ucBrowser.getState().editor !== null')
          and p.locator('#ucField-Front').is_visible())
    p.locator('#ucField-Front').fill('编辑模式改写正面')
    p.wait_for_timeout(400)  # 250ms 预览防抖
    check('Browser(e2e): 编辑模式输入框可见且可编辑（写入 + dirty + 防抖 preview）',
          p.locator('#ucField-Front').input_value() == '编辑模式改写正面'
          and p.evaluate('window.__ucBrowser.getState().editor.dirty')
          and h.sent_count('preview') >= 1)

    # 行点击 → select
    p.locator('tr[data-card="c2"]').click()
    sel = h.last_of('select')
    check('Browser(e2e): 点击行 → select（noteId+cardId）', sel is not None
          and sel.get('noteId') == 'n2' and sel.get('cardId') == 'c2')
    h.push_state(browser_state(
        selected_note='n2', selected_cards=['c2'],
        editor={'noteId': 'n2', 'modelId': 'cloze', 'deckId': 'd2',
                'fields': {'Text': 'The manager praised her…', 'Extra': ''},
                'tags': '英语', 'sourcePointer': '', 'ord': 0,
                'previewFront': '<p>…</p>', 'previewBack': '<p>…</p>', 'dirty': False}))
    h.wait('#ucDrawer')

    # 行动作按钮：suspend / bury / edit（stopPropagation + 不触发行 select）
    before_select = h.sent_count('select')
    p.locator('button.uc-rowact[data-act="suspend"]').first.click()
    act = h.last_of('action')
    check('Browser(e2e): 行动作 暂停 → action suspend', act is not None
          and act.get('action') == 'suspend' and act.get('cardIds') == ['c1']
          and h.sent_count('select') == before_select)
    p.locator('button.uc-rowact[data-act="bury"]').first.click()
    act = h.last_of('action')
    check('Browser(e2e): 行动作 埋藏 → action bury', act is not None and act.get('action') == 'bury')
    p.locator('button.uc-rowact[data-act="edit"]').first.click()
    sel = h.last_of('select')
    check('Browser(e2e): 行动作 编辑 → select（打开编辑器）', sel is not None and sel.get('noteId') == 'n1')

    # ucNewBtn → newNote（宿主开空白 basic 编辑器）
    h.click('#ucNewBtn')
    check('Browser(e2e): 点击 ＋ 新建卡片 → newNote', h.last_of('newNote') is not None)
    h.push_state(browser_state(
        editor={'noteId': None, 'modelId': 'basic', 'deckId': 'd1',
                'fields': {'Front': '', 'Back': ''}, 'tags': '', 'sourcePointer': '', 'ord': 0,
                'previewFront': '', 'previewBack': '', 'dirty': False}))
    h.wait('#ucDrawer')
    # CSP 无 unsafe-eval：用选择器等待（新建 basic 编辑器渲染出 Front 字段框）而非 wait_for_function
    h.wait('#ucField-Front')
    check('Browser(e2e): 抽屉打开（新建记忆卡）', '新建' in p.locator('#ucEditorTitle').inner_text())

    # 输入 → 防抖 preview → ucSaveBtn → saveNote
    p.locator('#ucField-Front').fill('全新的正面')
    p.wait_for_timeout(400)  # 300ms 检索防抖 + 250ms 预览防抖
    check('Browser(e2e): 输入触发防抖 preview 协议', h.sent_count('preview') >= 1)
    check('Browser(e2e): 输入后保存按钮解禁（dirty）', p.locator('#ucSaveBtn').is_enabled())
    h.click('#ucSaveBtn')
    sn = h.last_of('saveNote')
    check('Browser(e2e): 点击 保存 → saveNote（收集编辑器）', sn is not None
          and sn['editor']['fields']['Front'] == '全新的正面')

    # ucNewDeckBtn → createDeck
    h.click('#ucNewDeckBtn')
    check('Browser(e2e): 点击 ＋ 新建牌组 → createDeck', h.last_of('createDeck') is not None)

    # 检索 chip + 刷新按钮
    p.locator('.uc-chip[data-token="is:due"]').click()
    check('Browser(e2e): 点击 is:due chip → search（query 注入）',
          'is:due' in (h.last_of('search') or {}).get('query', ''))
    h.click('#ucRefreshBtn')
    check('Browser(e2e): 点击 ⟳ 刷新 → search', h.sent_count('search') >= 2)

    # 完形填空包裹（选中文字 → {{cN::…}} 自动递增）
    h.push_state(browser_state(
        editor={'noteId': 'n2', 'modelId': 'cloze', 'deckId': 'd2',
                'fields': {'Text': '已有 {{c1::甲}}，再加', 'Extra': ''},
                'tags': '', 'sourcePointer': '', 'ord': 0,
                'previewFront': '', 'previewBack': '', 'dirty': False}))
    ta = p.locator('#ucField-Text')
    h.wait('#ucField-Text')
    ta.click()
    p.evaluate("el => { el.setSelectionRange(13, 15); }", ta.element_handle())
    h.click('#ucClozeBtn')
    check('Browser(e2e): 完形填空包裹选中文字并递增 c2',
          '{{c2::再加}}' in ta.input_value())

    # ucCloseEditorBtn → closeEditor
    h.click('#ucCloseEditorBtn')
    check('Browser(e2e): 点击 关闭编辑器 → closeEditor', h.last_of('closeEditor') is not None)

    # ucModeUse → switchMode mode:use
    h.click('#ucModeUse')
    sm = h.last_of('switchMode')
    check('Browser(e2e): 点击 使用模式 → switchMode mode:use', sm is not None and sm.get('mode') == 'use')

    h.assert_no_errors('Browser(e2e)')
    h.close()


def run_stats_e2e(ctx):
    print('\n[Stats] renderStatsHtml（Playwright Chromium）')
    h = Harness(ctx, 'stats.html')
    p = h.page
    h.wait('#ucHeat svg')
    check('Stats(e2e): KPI 初始渲染（今日 12 / 保留率 91.7% / 总数 17 / 活跃 15）',
          p.locator('#ucToday').inner_text() == '12'
          and p.locator('#ucRetention').inner_text() == '91.7%'
          and p.locator('#ucTotal').inner_text() == '17'
          and p.locator('#ucActive').inner_text() == '15')
    check('Stats(e2e): 热力图 SVG + 分布条渲染', p.locator('#ucHeat rect').count() == 30
          and p.locator('#ucBreakdown rect').count() >= 3)
    h.push_state({'todayReviewed': 42, 'retention': 88.8,
                  'breakdown': {'new': 3, 'learning': 1, 'review': 9, 'suspended': 0, 'buried': 0, 'total': 13},
                  'heatmap': [{'date': '2026-11-15', 'count': 7}]})
    p.wait_for_selector('#ucToday:has-text("42")', timeout=5000)
    check('Stats(e2e): postMessage state → KPI 全量更新', p.locator('#ucTotal').inner_text() == '13'
          and p.locator('#ucRetention').inner_text() == '88.8%')
    h.assert_no_errors('Stats(e2e)')
    h.close()


def run_csp_static_e2e():
    """三份夹具 HTML 的 CSP 静态断言：严格 nonce 脚本 + 成对 <script nonce>。"""
    print('\n[CSP] 三份夹具 HTML 静态断言（script-src nonce- + <script nonce="…">）')
    for name in ('review.html', 'browser.html', 'stats.html'):
        html = (OUT / name).read_text(encoding='utf-8')
        meta = re.search(r'script-src \'nonce-([A-Za-z0-9+/=]+)\'', html)
        tag = re.search(r'<script nonce="([^"]+)">', html)
        check(f'CSP(e2e): {name} CSP 含 script-src \'nonce-…\' 且 <script nonce> 成对',
              meta is not None and tag is not None and meta.group(1) == tag.group(1))
        check(f'CSP(e2e): {name} script-src 无 unsafe-inline + 所有 <script> 均带 nonce',
              not re.search(r'script-src[^"]*\'unsafe-inline\'', html)
              and not re.search(r'<script(?![^>]*\bnonce=)[^>]*>', html))


def main():
    subprocess.run(['node', 'scripts/e2e-fixtures.mjs'], cwd=ROOT, check=True,
                   stdout=subprocess.DEVNULL)
    run_csp_static_e2e()
    with sync_playwright() as pw:
        browser = pw.chromium.launch(headless=True)
        ctx = browser.new_context()
        run_review_e2e(ctx)
        run_browser_e2e(ctx)
        run_stats_e2e(ctx)
        ctx.close()
        browser.close()
    print(f'\n{"全部 E2E 通过 [PASS]" if not failures else f"{len(failures)} 项 E2E 失败 [FAIL]"}（{passed} PASS）')
    sys.exit(0 if not failures else 1)


if __name__ == '__main__':
    main()
