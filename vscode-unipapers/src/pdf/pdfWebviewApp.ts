/* eslint-disable @typescript-eslint/no-explicit-any */
// Browser Webview entrypoint bundled by esbuild into dist/pdfjs/pdfViewerApp.js (IIFE)
// @ts-ignore - untyped legacy build entry in pdfjs-dist
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';

declare const acquireVsCodeApi: () => {
  postMessage: (msg: any) => void;
  getState: () => any;
  setState: (state: any) => void;
};

declare const window: any;
declare const document: any;
declare const IntersectionObserver: any;

const vscode = acquireVsCodeApi();
pdfjsLib.GlobalWorkerOptions.workerSrc = 'pdf.worker.bundle.js';

const COLORS = [
  { hex: '#ffd400', name: '黄色' },
  { hex: '#ff6666', name: '红色' },
  { hex: '#5fb236', name: '绿色' },
  { hex: '#2ea8e5', name: '蓝色' },
  { hex: '#a28ae5', name: '紫色' },
];

const savedState = vscode.getState() || {};
let activeColor = savedState.activeColor || '#ffd400';
let scale = savedState.scale || 1.25;
let isDrawerCollapsed: boolean =
  typeof savedState.isDrawerCollapsed === 'boolean' ? savedState.isDrawerCollapsed : true;
let drawerWidth: number = savedState.drawerWidth || 250;

let pdfDoc: any = null;
let pageStates: any[] = [];
let annotations: any[] = [];
let selectedAnnKey: string | null = null;
let pendingSelection: any = null;
// Track tempIds that user deleted before Zotero createAnnotation response arrived
const cancelledTempIds = new Set<string>();

const $ = (id: string): any => document.getElementById(id);
const scrollEl = $('pdfScroll');
const popover = $('selPopover');
const hlActionPopover = $('hlActionPopover');
const drawerEl = $('annDrawer');
const floatExpandBtn = $('floatingDrawerExpandBtn');

function persistUiState(): void {
  vscode.setState({
    activeColor,
    scale,
    isDrawerCollapsed,
    drawerWidth,
  });
}

function applyDrawerState(): void {
  drawerEl.style.width = drawerWidth + 'px';
  if (isDrawerCollapsed) {
    drawerEl.classList.add('collapsed');
    floatExpandBtn.classList.add('visible');
  } else {
    drawerEl.classList.remove('collapsed');
    floatExpandBtn.classList.remove('visible');
  }
  persistUiState();
}

function setDrawerCollapsed(collapsed: boolean): void {
  isDrawerCollapsed = collapsed;
  applyDrawerState();
}

applyDrawerState();

// Drawer collapse / expand buttons & drag resizer
$('btnToggleDrawer').onclick = () => setDrawerCollapsed(!isDrawerCollapsed);
$('btnCollapseDrawer').onclick = () => setDrawerCollapsed(true);
floatExpandBtn.onclick = () => setDrawerCollapsed(false);

(() => {
  const resizer = $('drawerResizer');
  let dragging = false;
  resizer.addEventListener('mousedown', (e: any) => {
    e.preventDefault();
    dragging = true;
    document.body.style.cursor = 'col-resize';
  });
  window.addEventListener('mousemove', (e: any) => {
    if (!dragging) {
      return;
    }
    const newW = Math.max(180, Math.min(480, window.innerWidth - e.clientX));
    drawerWidth = newW;
    drawerEl.style.width = newW + 'px';
  });
  window.addEventListener('mouseup', () => {
    if (dragging) {
      dragging = false;
      document.body.style.cursor = '';
      persistUiState();
    }
  });
})();

function showBannerError(errText: string): void {
  const statusEl = $('loadingStatus');
  if (statusEl) {
    statusEl.style.color = '#ff8080';
    statusEl.textContent = 'PDF 渲染错误: ' + errText;
  } else if (scrollEl) {
    const errDiv = document.createElement('div');
    errDiv.style.cssText = 'color:#ff8080;padding:24px;max-width:680px;line-height:1.6;';
    errDiv.textContent = 'PDF 渲染错误: ' + errText;
    scrollEl.prepend(errDiv);
  }
  vscode.postMessage({ type: 'logError', message: errText });
}

window.addEventListener('error', (ev: any) => {
  showBannerError(String(ev?.error?.stack || ev?.message || ev));
});
window.addEventListener('unhandledrejection', (ev: any) => {
  showBannerError(String(ev?.reason?.stack || ev?.reason || ev));
});

