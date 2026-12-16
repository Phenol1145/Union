#!/usr/bin/env node
/**
 * 一次性生成脚本：扫描 shiki/dist/langs/*.mjs，产出 src/utils/languageManifest.ts。
 * 每个语言包（一个文件）取「与文件名同名的 grammar」为主 grammar：
 *   label   = displayName || name
 *   aliases = 主 grammar 的 aliases（文件内去重）
 * shiki 升级后重跑：node scripts/gen-language-manifest.mjs
 */
import { readdir, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const langsDir = path.join(root, 'node_modules/shiki/dist/langs')

const files = (await readdir(langsDir)).filter(f => f.endsWith('.mjs'))
const manifest = {}

for (const file of files) {
  const key = file.replace(/\.mjs$/, '')
  const mod = await import(path.join(langsDir, file))
  const grammars = (Array.isArray(mod.default) ? mod.default : [mod.default])
    .filter(g => g && typeof g.name === 'string' && g.scopeName)
  const primary = grammars.find(g => g.name === key) ?? grammars[0]
  if (!primary) continue
  const aliases = [...new Set((primary.aliases ?? []).map(a => String(a).toLowerCase()))]
  manifest[key] = {
    label: primary.displayName || primary.name,
    aliases,
  }
}

const sorted = Object.fromEntries(
  Object.entries(manifest).sort((a, b) => a[0].localeCompare(b[0])),
)

const out = `/**
 * 自动生成：scripts/gen-language-manifest.mjs（shiki 升级后重跑）
 * 每个语言包（shiki/langs/<value>.mjs）的展示名与别名，供搜索/列表使用。
 */
export interface LanguagePackMeta {
  label: string
  aliases: string[]
}

export const LANGUAGE_MANIFEST: Record<string, LanguagePackMeta> = ${JSON.stringify(sorted, null, 2)}
`

await writeFile(path.join(root, 'src/utils/languageManifest.ts'), out)
console.log(`manifest: ${Object.keys(sorted).length} packs -> src/utils/languageManifest.ts`)
for (const k of ['python', 'rust', 'cpp', 'bash', 'xml', 'html', 'scala', 'typescript', 'javascript', 'yaml', 'markdown', 'go', 'java', 'sql', 'css', 'json'])
  console.log(' ', k, JSON.stringify(sorted[k]))
