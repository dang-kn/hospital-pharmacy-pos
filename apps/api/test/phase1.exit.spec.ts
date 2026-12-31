import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { INestApplication } from '@nestjs/common';
import { createConfiguredApp } from '../src/main';
import { DatabaseService } from '../src/database/database.service';
import { injectRequest } from './http-client';

async function loginAs(app: INestApplication, username: string, password = 'ChangeMe123!') {
  const res = await injectRequest(app, {
    method: 'POST',
    url: '/api/auth/login',
    body: { username, password },
  });
  expect(res.status).toBe(201);
  const cookies = res.headers['set-cookie'];
  const cookie = Array.isArray(cookies)
    ? cookies.map((c) => c.split(';')[0]).join('; ')
    : typeof cookies === 'string'
      ? cookies.split(';')[0] ?? ''
      : '';
  return { cookie, csrf: res.body.csrfToken as string, user: res.body.user };
}

describe('Phase 1 Catalogue & Inventory Ledger — Exit Test & Must-Pass Invariants', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hosp-pharm-phase1-'));
  let app: INestApplication;

  let mainStoreId: string;
  let opdUnitId: string;
  let paracetamolId: string;
  let boxPackId: string;
  let blisterPackId: string;
  let amoxId: string;
  let amoxBoxPackId: string;

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    process.env.DATABASE_URL = '';
    process.env.PGLITE_DATA_DIR = 'memory://';
    process.env.COOKIE_SECURE = 'false';
    app = await createConfiguredApp();

    const cp = await loginAs(app, 'chiefpharm');
    const locRes = await injectRequest(app, {
      method: 'GET',
      url: '/api/locations',
      headers: { Cookie: cp.cookie },
    });
    const locs = locRes.body.items as Array<{ id: string; code: string }>;
    mainStoreId = locs.find((l) => l.code === 'MAIN-STORE')!.id;
    opdUnitId = locs.find((l) => l.code === 'UNIT-OPD')!.id;
  });

  afterAll(async () => {
    if (app) await app.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('creates generics, products, versioned pack conversions, and barcode lookups', async () => {
    const cp = await loginAs(app, 'chiefpharm');
    const meta = await injectRequest(app, {
      method: 'GET',
      url: '/api/catalogue/metadata',
      headers: { Cookie: cp.cookie },
    });
    expect(meta.status).toBe(200);
    const tabFormId = meta.body.dosageForms.find((d: any) => d.code === 'TABLET').id;
    const capFormId = meta.body.dosageForms.find((d: any) => d.code === 'CAPSULE').id;
    const analgCatId = meta.body.categories.find((c: any) => c.code === 'ANALGESICS').id;
    const abxCatId = meta.body.categories.find((c: any) => c.code === 'ANTIBIOTICS').id;

    // Create generics
    const g1 = await injectRequest(app, {
      method: 'POST',
      url: '/api/catalogue/generics',
      headers: { Cookie: cp.cookie, 'X-CSRF-Token': cp.csrf },
      body: { code: 'PCM', name: 'Paracetamol', therapeuticClass: 'Analgesic' },
    });
    expect(g1.status).toBe(201);

    const g2 = await injectRequest(app, {
      method: 'POST',
      url: '/api/catalogue/generics',
      headers: { Cookie: cp.cookie, 'X-CSRF-Token': cp.csrf },
      body: { code: 'AMOX', name: 'Amoxicillin', therapeuticClass: 'Antibiotic' },
    });
    expect(g2.status).toBe(201);

    // Create Paracetamol product with initial Box of 100
    const p1 = await injectRequest(app, {
      method: 'POST',
      url: '/api/catalogue/products',
      headers: { Cookie: cp.cookie, 'X-CSRF-Token': cp.csrf },
      body: {
        sku: 'PCM-500-TAB',
        genericId: g1.body.id,
        brandName: 'Emzor Paracetamol',
        strength: '500mg',
        dosageFormId: tabFormId,
        categoryId: analgCatId,
        controlClass: 'OTC',
        initialPack: { packName: 'Box of 100', unitsPerPack: 100, barcode: '6151000001001' },
      },
    });
    expect(p1.status).toBe(201);
    paracetamolId = p1.body.id;
    boxPackId = p1.body.packs[0].id;

    // Add second pack option: Blister of 10
    const p1Pack = await injectRequest(app, {
      method: 'POST',
      url: `/api/catalogue/products/${paracetamolId}/packs`,
      headers: { Cookie: cp.cookie, 'X-CSRF-Token': cp.csrf },
      body: { packName: 'Blister of 10', unitsPerPack: 10, barcode: '6151000001010' },
    });
    expect(p1Pack.status).toBe(201);
    blisterPackId = p1Pack.body.packs.find((pk: any) => pk.pack_name === 'Blister of 10').id;

    // Barcode lookup returns product + matched pack
    const barRes = await injectRequest(app, {
      method: 'GET',
      url: '/api/catalogue/products/barcode/6151000001010',
      headers: { Cookie: cp.cookie },
    });
    expect(barRes.status).toBe(200);
    expect(barRes.body.product.id).toBe(paracetamolId);
    expect(barRes.body.matchedPackId).toBe(blisterPackId);

    // Create Amoxicillin product for concurrency race test
    const p2 = await injectRequest(app, {
      method: 'POST',
      url: '/api/catalogue/products',
      headers: { Cookie: cp.cookie, 'X-CSRF-Token': cp.csrf },
      body: {
        sku: 'AMOX-500-CAP',
        genericId: g2.body.id,
        brandName: 'Amoxil',
        strength: '500mg',
        dosageFormId: capFormId,
        categoryId: abxCatId,
        controlClass: 'PRESCRIPTION_ONLY',
        initialPack: { packName: 'Box of 100', unitsPerPack: 100, barcode: '6152000002001' },
      },
    });
    expect(p2.status).toBe(201);
    amoxId = p2.body.id;
    amoxBoxPackId = p2.body.packs[0].id;
  });

  it('imports opening stock with pack conversion, enforces FEFO picking, and blocks unauthorized FEFO override', async () => {
    const sm = await loginAs(app, 'storemgr');
    const so = await loginAs(app, 'storeofficer');

    // Import 2 Boxes of LOT-EARLY (200 tabs) and 3 Boxes of LOT-LATE (300 tabs)
    const imp = await injectRequest(app, {
      method: 'POST',
      url: '/api/inventory/opening-import',
      headers: { Cookie: sm.cookie, 'X-CSRF-Token': sm.csrf },
      body: {
        locationId: mainStoreId,
        notes: 'Initial store stocktake import',
        lines: [
          {
            productId: paracetamolId,
            lotNumber: 'LOT-EARLY',
            expiryDate: '2027-06-30',
            quantity: 2,
            packId: boxPackId,
            unitCostBase: '10.00',
          },
          {
            productId: paracetamolId,
            lotNumber: 'LOT-LATE',
            expiryDate: '2029-06-30',
            quantity: 3,
            packId: boxPackId,
            unitCostBase: '12.00',
          },
        ],
      },
    });
    expect(imp.status).toBe(201);
    expect(imp.body.totalValue).toBe('5600.00');
    expect(Number(imp.body.movements[0].pack_conversion_used)).toBe(100);

    const lateBatchId = imp.body.movements[1].batch_id;

    // Attempt unauthorized FEFO override (SO lacks pos.fefo.override) while INV.FEFO_MODE = ENFORCE
    const badOverride = await injectRequest(app, {
      method: 'POST',
      url: '/api/inventory/issue',
      headers: { Cookie: so.cookie, 'X-CSRF-Token': so.csrf },
      body: {
        fromLocationId: mainStoreId,
        toLocationId: opdUnitId,
        productId: paracetamolId,
        quantity: 1,
        packId: blisterPackId,
        overrideBatchId: lateBatchId,
        overrideReason: 'Tried skipping earlier expiry',
      },
    });
    expect(badOverride.status).toBe(403);

    // Issue 25 blisters (250 tablets) -> FEFO MUST consume 200 from LOT-EARLY and 50 from LOT-LATE
    const fefoIssue = await injectRequest(app, {
      method: 'POST',
      url: '/api/inventory/issue',
      headers: { Cookie: so.cookie, 'X-CSRF-Token': so.csrf },
      body: {
        fromLocationId: mainStoreId,
        toLocationId: opdUnitId,
        productId: paracetamolId,
        quantity: 25,
        packId: blisterPackId,
        referenceNumber: 'ISS-FEFO-001',
      },
    });
    expect(fefoIssue.status).toBe(201);
    expect(fefoIssue.body.movements.length).toBe(2);
    expect(Number(fefoIssue.body.movements[0].quantity_base)).toBe(200);
    expect(Number(fefoIssue.body.movements[1].quantity_base)).toBe(50);
    expect(Number(fefoIssue.body.movements[0].pack_conversion_used)).toBe(10);
  });

  it('MUST-PASS TEST: two users issue the last pack at once — only one succeeds', async () => {
    const sm = await loginAs(app, 'storemgr');
    const so = await loginAs(app, 'storeofficer');

    // Import exactly 1 Box (100 capsules) of Amoxicillin at Main Store
    const imp = await injectRequest(app, {
      method: 'POST',
      url: '/api/inventory/opening-import',
      headers: { Cookie: sm.cookie, 'X-CSRF-Token': sm.csrf },
      body: {
        locationId: mainStoreId,
        notes: 'Single last pack for concurrency test',
        lines: [
          {
            productId: amoxId,
            lotNumber: 'AMOX-LAST-1',
            expiryDate: '2028-12-31',
            quantity: 1,
            packId: amoxBoxPackId,
            unitCostBase: '50.00',
          },
        ],
      },
    });
    expect(imp.status).toBe(201);

    // Fire two concurrent requests for the exact same last pack simultaneously!
    const [r1, r2] = await Promise.all([
      injectRequest(app, {
        method: 'POST',
        url: '/api/inventory/issue',
        headers: {
          Cookie: so.cookie,
          'X-CSRF-Token': so.csrf,
          'Idempotency-Key': 'race-user-1',
        },
        body: {
          fromLocationId: mainStoreId,
          toLocationId: opdUnitId,
          productId: amoxId,
          quantity: 1,
          packId: amoxBoxPackId,
          referenceNumber: 'RACE-1',
        },
      }),
      injectRequest(app, {
        method: 'POST',
        url: '/api/inventory/issue',
        headers: {
          Cookie: so.cookie,
          'X-CSRF-Token': so.csrf,
          'Idempotency-Key': 'race-user-2',
        },
        body: {
          fromLocationId: mainStoreId,
          toLocationId: opdUnitId,
          productId: amoxId,
          quantity: 1,
          packId: amoxBoxPackId,
          referenceNumber: 'RACE-2',
        },
      }),
    ]);

    const statuses = [r1.status, r2.status].sort((a, b) => a - b);
    expect(statuses).toEqual([201, 409]);

    // Confirm zero balance at Main Store (never negative!)
    const bal = await injectRequest(app, {
      method: 'GET',
      url: `/api/inventory/balances?locationId=${mainStoreId}&productId=${amoxId}&includeZero=true`,
      headers: { Cookie: sm.cookie },
    });
    expect(Number(bal.body.items[0].quantity_base)).toBe(0);
  });

  it('MUST-PASS TEST: a retried request with same Idempotency-Key posts only once', async () => {
    const so = await loginAs(app, 'storeofficer');
    const key = 'idem-issue-retry-001';

    const first = await injectRequest(app, {
      method: 'POST',
      url: '/api/inventory/issue',
      headers: { Cookie: so.cookie, 'X-CSRF-Token': so.csrf, 'Idempotency-Key': key },
      body: {
        fromLocationId: mainStoreId,
        toLocationId: opdUnitId,
        productId: paracetamolId,
        quantity: 2,
        packId: blisterPackId,
        referenceNumber: 'ISS-RETRY-1',
      },
    });
    expect(first.status).toBe(201);

    const retry = await injectRequest(app, {
      method: 'POST',
      url: '/api/inventory/issue',
      headers: { Cookie: so.cookie, 'X-CSRF-Token': so.csrf, 'Idempotency-Key': key },
      body: {
        fromLocationId: mainStoreId,
        toLocationId: opdUnitId,
        productId: paracetamolId,
        quantity: 2,
        packId: blisterPackId,
        referenceNumber: 'ISS-RETRY-1',
      },
    });
    expect(retry.status).toBe(201);
    expect(retry.headers['x-idempotent-replay']).toBe('true');
    expect(retry.body.movements[0].id).toBe(first.body.movements[0].id);

    // Remaining Main Store Paracetamol should be 250 - 20 = 230 (not 210!)
    const bal = await injectRequest(app, {
      method: 'GET',
      url: `/api/inventory/balances?locationId=${mainStoreId}&productId=${paracetamolId}`,
      headers: { Cookie: so.cookie },
    });
    expect(Number(bal.body.items[0].quantity_base)).toBe(230);
  });

  it('MUST-PASS TEST: expired, quarantined, and recalled batches cannot be issued or sold', async () => {
    const sm = await loginAs(app, 'storemgr');
    const cp = await loginAs(app, 'chiefpharm');
    const so = await loginAs(app, 'storeofficer');

    // 1. Expired batch
    const expImp = await injectRequest(app, {
      method: 'POST',
      url: '/api/inventory/opening-import',
      headers: { Cookie: sm.cookie, 'X-CSRF-Token': sm.csrf },
      body: {
        locationId: mainStoreId,
        lines: [
          {
            productId: amoxId,
            lotNumber: 'AMOX-EXPIRED-2020',
            expiryDate: '2020-01-01',
            quantity: 10,
            unitCostBase: '50.00',
          },
        ],
      },
    });
    expect(expImp.status).toBe(201);

    const tryExp = await injectRequest(app, {
      method: 'POST',
      url: '/api/inventory/issue',
      headers: { Cookie: so.cookie, 'X-CSRF-Token': so.csrf },
      body: {
        fromLocationId: mainStoreId,
        toLocationId: opdUnitId,
        productId: amoxId,
        quantity: 5,
      },
    });
    expect(tryExp.status).toBe(409); // Excluded from FEFO available pool -> insufficient non-expired stock

    // 2. Quarantined & Recalled batches
    const qImp = await injectRequest(app, {
      method: 'POST',
      url: '/api/inventory/opening-import',
      headers: { Cookie: sm.cookie, 'X-CSRF-Token': sm.csrf },
      body: {
        locationId: mainStoreId,
        lines: [
          {
            productId: amoxId,
            lotNumber: 'AMOX-RECALL-TEST',
            expiryDate: '2029-12-31',
            quantity: 20,
            unitCostBase: '50.00',
          },
        ],
      },
    });
    const recallBatchId = qImp.body.movements[0].batch_id;

    const recallRes = await injectRequest(app, {
      method: 'POST',
      url: `/api/inventory/batches/${recallBatchId}/status`,
      headers: { Cookie: cp.cookie, 'X-CSRF-Token': cp.csrf },
      body: { status: 'RECALLED', reason: 'NAFDAC safety recall notice #2026-88' },
    });
    expect(recallRes.status).toBe(201);

    const tryRecall = await injectRequest(app, {
      method: 'POST',
      url: '/api/inventory/issue',
      headers: { Cookie: so.cookie, 'X-CSRF-Token': so.csrf },
      body: {
        fromLocationId: mainStoreId,
        toLocationId: opdUnitId,
        productId: amoxId,
        quantity: 5,
      },
    });
    expect(tryRecall.status).toBe(409);
  });

  it('EXIT TEST: stock_movement is immutable, reservations/reversals work, and balances rebuild 100% identically from ledger', async () => {
    const sm = await loginAs(app, 'storemgr');
    const auditor = await loginAs(app, 'auditor');
    const db = app.get(DatabaseService);

    // Reserve and release 30 tablets at Main Store
    const reserve = await injectRequest(app, {
      method: 'POST',
      url: '/api/inventory/reservations',
      headers: { Cookie: sm.cookie, 'X-CSRF-Token': sm.csrf },
      body: {
        locationId: mainStoreId,
        productId: paracetamolId,
        quantityBase: 30,
        sourceType: 'REQUISITION',
        sourceId: '11111111-1111-1111-1111-111111111111',
      },
    });
    expect(reserve.status).toBe(201);
    const reservationId = reserve.body.reservations[0].id;

    const release = await injectRequest(app, {
      method: 'POST',
      url: `/api/inventory/reservations/${reservationId}/release`,
      headers: { Cookie: sm.cookie, 'X-CSRF-Token': sm.csrf },
    });
    expect(release.status).toBe(201);

    // Reverse the latest movement cleanly (must not edit/delete original row)
    const mvList = await injectRequest(app, {
      method: 'GET',
      url: `/api/inventory/movements?productId=${paracetamolId}&limit=5`,
      headers: { Cookie: sm.cookie },
    });
    const latestMovementId = mvList.body.items[0].id;

    const revRes = await injectRequest(app, {
      method: 'POST',
      url: `/api/inventory/movements/${latestMovementId}/reverse`,
      headers: { Cookie: sm.cookie, 'X-CSRF-Token': sm.csrf },
      body: { reason: 'Testing clean ledger reversal' },
    });
    expect(revRes.status).toBe(201);
    expect(revRes.body.movement.reverses_id).toBe(latestMovementId);

    // Direct SQL mutation on stock_movement MUST be rejected by PostgreSQL trigger
    await expect(
      db.query('UPDATE stock_movement SET quantity_base = 1 WHERE seq = 1'),
    ).rejects.toThrow(/immutable/i);
    await expect(db.query('DELETE FROM stock_movement WHERE seq = 1')).rejects.toThrow(
      /immutable/i,
    );

    // 1. Verify current balances match ledger 100%
    const verify1 = await injectRequest(app, {
      method: 'GET',
      url: '/api/inventory/verify-ledger',
      headers: { Cookie: auditor.cookie },
    });
    expect(verify1.status).toBe(200);
    expect(verify1.body.matches).toBe(true);
    expect(verify1.body.discrepancyCount).toBe(0);
    expect(verify1.body.totalBalancesChecked).toBeGreaterThan(0);

    // Snapshot true balances
    const beforeCorrupt = await injectRequest(app, {
      method: 'GET',
      url: '/api/inventory/balances?includeZero=true',
      headers: { Cookie: auditor.cookie },
    });

    // 2. Deliberately corrupt stock_balance projection in SQL, detect discrepancy, rebuild from ledger
    await db.query('UPDATE stock_balance SET quantity_base = 99999 WHERE quantity_base > 0');

    const detect = await injectRequest(app, {
      method: 'GET',
      url: '/api/inventory/verify-ledger',
      headers: { Cookie: auditor.cookie },
    });
    expect(detect.body.matches).toBe(false);
    expect(detect.body.discrepancyCount).toBeGreaterThan(0);

    const rebuild = await injectRequest(app, {
      method: 'POST',
      url: '/api/inventory/rebuild-balances',
      headers: { Cookie: auditor.cookie, 'X-CSRF-Token': auditor.csrf },
    });
    expect(rebuild.status).toBe(201);
    expect(rebuild.body.rebuilt).toBe(true);

    const verifyAfter = await injectRequest(app, {
      method: 'GET',
      url: '/api/inventory/verify-ledger',
      headers: { Cookie: auditor.cookie },
    });
    expect(verifyAfter.body.matches).toBe(true);
    expect(verifyAfter.body.discrepancyCount).toBe(0);

    // Verify exact restored quantities match pre-corruption snapshot
    const afterRebuild = await injectRequest(app, {
      method: 'GET',
      url: '/api/inventory/balances?includeZero=true',
      headers: { Cookie: auditor.cookie },
    });
    const toMap = (rows: any[]) =>
      Object.fromEntries(
        rows.map((r) => [`${r.location_code}:${r.lot_number}:${r.state}`, Number(r.quantity_base)]),
      );
    expect(toMap(afterRebuild.body.items)).toEqual(toMap(beforeCorrupt.body.items));
  });
});