function initColorPickers(): void {
  const tb = $('toolbarColors');
  const pop = $('popoverColors');
  if (!tb || !pop) {
    return;
  }
  tb.innerHTML = '';
  pop.innerHTML = '';

  COLORS.forEach((c) => {
    const d1 = document.createElement('span');
    d1.className = 'color-dot' + (c.hex === activeColor ? ' active' : '');
    d1.style.background = c.hex;
    d1.title = c.name;
    d1.onclick = () => {
      activeColor = c.hex;
      persistUiState();
      initColorPickers();
    };
    tb.appendChild(d1);

    const d2 = document.createElement('span');
    d2.className = 'color-dot';
    d2.style.background = c.hex;
    d2.title = '用' + c.name + '高亮';
    d2.onmousedown = (e: any) => {
      e.preventDefault();
      e.stopPropagation();
      commitSelectionHighlight(c.hex, false);
    };
    pop.appendChild(d2);
  });
}

initColorPickers();

function hideHlActionPopover(): void {
  hlActionPopover.classList.remove('visible');
}

function showHlActionPopoverFor(ann: any, clientX: number, clientY: number): void {
  popover.classList.remove('visible');
  const colorWrap = $('hlActionColors');
  colorWrap.innerHTML = '';
  const curColor = ann.data.annotationColor || '#ffd400';

  COLORS.forEach((c) => {
    const dot = document.createElement('span');
    dot.className = 'color-dot' + (c.hex === curColor ? ' active' : '');
    dot.style.background = c.hex;
    dot.title = '改为' + c.name;
    dot.onclick = (e: any) => {
      e.stopPropagation();
      changeAnnotationColor(ann, c.hex);
      showHlActionPopoverFor(ann, clientX, clientY);
    };
    colorWrap.appendChild(dot);
  });

  $('btnHlQuote').onclick = (e: any) => {
    e.stopPropagation();
    const pos = parsePosition(ann);
    const pageIdx = pos ? Number(pos.pageIndex) : 0;
    vscode.postMessage({
      type: 'quoteAnnotation',
      text: ann.data.annotationText || '',
      note: ann.data.annotationComment || '',
      pageLabel: ann.data.annotationPageLabel || String(pageIdx + 1),
    });
    hideHlActionPopover();
  };

  $('btnHlComment').onclick = (e: any) => {
    e.stopPropagation();
    hideHlActionPopover();
    selectedAnnKey = ann.key;
    setDrawerCollapsed(false);
    renderDrawer();
    const card = document.querySelector('[data-ann-card="' + ann.key + '"]');
    card?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    const ta = card?.querySelector('textarea');
    ta?.focus();
  };

  $('btnHlDelete').style.display = ann.readOnly ? 'none' : 'inline-flex';
  colorWrap.style.display = ann.readOnly ? 'none' : 'inline-flex';

  $('btnHlDelete').onclick = (e: any) => {
    e.stopPropagation();
    hideHlActionPopover();
    if (!ann.readOnly) {
      deleteAnnotationImmediate(ann);
    }
  };

  hlActionPopover.style.left =
    Math.max(12, Math.min(window.innerWidth - 290, clientX - 130)) + 'px';
  hlActionPopover.style.top = Math.max(46, clientY - 42) + 'px';
  hlActionPopover.classList.add('visible');
}

function changeAnnotationColor(ann: any, newColor: string): void {
  ann.data.annotationColor = newColor;
  renderAllPageAnnotations();
  renderDrawer();
  const key = String(ann.key || '');
  if (!key.startsWith('temp_') && !key.startsWith('local_')) {
    vscode.postMessage({
      type: 'updateAnnotation',
      key: ann.key,
      version: ann.version,
      annotationColor: newColor,
    });
  }
}

function deleteAnnotationImmediate(ann: any): void {
  if (!ann) {
    return;
  }
  const key = String(ann.key || '');
  // Optimistically remove from local UI immediately (works for Zotero, temp_, and local_ highlights!)
  annotations = annotations.filter((a) => a.key !== key);
  if (selectedAnnKey === key) {
    selectedAnnKey = null;
  }
  hideHlActionPopover();
  renderAllPageAnnotations();
  renderDrawer();

  if (key.startsWith('temp_')) {
    cancelledTempIds.add(key);
    return;
  }
  if (key.startsWith('local_')) {
    return;
  }
  vscode.postMessage({
    type: 'deleteAnnotation',
    key,
    version: ann.version,
  });
}

// Keyboard Delete / Backspace support when a highlight is selected
document.addEventListener('keydown', (e: any) => {
  if (!selectedAnnKey) {
    return;
  }
  const tag = String(e.target?.tagName || '').toLowerCase();
  if (tag === 'input' || tag === 'textarea' || e.target?.isContentEditable) {
    return;
  }
  if (e.key === 'Delete' || e.key === 'Backspace') {
    const target = annotations.find((a) => a.key === selectedAnnKey);
    if (target) {
      e.preventDefault();
      deleteAnnotationImmediate(target);
    }
  } else if (e.key === 'Escape') {
    selectedAnnKey = null;
    hideHlActionPopover();
    renderAllPageAnnotations();
    renderDrawer();
  }
});

