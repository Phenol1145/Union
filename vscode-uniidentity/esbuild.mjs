import { build } from 'esbuild'

/** Standalone single-file bundle for VSCode extension host (zero runtime @uni/* imports). */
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
