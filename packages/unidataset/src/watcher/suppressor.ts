import { normalizeVaultPath } from '../fs/pathUtils.js';

interface InFlightEntry {
  path: string;
  hash: string;
  timestamp: number;
}

export class WriteSuppressor {
  private entries = new Map<string, InFlightEntry[]>();
  private ttlMs: number;
  private maxEntriesPerKey: number;
  private maxTotalKeys: number;

  constructor(ttlMs = 3000, maxEntriesPerKey = 10, maxTotalKeys = 500) {
    this.ttlMs = ttlMs;
    this.maxEntriesPerKey = maxEntriesPerKey;
    this.maxTotalKeys = maxTotalKeys;
  }

  public recordWrite(vaultRelativePath: string, contentHash: string): void {
    const norm = normalizeVaultPath(vaultRelativePath);
    const now = Date.now();
    this.cleanup(norm, now);

    if (this.entries.size >= this.maxTotalKeys) {
      this.cleanupAll(now);
      if (this.entries.size >= this.maxTotalKeys) {
        // Evict oldest map key
        const firstKey = this.entries.keys().next().value;
        if (firstKey) this.entries.delete(firstKey);
      }
    }

    let list = this.entries.get(norm);
    if (!list) {
      list = [];
      this.entries.set(norm, list);
    }

    list.push({
      path: norm,
      hash: contentHash,
      timestamp: now,
    });

    if (list.length > this.maxEntriesPerKey) {
      list.shift();
    }
  }

  public isSuppressed(vaultRelativePath: string, contentHash: string): boolean {
    const norm = normalizeVaultPath(vaultRelativePath);
    const now = Date.now();
    this.cleanup(norm, now);

    const list = this.entries.get(norm);
    if (!list || list.length === 0) {
      return false;
    }

    // Check if any in-flight record matches hash
    const matchIdx = list.findIndex((e) => e.hash === contentHash);
    if (matchIdx >= 0) {
      // Consume the echo record
      list.splice(matchIdx, 1);
      if (list.length === 0) {
        this.entries.delete(norm);
      }
      return true;
    }

    return false;
  }

  private cleanup(norm: string, now: number): void {
    const list = this.entries.get(norm);
    if (!list) return;

    const filtered = list.filter((e) => now - e.timestamp <= this.ttlMs);
    if (filtered.length === 0) {
      this.entries.delete(norm);
    } else {
      this.entries.set(norm, filtered);
    }
  }

  private cleanupAll(now: number): void {
    for (const [key, list] of this.entries.entries()) {
      const filtered = list.filter((e) => now - e.timestamp <= this.ttlMs);
      if (filtered.length === 0) {
        this.entries.delete(key);
      } else {
        this.entries.set(key, filtered);
      }
    }
  }

  public clear(): void {
    this.entries.clear();
  }
}
