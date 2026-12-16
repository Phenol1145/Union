/**
 * Union Icon Visual Guidance Standard — UniConsole Monochrome 16x16 SVG Icon Dictionary.
 *
 * Single-style monochrome Codicon-weight iconography (`viewBox="0 0 16 16"`, `fill="currentColor"`).
 * Zero colored Unicode emojis. Safe for both static HTML templates (`svgIcon`) and
 * DOM-only Webview rendering (`ICON_PATHS`).
 */

export type IconName =
  // Workbench Tabs
  | 'pulse'
  | 'terminal'
  | 'eye'
  | 'plug'
  | 'book'
  | 'chart'
  // Primary Controls
  | 'pause'
  | 'play'
  | 'stop'
  | 'clear'
  | 'reconnect'
  | 'refresh'
  | 'restart'
  | 'copy'
  | 'chevron-right';

export const ICON_PATHS: Readonly<Record<IconName, string>> = {
  // Workbench Tabs
  pulse: 'M1.5 8.6h2.6l1.8-4.8 2.4 7.4 1.9-4.1h1.3l.9 1.5h2.1V7.4h-1.4L12.1 5.9h-2.7L8.4 8.2 6 1.5 3.3 7.4H1.5v1.2z',
  terminal: 'M2 2.5h12a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H2a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1zm.2 1.2v8.6h11.6V3.7H2.2zm2.2 1.9l3.1 2.4-3.1 2.4-.7-.9L5.6 8 3.7 6.5l.7-.9zm3.8 4h3.6v1.2H8.2V9.6z',
  eye: 'M8 3.2C4.3 3.2 1.8 6.4 1.3 8c.5 1.6 3 4.8 6.7 4.8s6.2-3.2 6.7-4.8c-.5-1.6-3-4.8-6.7-4.8zm0 8.4C5.1 11.6 3.1 9.3 2.5 8 3.1 6.7 5.1 4.4 8 4.4s4.9 2.3 5.5 3.6c-.6 1.3-2.6 3.6-5.5 3.6zm0-6A2.4 2.4 0 1 0 8 10.4 2.4 2.4 0 0 0 8 5.6zm0 3.6a1.2 1.2 0 1 1 0-2.4 1.2 1.2 0 0 1 0 2.4z',
  plug: 'M5.5 1.5h1.2V5h2.6V1.5h1.2V5h1.5v2.8a4 4 0 0 1-3.4 3.9V14.5H7.4v-2.8A4 4 0 0 1 4 7.8V5h1.5V1.5zm-.3 4.7v1.6a2.8 2.8 0 0 0 5.6 0V6.2H5.2z',
  book: 'M2.5 2h9.8A1.7 1.7 0 0 1 14 3.7v9.8a.5.5 0 0 1-.5.5H4.2A2.2 2.2 0 0 1 2 11.8V2.5a.5.5 0 0 1 .5-.5zm.7 1.2v8.6c0 .55.45 1 1 1h8.6V3.7a.5.5 0 0 0-.5-.5H3.2zm1.8 2h6v1.1H5V5.2zm0 2.4h6v1.1H5V7.6z',
  chart: 'M2 2h1.2v10.8H14V14H2V2zm2.4 8.3l2.7-3.2 2.2 1.8 3.2-4.1.9.7-3.9 5-2.2-1.8-2 2.4-.9-.8z',

  // Primary Controls
  pause: 'M4 2.5h2.8v11H4v-11zm5.2 0H12v11H9.2v-11z',
  play: 'M4 2.5l9.2 5.5L4 13.5v-11zm1.2 2.1v6.8L10.8 8 5.2 4.6z',
  stop: 'M3.5 3.5h9v9h-9v-9zm1.2 1.2v6.6h6.6V4.7H4.7z',
  clear: 'M6 1.8h4l.6 1.2H13v1.2H3V3h2.4L6 1.8zM4 5.2h8l-.7 8.3a1 1 0 0 1-1 .9H5.7a1 1 0 0 1-1-.9L4 5.2zm1.3 1.2l.5 6.8h4.4l.5-6.8H5.3z',
  reconnect: 'M12.9 4.7A5.5 5.5 0 0 0 3.4 5.5H5v1.2H1.5V3.2h1.2v1.3A6.7 6.7 0 0 1 13.9 4l-1 .7zM3.1 11.3a5.5 5.5 0 0 0 9.5-.8H11V9.3h3.5v3.5h-1.2v-1.3A6.7 6.7 0 0 1 2.1 12l1-.7z',
  refresh: 'M13.5 8a5.5 5.5 0 1 1-1.3-3.6l-.9.8a4.3 4.3 0 1 0 1 2.8h1.2zM13.5 2v3.8H9.7V4.6h2.6V2h1.2z',
  restart: 'M13.5 8a5.5 5.5 0 1 1-1.6-3.9L10.3 5.7h3.7V2l-1.2 1.2A6.7 6.7 0 1 0 14.7 8h-1.2z',
  copy: 'M4 2.5A1.5 1.5 0 0 1 5.5 1h6A1.5 1.5 0 0 1 13 2.5v8a1.5 1.5 0 0 1-1.5 1.5h-6A1.5 1.5 0 0 1 4 10.5v-8zm1.5-.3a.3.3 0 0 0-.3.3v8c0 .17.13.3.3.3h6a.3.3 0 0 0 .3-.3v-8a.3.3 0 0 0-.3-.3h-6zM2.5 5H3v1.2h-.3v7.3c0 .17.13.3.3.3h6.3V15H3a1.5 1.5 0 0 1-1.5-1.5V6A1 1 0 0 1 2.5 5z',
  'chevron-right': 'M6.1 3.3L10.8 8l-4.7 4.7-.9-.9L9 8 5.2 4.2l.9-.9z',
};

function escapeAttr(raw: string): string {
  return String(raw || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Render a monochrome 16x16 inline SVG icon string for static HTML templates.
 */
export function svgIcon(name: IconName, className?: string): string {
  const pathD = ICON_PATHS[name] || ICON_PATHS.pulse;
  const extra = className ? escapeAttr(className.trim()) : '';
  const cls = extra
    ? (extra.split(/\s+/).includes('uc-ico') ? extra : `uc-ico ${extra}`)
    : 'uc-ico';
  return `<svg class="${cls}" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path fill-rule="evenodd" clip-rule="evenodd" d="${pathD}"/></svg>`;
}
