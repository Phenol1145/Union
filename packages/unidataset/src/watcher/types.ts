import { DatasetCategory } from '../core/types.js';

export type DatasetEventType =
  | 'dataset:created'
  | 'dataset:updated'
  | 'dataset:deleted'
  | 'dataset:ref-invalidated';

export interface DatasetEvent<T extends DatasetCategory = DatasetCategory> {
  type: DatasetEventType;
  category: T;
  id: string;
  version: number;
  contentHash: string;
  sourceId: string;                // Session UUID of origin
  timestamp: number;
  affectedUris?: string[];
}

export interface IDatasetEventGateway {
  broadcast(event: DatasetEvent): Promise<void> | void;
  subscribe(handler: (event: DatasetEvent) => void): { dispose(): void };
}
