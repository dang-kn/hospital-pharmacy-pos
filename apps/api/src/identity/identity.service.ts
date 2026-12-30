import {
  Injectable,
  BadRequestException,
  UnauthorizedException,
  ForbiddenException,
  NotFoundException,
  OnModuleInit,
} from '@nestjs/common';
import {
  ROLE_DEFINITIONS,
  PERMISSION_CATALOG,
  DEFAULT_ROLE_PERMISSIONS,
  RoleCode,
} from '@pharmacy/shared';
import { DatabaseService } from '../database/database.service';
import { AuditService } from '../audit/audit.service';
import { ConfigService } from '../config/config.service';
import { hashPassword, verifyPassword, randomToken, sha256, uuid } from '../common/crypto';
import { AuthenticatedUser, UserRoleAssignment } from './auth.types';

const IDLE_MINUTES = Number(process.env.SESSION_IDLE_MINUTES || 30);
const MAX_HOURS = Number(process.env.SESSION_MAX_HOURS || 12);

@Injectable()
export class IdentityService implements OnModuleInit {
  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
    private readonly config: ConfigService,
  ) {}

  async onModuleInit(): Promise<void> {
    await this.db.init();
    await this.syncRolesAndPermissions();
  }

  /**
   * Upgrade-safe sync of system roles and permission catalog.
   * Adds new roles/permissions without removing custom administrator edits.
   */
  async syncRolesAndPermissions(): Promise<void> {
    for (const perm of PERMISSION_CATALOG) {
      await this.db.query(
        `INSERT INTO permissions (code, module, description)
         VALUES ($1, $2, $3)
         ON CONFLICT (code) DO UPDATE SET module = EXCLUDED.module, description = EXCLUDED.description`,
        [perm.code, perm.module, perm.description],
      );
    }

    for (const roleDef of ROLE_DEFINITIONS) {
      const existing = await this.db.query<{ id: string }>(
        'SELECT id FROM roles WHERE code = $1',
        [roleDef.code],
      );
      let roleId = existing.rows[0]?.id;
      const isNew = !roleId;

      if (!roleId) {
        roleId = uuid();
        await this.db.query(
          `INSERT INTO roles (id, code, name, description, is_system)
           VALUES ($1, $2, $3, $4, $5)`,
          [roleId, roleDef.code, roleDef.name, roleDef.description, roleDef.isSystemRole],
        );
      }

      // Only seed default role permissions on initial creation so admin customizations persist across upgrades
      if (isNew) {
        const defaultPerms = DEFAULT_ROLE_PERMISSIONS[roleDef.code as RoleCode] ?? [];
        for (const permCode of defaultPerms) {
          await this.db.query(
            `INSERT INTO role_permissions (role_id, permission_code)
             VALUES ($1, $2) ON CONFLICT DO NOTHING`,
            [roleId, permCode],
          );
        }
      }
    }
  }

  async createUser(input: {
    username: string;
    fullName: string;
    email?: string | null;
    phone?: string;
    password: string;
    pin?: string;
    defaultLocationId?: string | null;
    roles: Array<{ roleCode: string; locationId?: string | null }>;
    actor?: { userId: string; username: string; roles: string[]; ipAddress?: string };
  }) {
    const username = input.username.trim().toLowerCase();
    if (username.length < 3) {
      throw new BadRequestException('Username must be at least 3 characters.');
    }
    if (!input.password || input.password.length < 8) {
      throw new BadRequestException('Password must be at least 8 characters.');
    }

    const passwordHash = await hashPassword(input.password);
    const pinHash = input.pin ? await hashPassword(input.pin) : null;
    const userId = uuid();

    await this.db.transaction(async (tx) => {
      await tx.query(
        `INSERT INTO users (id, username, full_name, email, phone, password_hash, pin_hash, default_location_id, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [
          userId,
          username,
          input.fullName.trim(),
          input.email?.trim() || null,
          input.phone?.trim() || '',
          passwordHash,
          pinHash,
          input.defaultLocationId ?? null,
          input.actor?.userId ?? null,
        ],
      );

      for (const assignment of input.roles) {
        const roleRes = await tx.query<{ id: string }>('SELECT id FROM roles WHERE code = $1', [
          assignment.roleCode,
        ]);
        const role = roleRes.rows[0];
        if (!role) {
          throw new BadRequestException(`Unknown role code: ${assignment.roleCode}`);
        }
        await tx.query(
          `INSERT INTO user_roles (id, user_id, role_id, location_id, assigned_by)
           VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING`,
          [uuid(), userId, role.id, assignment.locationId ?? null, input.actor?.userId ?? null],
        );
      }

      await this.audit.record(
        {
          actorUserId: input.actor?.userId ?? null,
          actorUsername: input.actor?.username ?? 'SYSTEM',
          actorRoles: input.actor?.roles ?? [],
          action: 'USER_CREATED',
          entityType: 'user',
          entityId: userId,
          outcome: 'SUCCESS',
          ipAddress: input.actor?.ipAddress,
          metadata: { username, roles: input.roles },
        },
        tx,
      );
    });

    return this.getUserById(userId);
  }

  async getUserById(userId: string) {
    const userRes = await this.db.query<{
      id: string;
      username: string;
      full_name: string;
      email: string | null;
      phone: string;
      is_active: boolean;
      text_scale: number;
      default_location_id: string | null;
      last_login_at: string | null;
      created_at: string;
    }>(
      `SELECT id, username, full_name, email, phone, is_active, text_scale, default_location_id, last_login_at, created_at
       FROM users WHERE id = $1`,
      [userId],
    );
    const user = userRes.rows[0];
    if (!user) return null;

    const assignments = await this.loadUserRoleAssignments(userId);
    return { ...user, assignments };
  }

  async listUsers() {
    const res = await this.db.query<{
      id: string;
      username: string;
      full_name: string;
      email: string | null;
      phone: string;
      is_active: boolean;
      text_scale: number;
      default_location_id: string | null;
      last_login_at: string | null;
    }>(
      `SELECT id, username, full_name, email, phone, is_active, text_scale, default_location_id, last_login_at
       FROM users ORDER BY full_name ASC`,
    );

    const out = [];
    for (const u of res.rows) {
      const assignments = await this.loadUserRoleAssignments(u.id);
      out.push({ ...u, assignments });
    }
    return out;
  }

  async updateUserPreferences(userId: string, textScale: number, defaultLocationId?: string | null) {
    if (![100, 115, 130].includes(textScale)) {
      throw new BadRequestException('textScale must be 100, 115, or 130.');
    }
    await this.db.query(
      `UPDATE users SET text_scale = $1, default_location_id = COALESCE($2, default_location_id), updated_at = NOW()
       WHERE id = $3`,
      [textScale, defaultLocationId ?? null, userId],
    );
    return this.getUserById(userId);
  }

  async assignRole(input: {
    userId: string;
    roleCode: string;
    locationId?: string | null;
    actor: { userId: string; username: string; roles: string[]; ipAddress?: string };
  }) {
    const roleRes = await this.db.query<{ id: string }>('SELECT id FROM roles WHERE code = $1', [
      input.roleCode,
    ]);
    const role = roleRes.rows[0];
    if (!role) throw new NotFoundException(`Role ${input.roleCode} not found.`);

    await this.db.transaction(async (tx) => {
      await tx.query(
        `INSERT INTO user_roles (id, user_id, role_id, location_id, assigned_by)
         VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING`,
        [uuid(), input.userId, role.id, input.locationId ?? null, input.actor.userId],
      );
      await this.audit.record(
        {
          actorUserId: input.actor.userId,
          actorUsername: input.actor.username,
          actorRoles: input.actor.roles,
          locationId: input.locationId ?? null,
          action: 'USER_ROLE_ASSIGNED',
          entityType: 'user',
          entityId: input.userId,
          outcome: 'SUCCESS',
          ipAddress: input.actor.ipAddress,
          metadata: { roleCode: input.roleCode, locationId: input.locationId ?? null },
        },
        tx,
      );
    });
    return this.getUserById(input.userId);
  }

  async listRoles() {
    const rolesRes = await this.db.query<{
      id: string;
      code: string;
      name: string;
      description: string;
      is_system: boolean;
    }>('SELECT * FROM roles ORDER BY code ASC');

    const rpRes = await this.db.query<{ role_id: string; permission_code: string }>(
      'SELECT role_id, permission_code FROM role_permissions ORDER BY permission_code ASC',
    );
    const byRole = new Map<string, string[]>();
    for (const row of rpRes.rows) {
      const list = byRole.get(row.role_id) ?? [];
      list.push(row.permission_code);
      byRole.set(row.role_id, list);
    }

    return rolesRes.rows.map((r) => ({
      ...r,
      permissions: byRole.get(r.id) ?? [],
    }));
  }

  async updateRolePermissions(input: {
    roleCode: string;
    permissions: string[];
    actor: { userId: string; username: string; roles: string[]; ipAddress?: string };
  }) {
    const roleRes = await this.db.query<{ id: string }>('SELECT id FROM roles WHERE code = $1', [
      input.roleCode,
    ]);
    const role = roleRes.rows[0];
    if (!role) throw new NotFoundException(`Role ${input.roleCode} not found.`);

    // Enforce hard SoD rule: SA cannot be granted dispensing or cash sale rights
    if (input.roleCode === 'SA') {
      const forbiddenForSA = ['pos.sale.create', 'dispense.perform', 'pos.shift.operate', 'controlled_drug.operate'];
      const violation = input.permissions.find((p) => forbiddenForSA.includes(p));
      if (violation) {
        throw new BadRequestException(
          `Segregation of duties prohibits granting ${violation} to System Administrator (SA).`,
        );
      }
    }

    await this.db.transaction(async (tx) => {
      await tx.query('DELETE FROM role_permissions WHERE role_id = $1', [role.id]);
      for (const perm of input.permissions) {
        await tx.query(
          'INSERT INTO role_permissions (role_id, permission_code) VALUES ($1, $2) ON CONFLICT DO NOTHING',
          [role.id, perm],
        );
      }
      await this.audit.record(
        {
          actorUserId: input.actor.userId,
          actorUsername: input.actor.username,
          actorRoles: input.actor.roles,
          action: 'ROLE_PERMISSIONS_UPDATED',
          entityType: 'role',
          entityId: input.roleCode,
          outcome: 'SUCCESS',
          ipAddress: input.actor.ipAddress,
          metadata: { permissions: input.permissions },
        },
        tx,
      );
    });

    return this.listRoles();
  }

  async loadUserRoleAssignments(userId: string): Promise<UserRoleAssignment[]> {
    const rows = await this.db.query<{
      role_id: string;
      role_code: string;
      role_name: string;
      location_id: string | null;
      location_name: string | null;
    }>(
      `SELECT r.id AS role_id, r.code AS role_code, r.name AS role_name,
              ur.location_id, l.name AS location_name
       FROM user_roles ur
       JOIN roles r ON r.id = ur.role_id
       LEFT JOIN locations l ON l.id = ur.location_id
       WHERE ur.user_id = $1`,
      [userId],
    );

    const assignments: UserRoleAssignment[] = [];
    for (const row of rows.rows) {
      const perms = await this.db.query<{ permission_code: string }>(
        'SELECT permission_code FROM role_permissions WHERE role_id = $1',
        [row.role_id],
      );
      assignments.push({
        roleCode: row.role_code,
        roleName: row.role_name,
        locationId: row.location_id,
        locationName: row.location_name,
        permissions: perms.rows.map((p) => p.permission_code),
      });
    }
    return assignments;
  }

  async login(input: {
    username: string;
    password: string;
    locationId?: string | null;
    deviceId?: string | null;
    ipAddress?: string;
    userAgent?: string;
  }) {
    const username = input.username.trim().toLowerCase();
    const userRes = await this.db.query<{
      id: string;
      username: string;
      full_name: string;
      password_hash: string;
      is_active: boolean;
      text_scale: number;
      default_location_id: string | null;
    }>('SELECT * FROM users WHERE username = $1', [username]);

    const user = userRes.rows[0];
    if (!user || !user.is_active) {
      await this.audit.record({
        actorUsername: username,
        action: 'AUTH_LOGIN_FAILED',
        entityType: 'session',
        outcome: 'FAILURE',
        ipAddress: input.ipAddress,
        metadata: { reason: 'Invalid credentials or inactive account' },
      });
      throw new UnauthorizedException('Invalid username or password.');
    }

    const ok = await verifyPassword(input.password, user.password_hash);
    if (!ok) {
      await this.audit.record({
        actorUserId: user.id,
        actorUsername: user.username,
        action: 'AUTH_LOGIN_FAILED',
        entityType: 'session',
        entityId: user.id,
        outcome: 'FAILURE',
        ipAddress: input.ipAddress,
        metadata: { reason: 'Wrong password' },
      });
      throw new UnauthorizedException('Invalid username or password.');
    }

    const rawToken = randomToken(32);
    const tokenHash = sha256(rawToken);
    const csrfToken = randomToken(24);
    const sessionId = uuid();
    const expiresAt = new Date(Date.now() + MAX_HOURS * 3600 * 1000);
    const activeLocationId = input.locationId ?? user.default_location_id ?? null;

    await this.db.transaction(async (tx) => {
      await tx.query(
        `INSERT INTO sessions (id, token_hash, csrf_token, user_id, active_location_id, device_id, ip_address, user_agent, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [
          sessionId,
          tokenHash,
          csrfToken,
          user.id,
          activeLocationId,
          input.deviceId ?? null,
          input.ipAddress ?? '',
          input.userAgent ?? '',
          expiresAt.toISOString(),
        ],
      );
      await tx.query('UPDATE users SET last_login_at = NOW() WHERE id = $1', [user.id]);
      await this.audit.record(
        {
          actorUserId: user.id,
          actorUsername: user.username,
          locationId: activeLocationId,
          deviceId: input.deviceId ?? null,
          action: 'AUTH_LOGIN_SUCCESS',
          entityType: 'session',
          entityId: sessionId,
          outcome: 'SUCCESS',
          ipAddress: input.ipAddress,
        },
        tx,
      );
    });

    const authUser = await this.validateSessionToken(rawToken);
    return {
      sessionToken: rawToken,
      csrfToken,
      user: authUser!,
    };
  }

  async switchUser(input: {
    previousSessionId: string;
    username: string;
    passwordOrPin: string;
    locationId?: string | null;
    ipAddress?: string;
    userAgent?: string;
  }) {
    await this.logout(input.previousSessionId, input.ipAddress);
    const username = input.username.trim().toLowerCase();
    const userRes = await this.db.query<{
      id: string;
      username: string;
      password_hash: string;
      pin_hash: string | null;
      is_active: boolean;
    }>('SELECT id, username, password_hash, pin_hash, is_active FROM users WHERE username = $1', [
      username,
    ]);
    const user = userRes.rows[0];
    if (!user || !user.is_active) {
      throw new UnauthorizedException('Invalid credentials for user switch.');
    }

    const pinMatch = user.pin_hash ? await verifyPassword(input.passwordOrPin, user.pin_hash) : false;
    const passMatch = pinMatch || (await verifyPassword(input.passwordOrPin, user.password_hash));
    if (!passMatch) {
      throw new UnauthorizedException('Invalid password or counter PIN.');
    }

    // Create new session directly
    const rawToken = randomToken(32);
    const tokenHash = sha256(rawToken);
    const csrfToken = randomToken(24);
    const sessionId = uuid();
    const expiresAt = new Date(Date.now() + MAX_HOURS * 3600 * 1000);

    await this.db.transaction(async (tx) => {
      await tx.query(
        `INSERT INTO sessions (id, token_hash, csrf_token, user_id, active_location_id, ip_address, user_agent, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [
          sessionId,
          tokenHash,
          csrfToken,
          user.id,
          input.locationId ?? null,
          input.ipAddress ?? '',
          input.userAgent ?? '',
          expiresAt.toISOString(),
        ],
      );
      await this.audit.record(
        {
          actorUserId: user.id,
          actorUsername: user.username,
          locationId: input.locationId ?? null,
          action: 'AUTH_QUICK_SWITCH',
          entityType: 'session',
          entityId: sessionId,
          outcome: 'SUCCESS',
          ipAddress: input.ipAddress,
        },
        tx,
      );
    });

    const authUser = await this.validateSessionToken(rawToken);
    return { sessionToken: rawToken, csrfToken, user: authUser! };
  }

  async setActiveLocation(sessionId: string, locationId: string) {
    const locRes = await this.db.query<{ id: string }>(
      'SELECT id FROM locations WHERE id = $1 AND is_active = TRUE AND is_virtual = FALSE',
      [locationId],
    );
    if (locRes.rows.length === 0) {
      throw new BadRequestException('Invalid or inactive location.');
    }
    await this.db.query('UPDATE sessions SET active_location_id = $1 WHERE id = $2', [
      locationId,
      sessionId,
    ]);
  }

  async logout(sessionId: string, ipAddress?: string) {
    const res = await this.db.query<{ user_id: string }>(
      'UPDATE sessions SET revoked_at = NOW() WHERE id = $1 AND revoked_at IS NULL RETURNING user_id',
      [sessionId],
    );
    if (res.rows[0]) {
      await this.audit.record({
        actorUserId: res.rows[0].user_id,
        action: 'AUTH_LOGOUT',
        entityType: 'session',
        entityId: sessionId,
        outcome: 'SUCCESS',
        ipAddress,
      });
    }
  }

  async validateSessionToken(rawToken: string): Promise<AuthenticatedUser | null> {
    const tokenHash = sha256(rawToken);
    const res = await this.db.query<{
      session_id: string;
      csrf_token: string;
      active_location_id: string | null;
      device_id: string | null;
      last_activity_at: string | Date;
      expires_at: string | Date;
      revoked_at: string | Date | null;
      user_id: string;
      username: string;
      full_name: string;
      is_active: boolean;
      text_scale: number;
    }>(
      `SELECT s.id AS session_id, s.csrf_token, s.active_location_id, s.device_id,
              s.last_activity_at, s.expires_at, s.revoked_at,
              u.id AS user_id, u.username, u.full_name, u.is_active, u.text_scale
       FROM sessions s
       JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = $1`,
      [tokenHash],
    );

    const row = res.rows[0];
    if (!row || !row.is_active || row.revoked_at) return null;

    const now = Date.now();
    if (new Date(row.expires_at).getTime() < now) return null;
    if (now - new Date(row.last_activity_at).getTime() > IDLE_MINUTES * 60 * 1000) {
      await this.db.query('UPDATE sessions SET revoked_at = NOW() WHERE id = $1', [row.session_id]);
      return null;
    }

    await this.db.query('UPDATE sessions SET last_activity_at = NOW() WHERE id = $1', [
      row.session_id,
    ]);

    const assignments = await this.loadUserRoleAssignments(row.user_id);
    const roles = Array.from(new Set(assignments.map((a) => a.roleCode)));
    const effectivePermissions = new Set<string>();

    for (const a of assignments) {
      if (a.locationId === null || a.locationId === row.active_location_id) {
        for (const p of a.permissions) effectivePermissions.add(p);
      }
    }

    const hasPermission = (permission: string, locationId?: string | null): boolean => {
      const targetLoc = locationId !== undefined ? locationId : row.active_location_id;
      for (const a of assignments) {
        if (!a.permissions.includes(permission)) continue;
        if (a.locationId === null) return true;
        if (targetLoc && a.locationId === targetLoc) return true;
      }
      return false;
    };

    return {
      userId: row.user_id,
      username: row.username,
      fullName: row.full_name,
      textScale: (row.text_scale as 100 | 115 | 130) || 100,
      sessionId: row.session_id,
      csrfToken: row.csrf_token,
      activeLocationId: row.active_location_id,
      deviceId: row.device_id,
      roles,
      assignments,
      effectivePermissions,
      hasPermission,
    };
  }

  // --- Device Registration & Offline Receipt Number Blocks (Built into Phase 0!) ---

  async registerDevice(input: {
    name: string;
    locationId: string;
    publicFingerprint: string;
    actor: { userId: string; username: string; roles: string[]; ipAddress?: string };
  }) {
    const locRes = await this.db.query<{ id: string; code: string }>(
      'SELECT id, code FROM locations WHERE id = $1 AND is_active = TRUE AND is_virtual = FALSE',
      [input.locationId],
    );
    const loc = locRes.rows[0];
    if (!loc) throw new BadRequestException('Invalid location for device registration.');

    // Read live policy from Configuration Engine!
    const approvalRequired = await this.config.getValue<boolean>('SYNC.DEVICE_REGISTRATION', null);
    const initialStatus = approvalRequired ? 'PENDING' : 'APPROVED';

    const countRes = await this.db.query<{ cnt: string }>('SELECT COUNT(*)::text AS cnt FROM devices');
    const seq = Number(countRes.rows[0]?.cnt ?? 0) + 1;
    const deviceCode = `DEV-${loc.code}-${String(seq).padStart(3, '0')}`;
    const receiptBlockPrefix = `OFF-${loc.code}-D${String(seq).padStart(3, '0')}`;
    const offlineToken = randomToken(24);
    const deviceId = uuid();

    await this.db.transaction(async (tx) => {
      await tx.query(
        `INSERT INTO devices (
          id, device_code, name, location_id, status, public_fingerprint,
          receipt_block_prefix, offline_token_hash, registered_by,
          approved_by, approved_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        [
          deviceId,
          deviceCode,
          input.name.trim(),
          input.locationId,
          initialStatus,
          input.publicFingerprint.trim(),
          receiptBlockPrefix,
          sha256(offlineToken),
          input.actor.userId,
          approvalRequired ? null : input.actor.userId,
          approvalRequired ? null : new Date().toISOString(),
        ],
      );

      await this.audit.record(
        {
          actorUserId: input.actor.userId,
          actorUsername: input.actor.username,
          actorRoles: input.actor.roles,
          locationId: input.locationId,
          deviceId,
          action: 'DEVICE_REGISTERED',
          entityType: 'device',
          entityId: deviceId,
          outcome: 'SUCCESS',
          ipAddress: input.actor.ipAddress,
          metadata: {
            deviceCode,
            receiptBlockPrefix,
            status: initialStatus,
            policyApprovalRequired: approvalRequired,
          },
        },
        tx,
      );
    });

    const dev = await this.getDevice(deviceId);
    return { device: dev, offlineToken };
  }

  async approveDevice(input: {
    deviceId: string;
    actor: { userId: string; username: string; roles: string[]; ipAddress?: string };
  }) {
    const dev = await this.getDevice(input.deviceId);
    if (!dev) throw new NotFoundException('Device not found.');

    await this.db.transaction(async (tx) => {
      await tx.query(
        `UPDATE devices SET status = 'APPROVED', approved_by = $1, approved_at = NOW(), updated_at = NOW()
         WHERE id = $2`,
        [input.actor.userId, input.deviceId],
      );
      await this.audit.record(
        {
          actorUserId: input.actor.userId,
          actorUsername: input.actor.username,
          actorRoles: input.actor.roles,
          deviceId: input.deviceId,
          locationId: dev.location_id as string,
          action: 'DEVICE_APPROVED',
          entityType: 'device',
          entityId: input.deviceId,
          outcome: 'SUCCESS',
          ipAddress: input.actor.ipAddress,
        },
        tx,
      );
    });
    return this.getDevice(input.deviceId);
  }

  async revokeDevice(input: {
    deviceId: string;
    reason: string;
    actor: { userId: string; username: string; roles: string[]; ipAddress?: string };
  }) {
    const dev = await this.getDevice(input.deviceId);
    if (!dev) throw new NotFoundException('Device not found.');

    await this.db.transaction(async (tx) => {
      await tx.query(
        `UPDATE devices SET status = 'REVOKED', updated_at = NOW() WHERE id = $1`,
        [input.deviceId],
      );
      await this.audit.record(
        {
          actorUserId: input.actor.userId,
          actorUsername: input.actor.username,
          actorRoles: input.actor.roles,
          deviceId: input.deviceId,
          locationId: dev.location_id as string,
          action: 'DEVICE_REVOKED',
          entityType: 'device',
          entityId: input.deviceId,
          outcome: 'SUCCESS',
          ipAddress: input.actor.ipAddress,
          metadata: { reason: input.reason },
        },
        tx,
      );
    });
    return this.getDevice(input.deviceId);
  }

  async getDevice(deviceId: string) {
    const res = await this.db.query(
      `SELECT d.*, l.name AS location_name, l.code AS location_code
       FROM devices d
       JOIN locations l ON l.id = d.location_id
       WHERE d.id = $1`,
      [deviceId],
    );
    return res.rows[0] ?? null;
  }

  async listDevices() {
    const res = await this.db.query(
      `SELECT d.id, d.device_code, d.name, d.location_id, d.status, d.public_fingerprint,
              d.receipt_block_prefix, d.receipt_next_seq, d.registered_by, d.approved_by,
              d.approved_at, d.last_seen_at, d.created_at,
              l.name AS location_name, l.code AS location_code
       FROM devices d
       JOIN locations l ON l.id = d.location_id
       ORDER BY d.created_at DESC`,
    );
    return res.rows;
  }
}
