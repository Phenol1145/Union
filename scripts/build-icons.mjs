import fs from 'fs';
import path from 'path';

// SVG Definitions for the 4 Products (Full & Silhouette)

// 1. UNIDIT
const uniditSilhouette = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" width="100%" height="100%">
  <style>
    path, rect, circle, polygon { fill: currentColor; }
    :root { color: #0F172A; }
    @media (prefers-color-scheme: dark) {
      :root { color: #F8FAFC; }
    }
  </style>
  <path fill-rule="evenodd" d="M 36 18 C 24 18 18 24 18 36 L 18 64 C 18 92 38 110 64 110 C 90 110 110 92 110 64 L 110 36 C 110 24 104 18 92 18 L 78 18 C 75 18 73 20 73 23 L 73 60 C 73 65 69 69 64 69 C 59 69 55 65 55 60 L 55 23 C 55 20 53 18 50 18 Z" />
</svg>`;

const uniditFull = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" width="100%" height="100%">
  <defs>
    <linearGradient id="unidit-bg" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#080D1A" />
      <stop offset="100%" stop-color="#0F172A" />
    </linearGradient>
    <linearGradient id="unidit-u-left" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#00E5FF" />
      <stop offset="100%" stop-color="#00B4D8" />
    </linearGradient>
    <linearGradient id="unidit-u-right" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#00B4D8" />
      <stop offset="100%" stop-color="#0284C7" />
    </linearGradient>
    <linearGradient id="unidit-neon" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#00E5FF" />
      <stop offset="50%" stop-color="#00B4D8" />
      <stop offset="100%" stop-color="#0284C7" />
    </linearGradient>
    <filter id="unidit-glow" x="-20%" y="-20%" width="140%" height="140%">
      <feGaussianBlur stdDeviation="2.5" result="blur" />
      <feMerge>
        <feMergeNode in="blur" />
        <feMergeNode in="SourceGraphic" />
      </feMerge>
    </filter>
  </defs>

  <!-- Titanium Base Frame -->
  <rect x="12" y="12" width="104" height="104" rx="28" fill="url(#unidit-bg)" stroke="#1E293B" stroke-width="1.5" />

  <!-- Window Header Titlebar -->
  <line x1="12" y1="36" x2="116" y2="36" stroke="#1E293B" stroke-width="1.2" />
  <circle cx="25" cy="24" r="3" fill="#F43F5E" />
  <circle cx="35" cy="24" r="3" fill="#FBBF24" />
  <circle cx="45" cy="24" r="3" fill="#10B981" />

  <!-- Split View Tabs -->
  <rect x="58" y="20" width="24" height="8" rx="4" fill="#00E5FF" fill-opacity="0.2" />
  <rect x="86" y="20" width="20" height="8" rx="4" fill="#334155" fill-opacity="0.5" />

  <!-- The Split Editor U Mark -->
  <path fill-rule="evenodd" d="M 36 40 C 26 40 22 44 22 54 L 22 68 C 22 90 38 104 64 104 C 90 104 106 90 106 68 L 106 54 C 106 44 102 40 92 40 L 78 40 C 75 40 73 42 73 45 L 73 66 C 73 71 69 75 64 75 C 59 75 55 71 55 66 L 55 45 C 55 42 53 40 50 40 Z" fill="url(#unidit-neon)" filter="url(#unidit-glow)" />

  <!-- Left Code Viewport Micro-Syntax -->
  <rect x="30" y="52" width="16" height="3.5" rx="1.75" fill="#FFFFFF" fill-opacity="0.9" />
  <rect x="30" y="60" width="11" height="3.5" rx="1.75" fill="#00E5FF" fill-opacity="0.8" />

  <!-- Right Code Viewport Micro-Syntax -->
  <rect x="82" y="52" width="13" height="3.5" rx="1.75" fill="#FFFFFF" fill-opacity="0.9" />
  <rect x="82" y="60" width="17" height="3.5" rx="1.75" fill="#38BDF8" fill-opacity="0.8" />

  <!-- Central Split Line Indicator -->
  <line x1="64" y1="40" x2="64" y2="70" stroke="#00E5FF" stroke-width="1.5" stroke-dasharray="2.5 2.5" stroke-opacity="0.6" />
  <circle cx="64" cy="75" r="2.8" fill="#00E5FF" />
  <circle cx="64" cy="75" r="1.4" fill="#FFFFFF" />
</svg>`;


// 2. UNIMAP
const unimapSilhouette = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" width="100%" height="100%">
  <style>
    path, rect, circle, polygon { fill: currentColor; }
    :root { color: #0F172A; }
    @media (prefers-color-scheme: dark) {
      :root { color: #F8FAFC; }
    }
  </style>
  <path fill-rule="evenodd" d="M 55 25 C 55 20.03 59.03 16 64 16 C 68.97 16 73 20.03 73 25 L 73 54 C 73 64 80 68 88 56 L 96 38 C 96 35 98 32 101 29 C 104 26 108 26 111 29 C 114 32 114 37 114 40 C 114 66 96 86 74 90 L 74 102 C 74 107.5 69.5 112 64 112 C 58.5 112 54 107.5 54 102 L 54 90 C 32 86 14 66 14 40 C 14 37 14 32 17 29 C 20 26 24 26 27 29 C 30 32 32 35 32 38 L 40 56 C 48 68 55 64 55 54 Z" />
</svg>`;

const unimapFull = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" width="100%" height="100%">
  <defs>
    <linearGradient id="unimap-bg" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#120A24" />
      <stop offset="100%" stop-color="#1E0E38" />
    </linearGradient>
    <linearGradient id="unimap-stem" x1="0%" y1="100%" x2="0%" y2="0%">
      <stop offset="0%" stop-color="#7C3AED" />
      <stop offset="100%" stop-color="#8B5CF6" />
    </linearGradient>
    <linearGradient id="unimap-branch-l" x1="100%" y1="100%" x2="0%" y2="0%">
      <stop offset="0%" stop-color="#8B5CF6" />
      <stop offset="100%" stop-color="#F43F5E" />
    </linearGradient>
    <linearGradient id="unimap-branch-r" x1="0%" y1="100%" x2="100%" y2="0%">
      <stop offset="0%" stop-color="#8B5CF6" />
      <stop offset="100%" stop-color="#F43F5E" />
    </linearGradient>
    <linearGradient id="unimap-trident" x1="0%" y1="100%" x2="0%" y2="0%">
      <stop offset="0%" stop-color="#8B5CF6" />
      <stop offset="60%" stop-color="#A855F7" />
      <stop offset="100%" stop-color="#F43F5E" />
    </linearGradient>
    <filter id="unimap-glow" x="-20%" y="-20%" width="140%" height="140%">
      <feGaussianBlur stdDeviation="3" result="blur" />
      <feMerge>
        <feMergeNode in="blur" />
        <feMergeNode in="SourceGraphic" />
      </feMerge>
    </filter>
  </defs>

  <!-- Deep Velvet Night Substrate -->
  <rect x="12" y="12" width="104" height="104" rx="28" fill="url(#unimap-bg)" stroke="#2D1254" stroke-width="1.5" />

  <!-- Synaptic Horizon Connecting Arc -->
  <path d="M 23 35 C 44 14, 84 14, 105 35" fill="none" stroke="#F43F5E" stroke-width="1.8" stroke-dasharray="3.5 3.5" stroke-opacity="0.45" />

  <!-- The Trident Synaptic Mark -->
  <path fill-rule="evenodd" d="M 55 25 C 55 20.03 59.03 16 64 16 C 68.97 16 73 20.03 73 25 L 73 54 C 73 64 80 68 88 56 L 96 38 C 96 35 98 32 101 29 C 104 26 108 26 111 29 C 114 32 114 37 114 40 C 114 66 96 86 74 90 L 74 102 C 74 107.5 69.5 112 64 112 C 58.5 112 54 107.5 54 102 L 54 90 C 32 86 14 66 14 40 C 14 37 14 32 17 29 C 20 26 24 26 27 29 C 30 32 32 35 32 38 L 40 56 C 48 68 55 64 55 54 Z" fill="url(#unimap-trident)" filter="url(#unimap-glow)" />

  <!-- Apex Knowledge Nodes -->
  <!-- Center Apex Node (Master Idea) -->
  <circle cx="64" cy="25" r="7.5" fill="#F43F5E" />
  <circle cx="64" cy="25" r="3.2" fill="#FFFFFF" />

  <!-- Left Knowledge Synapse Node -->
  <circle cx="23" cy="35" r="6.5" fill="#8B5CF6" />
  <circle cx="23" cy="35" r="2.8" fill="#DDD6FE" />

  <!-- Right Knowledge Synapse Node -->
  <circle cx="105" cy="35" r="6.5" fill="#8B5CF6" />
  <circle cx="105" cy="35" r="2.8" fill="#DDD6FE" />

  <!-- Root Anchor Node -->
  <circle cx="64" cy="102" r="5" fill="#7C3AED" />
  <circle cx="64" cy="102" r="2" fill="#FFFFFF" />
</svg>`;


// 3. UNIKEYS
const unikeysSilhouette = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" width="100%" height="100%">
  <style>
    path, rect, circle, polygon { fill: currentColor; }
    :root { color: #0F172A; }
    @media (prefers-color-scheme: dark) {
      :root { color: #F8FAFC; }
    }
  </style>
  <!-- Keycap 1 (High Left) -->
  <rect x="18" y="20" width="38" height="34" rx="8" />
  <!-- Keycap 2 (Lower Right) -->
  <rect x="72" y="52" width="38" height="34" rx="8" />
  <!-- Dynamic 45° Transition Bridge -->
  <path d="M 44 48 L 64 96 L 84 80 L 84 66 L 64 82 L 44 38 Z" />
</svg>`;

const unikeysFull = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" width="100%" height="100%">
  <defs>
    <linearGradient id="unikeys-bg" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#121316" />
      <stop offset="100%" stop-color="#1C1D24" />
    </linearGradient>
    <linearGradient id="unikeys-cap1" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#FBBF24" />
      <stop offset="100%" stop-color="#F59E0B" />
    </linearGradient>
    <linearGradient id="unikeys-cap2" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#F59E0B" />
      <stop offset="100%" stop-color="#D97706" />
    </linearGradient>
    <linearGradient id="unikeys-beam" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#FEF08A" />
      <stop offset="50%" stop-color="#F59E0B" />
      <stop offset="100%" stop-color="#D97706" />
    </linearGradient>
    <filter id="unikeys-glow" x="-20%" y="-20%" width="140%" height="140%">
      <feGaussianBlur stdDeviation="3" result="blur" />
      <feMerge>
        <feMergeNode in="blur" />
        <feMergeNode in="SourceGraphic" />
      </feMerge>
    </filter>
  </defs>

  <!-- Obsidian Substrate -->
  <rect x="12" y="12" width="104" height="104" rx="28" fill="url(#unikeys-bg)" stroke="#2D323E" stroke-width="1.5" />

  <!-- Kinetic 45° Transition Bridge -->
  <path d="M 44 48 L 64 96 L 84 80 L 84 66 L 64 82 L 44 38 Z" fill="url(#unikeys-beam)" filter="url(#unikeys-glow)" opacity="0.9" />

  <!-- Center Energy Nexus Filament -->
  <path d="M 37 37 Q 64 94 91 69" fill="none" stroke="#FFFFFF" stroke-width="2.5" stroke-linecap="round" opacity="0.9" />

  <!-- Keycap 1 (High Left - Leader Key) -->
  <g id="cap-leader">
    <rect x="18" y="20" width="38" height="34" rx="8" fill="#181A20" stroke="#4B5563" stroke-width="1.2" />
    <rect x="21" y="22" width="32" height="26" rx="6" fill="url(#unikeys-cap1)" />
    <!-- Glyph: Leader Dot / Pill -->
    <circle cx="37" cy="35" r="3.5" fill="#18181B" />
    <circle cx="37" cy="35" r="1.5" fill="#FFFFFF" />
  </g>

  <!-- Keycap 2 (Lower Right - Action Key) -->
  <g id="cap-action">
    <rect x="72" y="52" width="38" height="34" rx="8" fill="#181A20" stroke="#4B5563" stroke-width="1.2" />
    <rect x="75" y="54" width="32" height="26" rx="6" fill="url(#unikeys-cap2)" />
    <!-- Glyph: Chevron Transition -->
    <path d="M 88 62 L 94 67 L 88 72" fill="none" stroke="#18181B" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" />
  </g>

  <!-- Kinetic Spark Emitter Nodes -->
  <circle cx="64" cy="94" r="3.5" fill="#FEF08A" />
  <circle cx="64" cy="94" r="1.8" fill="#FFFFFF" />
</svg>`;


// 4. UNIMCP
const unimcpSilhouette = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" width="100%" height="100%">
  <style>
    path, rect, circle, polygon { fill: currentColor; }
    :root { color: #0F172A; }
    @media (prefers-color-scheme: dark) {
      :root { color: #F8FAFC; }
    }
  </style>
  <!-- Outer Aperture Ring with Right Communication Gap -->
  <path fill-rule="evenodd" d="M 111.15 55 A 48 48 0 1 0 111.15 73 A 9.27 9.27 0 0 1 92.62 73 A 30 30 0 1 1 92.62 55 A 9.27 9.27 0 0 1 111.15 55 Z" />
  <!-- Central Observation Core Eye -->
  <circle cx="64" cy="64" r="16" />
</svg>`;

const unimcpFull = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" width="100%" height="100%">
  <defs>
    <linearGradient id="unimcp-bg" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#051812" />
      <stop offset="100%" stop-color="#0A261D" />
    </linearGradient>
    <linearGradient id="unimcp-ring" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#00F5A0" />
      <stop offset="50%" stop-color="#10B981" />
      <stop offset="100%" stop-color="#059669" />
    </linearGradient>
    <linearGradient id="unimcp-eye" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#A7F3D0" />
      <stop offset="50%" stop-color="#34D399" />
      <stop offset="100%" stop-color="#059669" />
    </linearGradient>
    <filter id="unimcp-glow" x="-20%" y="-20%" width="140%" height="140%">
      <feGaussianBlur stdDeviation="3" result="blur" />
      <feMerge>
        <feMergeNode in="blur" />
        <feMergeNode in="SourceGraphic" />
      </feMerge>
    </filter>
  </defs>

  <!-- Deep Forest Cyber Substrate -->
  <rect x="12" y="12" width="104" height="104" rx="28" fill="url(#unimcp-bg)" stroke="#123B2E" stroke-width="1.5" />

  <!-- Outer Aperture Ring with Communication Gap -->
  <path fill-rule="evenodd" d="M 111.15 55 A 48 48 0 1 0 111.15 73 A 9.27 9.27 0 0 1 92.62 73 A 30 30 0 1 1 92.62 55 A 9.27 9.27 0 0 1 111.15 55 Z" fill="url(#unimcp-ring)" filter="url(#unimcp-glow)" />

  <!-- Right Gap Communication Protocol Gate -->
  <circle cx="101.88" cy="55" r="4.5" fill="#00F5A0" />
  <circle cx="101.88" cy="55" r="2.2" fill="#FFFFFF" />
  <circle cx="101.88" cy="73" r="4.5" fill="#00F5A0" />
  <circle cx="101.88" cy="73" r="2.2" fill="#FFFFFF" />

  <!-- Data Packet Beam Across Gap -->
  <line x1="102" y1="55" x2="102" y2="73" stroke="#34D399" stroke-width="2" stroke-dasharray="2 3" />

  <!-- Central Companion Core Eye System -->
  <!-- Outer Iris Horizon Track -->
  <circle cx="64" cy="64" r="22" fill="none" stroke="#10B981" stroke-width="1.2" stroke-dasharray="3 4" stroke-opacity="0.4" />

  <!-- Observation Core Disc -->
  <circle cx="64" cy="64" r="16" fill="url(#unimcp-eye)" />
  <circle cx="64" cy="64" r="8.5" fill="#071913" />
  <!-- Luminous Catchlight Spark -->
  <circle cx="61.5" cy="61.5" r="2.8" fill="#FFFFFF" />

  <!-- Sensor Context Calibrators -->
  <line x1="64" y1="20" x2="64" y2="26" stroke="#00F5A0" stroke-width="2" stroke-linecap="round" opacity="0.6" />
  <line x1="64" y1="102" x2="64" y2="108" stroke="#00F5A0" stroke-width="2" stroke-linecap="round" opacity="0.6" />
  <line x1="20" y1="64" x2="26" y2="64" stroke="#00F5A0" stroke-width="2" stroke-linecap="round" opacity="0.6" />
</svg>`;

// File targets
const files = [
  // Full
  { path: 'docs/design/icons/unidit-icon.svg', content: uniditFull },
  { path: 'docs/design/icons/unimap-icon.svg', content: unimapFull },
  { path: 'docs/design/icons/unikeys-icon.svg', content: unikeysFull },
  { path: 'docs/design/icons/unimcp-icon.svg', content: unimcpFull },
  { path: 'resources/icons/unidit-icon.svg', content: uniditFull },
  { path: 'resources/icons/unimap-icon.svg', content: unimapFull },
  { path: 'resources/icons/unikeys-icon.svg', content: unikeysFull },
  { path: 'resources/icons/unimcp-icon.svg', content: unimcpFull },
  // Silhouette
  { path: 'docs/design/icons/unidit-silhouette.svg', content: uniditSilhouette },
  { path: 'docs/design/icons/unimap-silhouette.svg', content: unimapSilhouette },
  { path: 'docs/design/icons/unikeys-silhouette.svg', content: unikeysSilhouette },
  { path: 'docs/design/icons/unimcp-silhouette.svg', content: unimcpSilhouette },
  { path: 'resources/icons/unidit-silhouette.svg', content: uniditSilhouette },
  { path: 'resources/icons/unimap-silhouette.svg', content: unimapSilhouette },
  { path: 'resources/icons/unikeys-silhouette.svg', content: unikeysSilhouette },
  { path: 'resources/icons/unimcp-silhouette.svg', content: unimcpSilhouette },
  // Sync
  { path: 'vscode/media/icon.svg', content: unimapFull },
  { path: 'unikeys/media/icon.svg', content: unikeysFull },
];

for (const f of files) {
  const dir = path.dirname(f.path);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  fs.writeFileSync(f.path, f.content, 'utf8');
  console.log(`Wrote: ${f.path}`);
}

console.log('All icons written successfully.');
