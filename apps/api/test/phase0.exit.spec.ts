import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { INestApplication } from '@nestjs/common';
import { PERMISSIONS } from '@pharmacy/shared';
import { createConfiguredApp } from '../src/main';
import { DatabaseService } from '../src/database/database.service';
import { ConfigService } from '../src/config/config.service';
import { AuditService } from '../src/audit/audit.service';
import { SegregationOfDutiesService } from '../src/identity/segregation.service';
import { injectRequest } from './http-client';

async function loginAs(app: INestApplication, username: string, password = 'ChangeMe123!') {
  const res = await injectRequest(app, {
    method: 'POST',
    url: '/api/auth/login',
    body: { username, password },
  });
  expect(res.status).toBe(201);

  const cookies = res.headers['set-cookie'];
  const cookieHeader = Array.isArray(cookies)
    ? cookies.map((c) => c.split(';')[0]).join('; ')
    : typeof cookies === 'string'
      ? cookies.split(';')[0] ?? ''
      : '';
  return {
    cookie: cookieHeader,
    csrf: res.body.csrfToken as string,
    user: res.body.user,
  };
}

describe('Phase 0 Foundation — Exit Test & Security Verification', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hosp-pharm-phase0-'));
  let app: INestApplication;

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    process.env.DATABASE_URL = '';
    process.env.PGLITE_DATA_DIR = tempDir;
    process.env.COOKIE_SECURE = 'false';
    app = await createConfiguredApp();
  });

  afterAll(async () => {
    if (app) {
      await app.close();
    }
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('serves health check and built React PWA from the single modular monolith', async () => {
    const health = await injectRequest(app, { method: 'GET', url: '/api/health' });
    expect(health.status).toBe(200);
    expect(health.body.status).toBe('ok');
    expect(health.body.dbDriver).toBe('pglite');

    const rootHtml = await injectRequest(app, { method: 'GET', url: '/' });
    expect(rootHtml.status).toBe(200);
    expect(rootHtml.text).toContain('Hospital Pharmacy Management System');
  });

  it('EXIT TEST: settings change live behaviour, support inheritance, and survive full restart + migration upgrade', async () => {
    const director = await loginAs(app, 'director');
    const sysadmin = await loginAs(app, 'sysadmin');

    const locRes = await injectRequest(app, {
      method: 'GET',
      url: '/api/locations',
      headers: { Cookie: director.cookie },
    });
    expect(locRes.status).toBe(200);

    const locs = locRes.body.items as Array<{ id: string; code: string; type: string }>;
    const opdUnit = locs.find((l) => l.code === 'UNIT-OPD')!;
    const opdDisp = locs.find((l) => l.code === 'DISP-OPD-1')!;
    const emgDisp = locs.find((l) => l.code === 'DISP-EMG-1')!;
    const wardMed = locs.find((l) => l.code === 'WARD-MED-A')!;
    const mainStore = locs.find((l) => l.code === 'MAIN-STORE')!;

    expect(opdDisp).toBeDefined();
    expect(wardMed).toBeDefined();

    // 1. Verify default behaviours BEFORE setting changes
    const beforeDisp = await injectRequest(app, {
      method: 'GET',
      url: `/api/locations/${opdDisp.id}/supply-sources`,
      headers: { Cookie: director.cookie },
    });
    expect(beforeDisp.status).toBe(200);
    expect(beforeDisp.body.policy).toBe('PARENT_UNIT_ONLY');
    expect(beforeDisp.body.sources.map((s: any) => s.code)).toEqual(['UNIT-OPD']);

    const beforeWard = await injectRequest(app, {
      method: 'GET',
      url: `/api/locations/${wardMed.id}/supply-sources`,
      headers: { Cookie: director.cookie },
    });
    expect(beforeWard.status).toBe(200);
    expect(beforeWard.body.allowed).toBe(true);

    // Device registration with SYNC.DEVICE_REGISTRATION = true -> PENDING
    const dev1 = await injectRequest(app, {
      method: 'POST',
      url: '/api/devices',
      headers: { Cookie: sysadmin.cookie, 'X-CSRF-Token': sysadmin.csrf },
      body: { name: 'OPD POS 1', locationId: opdDisp.id, publicFingerprint: 'fp-opd-1' },
    });
    expect(dev1.status).toBe(201);
    expect(dev1.body.device.status).toBe('PENDING');

    // 2. Apply policy changes through Settings Centre API
    const upd1 = await injectRequest(app, {
      method: 'PUT',
      url: '/api/settings/ORD.DISPENSARY_SOURCES',
      headers: { Cookie: director.cookie, 'X-CSRF-Token': director.csrf },
      body: {
        scope: 'LOCATION',
        locationId: opdDisp.id,
        value: 'PARENT_OR_MAIN_STORE',
        reason: 'Enable direct Main Store ordering for busy OPD dispensary',
      },
    });
    expect(upd1.status).toBe(200);

    const upd2 = await injectRequest(app, {
      method: 'PUT',
      url: '/api/settings/WF.WARD_ORDERING',
      headers: { Cookie: director.cookie, 'X-CSRF-Token': director.csrf },
      body: {
        scope: 'SYSTEM',
        value: false,
        reason: 'Temporarily pause ward bulk requisitions during audit',
      },
    });
    expect(upd2.status).toBe(200);

    const upd3 = await injectRequest(app, {
      method: 'PUT',
      url: '/api/settings/WF.PHARMACIST_VERIFICATION',
      headers: { Cookie: director.cookie, 'X-CSRF-Token': director.csrf },
      body: {
        scope: 'LOCATION',
        locationId: opdUnit.id,
        value: false,
        reason: 'OTC fast-track pilot in OPD Unit',
      },
    });
    expect(upd3.status).toBe(200);

    const upd4 = await injectRequest(app, {
      method: 'PUT',
      url: '/api/settings/SYNC.DEVICE_REGISTRATION',
      headers: { Cookie: sysadmin.cookie, 'X-CSRF-Token': sysadmin.csrf },
      body: {
        scope: 'SYSTEM',
        value: false,
        reason: 'Auto-approve trusted LAN terminals during rollout',
      },
    });
    expect(upd4.status).toBe(200);

    // 3. Verify immediate runtime behavioural change
    const afterOpdDisp = await injectRequest(app, {
      method: 'GET',
      url: `/api/locations/${opdDisp.id}/supply-sources`,
      headers: { Cookie: director.cookie },
    });
    expect(afterOpdDisp.status).toBe(200);
    expect(afterOpdDisp.body.policy).toBe('PARENT_OR_MAIN_STORE');
    expect(afterOpdDisp.body.sources.map((s: any) => s.code)).toContain('MAIN-STORE');

    // Emergency Dispensary remains isolated to PARENT_UNIT_ONLY
    const afterEmgDisp = await injectRequest(app, {
      method: 'GET',
      url: `/api/locations/${emgDisp.id}/supply-sources`,
      headers: { Cookie: director.cookie },
    });
    expect(afterEmgDisp.body.policy).toBe('PARENT_UNIT_ONLY');
    expect(afterEmgDisp.body.sources.map((s: any) => s.code)).toEqual(['UNIT-EMG']);

    // Ward ordering is now blocked
    const afterWard = await injectRequest(app, {
      method: 'GET',
      url: `/api/locations/${wardMed.id}/supply-sources`,
      headers: { Cookie: director.cookie },
    });
    expect(afterWard.body.allowed).toBe(false);

    // Inheritance check: OPD Dispensary inherits WF.PHARMACIST_VERIFICATION = false from Parent Unit
    const inherited = await injectRequest(app, {
      method: 'GET',
      url: `/api/settings/WF.PHARMACIST_VERIFICATION/effective?locationId=${opdDisp.id}`,
      headers: { Cookie: director.cookie },
    });
    expect(inherited.status).toBe(200);
    expect(inherited.body.value).toBe(false);
    expect(inherited.body.source).toBe('PARENT_UNIT');

    // Device registration now auto-approves with unique receipt block
    const dev2 = await injectRequest(app, {
      method: 'POST',
      url: '/api/devices',
      headers: { Cookie: sysadmin.cookie, 'X-CSRF-Token': sysadmin.csrf },
      body: { name: 'Main Store Terminal', locationId: mainStore.id, publicFingerprint: 'fp-ms-1' },
    });
    expect(dev2.status).toBe(201);
    expect(dev2.body.device.status).toBe('APPROVED');
    expect(dev2.body.device.receipt_block_prefix).not.toBe(dev1.body.device.receipt_block_prefix);

    // 4. FULL RESTART: shut down NestJS + PostgreSQL engine, then boot fresh instance from same disk data
    await app.close();
    app = await createConfiguredApp();

    // 5. SIMULATE UPGRADE: run a new migration and add a new setting definition
    const db = app.get(DatabaseService);
    const config = app.get(ConfigService);
    const applied = await db.runMigrations([
      {
        version: '0002',
        name: 'phase0_upgrade_survival_check',
        sql: 'CREATE TABLE IF NOT EXISTS _upgrade_probe (id TEXT PRIMARY KEY);',
      },
    ]);
    expect(applied).toContain('0002');

    await config.syncDefinitions([
      {
        id: 'GEN.UPGRADE_PROBE_FLAG',
        group: 'GENERAL',
        label: 'Upgrade Probe Flag',
        description: 'Added during simulated upgrade',
        dataType: 'BOOLEAN',
        allowedScopes: ['SYSTEM'],
        defaultValue: true,
        viewPermission: PERMISSIONS.SETTINGS_VIEW,
        editPermission: PERMISSIONS.SETTINGS_EDIT_GENERAL,
        securitySensitive: false,
      },
    ]);

    // 6. Verify all saved settings, history, and behaviours survived BOTH restart and upgrade!
    const directorAfter = await loginAs(app, 'director');

    const persistedWard = await injectRequest(app, {
      method: 'GET',
      url: `/api/locations/${wardMed.id}/supply-sources`,
      headers: { Cookie: directorAfter.cookie },
    });
    expect(persistedWard.body.allowed).toBe(false);

    const persistedDisp = await injectRequest(app, {
      method: 'GET',
      url: `/api/locations/${opdDisp.id}/supply-sources`,
      headers: { Cookie: directorAfter.cookie },
    });
    expect(persistedDisp.body.policy).toBe('PARENT_OR_MAIN_STORE');

    const historyRes = await injectRequest(app, {
      method: 'GET',
      url: '/api/settings/WF.WARD_ORDERING/history',
      headers: { Cookie: directorAfter.cookie },
    });
    expect(historyRes.status).toBe(200);
    expect(historyRes.body.items.length).toBeGreaterThanOrEqual(1);
    expect(historyRes.body.items[0].reason).toContain('pause ward bulk requisitions');

    const newDefEff = await config.getEffective<boolean>('GEN.UPGRADE_PROBE_FLAG', null);
    expect(newDefEff.value).toBe(true);
    expect(newDefEff.source).toBe('DEFAULT');
  });

  it('enforces server-side RBAC, CSRF protection, and Segregation of Duties', async () => {
    const cashier = await loginAs(app, 'cashier1');
    const sysadmin = await loginAs(app, 'sysadmin');

    // Cashier cannot modify security-sensitive workflow settings even via direct API call
    const forbiddenRes = await injectRequest(app, {
      method: 'PUT',
      url: '/api/settings/WF.SEGREGATION',
      headers: { Cookie: cashier.cookie, 'X-CSRF-Token': cashier.csrf },
      body: { scope: 'SYSTEM', value: false, reason: 'Unauthorized attempt' },
    });
    expect(forbiddenRes.status).toBe(403);

    // Missing CSRF token on state-changing request is blocked
    const noCsrf = await injectRequest(app, {
      method: 'PUT',
      url: '/api/settings/SYNC.AUTO',
      headers: { Cookie: sysadmin.cookie },
      body: { scope: 'SYSTEM', value: false, reason: 'Missing CSRF' },
    });
    expect(noCsrf.status).toBe(403);

    // System Administrator cannot grant POS sales rights to SA role (hard SoD)
    const badSaRole = await injectRequest(app, {
      method: 'PUT',
      url: '/api/roles/SA/permissions',
      headers: { Cookie: sysadmin.cookie, 'X-CSRF-Token': sysadmin.csrf },
      body: { permissions: [PERMISSIONS.USERS_MANAGE, PERMISSIONS.POS_SALE_CREATE] },
    });
    expect(badSaRole.status).toBe(400);

    // SegregationOfDutiesService blocks self-approval when WF.SEGREGATION is on
    const sod = app.get(SegregationOfDutiesService);
    await expect(
      sod.assertDistinctActor({
        action: 'ADJUSTMENT_APPROVE',
        entityType: 'adjustment',
        entityId: 'adj-1',
        creatorUserId: cashier.user.userId,
        approverUserId: cashier.user.userId,
        approverUsername: cashier.user.username,
        approverRoles: cashier.user.roles,
      }),
    ).rejects.toThrow(/Segregation of duties/i);
  });

  it('enforces append-only PostgreSQL immutability triggers and unbroken SHA-256 audit hash chain', async () => {
    const db = app.get(DatabaseService);
    const audit = app.get(AuditService);
    const auditor = await loginAs(app, 'auditor');

    // Attempt direct SQL tampering on audit_log and setting_history
    await expect(db.query("UPDATE audit_log SET action = 'TAMPERED' WHERE seq = 1")).rejects.toThrow(
      /immutable/i,
    );
    await expect(db.query('DELETE FROM audit_log WHERE seq = 1')).rejects.toThrow(/immutable/i);
    await expect(db.query('DELETE FROM setting_history')).rejects.toThrow(/immutable/i);

    // Cryptographic chain check via API and service
    const verifyRes = await injectRequest(app, {
      method: 'GET',
      url: '/api/audit/verify',
      headers: { Cookie: auditor.cookie },
    });
    expect(verifyRes.status).toBe(200);
    expect(verifyRes.body.valid).toBe(true);
    expect(verifyRes.body.totalChecked).toBeGreaterThan(5);

    const directVerify = await audit.verifyChain();
    expect(directVerify.valid).toBe(true);
  });

  it('enforces idempotency keys on retries and generates sequential unique document numbers', async () => {
    const sysadmin = await loginAs(app, 'sysadmin');
    const idempKey = `idem-test-${Date.now()}`;

    const first = await injectRequest(app, {
      method: 'POST',
      url: '/api/numbering/allocate',
      headers: {
        Cookie: sysadmin.cookie,
        'X-CSRF-Token': sysadmin.csrf,
        'Idempotency-Key': idempKey,
      },
      body: { docType: 'REQ', locationId: null },
    });
    expect(first.status).toBe(201);

    // Retry with same Idempotency-Key must replay identical documentNumber
    const retry = await injectRequest(app, {
      method: 'POST',
      url: '/api/numbering/allocate',
      headers: {
        Cookie: sysadmin.cookie,
        'X-CSRF-Token': sysadmin.csrf,
        'Idempotency-Key': idempKey,
      },
      body: { docType: 'REQ', locationId: null },
    });
    expect(retry.status).toBe(201);
    expect(retry.headers['x-idempotent-replay']).toBe('true');
    expect(retry.body.documentNumber).toBe(first.body.documentNumber);

    // Same key with different payload -> 409 Conflict
    const conflict = await injectRequest(app, {
      method: 'POST',
      url: '/api/numbering/allocate',
      headers: {
        Cookie: sysadmin.cookie,
        'X-CSRF-Token': sysadmin.csrf,
        'Idempotency-Key': idempKey,
      },
      body: { docType: 'PO', locationId: null },
    });
    expect(conflict.status).toBe(409);

    // New key produces next sequential number
    const second = await injectRequest(app, {
      method: 'POST',
      url: '/api/numbering/allocate',
      headers: {
        Cookie: sysadmin.cookie,
        'X-CSRF-Token': sysadmin.csrf,
        'Idempotency-Key': `${idempKey}-2`,
      },
      body: { docType: 'REQ', locationId: null },
    });
    expect(second.status).toBe(201);
    expect(second.body.documentNumber).not.toBe(first.body.documentNumber);
  });

  it('supports quick counter user switching with PIN and persists per-user text zoom preferences', async () => {
    const director = await loginAs(app, 'director');

    const switched = await injectRequest(app, {
      method: 'POST',
      url: '/api/auth/switch-user',
      headers: { Cookie: director.cookie, 'X-CSRF-Token': director.csrf },
      body: { username: 'cashier1', passwordOrPin: '1234' },
    });
    expect(switched.status).toBe(201);
    expect(switched.body.user.username).toBe('cashier1');

    const cookies = switched.headers['set-cookie'];
    const cashierCookie = Array.isArray(cookies)
      ? cookies.map((c) => c.split(';')[0]).join('; ')
      : typeof cookies === 'string'
        ? cookies.split(';')[0] ?? ''
        : '';

    const pref = await injectRequest(app, {
      method: 'PATCH',
      url: '/api/auth/preferences',
      headers: { Cookie: cashierCookie, 'X-CSRF-Token': switched.body.csrfToken },
      body: { textScale: 130 },
    });
    expect(pref.status).toBe(200);
    expect(pref.body.user.textScale).toBe(130);
  });
});
