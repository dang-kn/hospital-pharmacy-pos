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

describe('Phase 2 Store, Procurement, Ordering, Transfers & Print — Exit Tests', () => {
  let app: INestApplication;
  let mainStoreId: string;
  let opdUnitId: string;
  let emgUnitId: string;
  let opdDispId: string;
  let productId: string;
  let supplierId: string;

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    process.env.DATABASE_URL = '';
    process.env.PGLITE_DATA_DIR = 'memory://';
    process.env.COOKIE_SECURE = 'false';
    app = await createConfiguredApp();

    const cp = await loginAs(app, 'chiefpharm');
    const sm = await loginAs(app, 'storemgr');

    const locs = (
      await injectRequest(app, {
        method: 'GET',
        url: '/api/locations',
        headers: { Cookie: cp.cookie },
      })
    ).body.items as Array<{ id: string; code: string }>;

    mainStoreId = locs.find((l) => l.code === 'MAIN-STORE')!.id;
    opdUnitId = locs.find((l) => l.code === 'UNIT-OPD')!.id;
    emgUnitId = locs.find((l) => l.code === 'UNIT-EMG')!.id;
    opdDispId = locs.find((l) => l.code === 'DISP-OPD-1')!.id;

    // Seed product + supplier
    const meta = (
      await injectRequest(app, {
        method: 'GET',
        url: '/api/catalogue/metadata',
        headers: { Cookie: cp.cookie },
      })
    ).body;
    const tabFormId = meta.dosageForms.find((d: any) => d.code === 'TABLET').id;
    const catId = meta.categories.find((c: any) => c.code === 'ANTIMALARIALS').id;

    const gen = await injectRequest(app, {
      method: 'POST',
      url: '/api/catalogue/generics',
      headers: { Cookie: cp.cookie, 'X-CSRF-Token': cp.csrf },
      body: { code: 'ART-LUM', name: 'Artemether/Lumefantrine', therapeuticClass: 'Antimalarial' },
    });
    const prod = await injectRequest(app, {
      method: 'POST',
      url: '/api/catalogue/products',
      headers: { Cookie: cp.cookie, 'X-CSRF-Token': cp.csrf },
      body: {
        sku: 'COARTEM-80-480',
        genericId: gen.body.id,
        brandName: 'Coartem',
        strength: '80/480mg',
        dosageFormId: tabFormId,
        categoryId: catId,
        controlClass: 'PRESCRIPTION_ONLY',
      },
    });
    productId = prod.body.id;

    const sup = await injectRequest(app, {
      method: 'POST',
      url: '/api/procurement/suppliers',
      headers: { Cookie: sm.cookie, 'X-CSRF-Token': sm.csrf },
      body: { code: 'MEDSUP-01', name: 'Fidson Healthcare Distributors', phone: '+2348011112222' },
    });
    expect(sup.status).toBe(201);
    supplierId = sup.body.id;
  });

  afterAll(async () => {
    if (app) await app.close();
  });

  it('EXIT TEST: runs full supply chain Supplier -> PO -> GRN -> Main Store -> Unit -> Dispensary with batches intact and in-transit gating', async () => {
    const sm = await loginAs(app, 'storemgr');
    const so = await loginAs(app, 'storeofficer');
    const cp = await loginAs(app, 'chiefpharm');
    const dp = await loginAs(app, 'dp1');
    const opdHead = await loginAs(app, 'opdhead');
    const disp = await loginAs(app, 'disp1');

    // 1. Purchase Order created by Store Officer, approved by Chief Pharmacist (distinct user SoD)
    const po = await injectRequest(app, {
      method: 'POST',
      url: '/api/procurement/purchase-orders',
      headers: { Cookie: so.cookie, 'X-CSRF-Token': so.csrf },
      body: {
        supplierId,
        locationId: mainStoreId,
        lines: [{ productId, quantity: 100, unitCostBase: '20.00' }],
      },
    });
    expect(po.status).toBe(201);
    const poLineId = po.body.lines[0].id;

    const poApproved = await injectRequest(app, {
      method: 'POST',
      url: `/api/procurement/purchase-orders/${po.body.id}/approve`,
      headers: { Cookie: cp.cookie, 'X-CSRF-Token': cp.csrf },
    });
    expect(poApproved.status).toBe(201);
    expect(poApproved.body.status).toBe('APPROVED');

    // 2. Post GRN into Main Store (100 accepted, 5 damaged) with batch SUP-LOT-2026A
    const grn = await injectRequest(app, {
      method: 'POST',
      url: '/api/procurement/grns',
      headers: { Cookie: so.cookie, 'X-CSRF-Token': so.csrf },
      body: {
        poId: po.body.id,
        supplierId,
        locationId: mainStoreId,
        deliveryNoteRef: 'DN-8891',
        lines: [
          {
            poLineId,
            productId,
            lotNumber: 'SUP-LOT-2026A',
            expiryDate: '2028-09-30',
            acceptedQty: 100,
            damagedQty: 5,
            unitCostBase: '20.00',
          },
        ],
      },
    });
    expect(grn.status).toBe(201);
    expect(grn.body.total_accepted_value).toBe('2000.00');

    // 3. OPD Unit requests 50 from Main Store (created by DP, approved by OPD Unit Head)
    const unitReq = await injectRequest(app, {
      method: 'POST',
      url: '/api/orders/requisitions',
      headers: { Cookie: dp.cookie, 'X-CSRF-Token': dp.csrf },
      body: {
        orderKind: 'UNIT_TO_STORE',
        requestingLocationId: opdUnitId,
        supplyingLocationId: mainStoreId,
        submitNow: true,
        lines: [{ productId, quantity: 50 }],
      },
    });
    expect(unitReq.status).toBe(201);

    // Self-approval by DP MUST be blocked by SoD
    const selfApp = await injectRequest(app, {
      method: 'POST',
      url: `/api/orders/requisitions/${unitReq.body.id}/approve`,
      headers: { Cookie: dp.cookie, 'X-CSRF-Token': dp.csrf },
      body: {},
    });
    expect(selfApp.status).toBe(403);

    // Approved by OPD Unit Head
    const unitApp = await injectRequest(app, {
      method: 'POST',
      url: `/api/orders/requisitions/${unitReq.body.id}/approve`,
      headers: { Cookie: opdHead.cookie, 'X-CSRF-Token': opdHead.csrf },
      body: {},
    });
    expect(unitApp.status).toBe(201);

    // Main Store picks & issues via FEFO (stock sits IN_TRANSIT)
    const unitIssue = await injectRequest(app, {
      method: 'POST',
      url: `/api/orders/requisitions/${unitReq.body.id}/issue`,
      headers: { Cookie: so.cookie, 'X-CSRF-Token': so.csrf },
      body: {},
    });
    expect(unitIssue.status).toBe(201);
    expect(unitIssue.body.status).toBe('IN_TRANSIT');

    // MUST-PASS TEST #6: Issued stock is NOT sellable/available at OPD Unit before receipt confirmation!
    const preReceiptBal = await injectRequest(app, {
      method: 'GET',
      url: `/api/inventory/balances?locationId=${opdUnitId}&productId=${productId}&state=AVAILABLE`,
      headers: { Cookie: dp.cookie },
    });
    expect(preReceiptBal.body.items.length).toBe(0);

    // Confirm receipt at OPD Unit -> stock becomes AVAILABLE + immutable Internal Invoice generated
    const unitRec = await injectRequest(app, {
      method: 'POST',
      url: `/api/orders/issues/${unitIssue.body.id}/receive`,
      headers: { Cookie: dp.cookie, 'X-CSRF-Token': dp.csrf },
      body: {
        lines: [{ issueLineId: unitIssue.body.lines[0].id, acceptedQtyBase: 50 }],
      },
    });
    expect(unitRec.status).toBe(201);
    expect(unitRec.body.internalInvoice).not.toBeNull();
    expect(unitRec.body.internalInvoice.total_amount).toBe('1000.00');

    // 4. Dispensary ordering from Main Store is blocked while ORD.DISPENSARY_SOURCES = PARENT_UNIT_ONLY
    const blockedDirect = await injectRequest(app, {
      method: 'POST',
      url: '/api/orders/requisitions',
      headers: { Cookie: disp.cookie, 'X-CSRF-Token': disp.csrf },
      body: {
        orderKind: 'DISPENSARY_TO_STORE',
        requestingLocationId: opdDispId,
        supplyingLocationId: mainStoreId,
        submitNow: true,
        lines: [{ productId, quantity: 20 }],
      },
    });
    expect(blockedDirect.status).toBe(403);

    // Dispensary orders 20 from Parent Unit -> approved -> issued -> confirmed
    const dispReq = await injectRequest(app, {
      method: 'POST',
      url: '/api/orders/requisitions',
      headers: { Cookie: disp.cookie, 'X-CSRF-Token': disp.csrf },
      body: {
        orderKind: 'DISPENSARY_TO_UNIT',
        requestingLocationId: opdDispId,
        supplyingLocationId: opdUnitId,
        submitNow: true,
        lines: [{ productId, quantity: 20 }],
      },
    });
    expect(dispReq.status).toBe(201);

    await injectRequest(app, {
      method: 'POST',
      url: `/api/orders/requisitions/${dispReq.body.id}/approve`,
      headers: { Cookie: opdHead.cookie, 'X-CSRF-Token': opdHead.csrf },
      body: {},
    });
    const dispIssue = await injectRequest(app, {
      method: 'POST',
      url: `/api/orders/requisitions/${dispReq.body.id}/issue`,
      headers: { Cookie: dp.cookie, 'X-CSRF-Token': dp.csrf },
      body: {},
    });
    expect(dispIssue.status).toBe(201);

    const dispRec = await injectRequest(app, {
      method: 'POST',
      url: `/api/orders/issues/${dispIssue.body.id}/receive`,
      headers: { Cookie: disp.cookie, 'X-CSRF-Token': disp.csrf },
      body: {
        lines: [{ issueLineId: dispIssue.body.lines[0].id, acceptedQtyBase: 20 }],
      },
    });
    expect(dispRec.status).toBe(201);

    // Verify batch SUP-LOT-2026A arrived intact all the way at Dispensary!
    const dispBal = await injectRequest(app, {
      method: 'GET',
      url: `/api/inventory/balances?locationId=${opdDispId}&productId=${productId}`,
      headers: { Cookie: disp.cookie },
    });
    expect(dispBal.body.items.length).toBe(1);
    expect(dispBal.body.items[0].lot_number).toBe('SUP-LOT-2026A');
    expect(Number(dispBal.body.items[0].quantity_base)).toBe(20);
    expect(Number(dispBal.body.items[0].avg_unit_cost)).toBe(20);

    // Unused variable silence
    expect(sm.user.username).toBe('storemgr');
  });

  it('SPEC 2.11 TEST: transfer of 10 with 8 accepted invoices 8, holds 2 as discrepancy, and invoices are immutable', async () => {
    const dp = await loginAs(app, 'dp1');
    const opdHead = await loginAs(app, 'opdhead');
    const emgHead = await loginAs(app, 'emghead');
    const db = app.get(DatabaseService);

    // Emergency Unit requests 10 from OPD Unit
    const trfReq = await injectRequest(app, {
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
    expect(trfReq.status).toBe(201);

    await injectRequest(app, {
      method: 'POST',
      url: `/api/orders/requisitions/${trfReq.body.id}/approve`,
      headers: { Cookie: opdHead.cookie, 'X-CSRF-Token': opdHead.csrf },
      body: {},
    });

    const trfIssue = await injectRequest(app, {
      method: 'POST',
      url: `/api/orders/requisitions/${trfReq.body.id}/issue`,
      headers: { Cookie: dp.cookie, 'X-CSRF-Token': dp.csrf },
      body: {},
    });
    expect(trfIssue.status).toBe(201);

    // Emergency Unit confirms 8 accepted and 2 short!
    const trfRec = await injectRequest(app, {
      method: 'POST',
      url: `/api/orders/issues/${trfIssue.body.id}/receive`,
      headers: { Cookie: dp.cookie, 'X-CSRF-Token': dp.csrf },
      body: {
        lines: [
          {
            issueLineId: trfIssue.body.lines[0].id,
            acceptedQtyBase: 8,
            shortQtyBase: 2,
            notes: '2 tablets missing in sealed pack',
          },
        ],
      },
    });
    expect(trfRec.status).toBe(201);

    // Invoice MUST bill 8 (8 * 20 = 160.00), NOT 10!
    expect(trfRec.body.internalInvoice).not.toBeNull();
    expect(trfRec.body.internalInvoice.total_amount).toBe('160.00');
    expect(Number(trfRec.body.internalInvoice.lines[0].qty_base)).toBe(8);

    // Requisition holds 2 as OPEN SHORT discrepancy
    const reqDetail = await injectRequest(app, {
      method: 'GET',
      url: `/api/orders/requisitions/${trfReq.body.id}`,
      headers: { Cookie: opdHead.cookie },
    });
    expect(reqDetail.body.status).toBe('DISCREPANCY');
    expect(reqDetail.body.discrepancies.length).toBe(1);
    expect(reqDetail.body.discrepancies[0].discrepancy_type).toBe('SHORT');
    expect(Number(reqDetail.body.discrepancies[0].qty_base)).toBe(2);

    // Internal invoice row MUST be immutable in PostgreSQL
    await expect(
      db.query('UPDATE internal_invoices SET total_amount = 0 WHERE id = $1', [
        trfRec.body.internalInvoice.id,
      ]),
    ).rejects.toThrow(/immutable/i);

    // Resolve discrepancy (returned to sending OPD Unit)
    const resolve = await injectRequest(app, {
      method: 'POST',
      url: `/api/orders/discrepancies/${reqDetail.body.discrepancies[0].id}/resolve`,
      headers: { Cookie: opdHead.cookie, 'X-CSRF-Token': opdHead.csrf },
      body: {
        resolution: 'RESOLVED_RETURNED',
        notes: 'Found 2 tablets still on OPD Unit packing bench; returned to OPD stock',
      },
    });
    expect(resolve.status).toBe(201);

    const afterResolve = await injectRequest(app, {
      method: 'GET',
      url: `/api/orders/requisitions/${trfReq.body.id}`,
      headers: { Cookie: opdHead.cookie },
    });
    expect(afterResolve.body.status).toBe('RESOLVED');
  });

  it('SPEC 2.11 TEST: thermal order slip reprint is marked DUPLICATE, audited, and creates no duplicate order; ledger stays 100% consistent', async () => {
    const opdHead = await loginAs(app, 'opdhead');
    const auditor = await loginAs(app, 'auditor');

    const ordersBefore = (
      await injectRequest(app, {
        method: 'GET',
        url: '/api/orders/requisitions',
        headers: { Cookie: opdHead.cookie },
      })
    ).body.items;
    const reqId = ordersBefore[0].id;

    // 1st print: original
    const p1 = await injectRequest(app, {
      method: 'GET',
      url: `/api/print/order-slip/${reqId}`,
      headers: { Cookie: opdHead.cookie },
    });
    expect(p1.status).toBe(200);
    expect(p1.body.copyNumber).toBe(1);
    expect(p1.body.isDuplicate).toBe(false);
    expect(p1.body.plainText).toContain('PHARMACY ORDER');
    expect(p1.body.plainText).not.toContain('DUPLICATE');

    // 2nd print: marked DUPLICATE
    const p2 = await injectRequest(app, {
      method: 'GET',
      url: `/api/print/order-slip/${reqId}`,
      headers: { Cookie: opdHead.cookie },
    });
    expect(p2.status).toBe(200);
    expect(p2.body.copyNumber).toBe(2);
    expect(p2.body.isDuplicate).toBe(true);
    expect(p2.body.plainText).toContain('DUPLICATE COPY #2');

    // Order count unchanged
    const ordersAfter = (
      await injectRequest(app, {
        method: 'GET',
        url: '/api/orders/requisitions',
        headers: { Cookie: opdHead.cookie },
      })
    ).body.items;
    expect(ordersAfter.length).toBe(ordersBefore.length);

    // Entire supply chain balances match ledger 100%
    const verify = await injectRequest(app, {
      method: 'GET',
      url: '/api/inventory/verify-ledger',
      headers: { Cookie: auditor.cookie },
    });
    expect(verify.body.matches).toBe(true);
    expect(verify.body.discrepancyCount).toBe(0);
  });
});
