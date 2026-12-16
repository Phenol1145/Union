import { DatasetEvent, IDatasetEventGateway } from './types.js';

/**
 * In-memory shared event gateway for multi-client testing & local IPC
 */
export class MemoryEventGateway implements IDatasetEventGateway {
  private static sharedSubscribers = new Set<(event: DatasetEvent) => void>();
  private localSubscribers = new Set<(event: DatasetEvent) => void>();
  private useShared: boolean;

  constructor(useShared = true) {
    this.useShared = useShared;
  }

  public broadcast(event: DatasetEvent): void {
    const targets = this.useShared ? MemoryEventGateway.sharedSubscribers : this.localSubscribers;
    for (const handler of targets) {
      try {
        handler(event);
      } catch (e) {
        console.error('[MemoryEventGateway] Handler error:', e);
      }
    }
  }

  public subscribe(handler: (event: DatasetEvent) => void): { dispose(): void } {
    if (this.useShared) {
      MemoryEventGateway.sharedSubscribers.add(handler);
      return {
        dispose: () => {
          MemoryEventGateway.sharedSubscribers.delete(handler);
        },
      };
    } else {
      this.localSubscribers.add(handler);
      return {
        dispose: () => {
          this.localSubscribers.delete(handler);
        },
      };
    }
  }

  public static resetShared(): void {
    this.sharedSubscribers.clear();
  }
}

/**
 * Cross-tab Web / Browser BroadcastChannel gateway
 */
export class BroadcastChannelGateway implements IDatasetEventGateway {
  private channel: BroadcastChannel | null = null;
  private channelName: string;
  private subscribers = new Set<(event: DatasetEvent) => void>();

  constructor(channelName = 'unidataset-sync-gateway') {
    this.channelName = channelName;
    if (typeof globalThis.BroadcastChannel === 'function') {
      this.channel = new globalThis.BroadcastChannel(this.channelName);
      this.channel.onmessage = (msg) => {
        const event = msg.data as DatasetEvent;
        for (const sub of this.subscribers) {
          try {
            sub(event);
          } catch (e) {
            console.error('[BroadcastChannelGateway] Subscriber error:', e);
          }
        }
      };
    }
  }

  public broadcast(event: DatasetEvent): void {
    if (this.channel) {
      this.channel.postMessage(event);
    }
  }

  public subscribe(handler: (event: DatasetEvent) => void): { dispose(): void } {
    this.subscribers.add(handler);
    return {
      dispose: () => {
        this.subscribers.delete(handler);
      },
    };
  }

  public close(): void {
    if (this.channel) {
      this.channel.close();
      this.channel = null;
    }
    this.subscribers.clear();
  }
}
