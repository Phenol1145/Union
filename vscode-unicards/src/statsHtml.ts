import { BASE_CSS, WEBVIEW_BOOTSTRAP, cspMeta, generateNonce, serializeBootData } from './uiShared'

/**
 * 学习统计 Webview HTML（纯函数，verify-html 可直接校验）
 * KPI 卡片 + 近 30 天复习柱状热力图（SVG） + 卡片状态分布条
 */

export interface StatsState {
    todayReviewed: number
    retention: number
    breakdown: { new: number; learning: number; review: number; suspended: number; buried: number; total: number }
    heatmap: Array<{ date: string; count: number }>
}

const STATE_COLORS: Record<string, string> = {
    new: '#0e7490',
    learning: '#b45309',
    review: '#15803d',
    suspended: '#6b7280',
    buried: '#9333ea',
}
const STATE_LABELS: Record<string, string> = {
    new: '新卡',
    learning: '学习中',
    review: '复习中',
    suspended: '已暂停',
    buried: '已埋藏',
}

/** 30 天柱状图 SVG（纯函数，测试断言用） */
export function buildHeatmapSvg(heatmap: Array<{ date: string; count: number }>): string {
    const w = 30
    const max = Math.max(1, ...heatmap.map((d) => d.count))
    const bars = heatmap
        .map((d, i) => {
            const h = Math.max(d.count > 0 ? 3 : 1, Math.round((d.count / max) * 84))
            const opacity = d.count > 0 ? 0.45 + 0.55 * (d.count / max) : 0.12
            const x = i * (w + 6)
            const y = 90 - h
            return `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="3" fill="currentColor" fill-opacity="${opacity.toFixed(2)}" data-date="${d.date}" data-count="${d.count}"></rect>`
        })
        .join('')
    return `<svg viewBox="0 0 ${heatmap.length * (w + 6)} 96" width="100%" height="96" preserveAspectRatio="none" role="img" aria-label="30 天复习热力图">${bars}</svg>`
}

/** 状态分布堆叠条 SVG（自包含：经 .toString() 注入 webview 后不得引用模块级常量） */
export function buildBreakdownSvg(breakdown: StatsState['breakdown']): string {
    const order: Array<keyof StatsState['breakdown']> = ['review', 'learning', 'new', 'buried', 'suspended']
    const colors: Record<string, string> = {
        new: '#0e7490',
        learning: '#b45309',
        review: '#15803d',
        suspended: '#6b7280',
        buried: '#9333ea',
    }
    const total = Math.max(1, breakdown.total)
    let x = 0
    const segs: string[] = []
    for (const key of order) {
        const value = breakdown[key]
        if (value <= 0) continue
        const width = (value / total) * 100
        segs.push(
            `<rect x="${x.toFixed(2)}%" y="0" width="${width.toFixed(2)}%" height="14" rx="2" fill="${colors[key]}" data-state="${key}" data-count="${value}"></rect>`,
        )
        x += width
    }
    return `<svg viewBox="0 0 100 14" width="100%" height="14" preserveAspectRatio="none" role="img" aria-label="卡片状态分布">${segs.join('')}</svg>`
}

