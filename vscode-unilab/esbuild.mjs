import { build } from 'esbuild'

/** Thin-client single-file bundle: inlines @uni/gateway-client into dist/extension.js */
await build({
  entryPoints: ['src/extension.ts'],
  bundle: true,
  platform: 'node',
  target: 'node18',
  format: 'cjs',
  outfile: 'dist/extension.js',
  external: ['vscode'],
  minify: true,
  sourcemap: false,
  logLevel: 'info',
})
