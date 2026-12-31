import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { DatabaseService } from '../database/database.service';
import { AuditService } from '../audit/audit.service';
import { ConfigService } from '../config/config.service';
import { PosService } from '../pos/pos.service';
import { OrderingService } from '../ordering/ordering.service';
import { LedgerActor } from '../ledger/ledger.service';
import { uuid } from '../common/crypto';

export interface OfflineSyncOperationInput {
  idempotencyKey: string;
  operationType: 'POS_SALE' | 'DRAFT_REQUISITION';
  clientCreatedAt: string;
  offlineReceiptNumber?: string;
  clientPriceVersion?: string;
  payload: Record<string, any>;
}

@Injectable()
export class SyncService {
  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
    private readonly config: ConfigService,
    private readonly pos: PosService,
    private readonly ordering: OrderingService,
  ) {}

  /**
   * Server-authoritative offline replay engine (Section 6.8).
   * Never merges client balances — replays every queued operation as a real ledger transaction.
   * Completed offline sales causing stock shortfall or price mismatch are NEVER discarded;
   * they post with exception_flag = true into sync_conflicts for supervisor reconciliation.
   */
  async replayOperations(input: {
    deviceId: string;
    operations: OfflineSyncOperationInput[];
    actor: LedgerActor;
  }) {
    if (!input.operations || input.operations.length === 0) {
      return { processed: [], summary: { applied: 0, replayed: 0, exceptions: 0, rejected: 0 } };
    }

    const devRes = await this.db.query<{ id: string; location_id: string; status: string; device_code: string }>(
      'SELECT id, location_id, status, device_code FROM devices WHERE id = $1',
      [input.deviceId],
    );
    const device = devRes.rows[0];
    if (!device) throw new NotFoundException('Registered workstation device not found.');

    const regRequired = await this.config.getValue<boolean>('SYNC.DEVICE_REGISTRATION', null);
    if (regRequired && device.status !== 'APPROVED') {
      throw new ForbiddenException(
        `Device ${device.device_code} has status ${device.status} and cannot synchronise until approved.`,
      );
    }

    const offlinePolicy = await this.config.getValue<{
      enabled?: boolean;
      allowedOperations?: string[];
    }>('SYNC.OFFLINE_MODE', device.location_id);

    if (offlinePolicy && offlinePolicy.enabled === false) {
      throw new ForbiddenException('Offline POS synchronisation is disabled for this location (SYNC.OFFLINE_MODE).');
    }

    const allowedOps = offlinePolicy?.allowedOperations ?? ['POS_SALE', 'DRAFT_REQUISITION'];
    const actorWithDevice: LedgerActor = { ...input.actor, deviceId: device.id };

    const results: Array<{
      idempotencyKey: string;
      status: 'APPLIED' | 'ACK_ALREADY_APPLIED' | 'APPLIED_WITH_EXCEPTION' | 'REJECTED';
      entityId?: string | null;
      conflictId?: string | null;
      error?: string;
    }> = [];

    let appliedCount = 0;
    let replayedCount = 0;
    let exceptionsCount = 0;
    let rejectedCount = 0;

    for (const op of input.operations) {
      // 1. Idempotency check (retried upload never duplicates!)
      const existingOp = await this.db.query<{
        id: string;
        status: string;
        result_entity_id: string | null;
      }>('SELECT id, status, result_entity_id FROM sync_operations WHERE idempotency_key = $1', [
        op.idempotencyKey,
      ]);
      if (existingOp.rows[0]) {
        replayedCount += 1;
        results.push({
          idempotencyKey: op.idempotencyKey,
          status: 'ACK_ALREADY_APPLIED',
          entityId: existingOp.rows[0].result_entity_id,
        });
        continue;
      }

      if (!allowedOps.includes(op.operationType)) {
        const syncOpId = uuid();
        await this.db.query(
          `INSERT INTO sync_operations (id, idempotency_key, device_id, location_id, operation_type, client_created_at, payload, status, error_message, processed_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,'REJECTED',$8,$9)`,
          [
            syncOpId,
            op.idempotencyKey,
            device.id,
            device.location_id,
            op.operationType,
            op.clientCreatedAt,
            JSON.stringify(op.payload),
            `Operation ${op.operationType} not permitted offline`,
            input.actor.userId,
          ],
        );
        rejectedCount += 1;
        results.push({
          idempotencyKey: op.idempotencyKey,
          status: 'REJECTED',
          error: `Operation ${op.operationType} is not permitted offline.`,
        });
        continue;
      }

      if (op.operationType === 'POS_SALE') {
        const syncOpId = uuid();
        try {
          const sale = await this.pos.createSale({
            locationId: device.location_id,
            shiftId: op.payload.shiftId ?? null,
            customerName: op.payload.customerName || 'Walk-in Customer',
            customerSex: op.payload.customerSex || 'UNSPECIFIED',
            lines: op.payload.lines,
            payments: op.payload.payments,
            offlineReceiptNumber: op.offlineReceiptNumber || `OFF-${op.idempotencyKey.slice(0, 10)}`,
            offlineException: false,
            idempotencyKey: op.idempotencyKey,
            actor: actorWithDevice,
          });

          const priceMismatch =
            Boolean(op.clientPriceVersion) &&
            Boolean(sale?.price_list_version) &&
            op.clientPriceVersion !== sale!.price_list_version;

          await this.db.query(
            `INSERT INTO sync_operations (id, idempotency_key, device_id, location_id, operation_type, client_created_at, payload, status, result_entity_id, processed_by)
             VALUES ($1,$2,$3,$4,'POS_SALE',$5,$6::jsonb,$7,$8,$9)`,
            [
              syncOpId,
              op.idempotencyKey,
              device.id,
              device.location_id,
              op.clientCreatedAt,
              JSON.stringify(op.payload),
              priceMismatch ? 'APPLIED_WITH_EXCEPTION' : 'APPLIED',
              sale!.id,
              input.actor.userId,
            ],
          );

          let conflictId: string | null = null;
          if (priceMismatch) {
            conflictId = uuid();
            await this.db.query(
              `INSERT INTO sync_conflicts (id, sync_operation_id, device_id, location_id, conflict_type, severity, details, status)
               VALUES ($1,$2,$3,$4,'PRICE_MISMATCH','WARNING',$5::jsonb,'OPEN')`,
              [
                conflictId,
                syncOpId,
                device.id,
                device.location_id,
                JSON.stringify({
                  saleId: sale!.id,
                  receiptNumber: sale!.receipt_number,
                  clientPriceVersion: op.clientPriceVersion,
                  serverPriceVersion: sale!.price_list_version,
                }),
              ],
            );
            exceptionsCount += 1;
          } else {
            appliedCount += 1;
          }

          results.push({
            idempotencyKey: op.idempotencyKey,
            status: priceMismatch ? 'APPLIED_WITH_EXCEPTION' : 'APPLIED',
            entityId: sale!.id,
            conflictId,
          });
        } catch (err: any) {
          // MUST-PASS TEST #9: Shortfall on a completed offline sale posts with exception into sync_conflicts!
          if (err instanceof ConflictException || err?.status === 409) {
            const sale = await this.pos.createSale({
              locationId: device.location_id,
              shiftId: op.payload.shiftId ?? null,
              customerName: op.payload.customerName || 'Walk-in Customer',
              customerSex: op.payload.customerSex || 'UNSPECIFIED',
              lines: op.payload.lines,
              payments: op.payload.payments,
              offlineReceiptNumber: op.offlineReceiptNumber || `OFF-${op.idempotencyKey.slice(0, 10)}`,
              offlineException: true,
              idempotencyKey: op.idempotencyKey,
              actor: actorWithDevice,
            });

            await this.db.query(
              `INSERT INTO sync_operations (id, idempotency_key, device_id, location_id, operation_type, client_created_at, payload, status, result_entity_id, error_message, processed_by)
               VALUES ($1,$2,$3,$4,'POS_SALE',$5,$6::jsonb,'APPLIED_WITH_EXCEPTION',$7,$8,$9)`,
              [
                syncOpId,
                op.idempotencyKey,
                device.id,
                device.location_id,
                op.clientCreatedAt,
                JSON.stringify(op.payload),
                sale!.id,
                err.message || 'Offline stock shortfall',
                input.actor.userId,
              ],
            );

            const conflictId = uuid();
            await this.db.query(
              `INSERT INTO sync_conflicts (id, sync_operation_id, device_id, location_id, conflict_type, severity, details, status)
               VALUES ($1,$2,$3,$4,'STOCK_SHORTFALL','CRITICAL',$5::jsonb,'OPEN')`,
              [
                conflictId,
                syncOpId,
                device.id,
                device.location_id,
                JSON.stringify({
                  saleId: sale!.id,
                  receiptNumber: sale!.receipt_number,
                  reason: err.message,
                }),
              ],
            );

            exceptionsCount += 1;
            results.push({
              idempotencyKey: op.idempotencyKey,
              status: 'APPLIED_WITH_EXCEPTION',
              entityId: sale!.id,
              conflictId,
            });
          } else {
            await this.db.query(
              `INSERT INTO sync_operations (id, idempotency_key, device_id, location_id, operation_type, client_created_at, payload, status, error_message, processed_by)
               VALUES ($1,$2,$3,$4,'POS_SALE',$5,$6::jsonb,'REJECTED',$7,$8)`,
              [
                syncOpId,
                op.idempotencyKey,
                device.id,
                device.location_id,
                op.clientCreatedAt,
                JSON.stringify(op.payload),
                err?.message || 'Sync replay failed',
                input.actor.userId,
              ],
            );
            rejectedCount += 1;
            results.push({
              idempotencyKey: op.idempotencyKey,
              status: 'REJECTED',
              error: err?.message || 'Sync replay failed',
            });
          }
        }
      } else if (op.operationType === 'DRAFT_REQUISITION') {
        const syncOpId = uuid();
        try {
          const req = await this.ordering.createRequisition({
            orderKind: op.payload.orderKind || 'DISPENSARY_TO_UNIT',
            requestingLocationId: device.location_id,
            supplyingLocationId: op.payload.supplyingLocationId,
            notes: op.payload.notes || 'Created offline',
            submitNow: false,
            lines: op.payload.lines,
            actor: actorWithDevice,
          });
          await this.db.query(
            `INSERT INTO sync_operations (id, idempotency_key, device_id, location_id, operation_type, client_created_at, payload, status, result_entity_id, processed_by)
             VALUES ($1,$2,$3,$4,'DRAFT_REQUISITION',$5,$6::jsonb,'APPLIED',$7,$8)`,
            [
              syncOpId,
              op.idempotencyKey,
              device.id,
              device.location_id,
              op.clientCreatedAt,
              JSON.stringify(op.payload),
              req!.id,
              input.actor.userId,
            ],
          );
          appliedCount += 1;
          results.push({ idempotencyKey: op.idempotencyKey, status: 'APPLIED', entityId: req!.id });
        } catch (err: any) {
          rejectedCount += 1;
          results.push({ idempotencyKey: op.idempotencyKey, status: 'REJECTED', error: err.message });
        }
      }
    }

    await this.db.query('UPDATE devices SET last_seen_at = NOW() WHERE id = $1', [device.id]);

    return {
      processed: results,
      summary: {
        applied: appliedCount,
        replayed: replayedCount,
        exceptions: exceptionsCount,
        rejected: rejectedCount,
      },
    };
  }

  async listConflicts(filters: { locationId?: string; status?: string }) {
    const clauses: string[] = [];
    const params: unknown[] = [];
    if (filters.locationId) {
      params.push(filters.locationId);
      clauses.push(`c.location_id = $${params.length}`);
    }
    if (filters.status) {
      params.push(filters.status);
      clauses.push(`c.status = $${params.length}`);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const res = await this.db.query(
      `SELECT c.*, d.device_code, l.name AS location_name
       FROM sync_conflicts c
       JOIN devices d ON d.id = c.device_id
       JOIN locations l ON l.id = c.location_id
       ${where}
       ORDER BY c.created_at DESC LIMIT 100`,
      params,
    );
    return res.rows;
  }

  async resolveConflict(conflictId: string, resolutionNotes: string, actor: LedgerActor) {
    if (!resolutionNotes || resolutionNotes.trim().length < 3) {
      throw new BadRequestException('Resolution notes are required.');
    }
    await this.db.query(
      `UPDATE sync_conflicts SET status = 'RESOLVED', resolution_notes = $1, resolved_by = $2, resolved_at = NOW() WHERE id = $3`,
      [resolutionNotes.trim(), actor.userId, conflictId],
    );
    await this.audit.record({
      actorUserId: actor.userId,
      actorUsername: actor.username,
      actorRoles: actor.roles,
      action: 'SYNC_CONFLICT_RESOLVED',
      entityType: 'sync_conflict',
      entityId: conflictId,
      outcome: 'SUCCESS',
      ipAddress: actor.ipAddress,
      metadata: { resolutionNotes: resolutionNotes.trim() },
    });
    const res = await this.db.query('SELECT * FROM sync_conflicts WHERE id = $1', [conflictId]);
    return res.rows[0];
  }
}
