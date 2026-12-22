// Keep the old public subpaths without compiling a second copy of the singletons.
import { mkdir, readFile, writeFile } from 'node:fs/promises'

const pkg = JSON.parse(await readFile(new URL('../uniengine/package.json', import.meta.url)))
for (const entry of Object.keys(pkg.exports)) {
  const target = new URL('./dist/' + (entry === '.' ? 'index' : entry.slice(2)), import.meta.url)
  await mkdir(new URL('.', target), { recursive: true })
  const body = "export * from '" + pkg.name + entry.slice(1) + "'\n"
  await Promise.all(['.js', '.d.ts'].map(ext => writeFile(new URL(target.href + ext), body)))
}
