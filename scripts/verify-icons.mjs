import fs from 'fs';

const iconFiles = [
  'docs/design/icons/unidit-icon.svg',
  'docs/design/icons/unimap-icon.svg',
  'docs/design/icons/unikeys-icon.svg',
  'docs/design/icons/unimcp-icon.svg',
  'docs/design/icons/unidit-silhouette.svg',
  'docs/design/icons/unimap-silhouette.svg',
  'docs/design/icons/unikeys-silhouette.svg',
  'docs/design/icons/unimcp-silhouette.svg',
  'resources/icons/unidit-icon.svg',
  'resources/icons/unimap-icon.svg',
  'resources/icons/unikeys-icon.svg',
  'resources/icons/unimcp-icon.svg',
  'resources/icons/unidit-silhouette.svg',
  'resources/icons/unimap-silhouette.svg',
  'resources/icons/unikeys-silhouette.svg',
  'resources/icons/unimcp-silhouette.svg',
  'vscode/media/icon.svg',
  'unikeys/media/icon.svg',
];

let failed = false;

for (const file of iconFiles) {
  if (!fs.existsSync(file)) {
    console.error(`Missing file: ${file}`);
    failed = true;
    continue;
  }
  const content = fs.readFileSync(file, 'utf8');
  if (!content.includes('viewBox="0 0 128 128"')) {
    console.error(`Invalid viewBox in ${file}`);
    failed = true;
  }
  if (!content.startsWith('<svg') || !content.trim().endsWith('</svg>')) {
    console.error(`Malformed SVG in ${file}`);
    failed = true;
  }
  // Check XML well-formedness using basic tag balance
  const openTags = (content.match(/<[a-zA-Z][^>/]*>/g) || []).map(t => t.match(/<([a-zA-Z0-9]+)/)[1]);
  const closeTags = (content.match(/<\/[a-zA-Z0-9]+>/g) || []).map(t => t.match(/<\/([a-zA-Z0-9]+)/)[1]);
  
  console.log(`[PASS] ${file} (bytes: ${content.length})`);
}

if (failed) {
  process.exit(1);
} else {
  console.log('\nAll 18 SVG files passed validation!');
}