$('btnPopNote').onmousedown = (e: any) => {
  e.preventDefault();
  e.stopPropagation();
  setDrawerCollapsed(false);
  commitSelectionHighlight(activeColor, true);
};

$('btnHighlightNow').onclick = () => {
  const captured = captureCurrentSelection();
  if (captured) {
    pendingSelection = captured;
    commitSelectionHighlight(activeColor, false);
  }
};

$('btnExportProduct').onclick = () => vscode.postMessage({ type: 'exportAnnotationsProduct' });
$('btnSync').onclick = () => vscode.postMessage({ type: 'refreshAnnotations' });

const io = new IntersectionObserver(
  (entries: any[]) => {
    for (const entry of entries) {
      if (entry.isIntersecting) {
        const idx = Number(entry.target.dataset.pageIndex);
        void ensurePageRendered(idx);
      }
    }
  },
  { root: scrollEl, rootMargin: '800px 0px' }
);

function decodeBase64ToUint8Array(base64: string): Uint8Array {
  const binStr = window.atob(base64);
  const len = binStr.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binStr.charCodeAt(i);
  }
  return bytes;
}

async function openPdfFromBase64(
  base64: string,
  cMapUrl: string,
  standardFontDataUrl: string
): Promise<void> {
  const statusEl = $('loadingStatus');
  if (statusEl) {
    statusEl.textContent = '正在解析 PDF 页面...';
  }
  const bytes = decodeBase64ToUint8Array(base64);
  const loadingTask = pdfjsLib.getDocument({
    data: bytes,
    cMapUrl: cMapUrl.endsWith('/') ? cMapUrl : cMapUrl + '/',
    cMapPacked: true,
    standardFontDataUrl: standardFontDataUrl.endsWith('/')
      ? standardFontDataUrl
      : standardFontDataUrl + '/',
    isEvalSupported: false,
  });
  pdfDoc = await loadingTask.promise;
  $('pageTotal').textContent = '/ ' + pdfDoc.numPages;
  await buildPageShells();
  await ensurePageRendered(0);
  if (pdfDoc.numPages > 1) {
    void ensurePageRendered(1);
  }
  vscode.postMessage({ type: 'pdfRendered', numPages: pdfDoc.numPages });
}

async function buildPageShells(): Promise<void> {
  io.disconnect();
  scrollEl.innerHTML = '';
  pageStates = [];
  $('zoomLabel').textContent = Math.round(scale * 100) + '%';

  const firstPage = await pdfDoc.getPage(1);
  const defaultVp = firstPage.getViewport({ scale });

  for (let pageNum = 1; pageNum <= pdfDoc.numPages; pageNum++) {
    const pageIndex = pageNum - 1;
    const shell = document.createElement('div');
    shell.className = 'pdf-page-shell';
    shell.dataset.pageIndex = String(pageIndex);
    shell.style.width = Math.floor(defaultVp.width) + 'px';
    shell.style.height = Math.floor(defaultVp.height) + 'px';
    shell.style.setProperty('--scale-factor', String(scale));

    const annLayer = document.createElement('div');
    annLayer.className = 'zot-ann-layer';
    shell.appendChild(annLayer);

    // Hit-test clicks on rendered highlights so textLayer stays 100% selectable
    shell.addEventListener('click', (e: any) => {
      const sel = window.getSelection();
      if (sel && !sel.isCollapsed && sel.toString().trim().length > 0) {
        return;
      }
      const hit = hitTestHighlightOnPage(pageIndex, e.clientX, e.clientY);
      if (hit) {
        selectedAnnKey = hit.key;
        renderAllPageAnnotations();
        renderDrawer();
        showHlActionPopoverFor(hit, e.clientX, e.clientY);
      } else if (selectedAnnKey) {
        selectedAnnKey = null;
        hideHlActionPopover();
        renderAllPageAnnotations();
        renderDrawer();
      }
    });

    scrollEl.appendChild(shell);
    pageStates.push({
      pageNum,
      pageIndex,
      shell,
      annLayer,
      viewport: null,
      rendered: false,
      rendering: false,
      hitBoxes: [], // [{ ann, left, top, right, bottom }]
    });
    io.observe(shell);
  }
}

