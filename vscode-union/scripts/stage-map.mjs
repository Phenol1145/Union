import { copyFile, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

// Reuse the standalone UniMap sources and Vite config, without mutating the
// standalone output, process.env or a developer's previous webview build.
export async function stageMapAssets(stageDir) {
  const { build } = await import('vite')
  const root = fileURLToPath(new URL('../../', import.meta.url))
  const outDir = path.resolve(stageDir, 'dist', 'map')
  await build({
    root,
    configFile: path.join(root, 'vite.config.ts'),
    base: './',
    logLevel: 'error',
    build: {
      outDir,
      emptyOutDir: false,
      rollupOptions: {
        input: { index: path.join(root, 'index.html'), sidebar: path.join(root, 'sidebar.html') },
      },
    },
  })
  const html = path.join(outDir, 'index.html')
  const entry = (await readFile(html, 'utf8')).replace(/<link\b[^>]*href="(?:https:|\/favicon\.svg)[^>]*>/g, '')
  await writeFile(html, entry)
  const mermaid = path.join(root, 'node_modules', 'mermaid')
  await copyFile(path.join(mermaid, 'dist', 'mermaid.min.js'), path.join(outDir, 'mermaid.min.js'))
  await copyFile(path.join(mermaid, 'LICENSE'), path.join(outDir, 'mermaid-LICENSE.txt'))
}