export function renderStatsHtml(initial: StatsState, nonce: string = generateNonce()): string {
    const bootData = serializeBootData(initial)
    const legend = (Object.keys(STATE_LABELS) as Array<keyof StatsState['breakdown']>)
        .map(
            (key) =>
                `<span class="uc-legend"><i style="background:${STATE_COLORS[key]}"></i>${STATE_LABELS[key]} <b data-legend="${key}">0</b></span>`,
        )
        .join('')
    return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
${cspMeta(nonce)}
<title>UniAnki 学习统计</title>
<style>
${BASE_CSS}
body { padding: 16px 24px; }
#ucStatsTitle { margin: 0 0 16px; }
#ucKpis { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 12px; margin-bottom: 24px; }
.uc-kpi {
  border: 1px solid var(--vscode-panel-border, #ddd); border-radius: 6px; padding: 12px 16px;
}
.uc-kpi .num { font-size: 22px; font-weight: 600; color: var(--vscode-foreground, #333); font-variant-numeric: tabular-nums; }
.uc-kpi .label { font-size: 12px; color: var(--vscode-descriptionForeground, #777); margin-top: 4px; }
.uc-section { margin: 24px 0 8px; }
#ucHeat { color: var(--vscode-button-background, #4f46e5); }
#ucHeatAxis { display: flex; justify-content: space-between; font-size: 11px; color: var(--vscode-descriptionForeground, #777); margin-top: 4px; }
#ucLegend { margin-top: 8px; }
.uc-legend { display: inline-flex; align-items: center; gap: 4px; margin-right: 16px; font-size: 12px; color: var(--vscode-descriptionForeground, #777); }
.uc-legend b { color: var(--vscode-foreground, #333); font-weight: 600; }
.uc-legend i { width: 8px; height: 8px; border-radius: 2px; display: inline-block; }
</style>
</head>
<body>
<div id="ucStatsTitle" class="uc-h1">学习统计</div>
<div id="ucKpis">
  <div class="uc-kpi"><div class="num" id="ucToday">0</div><div class="label">今日复习</div></div>
  <div class="uc-kpi" title="近 30 天评分为 Good 及以上的占比"><div class="num" id="ucRetention">—</div><div class="label">30 天保留率</div></div>
  <div class="uc-kpi"><div class="num" id="ucTotal">0</div><div class="label">总卡片数</div></div>
  <div class="uc-kpi" title="新卡 + 学习中 + 复习中"><div class="num" id="ucActive">0</div><div class="label">活跃卡片</div></div>
</div>
<div class="uc-section uc-h2">近 30 天复习量</div>
<div id="ucHeat"></div>
<div id="ucHeatAxis"><span id="ucAxisStart"></span><span>今天</span></div>
<div class="uc-section uc-h2">卡片状态分布</div>
<div id="ucBreakdown"></div>
<div id="ucLegend">${legend}</div>
<script nonce="${nonce}">
${WEBVIEW_BOOTSTRAP}
${STATS_SVG_BOOTSTRAP}
let state = ${bootData};

function el(id) { return document.getElementById(id); }

function render() {
  el('ucToday').textContent = String(state.todayReviewed);
  el('ucRetention').textContent = state.retention > 0 ? state.retention.toFixed(1) + '%' : '—';
  el('ucTotal').textContent = String(state.breakdown.total);
  el('ucActive').textContent = String(state.breakdown.new + state.breakdown.learning + state.breakdown.review);
  el('ucHeat').innerHTML = window.__buildHeatmapSvg(state.heatmap);
  el('ucAxisStart').textContent = state.heatmap.length ? state.heatmap[0].date.slice(5) : '';
  el('ucBreakdown').innerHTML = window.__buildBreakdownSvg(state.breakdown);
  for (const b of document.querySelectorAll('b[data-legend]')) {
    b.textContent = String(state.breakdown[b.dataset.legend] ?? 0);
  }
}

function ucBoot() { render(); post({ type: 'ready' }); }
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', ucBoot); else ucBoot();
window.addEventListener('message', (event) => {
  const msg = event.data;
  if (msg && msg.type === 'state' && msg.state) { state = msg.state; render(); }
});
window.__ucStats = { setState(next) { state = next; render(); }, getState() { return state; } };
</script>
</body>
</html>`
}

/** 注入 webview 的 SVG 构建器（宿主与脚本两侧共用同一实现；esbuild 转译后内联） */
export const STATS_SVG_BOOTSTRAP = `
window.__buildHeatmapSvg = ${buildHeatmapSvg.toString()};
window.__buildBreakdownSvg = ${buildBreakdownSvg.toString()};
`

