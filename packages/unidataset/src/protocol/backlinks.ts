import { DatasetCategory } from '../core/types.js';

export interface HostTarget {
  app: string;          // e.g. 'unimap', 'unidoc', 'unidit'
  docId: string;        // Host document ID
  elementId: string;    // Host node/block/element ID
}

export function formatHostKey(host: HostTarget): string {
  return `${host.app}:${host.docId}:${host.elementId}`;
}

export function formatDatasetKey(category: DatasetCategory, id: string): string {
  return `${category}/${id}`;
}

export class BacklinkRegistry {
  // Map<"category/id", Map<hostKey, HostTarget>>
  private targetToHosts = new Map<string, Map<string, HostTarget>>();
  // Map<hostKey, Set<"category/id">>
  private hostToTargets = new Map<string, Set<string>>();

  public register(host: HostTarget, category: DatasetCategory, id: string): void {
    const targetKey = formatDatasetKey(category, id);
    const hostKey = formatHostKey(host);

    // Add target -> host
    let hostMap = this.targetToHosts.get(targetKey);
    if (!hostMap) {
      hostMap = new Map();
      this.targetToHosts.set(targetKey, hostMap);
    }
    hostMap.set(hostKey, host);

    // Add host -> target
    let targetSet = this.hostToTargets.get(hostKey);
    if (!targetSet) {
      targetSet = new Set();
      this.hostToTargets.set(hostKey, targetSet);
    }
    targetSet.add(targetKey);
  }

  public unregister(host: HostTarget, category?: DatasetCategory, id?: string): void {
    const hostKey = formatHostKey(host);
    if (category && id) {
      const targetKey = formatDatasetKey(category, id);
      this.targetToHosts.get(targetKey)?.delete(hostKey);
      if (this.targetToHosts.get(targetKey)?.size === 0) {
        this.targetToHosts.delete(targetKey);
      }
      this.hostToTargets.get(hostKey)?.delete(targetKey);
      if (this.hostToTargets.get(hostKey)?.size === 0) {
        this.hostToTargets.delete(hostKey);
      }
    } else {
      // Unregister all for this host
      const targets = this.hostToTargets.get(hostKey);
      if (targets) {
        for (const targetKey of targets) {
          this.targetToHosts.get(targetKey)?.delete(hostKey);
          if (this.targetToHosts.get(targetKey)?.size === 0) {
            this.targetToHosts.delete(targetKey);
          }
        }
        this.hostToTargets.delete(hostKey);
      }
    }
  }

  public getAffectedHosts(category: DatasetCategory, id: string): HostTarget[] {
    const targetKey = formatDatasetKey(category, id);
    const hostMap = this.targetToHosts.get(targetKey);
    if (!hostMap) return [];
    return Array.from(hostMap.values());
  }

  public getReferencedDatasets(host: HostTarget): string[] {
    const hostKey = formatHostKey(host);
    const targets = this.hostToTargets.get(hostKey);
    return targets ? Array.from(targets) : [];
  }

  public clear(): void {
    this.targetToHosts.clear();
    this.hostToTargets.clear();
  }
}
