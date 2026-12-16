/**
 * Deterministic JSON stringifier and stable content hash
 */

export function stableStringify(obj: unknown): string {
  if (obj === null || typeof obj !== 'object') {
    return JSON.stringify(obj);
  }

  if (Array.isArray(obj)) {
    return '[' + obj.map((item) => stableStringify(item)).join(',') + ']';
  }

  const record = obj as Record<string, unknown>;
  const sortedKeys = Object.keys(record).sort();
  const entries = sortedKeys.map((k) => `${JSON.stringify(k)}:${stableStringify(record[k])}`);
  return '{' + entries.join(',') + '}';
}

/**
 * High-performance 32-bit FNV-1a hash algorithm returning 8-character hex string
 */
export function fnv1a(str: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    hash ^= str.charCodeAt(i);
    // 32-bit integer multiplication hash * 16777619
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

/**
 * Content fingerprint generator for write suppression and change detection
 */
export function computeContentHash(content: unknown): string {
  if (typeof content === 'string') {
    return fnv1a(content);
  }
  if (content instanceof Uint8Array) {
    let hash = 0x811c9dc5;
    for (let i = 0; i < content.length; i++) {
      hash ^= content[i];
      hash = Math.imul(hash, 0x01000193);
    }
    return (hash >>> 0).toString(16).padStart(8, '0');
  }
  return fnv1a(stableStringify(content));
}