function hitTestHighlightOnPage(pageIndex: number, clientX: number, clientY: number): any {
  const st = pageStates[pageIndex];
  if (!st || !st.rendered || !st.hitBoxes) {
    return null;
  }
  const rect = st.shell.getBoundingClientRect();
  const x = clientX - rect.left;
  const y = clientY - rect.top;
  for (let i = st.hitBoxes.length - 1; i >= 0; i--) {
    const hb = st.hitBoxes[i];
    if (x >= hb.left - 2 && x <= hb.right + 2 && y >= hb.top - 2 && y <= hb.bottom + 2) {
      return hb.ann;
    }
  }
  return null;
}

async function ensurePageRendered(pageIndex: number): Promise<void> {
  const st = pageStates[pageIndex];
  if (!st || st.rendered || st.rendering || !pdfDoc) {
    return;
  }
  st.rendering = true;
  try {
    const page = await pdfDoc.getPage(st.pageNum);
    const viewport = page.getViewport({ scale });
    st.viewport = viewport;

    const w = Math.floor(viewport.width);
    const h = Math.floor(viewport.height);
    st.shell.style.width = w + 'px';
    st.shell.style.height = h + 'px';
    st.shell.style.setProperty('--scale-factor', String(viewport.scale));

    const dpr = window.devicePixelRatio || 1;
    const canvas = document.createElement('canvas');
    canvas.width = Math.floor(viewport.width * dpr);
    canvas.height = Math.floor(viewport.height * dpr);
    canvas.style.width = w + 'px';
    canvas.style.height = h + 'px';
    const ctx = canvas.getContext('2d');
    ctx.scale(dpr, dpr);

    st.shell.insertBefore(canvas, st.annLayer);
    await page.render({ canvasContext: ctx, viewport }).promise;

    const textLayerDiv = document.createElement('div');
    textLayerDiv.className = 'textLayer';
    st.shell.appendChild(textLayerDiv);

    const textContent = await page.getTextContent();
    const textLayer = new pdfjsLib.TextLayer({
      textContentSource: textContent,
      container: textLayerDiv,
      viewport,
    });
    await textLayer.render();

    st.rendered = true;
    renderPageAnnotations(pageIndex);
  } catch (err: any) {
    showBannerError(`第 ${st.pageNum} 页渲染失败: ${err?.message || err}`);
  } finally {
    st.rendering = false;
  }
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

function medianNum(values: number[]): number {
  if (values.length === 0) {
    return 0;
  }
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

// Tolerances (CSS px at current zoom) tuned for PDF.js textLayer glyph spans,
// which have micro-gaps and 1-2px baseline fluctuations from ascenders/descenders.
const LINE_CENTER_DIST_TOL = 6; // vertical center distance => same line
const LINE_OVERLAP_RATIO = 0.5; // vertical overlap >= 50% of shorter box => same line
const LINE_GAP_MERGE_TOL = 12; // horizontal gap (space inside a phrase) still merged

function sameLine(a: any, b: any): boolean {
  const overlapH = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
  const minH = Math.min(a.bottom - a.top, b.bottom - b.top);
  const centerDist = Math.abs((a.top + a.bottom) / 2 - (b.top + b.bottom) / 2);
  return (minH > 0 && overlapH >= LINE_OVERLAP_RATIO * minH) || centerDist < LINE_CENTER_DIST_TOL;
}

// Merge raw glyph-level boxes into one clean, solid strip per text line.
function mergeBoxesToLineStrips(inputBoxes: any[]): any[] {
  if (inputBoxes.length === 0) {
    return [];
  }
  const boxes = inputBoxes.map((b) => ({ ...b }));
  boxes.sort((a, b) => (Math.abs(a.top - b.top) > 2 ? a.top - b.top : a.left - b.left));

  // 1. Group boxes into lines (top-down discovery order).
  const lines: any[][] = [];
  for (const b of boxes) {
    let target: any[] | null = null;
    for (const line of lines) {
      if (line.some((ref) => sameLine(ref, b))) {
        target = line;
        break;
      }
    }
    if (target) {
      target.push(b);
    } else {
      lines.push([b]);
    }
  }

  // 2. Per line: sort left-to-right, standardize top/bottom (median kills
  //    ascender/descender jitter), merge horizontally across space gaps.
  const strips: any[] = [];
  for (const line of lines) {
    line.sort((a, b) => a.left - b.left);
    const lineTop = medianNum(line.map((b) => b.top));
    const lineBottom = medianNum(line.map((b) => b.bottom));
    let cur: any = null;
    for (const b of line) {
      if (cur && b.left <= cur.right + LINE_GAP_MERGE_TOL) {
        cur.right = Math.max(cur.right, b.right);
      } else {
        if (cur) {
          strips.push(cur);
        }
        cur = { left: b.left, right: b.right, top: lineTop, bottom: lineBottom };
      }
    }
    if (cur) {
      strips.push(cur);
    }
  }

  strips.sort((a, b) => a.top - b.top || a.left - b.left);
  return strips;
}

function mergeClientRects(rawRects: any, shellRect: any): any[] {
  const boxes: any[] = [];
  for (let i = 0; i < rawRects.length; i++) {
    const r = rawRects[i];
    if (r.width < 1.5 || r.height < 1.5) {
      continue;
    }
    boxes.push({
      left: r.left - shellRect.left,
      top: r.top - shellRect.top,
      right: r.right - shellRect.left,
      bottom: r.bottom - shellRect.top,
    });
  }
  return mergeBoxesToLineStrips(boxes);
}

function captureCurrentSelection(): any {
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
    return null;
  }
  const text = sel.toString().replace(/\s+/g, ' ').trim();
  if (!text) {
    return null;
  }

  const range = sel.getRangeAt(0);
  const startEl =
    range.commonAncestorContainer.nodeType === 1
      ? range.commonAncestorContainer
      : range.commonAncestorContainer.parentElement;
  const shell = startEl ? startEl.closest('.pdf-page-shell') : null;
  if (!shell) {
    return null;
  }

  const pageIndex = Number(shell.dataset.pageIndex);
  const st = pageStates[pageIndex];
  if (!st || !st.viewport) {
    return null;
  }

  const shellRect = shell.getBoundingClientRect();
  const cssBoxes = mergeClientRects(range.getClientRects(), shellRect);
  if (cssBoxes.length === 0) {
    return null;
  }

  const pdfRects = cssBoxes.map((b) => {
    const [x1, y1] = st.viewport.convertToPdfPoint(b.left, b.bottom);
    const [x2, y2] = st.viewport.convertToPdfPoint(b.right, b.top);
    return [
      round3(Math.min(x1, x2)),
      round3(Math.min(y1, y2)),
      round3(Math.max(x1, x2)),
      round3(Math.max(y1, y2)),
    ];
  });

  const topPts = Math.max(0, Math.round(cssBoxes[0].top / st.viewport.scale));
  const sortIndex =
    String(pageIndex).padStart(5, '0') + '|000000|' + String(topPts).padStart(5, '0');

  const bound = range.getBoundingClientRect();
  return {
    text,
    pageIndex,
    pageLabel: String(pageIndex + 1),
    sortIndex,
    position: { pageIndex, rects: pdfRects },
    anchorX: bound.left + bound.width / 2,
    anchorY: bound.top,
  };
}

document.addEventListener('mouseup', (e: any) => {
  if (hlActionPopover.contains(e.target) || popover.contains(e.target)) {
    return;
  }
  setTimeout(() => {
    const captured = captureCurrentSelection();
    if (!captured) {
      popover.classList.remove('visible');
      pendingSelection = null;
      return;
    }
    hideHlActionPopover();
    pendingSelection = captured;
    popover.style.left =
      Math.max(12, Math.min(window.innerWidth - 220, captured.anchorX - 95)) + 'px';
    popover.style.top = Math.max(46, captured.anchorY - 38) + 'px';
    popover.classList.add('visible');
  }, 20);
});

scrollEl.addEventListener('scroll', () => {
  popover.classList.remove('visible');
  hideHlActionPopover();
  const mid = scrollEl.scrollTop + scrollEl.clientHeight * 0.35;
  for (const st of pageStates) {
    if (st.shell.offsetTop + st.shell.offsetHeight >= mid) {
      $('pageInput').value = String(st.pageNum);
      break;
    }
  }
});

function commitSelectionHighlight(colorHex: string, focusCommentAfter: boolean): void {
  const cap = pendingSelection || captureCurrentSelection();
  popover.classList.remove('visible');
  if (!cap) {
    return;
  }
  window.getSelection()?.removeAllRanges();
  pendingSelection = null;

  const tempId = 'temp_' + Date.now() + '_' + Math.floor(Math.random() * 1000);
  const optimistic: any = {
    key: tempId,
    version: 0,
    focusCommentAfter,
    data: {
      key: tempId,
      itemType: 'annotation',
      annotationType: 'highlight',
      annotationText: cap.text,
      annotationComment: '',
      annotationColor: colorHex,
      annotationPageLabel: cap.pageLabel,
      annotationSortIndex: cap.sortIndex,
      annotationPosition: JSON.stringify(cap.position),
    },
  };
  annotations.push(optimistic);
  selectedAnnKey = tempId;
  sortAnnotations();
  renderPageAnnotations(cap.pageIndex);
  renderDrawer();

  vscode.postMessage({
    type: 'createAnnotation',
    tempId,
    annotationText: cap.text,
    annotationComment: '',
    annotationColor: colorHex,
    annotationPageLabel: cap.pageLabel,
    annotationSortIndex: cap.sortIndex,
    position: cap.position,
  });
}

function sortAnnotations(): void {
  annotations.sort((a, b) =>
    String(a.data.annotationSortIndex || '').localeCompare(
      String(b.data.annotationSortIndex || '')
    )
  );
}

function parsePosition(ann: any): any {
  try {
    return typeof ann.data.annotationPosition === 'string'
      ? JSON.parse(ann.data.annotationPosition)
      : ann.data.annotationPosition;
  } catch {
    return null;
  }
}

function renderAllPageAnnotations(): void {
  for (let i = 0; i < pageStates.length; i++) {
    if (pageStates[i].rendered) {
      renderPageAnnotations(i);
    }
  }
}

function renderPageAnnotations(pageIndex: number): void {
  const st = pageStates[pageIndex];
  if (!st || !st.viewport) {
    return;
  }
  st.annLayer.innerHTML = '';
  st.hitBoxes = [];

  for (const ann of annotations) {
    const pos = parsePosition(ann);
    if (!pos || Number(pos.pageIndex) !== pageIndex || !Array.isArray(pos.rects)) {
      continue;
    }
    const color = ann.data.annotationColor || '#ffd400';

    const boxes: any[] = [];
    for (const rect of pos.rects) {
      if (!Array.isArray(rect) || rect.length < 4) {
        continue;
      }
      const [vx1, vy1, vx2, vy2] = st.viewport.convertToViewportRectangle(rect);
      boxes.push({
        left: Math.min(vx1, vx2),
        top: Math.min(vy1, vy2),
        right: Math.max(vx1, vx2),
        bottom: Math.max(vy1, vy2),
      });
    }
    const strips = mergeBoxesToLineStrips(boxes);

    for (const s of strips) {
      const left = s.left;
      const top = s.top;
      const width = s.right - s.left;
      const height = s.bottom - s.top;

      st.hitBoxes.push({
        ann,
        left,
        top,
        right: s.right,
        bottom: s.bottom,
      });

      const div = document.createElement('div');
      div.className = 'zot-hl-rect' + (ann.key === selectedAnnKey ? ' selected' : '');
      div.style.left = left + 'px';
      div.style.top = top + 'px';
      div.style.width = width + 'px';
      div.style.height = height + 'px';
      div.style.backgroundColor = color;
      st.annLayer.appendChild(div);
    }
  }
}

function jumpToPage(pageIndex: number): void {
  const st = pageStates[pageIndex];
  if (!st) {
    return;
  }
  st.shell.scrollIntoView({ behavior: 'smooth', block: 'start' });
  $('pageInput').value = String(pageIndex + 1);
  void ensurePageRendered(pageIndex);
}

function renderDrawer(): void {
  const count = annotations.length;
  $('btnToggleDrawer').textContent = '批注 ' + count;
  floatExpandBtn.textContent = '批注 ' + count;
  $('drawerTitle').textContent = '批注';
  const list = $('annList');
  list.innerHTML = '';

  if (count === 0) {
    list.innerHTML =
      '<div class="ann-empty" title="点击已有高亮可改色、摘录或删除">划词即可高亮</div>';
    return;
  }

  annotations.forEach((ann) => {
    const pos = parsePosition(ann);
    const pageIdx = pos ? Number(pos.pageIndex) : 0;
    const color = ann.data.annotationColor || '#ffd400';
    const card = document.createElement('div');
    card.className = 'ann-card' + (ann.key === selectedAnnKey ? ' active' : '');
    card.dataset.annCard = ann.key;
    card.style.borderLeftColor = color;

    const meta = document.createElement('div');
    meta.className = 'ann-meta';
    meta.innerHTML =
      '<span>第 ' +
      (ann.data.annotationPageLabel || pageIdx + 1) +
      ' 页' +
      (ann.readOnly ? ' · 只读' : '') +
      '</span>';

    const colorDots = document.createElement('span');
    colorDots.className = 'ann-colors';
    colorDots.style.display = ann.readOnly ? 'none' : 'inline-flex';
    colorDots.style.gap = '4px';
    COLORS.forEach((c) => {
      const dot = document.createElement('span');
      dot.style.width = '10px';
      dot.style.height = '10px';
      dot.style.borderRadius = '50%';
      dot.style.background = c.hex;
      dot.style.cursor = 'pointer';
      dot.style.opacity = c.hex === color ? '1' : '0.45';
      dot.onclick = (e: any) => {
        e.stopPropagation();
        changeAnnotationColor(ann, c.hex);
      };
      colorDots.appendChild(dot);
    });
    meta.appendChild(colorDots);
    card.appendChild(meta);

    if (ann.data.annotationText) {
      const q = document.createElement('div');
      q.className = 'ann-quote';
      q.textContent = '“' + ann.data.annotationText + '”';
      card.appendChild(q);
    }

    const ta = document.createElement('textarea');
    ta.className = 'ann-comment-box';
    ta.rows = 2;
    ta.readOnly = Boolean(ann.readOnly);
    ta.placeholder = ann.readOnly ? '' : '添加批注…';
    ta.title = ann.readOnly ? 'Zotero 只读批注' : '失焦或 Ctrl/Cmd+Enter 自动保存';
    ta.value = ann.data.annotationComment || '';
    if (ann.readOnly && !ta.value) {
      ta.style.display = 'none';
    }
    ta.onclick = (e: any) => e.stopPropagation();
    const saveComment = () => {
      if (ann.readOnly) {
        return;
      }
      const val = ta.value;
      if (val === (ann.data.annotationComment || '')) {
        return;
      }
      ann.data.annotationComment = val;
      const key = String(ann.key || '');
      if (!key.startsWith('temp_') && !key.startsWith('local_')) {
        vscode.postMessage({
          type: 'updateAnnotation',
          key: ann.key,
          version: ann.version,
          annotationComment: val,
        });
      }
    };
    ta.addEventListener('blur', saveComment);
    ta.addEventListener('keydown', (e: any) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
        e.preventDefault();
        ta.blur();
      }
    });
    card.appendChild(ta);

    const actions = document.createElement('div');
    actions.className = 'ann-actions';

    const btnQuote = document.createElement('button');
    btnQuote.className = 'mini-btn';
    btnQuote.textContent = '摘录';
    btnQuote.title = '插入摘录到当前编辑器';
    btnQuote.onclick = (e: any) => {
      e.stopPropagation();
      vscode.postMessage({
        type: 'quoteAnnotation',
        text: ann.data.annotationText || '',
        note: ann.data.annotationComment || '',
        pageLabel: ann.data.annotationPageLabel || String(pageIdx + 1),
      });
    };

    actions.appendChild(btnQuote);

    if (!ann.readOnly) {
      const btnDel = document.createElement('button');
      btnDel.className = 'mini-btn';
      btnDel.style.color = 'var(--vscode-errorForeground, #f48771)';
      btnDel.textContent = '删除';
      btnDel.onclick = (e: any) => {
        e.stopPropagation();
        deleteAnnotationImmediate(ann);
      };
      actions.appendChild(btnDel);
    }
    card.appendChild(actions);

    card.onclick = () => {
      selectedAnnKey = ann.key;
      jumpToPage(pageIdx);
      renderAllPageAnnotations();
    };

    list.appendChild(card);

    if (ann.focusCommentAfter) {
      delete ann.focusCommentAfter;
      setTimeout(() => ta.focus(), 50);
    }
  });
}

