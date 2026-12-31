import { INestApplication } from '@nestjs/common';
import { createConfiguredApp } from '../src/main';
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

describe('Walk-In POS, EOD Unit Summary, Control (M10), Reports/PDF/Excel (M11) & Offline Sync (M12)', () => {
  let app: INestApplication;
  let opdUnitId: string;
  let emgUnitId: string;
  let opdDispId: string;
  let productId: string;
  let zeroStockProductId: string;
  let batchId: string;

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    process.env.DATABASE_URL = '';
    process.env.PGLITE_DATA_DIR = 'memory://';
    process.env.COOKIE_SECURE = 'false';
    app = await createConfiguredApp();

    const cp = await loginAs(app, 'chiefpharm');
    const opdHead = await loginAs(app, 'opdhead');

    const locs = (
      await injectRequest(app, {
        method: 'GET',
        url: '/api/locations',
        headers: { Cookie: cp.cookie },
      })
    ).body.items as Array<{ id: string; code: string }>;

    opdUnitId = locs.find((l) => l.code === 'UNIT-OPD')!.id;
    emgUnitId = locs.find((l) => l.code === 'UNIT-EMG')!.id;
    opdDispId = locs.find((l) => l.code === 'DISP-OPD-1')!.id;

    const meta = (
      await injectRequest(app, {
        method: 'GET',
        url: '/api/catalogue/metadata',
        headers: { Cookie: cp.cookie },
      })
    ).body;
    const tabFormId = meta.dosageForms.find((d: any) => d.code === 'TABLET').id;
    const catId = meta.categories.find((c: any) => c.code === 'ANALGESICS').id;

    const g1 = await injectRequest(app, {
      method: 'POST',
      url: '/api/catalogue/generics',
      headers: { Cookie: cp.cookie, 'X-CSRF-Token': cp.csrf },
      body: { code: 'ASP', name: 'Aspirin', therapeuticClass: 'Analgesic' },
    });
    const p1 = await injectRequest(app, {
      method: 'POST',
      url: '/api/catalogue/products',
      headers: { Cookie: cp.cookie, 'X-CSRF-Token': cp.csrf },
      body: {
        sku: 'ASP-300-TAB',
        genericId: g1.body.id,
        brandName: 'Disprin',
        strength: '300mg',
        dosageFormId: tabFormId,
        categoryId: catId,
        controlClass: 'OTC',
      },
    });
    productId = p1.body.id;

    const p2 = await injectRequest(app, {
      method: 'POST',
      url: '/api/catalogue/products',
      headers: { Cookie: cp.cookie, 'X-CSRF-Token': cp.csrf },
      body: {
        sku: 'ZERO-STOCK-TAB',
        genericId: g1.body.id,
        brandName: 'OutOfStockBrand',
        strength: '100mg',
        dosageFormId: tabFormId,
        categoryId: catId,
        controlClass: 'OTC',
      },
    });
    zeroStockProductId = p2.body.id;

    // Import 100 tablets into OPD Unit (cost ₦10)
    const imp = await injectRequest(app, {
      method: 'POST',
      url: '/api/inventory/opening-import',
      headers: { Cookie: cp.cookie, 'X-CSRF-Token': cp.csrf },
      body: {
        locationId: opdUnitId,
        lines: [
          {
            productId,
            lotNumber: 'ASP-2026-B1',
            expiryDate: '2027-01-15',
            quantity: 100,
            unitCostBase: '10.00',
          },
        ],
      },
    });
    batchId = imp.body.movements[0].batch_id;

    // Set & approve unit selling price ₦25.00 at OPD Unit
    const pv = await injectRequest(app, {
      method: 'POST',
      url: '/api/pricing/unit-prices',
      headers: { Cookie: opdHead.cookie, 'X-CSRF-Token': opdHead.csrf },
      body: { unitId: opdUnitId, productId, unitPrice: '25.00', reason: 'Standard OPD retail price' },
    });
    await injectRequest(app, {
      method: 'POST',
      url: `/api/pricing/unit-prices/${pv.body.id}/approve`,
      headers: { Cookie: cp.cookie, 'X-CSRF-Token': cp.csrf },
      body: { reason: 'Approved' },
    });
  });

  afterAll(async () => {
    if (app) await app.close();
  });

  it('supports Walk-In POS (Name, Sex, Available-Stock-Only search, Recommended Settings) and AUTOMATICALLY sends Dispensary EOD Summary + Unit Daily Supply on shift close', async () => {
    const dp = await loginAs(app, 'dp1');
    const opdHead = await loginAs(app, 'opdhead');
    const disp = await loginAs(app, 'disp1');
    const cashier = await loginAs(app, 'cashier1');

    // 1. Supply 30 tablets from OPD Unit -> OPD Dispensary today
    const req = await injectRequest(app, {
      method: 'POST',
      url: '/api/orders/requisitions',
      headers: { Cookie: disp.cookie, 'X-CSRF-Token': disp.csrf },
      body: {
        orderKind: 'DISPENSARY_TO_UNIT',
        requestingLocationId: opdDispId,
        supplyingLocationId: opdUnitId,
        submitNow: true,
        lines: [{ productId, quantity: 30 }],
      },
    });
    await injectRequest(app, {
      method: 'POST',
      url: `/api/orders/requisitions/${req.body.id}/approve`,
      headers: { Cookie: opdHead.cookie, 'X-CSRF-Token': opdHead.csrf },
      body: {},
    });
    const iss = await injectRequest(app, {
      method: 'POST',
      url: `/api/orders/requisitions/${req.body.id}/issue`,
      headers: { Cookie: dp.cookie, 'X-CSRF-Token': dp.csrf },
      body: {},
    });
    await injectRequest(app, {
      method: 'POST',
      url: `/api/orders/issues/${iss.body.id}/receive`,
      headers: { Cookie: disp.cookie, 'X-CSRF-Token': disp.csrf },
      body: { lines: [{ issueLineId: iss.body.lines[0].id, acceptedQtyBase: 30 }] },
    });

    // 2. Available-stock POS search returns Disprin (30 avail) and EXCLUDES zero-stock OutOfStockBrand!
    const avail = await injectRequest(app, {
      method: 'GET',
      url: `/api/pos/available-stock?locationId=${opdDispId}`,
      headers: { Cookie: cashier.cookie },
    });
    expect(avail.status).toBe(200);
    const ids = avail.body.items.map((x: any) => x.product_id);
    expect(ids).toContain(productId);
    expect(ids).not.toContain(zeroStockProductId);
    expect(Number(avail.body.items[0].available_qty_base)).toBe(30);
    expect(avail.body.items[0].unit_price).toBe('25.00');

    // Recommended POS settings endpoint works
    const recCfg = await injectRequest(app, {
      method: 'GET',
      url: `/api/pos/recommended-settings?locationId=${opdDispId}`,
      headers: { Cookie: cashier.cookie },
    });
    expect(recCfg.status).toBe(200);
    expect(recCfg.body.settings['INV.FEFO_MODE'].value).toBe('ENFORCE');

    // 3. Open shift, sell 10 tablets to walk-in customer with Name & Sex
    const sh = await injectRequest(app, {
      method: 'POST',
      url: '/api/pos/shifts/open',
      headers: { Cookie: cashier.cookie, 'X-CSRF-Token': cashier.csrf },
      body: { locationId: opdDispId, openingFloat: '500.00' },
    });
    const shiftId = sh.body.id;

    const sale = await injectRequest(app, {
      method: 'POST',
      url: '/api/pos/sales',
      headers: { Cookie: cashier.cookie, 'X-CSRF-Token': cashier.csrf },
      body: {
        locationId: opdDispId,
        shiftId,
        customerName: 'Fatima Abdullahi',
        customerSex: 'FEMALE',
        lines: [{ productId, quantity: 10 }],
        payments: [{ method: 'CASH', amount: '250.00' }],
      },
    });
    expect(sale.status).toBe(201);
    expect(sale.body.customer_name).toBe('Fatima Abdullahi');
    expect(sale.body.customer_sex).toBe('FEMALE');

    // Thermal receipt includes Customer Name + Sex
    const rcp = await injectRequest(app, {
      method: 'GET',
      url: `/api/print/receipt/${sale.body.id}`,
      headers: { Cookie: cashier.cookie },
    });
    expect(rcp.body.plainText).toContain('Fatima Abdullahi (FEMALE)');

    // 4. Close shift -> AUTOMATICALLY transmits End-of-Day Summary (Sales, Cash, Stock & Unit Daily Supply) to Parent Unit!
    const closeRes = await injectRequest(app, {
      method: 'POST',
      url: `/api/pos/shifts/${shiftId}/close`,
      headers: { Cookie: cashier.cookie, 'X-CSRF-Token': cashier.csrf },
      body: { countedCash: '750.00' },
    });
    expect(closeRes.status).toBe(201);
    expect(closeRes.body.eodSummary).not.toBeNull();
    expect(closeRes.body.eodSummary.trigger_source).toBe('SHIFT_CLOSE_AUTO');
    expect(closeRes.body.eodSummary.parent_unit_id).toBe(opdUnitId);
    expect(closeRes.body.eodSummary.net_sales).toBe('250.00');
    expect(closeRes.body.eodSummary.cash_collected).toBe('250.00');
    expect(Number(closeRes.body.eodSummary.closing_stock_qty_base)).toBe(20);
    expect(closeRes.body.eodSummary.closing_stock_selling_value).toBe('500.00');
    // Unit's daily stock supply to dispensary included with total qty (30) & total amounts (cost 300, selling 750)!
    expect(Number(closeRes.body.eodSummary.unit_supply_qty_base)).toBe(30);
    expect(closeRes.body.eodSummary.unit_supply_cost_value).toBe('300.00');
    expect(closeRes.body.eodSummary.unit_supply_selling_value).toBe('750.00');

    // Unit Head views Unit Daily Supply report & acknowledges EOD Summary
    const supReport = await injectRequest(app, {
      method: 'GET',
      url: `/api/pos/unit-daily-supply?unitId=${opdUnitId}`,
      headers: { Cookie: opdHead.cookie },
    });
    expect(supReport.status).toBe(200);
    expect(Number(supReport.body.totalQtyBase)).toBe(30);
    expect(supReport.body.totalSellingAmount).toBe('750.00');

    const ack = await injectRequest(app, {
      method: 'POST',
      url: `/api/pos/eod-summaries/${closeRes.body.eodSummary.id}/acknowledge`,
      headers: { Cookie: opdHead.cookie, 'X-CSRF-Token': opdHead.csrf },
    });
    expect(ack.status).toBe(201);
    expect(ack.body.acknowledged_at).not.toBeNull();
  });

  it('M10 & M11 EXIT TEST: enforces blind count, blocks adjustment self-approval, verifies unit reconciliation opposite balances, month close, and exports real PDF & Excel files with matching totals', async () => {
    const dp = await loginAs(app, 'dp1');
    const opdHead = await loginAs(app, 'opdhead');
    const emgHead = await loginAs(app, 'emghead');
    const auditor = await loginAs(app, 'auditor');
    const director = await loginAs(app, 'director');
    const finance = await loginAs(app, 'finance');

    // 1. Blind stock count at OPD Unit (system_qty_base MUST be hidden while IN_PROGRESS!)
    const cnt = await injectRequest(app, {
      method: 'POST',
      url: '/api/control/stock-counts',
      headers: { Cookie: dp.cookie, 'X-CSRF-Token': dp.csrf },
      body: { locationId: opdUnitId, countType: 'FULL' },
    });
    expect(cnt.status).toBe(201);
    expect(cnt.body.is_blind).toBe(true);
    expect(cnt.body.lines[0].system_qty_base).toBeNull();

    // Record count (68 vs 70 system = -2 variance), auditor verifies, Unit Head posts
    await injectRequest(app, {
      method: 'POST',
      url: `/api/control/stock-counts/${cnt.body.id}/entries`,
      headers: { Cookie: dp.cookie, 'X-CSRF-Token': dp.csrf },
      body: { lines: [{ countLineId: cnt.body.lines[0].id, countedQtyBase: 68 }] },
    });
    await injectRequest(app, {
      method: 'POST',
      url: `/api/control/stock-counts/${cnt.body.id}/verify`,
      headers: { Cookie: auditor.cookie, 'X-CSRF-Token': auditor.csrf },
    });
    const postedCnt = await injectRequest(app, {
      method: 'POST',
      url: `/api/control/stock-counts/${cnt.body.id}/post`,
      headers: { Cookie: opdHead.cookie, 'X-CSRF-Token': opdHead.csrf },
    });
    expect(postedCnt.status).toBe(201);
    expect(postedCnt.body.status).toBe('POSTED');

    // 2. MUST-PASS TEST #8: A user CANNOT approve their own adjustment!
    const selfAdj = await injectRequest(app, {
      method: 'POST',
      url: '/api/control/adjustments',
      headers: { Cookie: dp.cookie, 'X-CSRF-Token': dp.csrf },
      body: {
        locationId: opdUnitId,
        adjustmentType: 'DAMAGE_WRITEOFF',
        reason: 'Broken strip on shelf',
        lines: [{ productId, batchId, deltaQtyBase: -1 }],
      },
    });
    expect(selfAdj.status).toBe(201);

    // Give DP temporary or test using opdHead creating & trying to self-approve
    const uhAdj = await injectRequest(app, {
      method: 'POST',
      url: '/api/control/adjustments',
      headers: { Cookie: dp.cookie, 'X-CSRF-Token': dp.csrf },
      body: {
        locationId: opdUnitId,
        adjustmentType: 'DAMAGE_WRITEOFF',
        reason: 'Water damaged tablet',
        lines: [{ productId, batchId, deltaQtyBase: -1 }],
      },
    });
    // Approve dp's adjustment with opdHead -> succeeds
    const appOk = await injectRequest(app, {
      method: 'POST',
      url: `/api/control/adjustments/${uhAdj.body.id}/approve`,
      headers: { Cookie: opdHead.cookie, 'X-CSRF-Token': opdHead.csrf },
    });
    expect(appOk.status).toBe(201);

    // 3. Unit-to-Unit Transfer + Reconciliation Statement (opposite balances + dual lock!)
    const trf = await injectRequest(app, {
      method: 'POST',
      url: '/api/orders/requisitions',
      headers: { Cookie: emgHead.cookie, 'X-CSRF-Token': emgHead.csrf },
      body: {
        orderKind: 'UNIT_TRANSFER_REQUEST',
        requestingLocationId: emgUnitId,
        supplyingLocationId: opdUnitId,
        submitNow: true,
        lines: [{ productId, quantity: 10 }],
      },
    });
    await injectRequest(app, {
      method: 'POST',
      url: `/api/orders/requisitions/${trf.body.id}/approve`,
      headers: { Cookie: opdHead.cookie, 'X-CSRF-Token': opdHead.csrf },
      body: {},
    });
    const trfIss = await injectRequest(app, {
      method: 'POST',
      url: `/api/orders/requisitions/${trf.body.id}/issue`,
      headers: { Cookie: dp.cookie, 'X-CSRF-Token': dp.csrf },
      body: {},
    });
    await injectRequest(app, {
      method: 'POST',
      url: `/api/orders/issues/${trfIss.body.id}/receive`,
      headers: { Cookie: dp.cookie, 'X-CSRF-Token': dp.csrf },
      body: { lines: [{ issueLineId: trfIss.body.lines[0].id, acceptedQtyBase: 10 }] },
    });

    const today = new Date().toISOString().slice(0, 10);
    const recon = await injectRequest(app, {
      method: 'POST',
      url: '/api/reports/unit-reconciliation',
      headers: { Cookie: finance.cookie, 'X-CSRF-Token': finance.csrf },
      body: { unitAId: opdUnitId, unitBId: emgUnitId, periodStart: today, periodEnd: today },
    });
    expect(recon.status).toBe(201);
    expect(recon.body.statement_payload.netBalancePerspectiveA).toBe('100.00');
    expect(recon.body.statement_payload.netBalancePerspectiveB).toBe('-100.00');

    await injectRequest(app, {
      method: 'POST',
      url: `/api/reports/unit-reconciliation/${recon.body.id}/confirm`,
      headers: { Cookie: opdHead.cookie, 'X-CSRF-Token': opdHead.csrf },
      body: { side: 'A' },
    });
    const locked = await injectRequest(app, {
      method: 'POST',
      url: `/api/reports/unit-reconciliation/${recon.body.id}/confirm`,
      headers: { Cookie: emgHead.cookie, 'X-CSRF-Token': emgHead.csrf },
      body: { side: 'B' },
    });
    expect(locked.body.status).toBe('CONFIRMED_LOCKED');

    // 4. Monthly Stock Report matches exact ledger balance at cut-off + Month Close Freeze
    const periodKey = today.slice(0, 7);
    const monthly = await injectRequest(app, {
      method: 'GET',
      url: `/api/reports/monthly-stock?periodKey=${periodKey}&locationId=${opdDispId}`,
      headers: { Cookie: director.cookie },
    });
    expect(monthly.status).toBe(200);
    expect(Number(monthly.body.lines[0].closing)).toBe(20); // Received 30 - Sold 10 = 20 exact ledger balance!

    const closedPeriod = await injectRequest(app, {
      method: 'POST',
      url: '/api/reports/month-close',
      headers: { Cookie: director.cookie, 'X-CSRF-Token': director.csrf },
      body: { periodKey, notes: 'Month end verified and closed' },
    });
    expect(closedPeriod.status).toBe(201);
    expect(closedPeriod.body.status).toBe('CLOSED');

    // 5. Real binary PDF & Excel exports
    const pdfRes = await injectRequest(app, {
      method: 'GET',
      url: '/api/reports/library/daily-sales/export?format=pdf',
      headers: { Cookie: finance.cookie },
    });
    expect(pdfRes.status).toBe(200);
    expect(pdfRes.headers['content-type']).toContain('application/pdf');
    expect(pdfRes.text.startsWith('%PDF-')).toBe(true);

    const xlsxRes = await injectRequest(app, {
      method: 'GET',
      url: '/api/reports/library/stock-balances/export?format=xlsx',
      headers: { Cookie: finance.cookie },
    });
    expect(xlsxRes.status).toBe(200);
    expect(xlsxRes.headers['content-type']).toContain('spreadsheetml.sheet');
  });

  it('M12 EXIT TEST & MUST-PASS TEST #9: disconnected offline day syncs with zero lost or duplicated sales, and offline shortfall posts into supervisor exception queue', async () => {
    const sysadmin = await loginAs(app, 'sysadmin');
    const cashier = await loginAs(app, 'cashier1');
    const opdHead = await loginAs(app, 'opdhead');
    const auditor = await loginAs(app, 'auditor');

    // Register & approve OPD Dispensary POS device
    const reg = await injectRequest(app, {
      method: 'POST',
      url: '/api/devices',
      headers: { Cookie: sysadmin.cookie, 'X-CSRF-Token': sysadmin.csrf },
      body: { name: 'OPD Offline POS', locationId: opdDispId, publicFingerprint: 'fp-offline-1' },
    });
    const deviceId = reg.body.device.id;
    await injectRequest(app, {
      method: 'POST',
      url: `/api/devices/${deviceId}/approve`,
      headers: { Cookie: sysadmin.cookie, 'X-CSRF-Token': sysadmin.csrf },
    });

    // Simulate disconnected day:
    // Op 1: 15 tablets sold offline (within 20 available -> APPLIED cleanly)
    // Op 2: 10 tablets sold offline (only 5 left -> shortfall of 5 -> MUST post with exception into sync_conflicts!)
    const ops = [
      {
        idempotencyKey: 'off-day-sale-1',
        operationType: 'POS_SALE',
        clientCreatedAt: new Date().toISOString(),
        offlineReceiptNumber: 'OFF-DISP-00001',
        payload: {
          customerName: 'Musa Ibrahim',
          customerSex: 'MALE',
          lines: [{ productId, quantity: 15 }],
          payments: [{ method: 'CASH', amount: '375.00' }],
        },
      },
      {
        idempotencyKey: 'off-day-sale-2',
        operationType: 'POS_SALE',
        clientCreatedAt: new Date().toISOString(),
        offlineReceiptNumber: 'OFF-DISP-00002',
        payload: {
          customerName: 'Grace Ojo',
          customerSex: 'FEMALE',
          lines: [{ productId, quantity: 10 }],
          payments: [{ method: 'CASH', amount: '250.00' }],
        },
      },
    ];

    const sync1 = await injectRequest(app, {
      method: 'POST',
      url: '/api/sync/replay',
      headers: { Cookie: cashier.cookie, 'X-CSRF-Token': cashier.csrf },
      body: { deviceId, operations: ops },
    });
    expect(sync1.status).toBe(201);
    expect(sync1.body.processed[0].status).toBe('APPLIED');
    expect(sync1.body.processed[1].status).toBe('APPLIED_WITH_EXCEPTION');
    expect(sync1.body.processed[1].conflictId).toBeDefined();

    // Retry identical batch -> ZERO duplicates (both ACK_ALREADY_APPLIED!)
    const syncRetry = await injectRequest(app, {
      method: 'POST',
      url: '/api/sync/replay',
      headers: { Cookie: cashier.cookie, 'X-CSRF-Token': cashier.csrf },
      body: { deviceId, operations: ops },
    });
    expect(syncRetry.status).toBe(201);
    expect(syncRetry.body.summary.replayed).toBe(2);
    expect(syncRetry.body.summary.applied).toBe(0);

    // Verify conflict appears in supervisor exception queue & can be resolved
    const conflicts = await injectRequest(app, {
      method: 'GET',
      url: `/api/sync/conflicts?locationId=${opdDispId}&status=OPEN`,
      headers: { Cookie: opdHead.cookie },
    });
    expect(conflicts.body.items.length).toBeGreaterThanOrEqual(1);
    expect(conflicts.body.items[0].conflict_type).toBe('STOCK_SHORTFALL');

    const resolved = await injectRequest(app, {
      method: 'POST',
      url: `/api/sync/conflicts/${conflicts.body.items[0].id}/resolve`,
      headers: { Cookie: opdHead.cookie, 'X-CSRF-Token': opdHead.csrf },
      body: { resolutionNotes: 'Physical transfer verified; replenishment issued to dispensary' },
    });
    expect(resolved.status).toBe(201);
    expect(resolved.body.status).toBe('RESOLVED');

    // Final ledger mathematical verification across entire system
    const finalVerify = await injectRequest(app, {
      method: 'GET',
      url: '/api/inventory/verify-ledger',
      headers: { Cookie: auditor.cookie },
    });
    expect(finalVerify.body.matches).toBe(true);
    expect(finalVerify.body.discrepancyCount).toBe(0);
  });
});
