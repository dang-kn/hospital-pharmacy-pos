import Dexie, { Table } from 'dexie';
import { apiRequest } from '../api/client';

export interface OfflineOutboxItem {
  idempotencyKey: string;
  locationId: string;
  operationType: 'POS_SALE' | 'DRAFT_REQUISITION';
  offlineReceiptNumber: string;
  clientCreatedAt: string;
  payload: Record<string, unknown>;
  status: 'PENDING' | 'SYNCED' | 'FAILED';
  lastError?: string;
}

export interface OfflineCatalogCache {
  locationId: string;
  updatedAt: string;
  items: any[];
}

class PharmacyOfflineDB extends Dexie {
  outbox!: Table<OfflineOutboxItem, string>;
  catalogSnapshots!: Table<OfflineCatalogCache, string>;

  constructor() {
    super('HospitalPharmacyOfflineDB');
    this.version(1).stores({
      outbox: 'idempotencyKey, locationId, status, clientCreatedAt',
      catalogSnapshots: 'locationId, updatedAt',
    });
  }
}

export const offlineDb = new PharmacyOfflineDB();

export async function saveOfflineCatalogSnapshot(locationId: string, items: any[]): Promise<void> {
  try {
    await offlineDb.catalogSnapshots.put({
      locationId,
      updatedAt: new Date().toISOString(),
      items,
    });
  } catch {
    // IndexedDB unavailable
  }
}

export async function getOfflineCatalogSnapshot(locationId: string): Promise<any[]> {
  try {
    const row = await offlineDb.catalogSnapshots.get(locationId);
    return row?.items ?? [];
  } catch {
    return [];
  }
}

export async function enqueueOfflineSale(
  locationId: string,
  payload: Record<string, unknown>,
): Promise<OfflineOutboxItem> {
  const idempotencyKey = crypto.randomUUID();
  const seq = (await offlineDb.outbox.count()) + 1;
  const offlineReceiptNumber = `OFF-${locationId.slice(0, 4).toUpperCase()}-${String(seq).padStart(5, '0')}`;
  const item: OfflineOutboxItem = {
    idempotencyKey,
    locationId,
    operationType: 'POS_SALE',
    offlineReceiptNumber,
    clientCreatedAt: new Date().toISOString(),
    payload,
    status: 'PENDING',
  };
  await offlineDb.outbox.put(item);
  return item;
}

export async function getPendingOutboxCount(): Promise<number> {
  try {
    return await offlineDb.outbox.where('status').equals('PENDING').count();
  } catch {
    return 0;
  }
}

export async function syncPendingOutbox(deviceId: string) {
  const pending = await offlineDb.outbox
    .where('status')
    .equals('PENDING')
    .sortBy('clientCreatedAt');
  if (pending.length === 0) return { synced: 0, exceptions: 0, failed: 0 };

  const res = await apiRequest<{
    processed: Array<{ idempotencyKey: string; status: string; error?: string }>;
  }>('/api/sync/replay', {
    method: 'POST',
    body: {
      deviceId,
      operations: pending.map((p) => ({
        idempotencyKey: p.idempotencyKey,
        operationType: p.operationType,
        clientCreatedAt: p.clientCreatedAt,
        offlineReceiptNumber: p.offlineReceiptNumber,
        payload: p.payload,
      })),
    },
  });

  let synced = 0;
  let exceptions = 0;
  let failed = 0;

  for (const outcome of res.processed) {
    if (outcome.status === 'APPLIED' || outcome.status === 'ACK_ALREADY_APPLIED') {
      await offlineDb.outbox.update(outcome.idempotencyKey, { status: 'SYNCED' });
      synced += 1;
    } else if (outcome.status === 'APPLIED_WITH_EXCEPTION') {
      await offlineDb.outbox.update(outcome.idempotencyKey, { status: 'SYNCED' });
      exceptions += 1;
    } else {
      await offlineDb.outbox.update(outcome.idempotencyKey, {
        status: 'FAILED',
        lastError: outcome.error,
      });
      failed += 1;
    }
  }

  return { synced, exceptions, failed };
}