$('btnPrevPg').onclick = () => {
  const cur = Math.max(1, Number($('pageInput').value || 1) - 1);
  jumpToPage(cur - 1);
};
$('btnNextPg').onclick = () => {
  if (!pdfDoc) {
    return;
  }
  const cur = Math.min(pdfDoc.numPages, Number($('pageInput').value || 1) + 1);
  jumpToPage(cur - 1);
};
$('pageInput').addEventListener('keydown', (e: any) => {
  if (e.key === 'Enter' && pdfDoc) {
    const n = Math.min(pdfDoc.numPages, Math.max(1, Number($('pageInput').value) || 1));
    jumpToPage(n - 1);
  }
});

$('btnZoomIn').onclick = async () => {
  if (!pdfDoc) {
    return;
  }
  const curPg = Math.max(0, Number($('pageInput').value || 1) - 1);
  scale = Math.min(3.0, Math.round((scale + 0.2) * 100) / 100);
  persistUiState();
  await buildPageShells();
  await ensurePageRendered(curPg);
  jumpToPage(curPg);
};
$('btnZoomOut').onclick = async () => {
  if (!pdfDoc) {
    return;
  }
  const curPg = Math.max(0, Number($('pageInput').value || 1) - 1);
  scale = Math.max(0.6, Math.round((scale - 0.2) * 100) / 100);
  persistUiState();
  await buildPageShells();
  await ensurePageRendered(curPg);
  jumpToPage(curPg);
};

