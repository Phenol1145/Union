/**
 * Path utilities for Vault relative paths
 */

export function normalizeVaultPath(p: string): string {
  // Replace backslashes with forward slashes
  let clean = p.replace(/\\/g, '/');

  // Strip leading slash
  clean = clean.replace(/^\/+/, '');

  // Split and resolve dots
  const segments = clean.split('/');
  const resolved: string[] = [];

  for (const seg of segments) {
    if (!seg || seg === '.') continue;
    if (seg === '..') {
      if (resolved.length > 0 && resolved[resolved.length - 1] !== '..') {
        resolved.pop();
      } else {
        // Prevent escaping vault root
        continue;
      }
    } else {
      resolved.push(seg);
    }
  }

  return resolved.join('/');
}

export function getParentDir(p: string): string {
  const norm = normalizeVaultPath(p);
  const idx = norm.lastIndexOf('/');
  return idx >= 0 ? norm.slice(0, idx) : '';
}

export function getFileName(p: string): string {
  const norm = normalizeVaultPath(p);
  const idx = norm.lastIndexOf('/');
  return idx >= 0 ? norm.slice(idx + 1) : norm;
}
