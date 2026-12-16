import * as esbuild from 'esbuild';
import * as fs from 'fs';
import * as path from 'path';

const root = path.resolve('.');
const distDir = path.join(root, 'dist');
const pdfjsOutDir = path.join(distDir, 'pdfjs');

fs.mkdirSync(pdfjsOutDir, { recursive: true });

// 1. Extension Host bundle (Node CommonJS)
await esbuild.build({
  entryPoints: ['src/extension.ts'],
  bundle: true,
  outfile: 'dist/extension.js',
  external: ['vscode'],
  format: 'cjs',
  platform: 'node',
  target: 'node20',
  sourcemap: true,
  logLevel: 'info',
});

// 2. PDF.js Worker IIFE bundle (.js, exposes window.pdfjsWorker.WorkerMessageHandler)
await esbuild.build({
  entryPoints: ['node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs'],
  bundle: true,
  outfile: 'dist/pdfjs/pdf.worker.bundle.js',
  format: 'iife',
  globalName: 'pdfjsWorker',
  platform: 'browser',
  target: 'es2020',
  minify: true,
  logLevel: 'info',
});

// 3. PDF Webview App IIFE bundle (.js, bundles pdfjs-dist/legacy/build/pdf.mjs + UI logic)
await esbuild.build({
  entryPoints: ['src/pdf/pdfWebviewApp.ts'],
  bundle: true,
  outfile: 'dist/pdfjs/pdfViewerApp.js',
  format: 'iife',
  platform: 'browser',
  target: 'es2020',
  minify: true,
  logLevel: 'info',
});

// 4. Copy CSS, CJK cmaps, and standard_fonts for complete glyph fidelity
fs.copyFileSync(
  path.join(root, 'node_modules/pdfjs-dist/web/pdf_viewer.css'),
  path.join(pdfjsOutDir, 'pdf_viewer.css')
);

function copyDirSync(srcDir, destDir) {
  fs.mkdirSync(destDir, { recursive: true });
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    const s = path.join(srcDir, entry.name);
    const d = path.join(destDir, entry.name);
    if (entry.isDirectory()) {
      copyDirSync(s, d);
    } else {
      fs.copyFileSync(s, d);
    }
  }
}

copyDirSync(
  path.join(root, 'node_modules/pdfjs-dist/cmaps'),
  path.join(pdfjsOutDir, 'cmaps')
);
copyDirSync(
  path.join(root, 'node_modules/pdfjs-dist/standard_fonts'),
  path.join(pdfjsOutDir, 'standard_fonts')
);

console.log('Built Extension + PDF.js IIFE Webview bundles + cmaps + standard_fonts.');
