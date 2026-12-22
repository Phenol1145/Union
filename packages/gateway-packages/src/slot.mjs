// Read-only consumers can verify a slot without loading a SQLite runtime.
import { lstatSync, mkdirSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { check, safePath, verifyBytes } from './release.mjs'

export function directory(path, create = false) {
  if (create) mkdirSync(path, { recursive: true, mode: 0o700 })
  check(lstatSync(path).isDirectory(), 'UNSAFE_PATH')
  return path
}

export function pathFor(slot, name, create = false) {
  const parts = safePath(name).split('/')
  const file = parts.pop()
  let parent = directory(slot)
  for (const part of parts) parent = directory(join(parent, part), create)
  return join(parent, file)
}

export function verifiedPath(slot, file) {
  const path = pathFor(slot, file.path)
  const stat = lstatSync(path)
  check(stat.isFile() && stat.nlink === 1, 'UNSAFE_PATH')
  check(stat.size === file.size, 'DIGEST_MISMATCH')
  verifyBytes(readFileSync(path), file)
  return path
}

export function rememberParents(parents, path) {
  for (let dir = dirname(path); !parents.has(dir); dir = dirname(dir)) parents.add(dir)
}

export function verifySlot(slot, files) {
  const directories = new Set([slot])
  const paths = new Set()
  for (const file of files) {
    const path = verifiedPath(slot, file)
    rememberParents(directories, path)
    paths.add(path)
  }
  for (const dir of directories) {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name)
      check(directories.has(path) || paths.has(path), 'UNEXPECTED_CONTENT')
    }
  }
}