window.addEventListener('message', (event: any) => {
  const msg = event.data;
  switch (msg.type) {
    case 'pdfBase64': {
      openPdfFromBase64(msg.base64, msg.cMapUrl, msg.standardFontDataUrl).catch((err) => {
        showBannerError(String(err?.stack || err));
      });
      break;
    }
    case 'pdfReadError': {
      showBannerError(String(msg.message || '读取本地 PDF 失败'));
      break;
    }
    case 'annotationsLoaded': {
      const badge = $('syncBadge');
      if (msg.synced) {
        const full =
          msg.syncSource === 'zotero-readonly'
            ? 'Zotero 只读'
            : msg.materialId
              ? 'UniMaterials 已同步'
              : 'UniMaterials 就绪';
        badge.textContent =
          msg.syncSource === 'zotero-readonly' ? '只读' : msg.materialId ? '已同步' : '就绪';
        badge.title = full;
        badge.classList.remove('unsynced');
      } else {
        badge.textContent = '本地';
        badge.title = '本地缓存（未同步）';
        badge.classList.add('unsynced');
      }
      annotations = Array.isArray(msg.annotations) ? msg.annotations : [];
      sortAnnotations();
      renderAllPageAnnotations();
      renderDrawer();
      break;
    }
    case 'annotationLocalOnly': {
      const idx = annotations.findIndex((a) => a.key === msg.tempId);
      if (idx !== -1) {
        const localKey = 'local_' + msg.tempId;
        annotations[idx].key = localKey;
        annotations[idx].data.key = localKey;
        if (selectedAnnKey === msg.tempId) {
          selectedAnnKey = localKey;
        }
        renderAllPageAnnotations();
        renderDrawer();
      }
      break;
    }
    case 'annotationCreateFailed': {
      annotations = annotations.filter((a) => a.key !== msg.tempId);
      if (selectedAnnKey === msg.tempId) {
        selectedAnnKey = null;
      }
      renderAllPageAnnotations();
      renderDrawer();
      break;
    }
    case 'annotationCreated': {
      const badge = $('syncBadge');
      if (msg.synced) {
        badge.textContent = '已同步';
        badge.title = 'UniMaterials 已同步';
        badge.classList.remove('unsynced');
      }
      // If user already deleted this highlight while RPC was in flight, delete immediately
      if (cancelledTempIds.has(msg.tempId)) {
        cancelledTempIds.delete(msg.tempId);
        vscode.postMessage({
          type: 'deleteAnnotation',
          key: msg.annotation.key,
          version: msg.annotation.version,
        });
        return;
      }
      const idx = annotations.findIndex((a) => a.key === msg.tempId);
      if (idx !== -1) {
        const wantFocus = annotations[idx].focusCommentAfter;
        const editedComment = annotations[idx].data?.annotationComment;
        annotations[idx] = msg.annotation;
        if (wantFocus) {
          annotations[idx].focusCommentAfter = true;
        }
        if (editedComment && editedComment !== msg.annotation.data?.annotationComment) {
          annotations[idx].data.annotationComment = editedComment;
          vscode.postMessage({
            type: 'updateAnnotation',
            key: msg.annotation.key,
            version: msg.annotation.version,
            annotationComment: editedComment,
          });
        }
      } else {
        annotations.push(msg.annotation);
      }
      if (selectedAnnKey === msg.tempId) {
        selectedAnnKey = msg.annotation.key;
      }
      sortAnnotations();
      renderAllPageAnnotations();
      renderDrawer();
      break;
    }
    case 'annotationUpdated': {
      const lookupKey = msg.oldKey || msg.annotation.key;
      const idx = annotations.findIndex((a) => a.key === lookupKey);
      if (idx !== -1) {
        annotations[idx] = msg.annotation;
      } else {
        annotations.push(msg.annotation);
      }
      if (selectedAnnKey === lookupKey) {
        selectedAnnKey = msg.annotation.key;
      }
      sortAnnotations();
      renderAllPageAnnotations();
      renderDrawer();
      break;
    }
    case 'annotationDeleted': {
      annotations = annotations.filter((a) => a.key !== msg.key);
      if (selectedAnnKey === msg.key) {
        selectedAnnKey = null;
      }
      renderAllPageAnnotations();
      renderDrawer();
      break;
    }
    case 'jumpTo': {
      if (msg.page !== undefined && msg.page > 0) {
        jumpToPage(msg.page - 1);
      }
      if (msg.annotationKey) {
        // Find the annotation and scroll it into view
        const ann = annotations.find((a) => a.key === msg.annotationKey);
        if (ann) {
          const pos = parsePosition(ann);
          if (pos) {
            const pageIdx = Number(pos.pageIndex);
            jumpToPage(pageIdx);
            selectedAnnKey = ann.key;
            renderAllPageAnnotations();
            renderDrawer();
            // Scroll the annotation card into view in the drawer
            setTimeout(() => {
              const card = document.querySelector('[data-ann-card="' + ann.key + '"]');
              card?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
            }, 100);
          }
        }
      }
      break;
    }
  }
});

vscode.postMessage({ type: 'webviewReady' });
