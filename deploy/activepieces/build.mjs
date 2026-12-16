import { build } from 'esbuild'
import { fileURLToPath } from 'node:url'

await build({
  absWorkingDir: fileURLToPath(new URL('.', import.meta.url)),
  entryPoints: ['sample.mjs'],
  outfile: 'dist/sample.mjs',
  bundle: true,
  platform: 'node',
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
