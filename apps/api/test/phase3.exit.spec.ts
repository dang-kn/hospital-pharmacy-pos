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

describe('Phase 3 Pricing & POS / Finance — Exit Test & Must-Pass Invariants', () => {
  let app: INestApplication;
  let opdUnitId: string;
  let opdDispId: string;
  let productId: string;

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    process.env.DATABASE_URL = '';
    process.env.PGLITE_DATA_DIR = 'memory://';
    process.env.COOKIE_SECURE = 'false';
    app = await createConfiguredApp();

    const cp = await loginAs(app, 'chiefpharm');
    const locs = (
      await injectRequest(app, {
        method: 'GET',
        url: '/api/locations',
        headers: { Cookie: cp.cookie },
      })
    ).body.items as Array<{ id: string; code: string }>;

    opdUnitId = locs.find((l) => l.code === 'UNIT-OPD')!.id;
    opdDispId = locs.find((l) => l.code === 'DISP-OPD-1')!.id;

    // Create OTC product & stock OPD Dispensary with 50 tablets at cost ₦15.00
    const meta = (
      await injectRequest(app, {
        method: 'GET',
        url: '/api/catalogue/metadata',
        headers: { Cookie: cp.cookie },
      })
    ).body;
    const tabFormId = meta.dosageForms.find((d: any) => d.code === 'TABLET').id;
    const catId = meta.categories.find((c: any) => c.code === 'ANALGESICS').id;

    const gen = await injectRequest(app, {
      method: 'POST',
      url: '/api/catalogue/generics',
      headers: { Cookie: cp.cookie, 'X-CSRF-Token': cp.csrf },
      body: { code: 'IBU', name: 'Ibuprofen', therapeuticClass: 'NSAID' },
    });
    const prod = await injectRequest(app, {
      method: 'POST',
      url: '/api/catalogue/products',
      headers: { Cookie: cp.cookie, 'X-CSRF-Token': cp.csrf },
      body: {
        sku: 'IBU-400-TAB',
        genericId: gen.body.id,
        brandName: 'Brufen',
        strength: '400mg',
        dosageFormId: tabFormId,
        categoryId: catId,
        controlClass: 'OTC',
      },
    });
    productId = prod.body.id;

    const imp = await injectRequest(app, {
      method: 'POST',
      url: '/api/inventory/opening-import',
      headers: { Cookie: cp.cookie, 'X-CSRF-Token': cp.csrf },
      body: {
        locationId: opdDispId,
        lines: [
          {
            productId,
            lotNumber: 'IBU-LOT-2026',
            expiryDate: '2028-11-30',
            quantity: 50,
            unitCostBase: '15.00',
          },
        ],
      },
    });
    expect(imp.status).toBe(201);
  });

  afterAll(async () => {
    if (app) await app.close();
  });

  it('MUST-PASS TESTS: blocks unpriced sales, blocks dispensary price tampering via API, preserves historical sale price on price change, and enforces sale immutability', async () => {
    const cashier = await loginAs(app, 'cashier1');
    const opdHead = await loginAs(app, 'opdhead');
    const cp = await loginAs(app, 'chiefpharm');
    const finance = await loginAs(app, 'finance');
    const auditor = await loginAs(app, 'auditor');
    const db = app.get(DatabaseService);

    // 1. Cashier opens shift with ₦1,000.00 float
    const shift = await injectRequest(app, {
      method: 'POST',
      url: '/api/pos/shifts/open',
      headers: { Cookie: cashier.cookie, 'X-CSRF-Token': cashier.csrf },
      body: { locationId: opdDispId, openingFloat: '1000.00' },
    });
    expect(shift.status).toBe(201);
    const shiftId = shift.body.id;

    // 2. UD-07: Product with no active unit price cannot be sold & error names parent unit
    const unpriced = await injectRequest(app, {
      method: 'POST',
      url: '/api/pos/sales',
      headers: { Cookie: cashier.cookie, 'X-CSRF-Token': cashier.csrf },
      body: {
        locationId: opdDispId,
        shiftId,
        lines: [{ productId, quantity: 2 }],
        payments: [{ method: 'CASH', amount: '50.00' }],
      },
    });
    expect(unpriced.status).toBe(400);
    expect(unpriced.body.message).toMatch(/Outpatient Pharmacy Unit/i);

    // 3. MUST-PASS TEST #3: Cashier cannot set unit price OR tamper with price in POS API
    const cashierSetPrice = await injectRequest(app, {
      method: 'POST',
      url: '/api/pricing/unit-prices',
      headers: { Cookie: cashier.cookie, 'X-CSRF-Token': cashier.csrf },
      body: { unitId: opdUnitId, productId, unitPrice: '5.00', reason: 'Unauthorized' },
    });
    expect(cashierSetPrice.status).toBe(403);

    const tamperSale = await injectRequest(app, {
      method: 'POST',
      url: '/api/pos/sales',
      headers: { Cookie: cashier.cookie, 'X-CSRF-Token': cashier.csrf },
      body: {
        locationId: opdDispId,
        shiftId,
        lines: [{ productId, quantity: 2, unitPrice: '1.00' }],
        payments: [{ method: 'CASH', amount: '2.00' }],
      },
    });
    expect(tamperSale.status).toBe(403);

    // 4. OPD Unit Head proposes ₦25.00 -> Chief Pharmacist approves -> ACTIVE v1
    const pv1 = await injectRequest(app, {
      method: 'POST',
      url: '/api/pricing/unit-prices',
      headers: { Cookie: opdHead.cookie, 'X-CSRF-Token': opdHead.csrf },
      body: { unitId: opdUnitId, productId, unitPrice: '25.00', reason: 'Initial OPD retail tariff' },
    });
    expect(pv1.status).toBe(201);
    expect(pv1.body.status).toBe('PENDING_APPROVAL');

    const pv1App = await injectRequest(app, {
      method: 'POST',
      url: `/api/pricing/unit-prices/${pv1.body.id}/approve`,
      headers: { Cookie: cp.cookie, 'X-CSRF-Token': cp.csrf },
      body: { reason: 'Approved initial tariff' },
    });
    expect(pv1App.status).toBe(201);
    expect(pv1App.body.status).toBe('ACTIVE');

    // 5. Sale #1: 10 tablets at ₦25.00 = ₦250.00 (Tendered ₦300.00 CASH -> Change ₦50.00)
    const sale1 = await injectRequest(app, {
      method: 'POST',
      url: '/api/pos/sales',
      headers: { Cookie: cashier.cookie, 'X-CSRF-Token': cashier.csrf },
      body: {
        locationId: opdDispId,
        shiftId,
        customerName: 'Aisha Mohammed',
        lines: [{ productId, quantity: 10 }],
        payments: [{ method: 'CASH', amount: '300.00' }],
      },
    });
    expect(sale1.status).toBe(201);
    expect(sale1.body.total_amount).toBe('250.00');
    expect(sale1.body.change_amount).toBe('50.00');

    // Print receipt & verify DUPLICATE on reprint
    const rec1 = await injectRequest(app, {
      method: 'GET',
      url: `/api/print/receipt/${sale1.body.id}`,
      headers: { Cookie: cashier.cookie },
    });
    expect(rec1.status).toBe(200);
    expect(rec1.body.isDuplicate).toBe(false);
    expect(rec1.body.plainText).toContain('TOTAL NGN:');

    const rec1Dup = await injectRequest(app, {
      method: 'GET',
      url: `/api/print/receipt/${sale1.body.id}`,
      headers: { Cookie: cashier.cookie },
    });
    expect(rec1Dup.body.isDuplicate).toBe(true);
    expect(rec1Dup.body.plainText).toContain('DUPLICATE RECEIPT #2');

    // 6. MUST-PASS TEST #4: Unit changes price to ₦30.00 -> past Sale #1 keeps ₦25.00!
    const pv2 = await injectRequest(app, {
      method: 'POST',
      url: '/api/pricing/unit-prices',
      headers: { Cookie: opdHead.cookie, 'X-CSRF-Token': opdHead.csrf },
      body: { unitId: opdUnitId, productId, unitPrice: '30.00', reason: 'Updated cost revision' },
    });
    await injectRequest(app, {
      method: 'POST',
      url: `/api/pricing/unit-prices/${pv2.body.id}/approve`,
      headers: { Cookie: cp.cookie, 'X-CSRF-Token': cp.csrf },
      body: { reason: 'Approved tariff update' },
    });

    // Re-read Sale #1 -> MUST still be ₦25.00 / ₦250.00!
    const sale1After = await injectRequest(app, {
      method: 'GET',
      url: `/api/pos/sales/${sale1.body.id}`,
      headers: { Cookie: cashier.cookie },
    });
    expect(sale1After.body.total_amount).toBe('250.00');
    expect(sale1After.body.lines[0].unit_price).toBe('25.00');

    // Sale #2 at new ₦30.00 price: 4 tablets = ₦120.00 via Split Payment (₦70 CASH + ₦50 CARD)
    const sale2 = await injectRequest(app, {
      method: 'POST',
      url: '/api/pos/sales',
      headers: { Cookie: cashier.cookie, 'X-CSRF-Token': cashier.csrf },
      body: {
        locationId: opdDispId,
        shiftId,
        lines: [{ productId, quantity: 4 }],
        payments: [
          { method: 'CASH', amount: '70.00' },
          { method: 'CARD', amount: '50.00', externalReference: 'POS-TERM-991' },
        ],
      },
    });
    expect(sale2.status).toBe(201);
    expect(sale2.body.total_amount).toBe('120.00');

    // 7. MUST-PASS TEST #7: Completed sale and payments cannot be edited or deleted in PostgreSQL
    await expect(
      db.query('UPDATE sales SET total_amount = 0 WHERE id = $1', [sale1.body.id]),
    ).rejects.toThrow(/immutable/i);
    await expect(db.query('DELETE FROM sales WHERE id = $1', [sale1.body.id])).rejects.toThrow(
      /immutable/i,
    );
    await expect(
      db.query('DELETE FROM payments WHERE sale_id = $1', [sale1.body.id]),
    ).rejects.toThrow(/immutable/i);

    // 8. Refund 2 tablets from Sale #1 (₦50.00 CASH) -> returned stock goes to QUARANTINED!
    const refReq = await injectRequest(app, {
      method: 'POST',
      url: '/api/pos/refunds',
      headers: { Cookie: cashier.cookie, 'X-CSRF-Token': cashier.csrf },
      body: {
        saleId: sale1.body.id,
        shiftId,
        reason: 'Patient brought back 2 unopened tablets due to prescriber change',
        refundMethod: 'CASH',
        lines: [{ saleLineId: sale1.body.lines[0].id, qtyBase: 2 }],
      },
    });
    expect(refReq.status).toBe(201);
    expect(refReq.body.status).toBe('PENDING_APPROVAL');
    expect(refReq.body.refund_amount).toBe('50.00');

    const refApp = await injectRequest(app, {
      method: 'POST',
      url: `/api/pos/refunds/${refReq.body.id}/approve`,
      headers: { Cookie: opdHead.cookie, 'X-CSRF-Token': opdHead.csrf },
    });
    expect(refApp.status).toBe(201);
    expect(refApp.body.status).toBe('COMPLETED');

    const qBal = await injectRequest(app, {
      method: 'GET',
      url: `/api/inventory/balances?locationId=${opdDispId}&productId=${productId}&state=QUARANTINED`,
      headers: { Cookie: opdHead.cookie },
    });
    expect(Number(qBal.body.items[0].quantity_base)).toBe(2);

    // 9. PHASE 3 EXIT TEST: Shift reconciles EXACTLY to stock and cash!
    // Expected Cash = 1000 (float) + 300 (sale1 cash) + 70 (sale2 cash) - 50 (change) - 50 (cash refund) = 1270.00
    const closed = await injectRequest(app, {
      method: 'POST',
      url: `/api/pos/shifts/${shiftId}/close`,
      headers: { Cookie: cashier.cookie, 'X-CSRF-Token': cashier.csrf },
      body: { countedCash: '1270.00', notes: 'End of day drawer count' },
    });
    expect(closed.status).toBe(201);
    expect(closed.body.shift.expected_cash).toBe('1270.00');
    expect(closed.body.shift.cash_variance).toBe('0.00');
    expect(closed.body.shift.total_sales).toBe('370.00');
    expect(closed.body.shift.total_refunds).toBe('50.00');
    expect(Number(closed.body.stockDispensed[0].qty_sold_base)).toBe(14);

    // Finance Officer reconciles shift
    const reconciled = await injectRequest(app, {
      method: 'POST',
      url: `/api/pos/shifts/${shiftId}/reconcile`,
      headers: { Cookie: finance.cookie, 'X-CSRF-Token': finance.csrf },
      body: { notes: 'Verified cash bank deposit & card slip' },
    });
    expect(reconciled.status).toBe(201);
    expect(reconciled.body.shift.status).toBe('RECONCILED');

    // Dispensary Accountability Report (Page 4) shows revaluation line & zero variance
    const acct = await injectRequest(app, {
      method: 'GET',
      url: `/api/pos/accountability?locationId=${opdDispId}`,
      headers: { Cookie: finance.cookie },
    });
    expect(acct.status).toBe(200);
    expect(acct.body.atSellingPrice.revaluation).toBe('-50.00'); // 10 tabs sold at ₦25 vs current ₦30 = -₦50
    expect(acct.body.atSellingPrice.variance).toBe('0.00');
    expect(acct.body.financialComparison.collectionVariance).toBe('0.00');

    // Ledger integrity remains 100% intact
    const verify = await injectRequest(app, {
      method: 'GET',
      url: '/api/inventory/verify-ledger',
      headers: { Cookie: auditor.cookie },
    });
    expect(verify.body.matches).toBe(true);
    expect(verify.body.discrepancyCount).toBe(0);
  });
});
