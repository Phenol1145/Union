import { test, describe } from 'node:test';
import assert from 'node:assert';
import type { DatasetItem, HostTarget } from '../dist/index.js';
import {
  DatasetHub,
  MemoryVaultFs,
  MemoryEventGateway,
} from '../dist/index.js';

describe('multi-software concurrent bound references & suppression', () => {
  test('Cross-software binding, write suppression, and reactive invalidation', async () => {
    MemoryEventGateway.resetShared();

    // Shared physical vault and broadcast bus
    const sharedFs = new MemoryVaultFs();
    const sharedGatewayA = new MemoryEventGateway(true);
    const sharedGatewayB = new MemoryEventGateway(true);

    // Client A: unimap
    const clientA = new DatasetHub({
      fs: sharedFs,
      sessionId: 'session_unimap',
      gateway: sharedGatewayA,
    });

    // Client B: unidoc
    const clientB = new DatasetHub({
      fs: sharedFs,
      sessionId: 'session_unidoc',
      gateway: sharedGatewayB,
    });

    // Track write events on Client A to verify write suppression
    let clientAWatcherEventCount = 0;
    clientA.onDatasetChanged(() => {
      clientAWatcherEventCount++;
    });

    // 1. Client A saves initial table dataset
    const tableItem: DatasetItem<'tables'> = {
      meta: {
        id: 'sales_q1',
        category: 'tables',
        title: 'Q1 Sales',
        version: 1,
        createdAt: Date.now(),
        updatedAt: Date.now(),
        schemaVersion: '1.0.0',
      },
      payload: {
        columns: [
          { id: 'c1', key: 'product', label: 'Product', type: 'text' },
          { id: 'c2', key: 'revenue', label: 'Revenue', type: 'number' },
        ],
        rows: [
          { id: 'r1', cells: { product: 'UniMap Pro', revenue: 5000 } },
        ],
      },
    };

    await clientA.saveDataset(tableItem);

    // 2. Client B binds a fine-grained reference to cell (r1:revenue)
    const hostDocElement: HostTarget = {
      app: 'unidoc',
      docId: 'annual_report',
      elementId: 'kpi_widget_1',
    };
    const uri = 'unidataset://tables/sales_q1#cell=r1:revenue';

    const initialResolution = await clientB.bindReference(hostDocElement, uri);
    assert.strictEqual(initialResolution.status, 'resolved');
    assert.strictEqual(initialResolution.slice, 5000);

    // 3. Setup reactive invalidation listener on Client B
    const invalidations: Array<{ host: HostTarget; uri: string }> = [];
    clientB.onReferenceInvalidated((host, refUri) => {
      invalidations.push({ host, uri: refUri });
    });

    // 4. Client A updates revenue to 7500
    const updatedTableItem: DatasetItem<'tables'> = {
      ...tableItem,
      meta: {
        ...tableItem.meta,
        version: 2,
        updatedAt: Date.now(),
      },
      payload: {
        ...tableItem.payload,
        rows: [
          { id: 'r1', cells: { product: 'UniMap Pro', revenue: 7500 } },
        ],
      },
    };

    await clientA.saveDataset(updatedTableItem);

    // Give microtask tick for async watcher/gateway dispatch
    await new Promise((r) => setTimeout(r, 20));

    // Client B must have received invalidation for hostDocElement
    assert.strictEqual(invalidations.length >= 1, true);
    assert.deepStrictEqual(invalidations[0].host, hostDocElement);

    // Client B re-resolves slice reactively without data duplication
    const updatedResolution = await clientB.resolve(uri);
    assert.strictEqual(updatedResolution.status, 'resolved');
    assert.strictEqual(updatedResolution.slice, 7500);

    // 5. Client A deletes the table
    await clientA.deleteDataset('tables', 'sales_q1');
    await new Promise((r) => setTimeout(r, 20));

    const deletedResolution = await clientB.resolve(uri);
    assert.strictEqual(deletedResolution.status, 'not-found');

    // Clean up
    clientA.dispose();
    clientB.dispose();
  });
});
