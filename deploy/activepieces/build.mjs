import { build } from 'esbuild'
import { fileURLToPath } from 'node:url'

await build({
  absWorkingDir: fileURLToPath(new URL('.', import.meta.url)),
  entryPoints: { sample: 'sample.mjs', 'forms-app': '../../scripts/workflow/forms-app.mjs' },
  outdir: 'dist',
  outExtension: { '.js': '.mjs' },
  bundle: true,
  platform: 'node',
  // jsonc-parser's UMD factory hides relative requires from the bundler.
  // The adapter image contains only this bundle, with no node_modules.
  mainFields: ['module', 'main'],
  format: 'esm',
  target: 'node24',
  // The engine includes CommonJS modules that read Node's module globals.
  banner: { js: `
    import { createRequire as nodeRequire } from 'node:module'
    const require = nodeRequire(import.meta.url)
    const __filename = import.meta.filename
    const __dirname = import.meta.dirname
  ` },
})
