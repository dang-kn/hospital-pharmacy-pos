import { Injectable } from '@nestjs/common';
import { DatabaseService } from '../database/database.service';
import { DbClient } from '../database/db.interface';
import { sha256, uuid } from '../common/crypto';

export interface AuditEntryInput {
  actorUserId?: string | null;
  actorUsername?: string;
  actorRoles?: string[];
  deviceId?: string | null;
  locationId?: string | null;
  action: string;
  entityType: string;
  entityId?: string | null;
  outcome: 'SUCCESS' | 'DENIED' | 'FAILURE';
  ipAddress?: string;
  metadata?: Record<string, unknown>;
}

export interface AuditLogRow {
  seq: string | number;
  id: string;
  occurred_at: string | Date;
  actor_user_id: string | null;
  actor_username: string;
  actor_roles: string[];
  device_id: string | null;
  location_id: string | null;
  action: string;
  entity_type: string;
  entity_id: string | null;
  outcome: 'SUCCESS' | 'DENIED' | 'FAILURE';
  ip_address: string;
  metadata: Record<string, unknown>;
  prev_hash: string;
  entry_hash: string;
  [column: string]: unknown;
}

function canonicalStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalStringify(item)).join(',')}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) =>
    a.localeCompare(b),
  );
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalStringify(v)}`).join(',')}}`;
}

function computeAuditHash(payload: {
  id: string;
  prevHash: string;
  actorUserId: string | null;
  actorUsername: string;
  action: string;
  entityType: string;
  entityId: string | null;
  outcome: string;
  metadata: Record<string, unknown>;
}): string {
  return sha256(
    [
      payload.id,
      payload.prevHash,
      payload.actorUserId ?? '',
      payload.actorUsername,
      payload.action,
      payload.entityType,
      payload.entityId ?? '',
      payload.outcome,
      canonicalStringify(payload.metadata),
    ].join('|'),
  );
}

@Injectable()
export class AuditService {
  constructor(private readonly db: DatabaseService) {}

  async record(input: AuditEntryInput, tx?: DbClient): Promise<string> {
    const write = async (client: DbClient): Promise<string> => {
      const last = await client.query<{ entry_hash: string }>(
        'SELECT entry_hash FROM audit_log ORDER BY seq DESC LIMIT 1',
      );
      const prevHash = last.rows[0]?.entry_hash ?? 'GENESIS';
      const id = uuid();
      const actorUserId = input.actorUserId ?? null;
      const actorUsername = input.actorUsername ?? 'SYSTEM';
      const actorRoles = input.actorRoles ?? [];
      const entityId = input.entityId ?? null;
      const metadata = input.metadata ?? {};

      const entryHash = computeAuditHash({
        id,
        prevHash,
        actorUserId,
        actorUsername,
        action: input.action,
        entityType: input.entityType,
        entityId,
        outcome: input.outcome,
        metadata,
      });

      await client.query(
        `INSERT INTO audit_log (
          id, actor_user_id, actor_username, actor_roles, device_id, location_id,
          action, entity_type, entity_id, outcome, ip_address, metadata, prev_hash, entry_hash
        ) VALUES ($1,$2,$3,$4::jsonb,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13,$14)`,
        [
          id,
          actorUserId,
          actorUsername,
          JSON.stringify(actorRoles),
          input.deviceId ?? null,
          input.locationId ?? null,
          input.action,
          input.entityType,
          entityId,
          input.outcome,
          input.ipAddress ?? '',
          JSON.stringify(metadata),
          prevHash,
          entryHash,
        ],
      );
      return id;
    };

    if (tx) {
      return write(tx);
    }
    return this.db.transaction(write);
  }

  async list(filters: {
    action?: string;
    entityType?: string;
    entityId?: string;
    actorUserId?: string;
    outcome?: string;
    locationId?: string;
    limit?: number;
    offset?: number;
  }): Promise<{ items: AuditLogRow[]; total: number }> {
    const clauses: string[] = [];
    const params: unknown[] = [];

    const add = (expr: string, val: unknown) => {
      params.push(val);
      clauses.push(expr.replace('?', `$${params.length}`));
    };

    if (filters.action) add('action = ?', filters.action);
    if (filters.entityType) add('entity_type = ?', filters.entityType);
    if (filters.entityId) add('entity_id = ?', filters.entityId);
    if (filters.actorUserId) add('actor_user_id = ?', filters.actorUserId);
    if (filters.outcome) add('outcome = ?', filters.outcome);
    if (filters.locationId) add('location_id = ?', filters.locationId);

    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const limit = Math.min(Math.max(filters.limit ?? 50, 1), 200);
    const offset = Math.max(filters.offset ?? 0, 0);

    const countRes = await this.db.query<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt FROM audit_log ${where}`,
      params,
    );
    const listRes = await this.db.query<AuditLogRow>(
      `SELECT * FROM audit_log ${where} ORDER BY seq DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, limit, offset],
    );

    return {
      items: listRes.rows,
      total: Number(countRes.rows[0]?.cnt ?? 0),
    };
  }

  async verifyChain(): Promise<{ valid: boolean; totalChecked: number; brokenAtSeq?: number }> {
    const res = await this.db.query<AuditLogRow>('SELECT * FROM audit_log ORDER BY seq ASC');
    let expectedPrev = 'GENESIS';

    for (const row of res.rows) {
      if (row.prev_hash !== expectedPrev) {
        return { valid: false, totalChecked: res.rows.length, brokenAtSeq: Number(row.seq) };
      }
      const recomputed = computeAuditHash({
        id: row.id,
        prevHash: row.prev_hash,
        actorUserId: row.actor_user_id,
        actorUsername: row.actor_username,
        action: row.action,
        entityType: row.entity_type,
        entityId: row.entity_id,
        outcome: row.outcome,
        metadata: (row.metadata ?? {}) as Record<string, unknown>,
      });
      if (recomputed !== row.entry_hash) {
        return { valid: false, totalChecked: res.rows.length, brokenAtSeq: Number(row.seq) };
      }
      expectedPrev = row.entry_hash;
    }

    return { valid: true, totalChecked: res.rows.length };
  }
}
