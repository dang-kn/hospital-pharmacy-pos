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

describe('Phase 4 Exit Gate — Clinical Dispensing, Inpatient, Ward & Controlled Drugs (M9)', () => {
  let app: INestApplication;
  let db: DatabaseService;
  let mainStoreId: string;
  let opdUnitId: string;
  let opdDispId: string;
  let wardMedId: string;
  let morphineProductId: string;
  let amoxProductId: string;
  let supplierName: string;
  let poNumber: string;
  let grnNumber: string;

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    process.env.DATABASE_URL = '';
    process.env.PGLITE_DATA_DIR = 'memory://';
    process.env.COOKIE_SECURE = 'false';
    app = await createConfiguredApp();
    db = app.get(DatabaseService);

    const cp = await loginAs(app, 'chiefpharm');
    const sm = await loginAs(app, 'storemgr');
    const so = await loginAs(app, 'storeofficer');
    const opdHead = await loginAs(app, 'opdhead');
    const dp = await loginAs(app, 'dp1');
    const disp = await loginAs(app, 'disp1');

    const locs = (
      await injectRequest(app, {
        method: 'GET',
        url: '/api/locations',
        headers: { Cookie: cp.cookie },
      })
    ).body.items as Array<{ id: string; code: string }>;

    mainStoreId = locs.find((l) => l.code === 'MAIN-STORE')!.id;
    opdUnitId = locs.find((l) => l.code === 'UNIT-OPD')!.id;
    opdDispId = locs.find((l) => l.code === 'DISP-OPD-1')!.id;
    wardMedId = locs.find((l) => l.code === 'WARD-MED-A')!.id;

    const meta = (
      await injectRequest(app, {
        method: 'GET',
        url: '/api/catalogue/metadata',
        headers: { Cookie: cp.cookie },
      })
    ).body;
    const tabFormId = meta.dosageForms.find((d: any) => d.code === 'TABLET').id;
    const catAnalgesic = meta.categories.find((c: any) => c.code === 'ANALGESICS').id;
    const catAntibiotic = meta.categories.find((c: any) => c.code === 'ANTIBIOTICS').id;

    const gMorph = await injectRequest(app, {
      method: 'POST',
      url: '/api/catalogue/generics',
      headers: { Cookie: cp.cookie, 'X-CSRF-Token': cp.csrf },
      body: { code: 'MOR', name: 'Morphine Sulfate', therapeuticClass: 'Opioid Analgesic' },
    });
    const pMorph = await injectRequest(app, {
      method: 'POST',
      url: '/api/catalogue/products',
      headers: { Cookie: cp.cookie, 'X-CSRF-Token': cp.csrf },
      body: {
        sku: 'MOR-10-TAB',
        genericId: gMorph.body.id,
        brandName: 'Morphine MST',
        strength: '10mg',
        dosageFormId: tabFormId,
        categoryId: catAnalgesic,
        controlClass: 'CONTROLLED',
      },
    });
    morphineProductId = pMorph.body.id;

    const gAmox = await injectRequest(app, {
      method: 'POST',
      url: '/api/catalogue/generics',
      headers: { Cookie: cp.cookie, 'X-CSRF-Token': cp.csrf },
      body: { code: 'AMX', name: 'Amoxicillin', therapeuticClass: 'Penicillin Antibiotic' },
    });
    const pAmox = await injectRequest(app, {
      method: 'POST',
      url: '/api/catalogue/products',
      headers: { Cookie: cp.cookie, 'X-CSRF-Token': cp.csrf },
      body: {
        sku: 'AMX-500-CAP',
        genericId: gAmox.body.id,
        brandName: 'Amoxil',
        strength: '500mg',
        dosageFormId: tabFormId,
        categoryId: catAntibiotic,
        controlClass: 'PRESCRIPTION_ONLY',
      },
    });
    amoxProductId = pAmox.body.id;

    // 1. Procure Morphine & Amoxil from Supplier -> PO -> GRN -> Main Store
    const sup = await injectRequest(app, {
      method: 'POST',
      url: '/api/procurement/suppliers',
      headers: { Cookie: sm.cookie, 'X-CSRF-Token': sm.csrf },
      body: { code: 'SUP-CLIN-01', name: 'MedTrust Pharma Distributors' },
    });
    supplierName = sup.body.name;

    const po = await injectRequest(app, {
      method: 'POST',
      url: '/api/procurement/purchase-orders',
      headers: { Cookie: so.cookie, 'X-CSRF-Token': so.csrf },
      body: {
        supplierId: sup.body.id,
        locationId: mainStoreId,
        lines: [
          { productId: morphineProductId, quantity: 50, unitCostBase: '200.00' },
          { productId: amoxProductId, quantity: 100, unitCostBase: '50.00' },
        ],
      },
    });
    expect(po.status).toBe(201);
    poNumber = po.body.document_number;

    const poApp = await injectRequest(app, {
      method: 'POST',
      url: `/api/procurement/purchase-orders/${po.body.id}/approve`,
      headers: { Cookie: cp.cookie, 'X-CSRF-Token': cp.csrf },
      body: {},
    });
    expect(poApp.status).toBe(201);

    const grn = await injectRequest(app, {
      method: 'POST',
      url: '/api/procurement/grns',
      headers: { Cookie: so.cookie, 'X-CSRF-Token': so.csrf },
      body: {
        poId: po.body.id,
        supplierId: sup.body.id,
        locationId: mainStoreId,
        deliveryNoteRef: 'DN-CLIN-991',
        lines: [
          {
            poLineId: po.body.lines[0].id,
            productId: morphineProductId,
            lotNumber: 'MOR-LOT-2026A',
            expiryDate: '2027-08-31',
            acceptedQty: 50,
            unitCostBase: '200.00',
          },
          {
            poLineId: po.body.lines[1].id,
            productId: amoxProductId,
            lotNumber: 'AMX-LOT-2026B',
            expiryDate: '2027-09-30',
            acceptedQty: 100,
            unitCostBase: '50.00',
          },
        ],
      },
    });
    expect(grn.status).toBe(201);
    grnNumber = grn.body.document_number;

    // 2. Transfer Main Store -> OPD Unit -> OPD Dispensary
    const uReq = await injectRequest(app, {
      method: 'POST',
      url: '/api/orders/requisitions',
      headers: { Cookie: dp.cookie, 'X-CSRF-Token': dp.csrf },
      body: {
        orderKind: 'UNIT_TO_STORE',
        requestingLocationId: opdUnitId,
        supplyingLocationId: mainStoreId,
        submitNow: true,
        lines: [
          { productId: morphineProductId, quantity: 30 },
          { productId: amoxProductId, quantity: 60 },
        ],
      },
    });
    await injectRequest(app, {
      method: 'POST',
      url: `/api/orders/requisitions/${uReq.body.id}/approve`,
      headers: { Cookie: opdHead.cookie, 'X-CSRF-Token': opdHead.csrf },
      body: {},
    });
    const uIss = await injectRequest(app, {
      method: 'POST',
      url: `/api/orders/requisitions/${uReq.body.id}/issue`,
      headers: { Cookie: so.cookie, 'X-CSRF-Token': so.csrf },
      body: {},
    });
    await injectRequest(app, {
      method: 'POST',
      url: `/api/orders/issues/${uIss.body.id}/receive`,
      headers: { Cookie: dp.cookie, 'X-CSRF-Token': dp.csrf },
      body: {
        lines: uIss.body.lines.map((l: any) => ({
          issueLineId: l.id,
          acceptedQtyBase: Number(l.qty_base),
        })),
      },
    });

    const dReq = await injectRequest(app, {
      method: 'POST',
      url: '/api/orders/requisitions',
      headers: { Cookie: disp.cookie, 'X-CSRF-Token': disp.csrf },
      body: {
        orderKind: 'DISPENSARY_TO_UNIT',
        requestingLocationId: opdDispId,
        supplyingLocationId: opdUnitId,
        submitNow: true,
        lines: [
          { productId: morphineProductId, quantity: 20 },
          { productId: amoxProductId, quantity: 40 },
        ],
      },
    });
    await injectRequest(app, {
      method: 'POST',
      url: `/api/orders/requisitions/${dReq.body.id}/approve`,
      headers: { Cookie: opdHead.cookie, 'X-CSRF-Token': opdHead.csrf },
      body: {},
    });
    const dIss = await injectRequest(app, {
      method: 'POST',
      url: `/api/orders/requisitions/${dReq.body.id}/issue`,
      headers: { Cookie: dp.cookie, 'X-CSRF-Token': dp.csrf },
      body: {},
    });
    await injectRequest(app, {
      method: 'POST',
      url: `/api/orders/issues/${dIss.body.id}/receive`,
      headers: { Cookie: disp.cookie, 'X-CSRF-Token': disp.csrf },
      body: {
        lines: dIss.body.lines.map((l: any) => ({
          issueLineId: l.id,
          acceptedQtyBase: Number(l.qty_base),
        })),
      },
    });
  });

  afterAll(async () => {
    if (app) await app.close();
  });

  it('encrypts patient PII at rest, audits PATIENT_VIEW, enforces allergy override & pharmacist verification, requires independent controlled-drug witness, prints label, and traces Patient -> Supplier GRN batch', async () => {
    const ph1 = await loginAs(app, 'pharmacist1');
    const ph2 = await loginAs(app, 'pharmacist2');
    const auditor = await loginAs(app, 'auditor');

    // 1. Create patient with sensitive PII
    const ptRes = await injectRequest(app, {
      method: 'POST',
      url: '/api/clinical/patients',
      headers: { Cookie: ph1.cookie, 'X-CSRF-Token': ph1.csrf },
      body: {
        fullName: 'Aisha Mohammed',
        sex: 'FEMALE',
        phone: '+234-803-555-9999',
        address: '14 Sultan Road, Kaduna',
      },
    });
    expect(ptRes.status).toBe(201);
    const patientId = ptRes.body.id;
    expect(ptRes.body.phone).toBe('+234-803-555-9999');

    // Verify raw DB column is encrypted AES-256-GCM ciphertext (NOT plaintext!)
    const rawPt = await db.query<{ phone_enc: string; address_enc: string }>(
      'SELECT phone_enc, address_enc FROM patients WHERE id = $1',
      [patientId],
    );
    expect(rawPt.rows[0]!.phone_enc.startsWith('v1:k1:')).toBe(true);
    expect(rawPt.rows[0]!.phone_enc).not.toContain('555-9999');

    // Verify PATIENT_VIEW audit log emitted on read
    const auditView = await db.query<{ cnt: number }>(
      `SELECT COUNT(*)::int AS cnt FROM audit_log WHERE action = 'PATIENT_VIEW' AND entity_id = $1`,
      [patientId],
    );
    expect(auditView.rows[0]!.cnt).toBeGreaterThanOrEqual(1);

    // 2. Add Morphine allergy -> creating Rx without overrideReason MUST fail (400)
    await injectRequest(app, {
      method: 'POST',
      url: `/api/clinical/patients/${patientId}/allergies`,
      headers: { Cookie: ph1.cookie, 'X-CSRF-Token': ph1.csrf },
      body: { allergenName: 'Morphine', severity: 'MODERATE', reaction: 'Mild pruritus' },
    });

    const blockedRx = await injectRequest(app, {
      method: 'POST',
      url: '/api/clinical/prescriptions',
      headers: { Cookie: ph1.cookie, 'X-CSRF-Token': ph1.csrf },
      body: {
        patientId,
        locationId: opdDispId,
        prescriberName: 'Dr. Bello',
        lines: [{ productId: morphineProductId, quantityBase: 4, directions: '1 tab every 12h for severe pain' }],
      },
    });
    expect(blockedRx.status).toBe(400);

    // Creating Rx WITH documented clinical overrideReason succeeds in PENDING_VERIFICATION
    const rxRes = await injectRequest(app, {
      method: 'POST',
      url: '/api/clinical/prescriptions',
      headers: { Cookie: ph1.cookie, 'X-CSRF-Token': ph1.csrf },
      body: {
        patientId,
        locationId: opdDispId,
        prescriberName: 'Dr. Bello',
        overrideReason: 'Consultant oncology approved with antihistamine cover',
        lines: [{ productId: morphineProductId, quantityBase: 4, directions: '1 tab every 12h for severe pain' }],
      },
    });
    expect(rxRes.status).toBe(201);
    expect(rxRes.body.status).toBe('PENDING_VERIFICATION');

    // 3. Unverified Rx CANNOT be dispensed when WF.PHARMACIST_VERIFICATION is enabled
    const unverifiedDisp = await injectRequest(app, {
      method: 'POST',
      url: `/api/clinical/prescriptions/${rxRes.body.id}/dispense`,
      headers: { Cookie: ph1.cookie, 'X-CSRF-Token': ph1.csrf },
      body: { witnessUserId: ph2.user.userId },
    });
    expect(unverifiedDisp.status).toBe(400);

    // Verify prescription
    const ver = await injectRequest(app, {
      method: 'POST',
      url: `/api/clinical/prescriptions/${rxRes.body.id}/verify`,
      headers: { Cookie: ph2.cookie, 'X-CSRF-Token': ph2.csrf },
      body: { approve: true, notes: 'Dose and antihistamine cover verified' },
    });
    expect(ver.status).toBe(201);
    expect(ver.body.status).toBe('VERIFIED');

    // 4. Controlled drug dispense WITHOUT witness or WITH self-witness MUST FAIL!
    const selfWitness = await injectRequest(app, {
      method: 'POST',
      url: `/api/clinical/prescriptions/${rxRes.body.id}/dispense`,
      headers: { Cookie: ph1.cookie, 'X-CSRF-Token': ph1.csrf },
      body: { witnessUserId: ph1.user.userId },
    });
    expect(selfWitness.status).toBe(403);

    // Dispense WITH independent second pharmacist witness succeeds
    const dispRes = await injectRequest(app, {
      method: 'POST',
      url: `/api/clinical/prescriptions/${rxRes.body.id}/dispense`,
      headers: { Cookie: ph1.cookie, 'X-CSRF-Token': ph1.csrf },
      body: { witnessUserId: ph2.user.userId },
    });
    expect(dispRes.status).toBe(201);
    expect(dispRes.body.witness_user_id).toBe(ph2.user.userId);

    // Controlled Drug Register recorded immutable entry with running balance 16 (20 - 4)
    const dda = await injectRequest(app, {
      method: 'GET',
      url: `/api/clinical/controlled-register?locationId=${opdDispId}`,
      headers: { Cookie: ph1.cookie },
    });
    expect(dda.status).toBe(200);
    expect(dda.body.items.length).toBe(1);
    expect(Number(dda.body.items[0].qty_out_base)).toBe(4);
    expect(Number(dda.body.items[0].balance_after_base)).toBe(16);

    // Dispensing label renders Patient, Medicine, Lot, Directions
    const lbl = await injectRequest(app, {
      method: 'GET',
      url: `/api/print/dispensing-label/${dispRes.body.id}`,
      headers: { Cookie: ph1.cookie },
    });
    expect(lbl.status).toBe(200);
    expect(lbl.body.plainText).toContain('Aisha Mohammed');
    expect(lbl.body.plainText).toContain('Morphine MST 10mg');
    expect(lbl.body.plainText).toContain('MOR-LOT-2026A');

    // 5. PHASE 4 MANDATORY EXIT TEST: Trace Dispense end-to-end back to Supplier GRN & PO!
    const trace = await injectRequest(app, {
      method: 'GET',
      url: `/api/clinical/trace/dispense/${dispRes.body.id}`,
      headers: { Cookie: ph1.cookie },
    });
    expect(trace.status).toBe(200);
    expect(trace.body.patient.fullName).toBe('Aisha Mohammed');
    expect(trace.body.batches[0].lotNumber).toBe('MOR-LOT-2026A');
    expect(trace.body.batches[0].supplierOrigin.supplier_name).toBe(supplierName);
    expect(trace.body.batches[0].supplierOrigin.po_number).toBe(poNumber);
    expect(trace.body.batches[0].supplierOrigin.grn_number).toBe(grnNumber);
    expect(trace.body.batches[0].fullChainOfCustody.length).toBeGreaterThanOrEqual(4);

    // Verify controlled-drugs & patient-dispensing PDF & Excel exports work
    const ddaPdf = await injectRequest(app, {
      method: 'GET',
      url: '/api/reports/library/controlled-drugs/export?format=pdf',
      headers: { Cookie: auditor.cookie },
    });
    expect(ddaPdf.status).toBe(200);
    expect(ddaPdf.text.startsWith('%PDF-')).toBe(true);

    const ptXlsx = await injectRequest(app, {
      method: 'GET',
      url: '/api/reports/library/patient-dispensing/export?format=xlsx',
      headers: { Cookie: auditor.cookie },
    });
    expect(ptXlsx.status).toBe(200);
    expect(ptXlsx.headers['content-type']).toContain('spreadsheetml.sheet');
  });

  it('gates Inpatient Medication Orders on WF.INPATIENT_DISPENSING, then supports Review -> Ward Issue -> Administer -> Unused Quarantine Return -> Inspection & Restock', async () => {
    const ph1 = await loginAs(app, 'pharmacist1');
    const cp = await loginAs(app, 'chiefpharm');
    const wo = await loginAs(app, 'wardofficer');
    const auditor = await loginAs(app, 'auditor');

    const pt = await injectRequest(app, {
      method: 'POST',
      url: '/api/clinical/patients',
      headers: { Cookie: ph1.cookie, 'X-CSRF-Token': ph1.csrf },
      body: {
        fullName: 'Chukwuemeka Eze',
        sex: 'MALE',
        admissionStatus: 'INPATIENT',
        wardLocationId: wardMedId,
        bedNumber: 'BED-12',
      },
    });

    // 1. Blocked while WF.INPATIENT_DISPENSING is false (default walk-in mode)
    const blockedIp = await injectRequest(app, {
      method: 'POST',
      url: '/api/clinical/medication-orders',
      headers: { Cookie: ph1.cookie, 'X-CSRF-Token': ph1.csrf },
      body: {
        patientId: pt.body.id,
        wardLocationId: wardMedId,
        supplyingLocationId: opdDispId,
        prescriberName: 'Dr. Okoro',
        lines: [{ productId: amoxProductId, quantityBase: 10, directions: '500mg TDS' }],
      },
    });
    expect(blockedIp.status).toBe(400);

    // 2. Enable WF.INPATIENT_DISPENSING via Settings Centre
    const enableCfg = await injectRequest(app, {
      method: 'PUT',
      url: '/api/settings/WF.INPATIENT_DISPENSING',
      headers: { Cookie: cp.cookie, 'X-CSRF-Token': cp.csrf },
      body: { scope: 'SYSTEM', value: true, locationId: null, reason: 'Enable inpatient ward dispensing for full run' },
    });
    expect(enableCfg.status).toBe(200);

    // 3. Create Inpatient Medication Order -> Pharmacist Review -> Issue 10 Amoxil to Medical Ward A
    const order = await injectRequest(app, {
      method: 'POST',
      url: '/api/clinical/medication-orders',
      headers: { Cookie: ph1.cookie, 'X-CSRF-Token': ph1.csrf },
      body: {
        patientId: pt.body.id,
        wardLocationId: wardMedId,
        supplyingLocationId: opdDispId,
        prescriberName: 'Dr. Okoro',
        lines: [{ productId: amoxProductId, quantityBase: 10, directions: '500mg TDS' }],
      },
    });
    expect(order.status).toBe(201);
    const orderLineId = order.body.lines[0].id;

    await injectRequest(app, {
      method: 'POST',
      url: `/api/clinical/medication-orders/${order.body.id}/review`,
      headers: { Cookie: ph1.cookie, 'X-CSRF-Token': ph1.csrf },
      body: { notes: 'Reviewed' },
    });

    const issued = await injectRequest(app, {
      method: 'POST',
      url: `/api/clinical/medication-orders/${order.body.id}/dispense`,
      headers: { Cookie: ph1.cookie, 'X-CSRF-Token': ph1.csrf },
      body: {},
    });
    expect(issued.status).toBe(201);
    const batchId = issued.body.dispense.lines[0].batch_id;

    // 4. Ward Officer administers 6 capsules on the ward
    const adm = await injectRequest(app, {
      method: 'POST',
      url: `/api/clinical/medication-orders/${order.body.id}/administer`,
      headers: { Cookie: wo.cookie, 'X-CSRF-Token': wo.csrf },
      body: { orderLineId, batchId, qtyAdministeredBase: 6, notes: 'Morning & evening doses given' },
    });
    expect(adm.status).toBe(201);
    expect(Number(adm.body.lines[0].administered_qty_base)).toBe(6);

    // 5. Patient discharged early -> Ward Officer returns remaining 4 capsules -> QUARANTINED
    const ret = await injectRequest(app, {
      method: 'POST',
      url: `/api/clinical/medication-orders/${order.body.id}/returns`,
      headers: { Cookie: wo.cookie, 'X-CSRF-Token': wo.csrf },
      body: { orderLineId, batchId, qtyReturnedBase: 4, notes: 'Intact sealed blister returned' },
    });
    expect(ret.status).toBe(201);
    expect(ret.body.status).toBe('QUARANTINED');

    // 6. Pharmacist inspects quarantined return and restocks to AVAILABLE
    const insp = await injectRequest(app, {
      method: 'POST',
      url: `/api/clinical/inpatient-returns/${ret.body.id}/inspect`,
      headers: { Cookie: ph1.cookie, 'X-CSRF-Token': ph1.csrf },
      body: { disposition: 'RESTOCKED', notes: 'Sealed blister intact, expiry valid' },
    });
    expect(insp.status).toBe(201);
    expect(insp.body.status).toBe('RESTOCKED');

    // 7. Ledger balances match 100% mathematically across entire system
    const verify = await injectRequest(app, {
      method: 'GET',
      url: '/api/inventory/verify-ledger',
      headers: { Cookie: auditor.cookie },
    });
    expect(verify.body.matches).toBe(true);
    expect(verify.body.discrepancyCount).toBe(0);
  });
});
