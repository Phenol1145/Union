import { createHash, createPublicKey, verify } from 'node:crypto'
import { validateManifest } from '@uni/platform-contracts'

// Limits apply even to signed metadata. This installer handles bounded, uncompressed releases.
const MAX_INDEX = 4 * 1024 ** 2
export const MAX_BYTES = 256 * 1024 ** 2

export function check(ok, code = 'INVALID_RELEASE') {
  if (!ok) throw Object.assign(new Error(code), { code })
}

export function freeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) freeze(child)
    Object.freeze(value)
  }
  return value
}

function parse(raw) {
  try { return JSON.parse(raw) } catch { check(false) }
}

function object(value, keys) {
  check(value && typeof value === 'object' && !Array.isArray(value))
  check(Object.keys(value).every(k => keys.includes(k)))
}

export function safePath(path) {
  check(typeof path === 'string' && path.length <= 240, 'UNSAFE_PATH')
  for (const segment of path.split('/')) {
    check(/^[A-Za-z0-9_.@+-]+$/.test(segment) && !segment.endsWith('.') &&
      !/^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\.|$)/i.test(segment), 'UNSAFE_PATH')
  }
  return path
}

function validateFiles(files) {
  check(Array.isArray(files) && files.length > 0)
  const names = new Set()
  for (const file of files) {
    object(file, ['path', 'size', 'sha256', 'executable'])
    const path = safePath(file.path).toLowerCase()
    check(!names.has(path), 'UNSAFE_PATH')
    names.add(path)
    check(Number.isSafeInteger(file.size) && file.size >= 0 && file.size <= MAX_BYTES)
    check(typeof file.sha256 === 'string' && /^[a-f0-9]{64}$/.test(file.sha256))
    check(file.executable === undefined || typeof file.executable === 'boolean')
  }
  for (const name of names) {
    const parts = name.split('/')
    while (parts.pop() && parts.length) check(!names.has(parts.join('/')), 'UNSAFE_PATH')
  }
  return files
}

function decode(raw) {
  check(typeof raw === 'string')
  const bytes = Buffer.from(raw, 'base64')
  check(bytes.toString('base64') === raw)
  return bytes
}

export function verifyBytes(bytes, file) {
  check(bytes?.length === file.size &&
    createHash('sha256').update(bytes).digest('hex') === file.sha256, 'DIGEST_MISMATCH')
}

function readCatalog(envelope, keys) {
  object(envelope, ['publisher', 'payload', 'signature'])
  const { publisher, payload, signature } = envelope
  const key = keys.get(publisher)
  check(key, 'UNKNOWN_PUBLISHER')
  check(typeof payload === 'string' && payload.isWellFormed() && Buffer.byteLength(payload) <= MAX_INDEX)
  check(verify(null, Buffer.from(payload), key, decode(signature)), 'BAD_SIGNATURE')
  const catalog = parse(payload)
  object(catalog, ['version', 'packages'])
  check(catalog.version === 1 && Array.isArray(catalog.packages))
  const seen = new Set()
  return catalog.packages.map(pkg => {
    object(pkg, ['manifest', 'files'])
    const manifest = validateManifest(pkg.manifest)
    const id = manifest.id + '@' + manifest.version
    check(!seen.has(id))
    seen.add(id)
    return { publisher, manifest, files: validateFiles(pkg.files) }
  })
}

function sourceURL(source) {
  if (source === undefined) return
  check(typeof source === 'string' && URL.canParse(source), 'INVALID_SOURCE')
  const url = new URL(source)
  const loopback = ['127.0.0.1', '[::1]'].includes(url.hostname)
  check((url.protocol === 'https:' || url.protocol === 'http:' && loopback) &&
    !url.username && !url.password && !url.search && !url.hash, 'INVALID_SOURCE')
  if (!url.pathname.endsWith('/')) url.pathname += '/'
  return url
}

// Only fixed catalog and content-addressed paths are reachable. No URL comes from a package.
async function get(base, path, limit, signal) {
  check(base, 'INVALID_SOURCE')
  const timeout = AbortSignal.timeout(30000)
  try {
    const response = await fetch(new URL(path, base), {
      redirect: 'error', credentials: 'omit', signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    })
    if (response.status !== 200 || Number(response.headers.get('content-length')) > limit) {
      await response.body?.cancel()
      check(false, 'SOURCE_FAILED')
    }
    const chunks = []
    let size = 0
    for await (const chunk of response.body) {
      size += chunk.length
      check(size <= limit, 'SOURCE_FAILED')
      chunks.push(chunk)
    }
    return Buffer.concat(chunks, size)
  } catch {
    check(false, signal?.aborted ? 'CANCELLED' : 'SOURCE_FAILED')
  }
}

export function releaseSource(source, trust) {
  const base = sourceURL(source)
  const keys = new Map(Object.entries(trust).map(([id, input]) => {
    const key = typeof input === 'string' && input.startsWith('-----BEGIN PUBLIC KEY-----')
      ? createPublicKey(input) : input
    check(key?.type === 'public' && key.asymmetricKeyType === 'ed25519', 'INVALID_KEY')
    return [id, key]
  }))

  async function catalog(offline, signal) {
    if (offline === undefined) {
      const envelope = parse(await get(base, 'catalog.json', MAX_INDEX, signal))
      return { packages: readCatalog(envelope, keys) }
    }
    check(offline instanceof Uint8Array && offline.byteLength <= MAX_BYTES * 1.5 + MAX_INDEX)
    const bundle = parse(Buffer.from(offline))
    object(bundle, ['catalog', 'files'])
    check(bundle.files && typeof bundle.files === 'object' && !Array.isArray(bundle.files))
    return { packages: readCatalog(bundle.catalog, keys), files: bundle.files }
  }

  async function download(files, entries, signal) {
    const blobs = new Map()
    for (const { files: descriptors } of entries) {
      for (const { sha256, size } of descriptors) {
        check(!signal?.aborted, 'CANCELLED')
        if (blobs.has(sha256)) continue
        const bytes = files ? decode(files[sha256]) : await get(base, 'files/' + sha256, size, signal)
        blobs.set(sha256, bytes)
      }
    }
    return blobs
  }

  return { catalog, download }
}
