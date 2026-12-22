import { createHash } from 'node:crypto'

export const SPLIT_SCHEMA_VERSION = 1
export const SPLIT_RELEASE_VERSION = '2.1.0'
export const DEFAULT_PUBLISHER = 'union'
export const CLI_PACKAGE_ID = 'unigateway.cli'
export const UI_PACKAGE_ID = 'unigateway.management-ui'
export const WORKBENCH_PACKAGE_ID = 'union.workbench'

export function sha256Hex(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

export function computeBundleDigest(files) {
  const canonical = [...files]
    .map(f => `${f.sha256}  ${f.path}  ${f.size}`)
    .sort()
    .join('\n')
  return sha256Hex(Buffer.from(canonical + '\n', 'utf8'))
}
