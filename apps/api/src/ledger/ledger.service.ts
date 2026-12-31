import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  PERMISSIONS,
  StockState,
  addDec,
  dec,
  formatMoney,
  formatQty,
  mulDec,
  subDec,
} from '@pharmacy/shared';
import { DatabaseService } from '../database/database.service';
import { DbClient } from '../database/db.interface';
import { AuditService } from '../audit/audit.service';
import { ConfigService } from '../config/config.service';
import { NumberingService } from '../organisation/numbering.service';
import { uuid } from '../common/crypto';

export interface LedgerActor {
  userId: string;
  username: string;
  roles: string[];
  permissions?: Set<string>;
  deviceId?: string | null;
  ipAddress?: string;
}

export interface PostMovementInput {
  productId: string;
  batchId: string;
  quantityBase: string | number;
  fromLocationId: string;
  fromState: StockState;
  toLocationId: string;
  toState: StockState;
  unitCost?: string | number;
  movementType: string;
  sourceType: string;
  sourceId?: string | null;
  sourceLineId?: string | null;
  referenceNumber?: string;
  packId?: string | null;
  packConversionUsed?: string | number;
  reversesId?: string | null;
  idempotencyKey?: string | null;
  businessDate?: string;
  allowNegativeException?: boolean;
  allowNonActiveFromAvailable?: boolean;
  notes?: string;
  actor: LedgerActor;
}

interface BalanceKey {
  locationId: string;
  productId: string;
  batchId: string;
  state: StockState;
  isVirtual: boolean;
}

@Injectable()
export class LedgerService {
  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
    private readonly config: ConfigService,
    private readonly numbering: NumberingService,
  ) {}

  async getVirtualLocationId(
    code: 'V_SUPPLIER' | 'V_PATIENT' | 'V_IN_TRANSIT' | 'V_WASTAGE' | 'V_ADJUSTMENT',
    tx?: DbClient,
  ): Promise<string> {
    const client = tx ?? this.db;
    const res = await client.query<{ id: string }>('SELECT id FROM locations WHERE code = $1', [
      code,
    ]);
    const row = res.rows[0];
    if (!row) {
      throw new Error(`System virtual location ${code} is missing.`);
    }
    return row.id;
  }

  async findOrCreateBatch(
    input: {
      productId: string;
      lotNumber: string;
      expiryDate?: string | null;
      manufactureDate?: string | null;
      unitCost: string | number;
      supplierId?: string | null;
    },
    tx?: DbClient,
  ) {
    const client = tx ?? this.db;
    const prodRes = await client.query<{
      id: string;
      requires_batch: boolean | null;
      requires_expiry: boolean | null;
    }>('SELECT id, requires_batch, requires_expiry FROM products WHERE id = $1', [input.productId]);
    const prod = prodRes.rows[0];
    if (!prod) throw new NotFoundException(`Product ${input.productId} not found.`);

    const globalBatchReq = await this.config.getValue<boolean>('INV.BATCH_TRACKING', null, tx);
    const globalExpiryReq = await this.config.getValue<boolean>('INV.EXPIRY_TRACKING', null, tx);
    const batchReq = prod.requires_batch ?? globalBatchReq;
    const expiryReq = prod.requires_expiry ?? globalExpiryReq;

    const lot = input.lotNumber?.trim();
    if (batchReq && !lot) {
      throw new BadRequestException('Batch/lot number is required by INV.BATCH_TRACKING policy.');
    }
    if (expiryReq && !input.expiryDate) {
      throw new BadRequestException('Expiry date is required by INV.EXPIRY_TRACKING policy.');
    }

    const effectiveLot = lot || 'UNBATCHED';
    const cost = dec(input.unitCost);
    if (cost.lt(0)) {
      throw new BadRequestException('Unit cost cannot be negative.');
    }

    const existing = await client.query<{
      id: string;
      product_id: string;
      lot_number: string;
      expiry_date: string | Date | null;
      status: string;
      unit_cost: string;
    }>('SELECT * FROM batches WHERE product_id = $1 AND lot_number = $2', [
      input.productId,
      effectiveLot,
    ]);
    if (existing.rows[0]) {
      return existing.rows[0];
    }

    const id = uuid();
    await client.query(
      `INSERT INTO batches (id, product_id, lot_number, expiry_date, manufacture_date, status, unit_cost, supplier_id)
       VALUES ($1, $2, $3, $4, $5, 'ACTIVE', $6, $7)`,
      [
        id,
        input.productId,
        effectiveLot,
        input.expiryDate || null,
        input.manufactureDate || null,
        formatQty(cost),
        input.supplierId ?? null,
      ],
    );

    const created = await client.query<{
      id: string;
      product_id: string;
      lot_number: string;
      expiry_date: string | Date | null;
      status: string;
      unit_cost: string;
    }>('SELECT * FROM batches WHERE id = $1', [id]);
    return created.rows[0]!;
  }

  /**
   * SINGLE AUTHORITY for all inventory changes across all modules.
   * Posts an immutable stock_movement row, updates stock_balance under SELECT ... FOR UPDATE,
   * and writes an audit_log record inside ONE PostgreSQL transaction.
   */
  async postMovement(input: PostMovementInput, externalTx?: DbClient) {
    const qty = dec(input.quantityBase);
    if (qty.lte(0)) {
      throw new BadRequestException('Movement quantity must be strictly greater than zero.');
    }

    const execute = async (tx: DbClient) => {
      // Idempotency guard at the ledger level (guarantees zero double-deduction on retry)
      if (input.idempotencyKey) {
        const dup = await tx.query('SELECT * FROM stock_movement WHERE idempotency_key = $1', [
          input.idempotencyKey,
        ]);
        if (dup.rows[0]) {
          return { movement: dup.rows[0], idempotentReplay: true };
        }
      }

      // Load locations & batch
      const locRes = await tx.query<{ id: string; code: string; is_virtual: boolean; is_active: boolean }>(
        'SELECT id, code, is_virtual, is_active FROM locations WHERE id = ANY($1::uuid[])',
        [[input.fromLocationId, input.toLocationId]],
      );
      const fromLoc = locRes.rows.find((l) => l.id === input.fromLocationId);
      const toLoc = locRes.rows.find((l) => l.id === input.toLocationId);
      if (!fromLoc || !toLoc) {
        throw new BadRequestException('Invalid source or destination location for stock movement.');
      }

      const batchRes = await tx.query<{
        id: string;
        product_id: string;
        lot_number: string;
        expiry_date: string | Date | null;
        status: string;
        unit_cost: string;
      }>('SELECT * FROM batches WHERE id = $1', [input.batchId]);
      const batch = batchRes.rows[0];
      if (!batch || batch.product_id !== input.productId) {
        throw new BadRequestException('Batch does not exist or does not belong to the specified product.');
      }

      // Enforce batch safety: expired, quarantined, and recalled batches cannot be issued or sold from AVAILABLE
      if (!fromLoc.is_virtual && input.fromState === 'AVAILABLE' && !input.allowNonActiveFromAvailable) {
        if (batch.status !== 'ACTIVE') {
          throw new BadRequestException(
            `Batch ${batch.lot_number} has status ${batch.status} and cannot be issued or sold.`,
          );
        }
        if (batch.expiry_date) {
          const expDate = new Date(batch.expiry_date);
          const today = new Date();
          const expYmd = expDate.toISOString().slice(0, 10);
          const todayYmd = today.toISOString().slice(0, 10);
          if (expYmd < todayYmd) {
            throw new BadRequestException(
              `Batch ${batch.lot_number} expired on ${expYmd} and cannot be issued or sold.`,
            );
          }
        }
      }

      // Deterministic sorted row locking on physical stock_balance rows to prevent race conditions & deadlocks
      const keysToLock: BalanceKey[] = [
        {
          locationId: input.fromLocationId,
          productId: input.productId,
          batchId: input.batchId,
          state: input.fromState,
          isVirtual: fromLoc.is_virtual,
        },
        {
          locationId: input.toLocationId,
          productId: input.productId,
          batchId: input.batchId,
          state: input.toState,
          isVirtual: toLoc.is_virtual,
        },
      ]
        .filter((k) => !k.isVirtual)
        .sort((a, b) =>
          `${a.locationId}:${a.batchId}:${a.state}`.localeCompare(
            `${b.locationId}:${b.batchId}:${b.state}`,
          ),
        );

      // Deduplicate in case from and to are identical (impossible in valid movements, safe guard)
      const uniqueKeys: BalanceKey[] = [];
      for (const k of keysToLock) {
        if (
          !uniqueKeys.some(
            (u) =>
              u.locationId === k.locationId && u.batchId === k.batchId && u.state === k.state,
          )
        ) {
          uniqueKeys.push(k);
        }
      }

      const lockedMap = new Map<string, { id: string; quantity_base: string; avg_unit_cost: string }>();
      for (const k of uniqueKeys) {
        await tx.query(
          `INSERT INTO stock_balance (id, location_id, product_id, batch_id, state, quantity_base, avg_unit_cost)
           VALUES ($1, $2, $3, $4, $5, 0, $6)
           ON CONFLICT (location_id, batch_id, state) DO NOTHING`,
          [uuid(), k.locationId, k.productId, k.batchId, k.state, batch.unit_cost],
        );
        const rowRes = await tx.query<{ id: string; quantity_base: string; avg_unit_cost: string }>(
          `SELECT id, quantity_base, avg_unit_cost
           FROM stock_balance
           WHERE location_id = $1 AND batch_id = $2 AND state = $3
           FOR UPDATE`,
          [k.locationId, k.batchId, k.state],
        );
        lockedMap.set(`${k.locationId}:${k.batchId}:${k.state}`, rowRes.rows[0]!);
      }

      const fromKey = `${input.fromLocationId}:${input.batchId}:${input.fromState}`;
      const toKey = `${input.toLocationId}:${input.batchId}:${input.toState}`;
      const fromRow = lockedMap.get(fromKey);
      const toRow = lockedMap.get(toKey);

      const beforeFrom = fromRow ? dec(fromRow.quantity_base) : dec(0);
      const afterFrom = fromLoc.is_virtual ? dec(0) : subDec(beforeFrom, qty);

      let exceptionFlag = false;
      if (!fromLoc.is_virtual && afterFrom.lt(0)) {
        const allowNegativeSetting = await this.config.getValue<boolean>(
          'INV.NEGATIVE_STOCK',
          input.fromLocationId,
          tx,
        );
        if (input.allowNegativeException) {
          exceptionFlag = true;
        } else if (!allowNegativeSetting) {
          throw new ConflictException(
            `Insufficient ${input.fromState} stock for batch ${batch.lot_number} at location ${fromLoc.code}. Available: ${formatQty(beforeFrom)}, requested: ${formatQty(qty)}.`,
          );
        }
      }

      const unitCost =
        input.unitCost !== undefined ? dec(input.unitCost) : dec(fromRow?.avg_unit_cost ?? batch.unit_cost);
      const beforeTo = toRow ? dec(toRow.quantity_base) : dec(0);
      const afterTo = toLoc.is_virtual ? dec(0) : addDec(beforeTo, qty);

      // Update physical balances
      if (fromRow && !fromLoc.is_virtual) {
        await tx.query(
          `UPDATE stock_balance SET quantity_base = $1, updated_at = NOW() WHERE id = $2`,
          [formatQty(afterFrom), fromRow.id],
        );
      }

      if (toRow && !toLoc.is_virtual) {
        // Weighted-average unit cost update on inflow
        let nextAvgCost = dec(toRow.avg_unit_cost);
        if (afterTo.gt(0) && beforeTo.gte(0)) {
          const prevVal = mulDec(beforeTo, dec(toRow.avg_unit_cost));
          const inVal = mulDec(qty, unitCost);
          nextAvgCost = addDec(prevVal, inVal).dividedBy(afterTo);
        } else {
          nextAvgCost = unitCost;
        }
        await tx.query(
          `UPDATE stock_balance SET quantity_base = $1, avg_unit_cost = $2, updated_at = NOW() WHERE id = $3`,
          [formatQty(afterTo), formatQty(nextAvgCost), toRow.id],
        );
      }

      const policySnapshot = await this.config.capturePolicySnapshot(
        fromLoc.is_virtual ? input.toLocationId : input.fromLocationId,
        ['INV.FEFO_MODE', 'INV.NEGATIVE_STOCK', 'INV.VALUATION_METHOD'],
        tx,
      );

      const movementId = uuid();
      const packConv = input.packConversionUsed !== undefined ? dec(input.packConversionUsed) : dec(1);
      const businessDate = input.businessDate || new Date().toISOString().slice(0, 10);

      await tx.query(
        `INSERT INTO stock_movement (
          id, business_date, product_id, batch_id, quantity_base,
          from_location_id, from_state, to_location_id, to_state,
          unit_cost, movement_type, source_type, source_id, source_line_id, reference_number,
          pack_id, pack_conversion_used, reverses_id,
          before_from_balance, after_from_balance, before_to_balance, after_to_balance,
          user_id, device_id, idempotency_key, exception_flag, notes, policy_snapshot
        ) VALUES (
          $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28::jsonb
        )`,
        [
          movementId,
          businessDate,
          input.productId,
          input.batchId,
          formatQty(qty),
          input.fromLocationId,
          input.fromState,
          input.toLocationId,
          input.toState,
          formatQty(unitCost),
          input.movementType,
          input.sourceType,
          input.sourceId ?? null,
          input.sourceLineId ?? null,
          input.referenceNumber ?? '',
          input.packId ?? null,
          formatQty(packConv),
          input.reversesId ?? null,
          formatQty(beforeFrom),
          formatQty(afterFrom),
          formatQty(beforeTo),
          formatQty(afterTo),
          input.actor.userId,
          input.actor.deviceId ?? null,
          input.idempotencyKey ?? null,
          exceptionFlag,
          input.notes ?? '',
          JSON.stringify(policySnapshot),
        ],
      );

      await this.audit.record(
        {
          actorUserId: input.actor.userId,
          actorUsername: input.actor.username,
          actorRoles: input.actor.roles,
          deviceId: input.actor.deviceId ?? null,
          locationId: fromLoc.is_virtual ? input.toLocationId : input.fromLocationId,
          action: `STOCK_MOVEMENT_${input.movementType}`,
          entityType: 'stock_movement',
          entityId: movementId,
          outcome: 'SUCCESS',
          ipAddress: input.actor.ipAddress,
          metadata: {
            productId: input.productId,
            batchId: input.batchId,
            quantityBase: formatQty(qty),
            fromLocationCode: fromLoc.code,
            fromState: input.fromState,
            toLocationCode: toLoc.code,
            toState: input.toState,
            referenceNumber: input.referenceNumber ?? '',
            exceptionFlag,
          },
        },
        tx,
      );

      const createdRes = await tx.query('SELECT * FROM stock_movement WHERE id = $1', [movementId]);
      return { movement: createdRes.rows[0], idempotentReplay: false };
    };

    if (externalTx) {
      return execute(externalTx);
    }
    return this.db.transaction(execute);
  }

  async reverseMovement(movementId: string, reason: string, actor: LedgerActor) {
    if (!reason || reason.trim().length < 3) {
      throw new BadRequestException('A reason is required to reverse a ledger movement.');
    }
    const origRes = await this.db.query<{
      id: string;
      product_id: string;
      batch_id: string;
      quantity_base: string;
      from_location_id: string;
      from_state: StockState;
      to_location_id: string;
      to_state: StockState;
      unit_cost: string;
      movement_type: string;
      source_type: string;
      source_id: string | null;
      reference_number: string;
      pack_id: string | null;
      pack_conversion_used: string;
    }>('SELECT * FROM stock_movement WHERE id = $1', [movementId]);
    const orig = origRes.rows[0];
    if (!orig) throw new NotFoundException('Original stock movement not found.');

    const alreadyRev = await this.db.query('SELECT id FROM stock_movement WHERE reverses_id = $1', [
      movementId,
    ]);
    if (alreadyRev.rows.length > 0) {
      throw new ConflictException('This movement has already been reversed.');
    }

    return this.postMovement({
      productId: orig.product_id,
      batchId: orig.batch_id,
      quantityBase: orig.quantity_base,
      fromLocationId: orig.to_location_id,
      fromState: orig.to_state,
      toLocationId: orig.from_location_id,
      toState: orig.from_state,
      unitCost: orig.unit_cost,
      movementType: 'REVERSAL',
      sourceType: orig.source_type,
      sourceId: orig.source_id,
      referenceNumber: `REV-${orig.reference_number || orig.id.slice(0, 8)}`,
      packId: orig.pack_id,
      packConversionUsed: orig.pack_conversion_used,
      reversesId: orig.id,
      notes: `Reversal of ${orig.id}: ${reason.trim()}`,
      allowNonActiveFromAvailable: true,
      actor,
    });
  }

  /**
   * FEFO Batch Allocator consulting live INV.FEFO_MODE policy.
   */
  async allocateFefo(
    input: {
      locationId: string;
      productId: string;
      quantityBase: string | number;
      overrideBatchId?: string | null;
      overrideReason?: string | null;
      actor?: LedgerActor;
    },
    tx?: DbClient,
  ) {
    const requested = dec(input.quantityBase);
    if (requested.lte(0)) throw new BadRequestException('Requested quantity must be positive.');

    const client = tx ?? this.db;
    const fefoMode = await this.config.getValue<'OFF' | 'WARN' | 'ENFORCE'>(
      'INV.FEFO_MODE',
      input.locationId,
      tx,
    );

    const todayYmd = new Date().toISOString().slice(0, 10);
    const availRes = await client.query<{
      batch_id: string;
      lot_number: string;
      expiry_date: string | Date | null;
      quantity_base: string;
      avg_unit_cost: string;
    }>(
      `SELECT sb.batch_id, b.lot_number, b.expiry_date, sb.quantity_base, sb.avg_unit_cost
       FROM stock_balance sb
       JOIN batches b ON b.id = sb.batch_id
       WHERE sb.location_id = $1
         AND sb.product_id = $2
         AND sb.state = 'AVAILABLE'
         AND sb.quantity_base > 0
         AND b.status = 'ACTIVE'
         AND (b.expiry_date IS NULL OR b.expiry_date >= $3::date)
       ORDER BY b.expiry_date ASC NULLS LAST, b.created_at ASC`,
      [input.locationId, input.productId, todayYmd],
    );

    const batches = availRes.rows;
    const totalAvailable = batches.reduce((acc, b) => addDec(acc, b.quantity_base), dec(0));
    if (totalAvailable.lt(requested)) {
      throw new ConflictException(
        `Insufficient non-expired available stock. Requested: ${formatQty(requested)}, available: ${formatQty(totalAvailable)}.`,
      );
    }

    // Handle explicit batch override
    if (input.overrideBatchId) {
      const chosen = batches.find((b) => b.batch_id === input.overrideBatchId);
      if (!chosen) {
        throw new BadRequestException(
          'Requested override batch is unavailable, expired, quarantined, or recalled.',
        );
      }
      const isEarliest = batches[0]?.batch_id === chosen.batch_id;
      if (!isEarliest && fefoMode === 'ENFORCE') {
        const canOverride = input.actor?.permissions?.has(PERMISSIONS.POS_FEFO_OVERRIDE);
        if (!canOverride) {
          throw new ForbiddenException(
            'FEFO enforcement is enabled. Overriding the earliest-expiry batch requires pos.fefo.override permission.',
          );
        }
        if (!input.overrideReason || input.overrideReason.trim().length < 3) {
          throw new BadRequestException(
            'FEFO enforcement is enabled. A reason is required when overriding the earliest-expiry batch.',
          );
        }
      }
      if (dec(chosen.quantity_base).lt(requested)) {
        throw new ConflictException(
          `Selected batch ${chosen.lot_number} has only ${chosen.quantity_base} base units available.`,
        );
      }
      return {
        fefoMode,
        overridden: !isEarliest,
        allocations: [
          {
            batchId: chosen.batch_id,
            lotNumber: chosen.lot_number,
            expiryDate: chosen.expiry_date,
            quantityBase: formatQty(requested),
            unitCost: chosen.avg_unit_cost,
          },
        ],
      };
    }

    // Standard FEFO split allocation across earliest-expiring batches
    let remaining = requested;
    const allocations = [];
    for (const b of batches) {
      if (remaining.lte(0)) break;
      const avail = dec(b.quantity_base);
      const take = avail.gte(remaining) ? remaining : avail;
      allocations.push({
        batchId: b.batch_id,
        lotNumber: b.lot_number,
        expiryDate: b.expiry_date,
        quantityBase: formatQty(take),
        unitCost: b.avg_unit_cost,
      });
      remaining = subDec(remaining, take);
    }

    return { fefoMode, overridden: false, allocations };
  }

  /**
   * Reserves stock inside the location: AVAILABLE -> RESERVED via real ledger movement.
   */
  async reserveStock(input: {
    locationId: string;
    productId: string;
    quantityBase: string | number;
    sourceType: string;
    sourceId: string;
    sourceLineId?: string | null;
    actor: LedgerActor;
  }) {
    const plan = await this.allocateFefo({
      locationId: input.locationId,
      productId: input.productId,
      quantityBase: input.quantityBase,
      actor: input.actor,
    });

    const createdReservations: Array<{
      id: string;
      batchId: string;
      lotNumber: string;
      expiryDate: string | Date | null;
      quantityBase: string;
      unitCost: string;
    }> = [];
    await this.db.transaction(async (tx) => {
      for (const alloc of plan.allocations) {
        const resId = uuid();
        await tx.query(
          `INSERT INTO stock_reservations (id, location_id, product_id, batch_id, quantity_base, source_type, source_id, source_line_id, status, created_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'ACTIVE',$9)`,
          [
            resId,
            input.locationId,
            input.productId,
            alloc.batchId,
            alloc.quantityBase,
            input.sourceType,
            input.sourceId,
            input.sourceLineId ?? null,
            input.actor.userId,
          ],
        );

        await this.postMovement(
          {
            productId: input.productId,
            batchId: alloc.batchId,
            quantityBase: alloc.quantityBase,
            fromLocationId: input.locationId,
            fromState: 'AVAILABLE',
            toLocationId: input.locationId,
            toState: 'RESERVED',
            unitCost: alloc.unitCost,
            movementType: 'RESERVATION',
            sourceType: input.sourceType,
            sourceId: input.sourceId,
            sourceLineId: input.sourceLineId ?? null,
            referenceNumber: `RES-${resId.slice(0, 8)}`,
            actor: input.actor,
          },
          tx,
        );
        createdReservations.push({ id: resId, ...alloc });
      }
    });

    return { reservations: createdReservations };
  }

  async releaseReservation(reservationId: string, actor: LedgerActor) {
    return this.db.transaction(async (tx) => {
      const res = await tx.query<{
        id: string;
        location_id: string;
        product_id: string;
        batch_id: string;
        quantity_base: string;
        source_type: string;
        source_id: string;
        status: string;
      }>('SELECT * FROM stock_reservations WHERE id = $1 FOR UPDATE', [reservationId]);
      const row = res.rows[0];
      if (!row) throw new NotFoundException('Reservation not found.');
      if (row.status !== 'ACTIVE') {
        throw new ConflictException(`Reservation is already ${row.status}.`);
      }

      await tx.query(
        `UPDATE stock_reservations SET status = 'RELEASED', updated_at = NOW() WHERE id = $1`,
        [reservationId],
      );

      await this.postMovement(
        {
          productId: row.product_id,
          batchId: row.batch_id,
          quantityBase: row.quantity_base,
          fromLocationId: row.location_id,
          fromState: 'RESERVED',
          toLocationId: row.location_id,
          toState: 'AVAILABLE',
          movementType: 'RESERVATION_RELEASE',
          sourceType: row.source_type,
          sourceId: row.source_id,
          referenceNumber: `REL-${reservationId.slice(0, 8)}`,
          actor,
        },
        tx,
      );

      return { id: reservationId, status: 'RELEASED' };
    });
  }

  /**
   * Opening Stock Import: creates batches and posts V_ADJUSTMENT -> location AVAILABLE
   * in a single atomic transaction, supporting pack or base-unit entry.
   */
  async postOpeningStockImport(input: {
    locationId: string;
    notes?: string;
    idempotencyKey?: string;
    lines: Array<{
      productId: string;
      lotNumber: string;
      expiryDate?: string | null;
      quantity: string | number;
      packId?: string | null;
      unitCostBase: string | number;
    }>;
    actor: LedgerActor;
  }) {
    if (!input.lines || input.lines.length === 0) {
      throw new BadRequestException('At least one opening stock line is required.');
    }

    return this.db.transaction(async (tx) => {
      const virtualAdjId = await this.getVirtualLocationId('V_ADJUSTMENT', tx);
      const docNumber = await this.numbering.nextNumber('ADJ', input.locationId, tx);
      const importId = uuid();
      let totalValue = dec(0);
      const postedMovements = [];

      for (let i = 0; i < input.lines.length; i++) {
        const line = input.lines[i]!;
        let packConv = dec(1);
        if (line.packId) {
          const pRes = await tx.query<{ units_per_pack: string }>(
            'SELECT units_per_pack FROM product_packs WHERE id = $1 AND product_id = $2',
            [line.packId, line.productId],
          );
          if (!pRes.rows[0]) {
            throw new BadRequestException(`Invalid packId on line ${i + 1}.`);
          }
          packConv = dec(pRes.rows[0].units_per_pack);
        }

        const qtyBase = mulDec(line.quantity, packConv);
        const batch = await this.findOrCreateBatch(
          {
            productId: line.productId,
            lotNumber: line.lotNumber,
            expiryDate: line.expiryDate ?? null,
            unitCost: line.unitCostBase,
          },
          tx,
        );

        const mvRes = await this.postMovement(
          {
            productId: line.productId,
            batchId: batch.id,
            quantityBase: formatQty(qtyBase),
            fromLocationId: virtualAdjId,
            fromState: 'AVAILABLE',
            toLocationId: input.locationId,
            toState: 'AVAILABLE',
            unitCost: line.unitCostBase,
            movementType: 'OPENING_STOCK',
            sourceType: 'OPENING_STOCK_IMPORT',
            sourceId: importId,
            referenceNumber: docNumber,
            packId: line.packId ?? null,
            packConversionUsed: formatQty(packConv),
            idempotencyKey: input.idempotencyKey ? `${input.idempotencyKey}:line:${i}` : null,
            notes: input.notes || 'Opening stock import',
            actor: input.actor,
          },
          tx,
        );

        totalValue = addDec(totalValue, mulDec(qtyBase, line.unitCostBase));
        postedMovements.push(mvRes.movement);
      }

      await tx.query(
        `INSERT INTO opening_stock_imports (id, document_number, location_id, notes, total_lines, total_value, posted_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [
          importId,
          docNumber,
          input.locationId,
          input.notes || '',
          input.lines.length,
          formatMoney(totalValue),
          input.actor.userId,
        ],
      );

      return {
        importId,
        documentNumber: docNumber,
        totalLines: input.lines.length,
        totalValue: formatMoney(totalValue),
        movements: postedMovements,
      };
    });
  }

  /**
   * Direct FEFO-enforced stock issue (supports pack-to-unit conversion, batch override, and atomic row locks).
   */
  async issueStock(input: {
    fromLocationId: string;
    toLocationId: string;
    toState?: StockState;
    productId: string;
    quantity: string | number;
    packId?: string | null;
    overrideBatchId?: string | null;
    overrideReason?: string | null;
    movementType?: string;
    sourceType?: string;
    referenceNumber?: string;
    idempotencyKey?: string | null;
    actor: LedgerActor;
  }) {
    let packConv = dec(1);
    if (input.packId) {
      const pRes = await this.db.query<{ units_per_pack: string }>(
        'SELECT units_per_pack FROM product_packs WHERE id = $1 AND product_id = $2',
        [input.packId, input.productId],
      );
      if (!pRes.rows[0]) throw new BadRequestException('Invalid packId for this product.');
      packConv = dec(pRes.rows[0].units_per_pack);
    }

    const qtyBase = mulDec(input.quantity, packConv);
    const toState = input.toState ?? 'AVAILABLE';

    return this.db.transaction(async (tx) => {
      // Idempotency check up front
      if (input.idempotencyKey) {
        const existing = await tx.query(
          'SELECT * FROM stock_movement WHERE idempotency_key LIKE $1 ORDER BY seq ASC',
          [`${input.idempotencyKey}%`],
        );
        if (existing.rows.length > 0) {
          return { movements: existing.rows, idempotentReplay: true, packConversionUsed: formatQty(packConv) };
        }
      }

      const plan = await this.allocateFefo(
        {
          locationId: input.fromLocationId,
          productId: input.productId,
          quantityBase: formatQty(qtyBase),
          overrideBatchId: input.overrideBatchId ?? null,
          overrideReason: input.overrideReason ?? null,
          actor: input.actor,
        },
        tx,
      );

      const movements = [];
      for (let i = 0; i < plan.allocations.length; i++) {
        const alloc = plan.allocations[i]!;
        const mv = await this.postMovement(
          {
            productId: input.productId,
            batchId: alloc.batchId,
            quantityBase: alloc.quantityBase,
            fromLocationId: input.fromLocationId,
            fromState: 'AVAILABLE',
            toLocationId: input.toLocationId,
            toState,
            unitCost: alloc.unitCost,
            movementType: input.movementType || 'STOCK_ISSUE',
            sourceType: input.sourceType || 'MANUAL_ISSUE',
            referenceNumber: input.referenceNumber || '',
            packId: input.packId ?? null,
            packConversionUsed: formatQty(packConv),
            idempotencyKey: input.idempotencyKey ? `${input.idempotencyKey}:${i}` : null,
            notes: plan.overridden ? `FEFO override: ${input.overrideReason}` : '',
            actor: input.actor,
          },
          tx,
        );
        movements.push(mv.movement);
      }

      return {
        movements,
        idempotentReplay: false,
        packConversionUsed: formatQty(packConv),
        fefoOverridden: plan.overridden,
      };
    });
  }

  /**
   * Transitions batch lifecycle status (QUARANTINED, RECALLED, EXPIRED, ACTIVE)
   * and posts matching state-transition ledger movements for all physical locations holding that batch.
   */
  async setBatchStatus(input: {
    batchId: string;
    status: 'ACTIVE' | 'QUARANTINED' | 'RECALLED' | 'EXPIRED';
    reason: string;
    actor: LedgerActor;
  }) {
    if (!input.reason || input.reason.trim().length < 3) {
      throw new BadRequestException('A reason is required to change batch status.');
    }

    return this.db.transaction(async (tx) => {
      const batchRes = await tx.query<{ id: string; product_id: string; lot_number: string; status: string }>(
        'SELECT id, product_id, lot_number, status FROM batches WHERE id = $1 FOR UPDATE',
        [input.batchId],
      );
      const batch = batchRes.rows[0];
      if (!batch) throw new NotFoundException('Batch not found.');

      await tx.query(
        `UPDATE batches
         SET status = $1,
             recall_reason = CASE WHEN $1 = 'RECALLED' THEN $2 ELSE recall_reason END,
             recalled_at = CASE WHEN $1 = 'RECALLED' THEN NOW() ELSE recalled_at END,
             recalled_by = CASE WHEN $1 = 'RECALLED' THEN $3 ELSE recalled_by END,
             updated_at = NOW()
         WHERE id = $4`,
        [input.status, input.reason.trim(), input.actor.userId, input.batchId],
      );

      // Move physical AVAILABLE balances into target quarantine/recall/expired state via ledger
      if (input.status !== 'ACTIVE') {
        const targetState: StockState = input.status;
        const heldRes = await tx.query<{ location_id: string; quantity_base: string; avg_unit_cost: string }>(
          `SELECT sb.location_id, sb.quantity_base, sb.avg_unit_cost
           FROM stock_balance sb
           JOIN locations l ON l.id = sb.location_id
           WHERE sb.batch_id = $1 AND sb.state = 'AVAILABLE' AND sb.quantity_base > 0 AND l.is_virtual = FALSE`,
          [input.batchId],
        );

        for (const held of heldRes.rows) {
          await this.postMovement(
            {
              productId: batch.product_id,
              batchId: batch.id,
              quantityBase: held.quantity_base,
              fromLocationId: held.location_id,
              fromState: 'AVAILABLE',
              toLocationId: held.location_id,
              toState: targetState,
              unitCost: held.avg_unit_cost,
              movementType: `BATCH_${targetState}`,
              sourceType: 'BATCH_STATUS_CHANGE',
              sourceId: batch.id,
              referenceNumber: `BSTAT-${batch.lot_number}`,
              allowNonActiveFromAvailable: true,
              notes: input.reason.trim(),
              actor: input.actor,
            },
            tx,
          );
        }
      }

      const updated = await tx.query('SELECT * FROM batches WHERE id = $1', [input.batchId]);
      return updated.rows[0];
    });
  }

  /**
   * PHASE 1 EXIT VERIFIER: Recomputes every (location, batch, state) balance directly
   * from immutable stock_movement rows and compares against stock_balance projection.
   */
  async rebuildBalancesFromLedger(applyRepair = false, actor?: LedgerActor) {
    return this.db.transaction(async (tx) => {
      const ledgerAgg = await tx.query<{
        location_id: string;
        product_id: string;
        batch_id: string;
        state: StockState;
        computed_qty: string;
      }>(`
        WITH entries AS (
          SELECT m.to_location_id AS location_id, m.product_id, m.batch_id, m.to_state AS state, m.quantity_base AS delta
          FROM stock_movement m
          JOIN locations l ON l.id = m.to_location_id AND l.is_virtual = FALSE
          UNION ALL
          SELECT m.from_location_id AS location_id, m.product_id, m.batch_id, m.from_state AS state, -m.quantity_base AS delta
          FROM stock_movement m
          JOIN locations l ON l.id = m.from_location_id AND l.is_virtual = FALSE
        )
        SELECT location_id, product_id, batch_id, state, SUM(delta)::numeric(14,4)::text AS computed_qty
        FROM entries
        GROUP BY location_id, product_id, batch_id, state
      `);

      const currentRes = await tx.query<{
        location_id: string;
        product_id: string;
        batch_id: string;
        state: StockState;
        quantity_base: string;
      }>(`
        SELECT sb.location_id, sb.product_id, sb.batch_id, sb.state, sb.quantity_base::numeric(14,4)::text AS quantity_base
        FROM stock_balance sb
        JOIN locations l ON l.id = sb.location_id AND l.is_virtual = FALSE
      `);

      const expectedMap = new Map<string, { locationId: string; productId: string; batchId: string; state: StockState; qty: string }>();
      for (const r of ledgerAgg.rows) {
        expectedMap.set(`${r.location_id}:${r.batch_id}:${r.state}`, {
          locationId: r.location_id,
          productId: r.product_id,
          batchId: r.batch_id,
          state: r.state,
          qty: formatQty(r.computed_qty),
        });
      }

      const actualMap = new Map<string, string>();
      for (const r of currentRes.rows) {
        actualMap.set(`${r.location_id}:${r.batch_id}:${r.state}`, formatQty(r.quantity_base));
      }

      const allKeys = new Set([...expectedMap.keys(), ...actualMap.keys()]);
      const discrepancies: Array<{ key: string; expected: string; actual: string }> = [];

      for (const key of allKeys) {
        const expected = expectedMap.get(key)?.qty ?? '0.0000';
        const actual = actualMap.get(key) ?? '0.0000';
        if (!dec(expected).eq(dec(actual))) {
          discrepancies.push({ key, expected, actual });
        }
      }

      let rebuilt = false;
      if (applyRepair) {
        await tx.query('DELETE FROM stock_balance');
        for (const item of expectedMap.values()) {
          const bRes = await tx.query<{ unit_cost: string }>(
            'SELECT unit_cost FROM batches WHERE id = $1',
            [item.batchId],
          );
          const cost = bRes.rows[0]?.unit_cost ?? '0.0000';
          await tx.query(
            `INSERT INTO stock_balance (id, location_id, product_id, batch_id, state, quantity_base, avg_unit_cost)
             VALUES ($1, $2, $3, $4, $5, $6, $7)`,
            [uuid(), item.locationId, item.productId, item.batchId, item.state, item.qty, cost],
          );
        }
        rebuilt = true;
        if (actor) {
          await this.audit.record(
            {
              actorUserId: actor.userId,
              actorUsername: actor.username,
              actorRoles: actor.roles,
              action: 'LEDGER_BALANCES_REBUILT',
              entityType: 'stock_balance',
              outcome: 'SUCCESS',
              ipAddress: actor.ipAddress,
              metadata: { priorDiscrepancies: discrepancies.length, rebuiltRows: expectedMap.size },
            },
            tx,
          );
        }
      }

      return {
        matches: discrepancies.length === 0,
        discrepancyCount: discrepancies.length,
        discrepancies,
        totalBalancesChecked: allKeys.size,
        rebuilt,
      };
    });
  }

  async getStockOnHand(filters: {
    locationId?: string;
    productId?: string;
    state?: StockState;
    includeZero?: boolean;
  }) {
    const clauses: string[] = ['l.is_virtual = FALSE'];
    const params: unknown[] = [];
    const add = (expr: string, val: unknown) => {
      params.push(val);
      clauses.push(expr.replace('?', `$${params.length}`));
    };

    if (filters.locationId) add('sb.location_id = ?', filters.locationId);
    if (filters.productId) add('sb.product_id = ?', filters.productId);
    if (filters.state) add('sb.state = ?', filters.state);
    if (!filters.includeZero) clauses.push('sb.quantity_base <> 0');

    const res = await this.db.query(
      `SELECT sb.id, sb.location_id, l.code AS location_code, l.name AS location_name,
              sb.product_id, p.sku, p.brand_name, p.strength, p.base_unit, p.control_class,
              g.name AS generic_name,
              sb.batch_id, b.lot_number, b.expiry_date, b.status AS batch_status,
              sb.state, sb.quantity_base, sb.avg_unit_cost,
              (sb.quantity_base * sb.avg_unit_cost)::numeric(14,2) AS total_cost_value,
              sb.updated_at
       FROM stock_balance sb
       JOIN locations l ON l.id = sb.location_id
       JOIN products p ON p.id = sb.product_id
       JOIN generics g ON g.id = p.generic_id
       JOIN batches b ON b.id = sb.batch_id
       WHERE ${clauses.join(' AND ')}
       ORDER BY l.name ASC, p.brand_name ASC, b.expiry_date ASC NULLS LAST`,
      params,
    );
    return res.rows;
  }

  async getMovements(filters: {
    locationId?: string;
    productId?: string;
    batchId?: string;
    limit?: number;
  }) {
    const clauses: string[] = [];
    const params: unknown[] = [];
    const add = (expr: string, val: unknown) => {
      params.push(val);
      clauses.push(expr.replace('?', `$${params.length}`));
    };

    if (filters.locationId) {
      params.push(filters.locationId);
      const idx = params.length;
      clauses.push(`(m.from_location_id = $${idx} OR m.to_location_id = $${idx})`);
    }
    if (filters.productId) add('m.product_id = ?', filters.productId);
    if (filters.batchId) add('m.batch_id = ?', filters.batchId);

    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const limit = Math.min(Math.max(filters.limit ?? 100, 1), 500);

    const res = await this.db.query(
      `SELECT m.*, p.sku, p.brand_name, p.strength, p.base_unit,
              b.lot_number, b.expiry_date,
              fl.code AS from_location_code, fl.name AS from_location_name,
              tl.code AS to_location_code, tl.name AS to_location_name,
              u.username AS actor_username, u.full_name AS actor_name
       FROM stock_movement m
       JOIN products p ON p.id = m.product_id
       JOIN batches b ON b.id = m.batch_id
       JOIN locations fl ON fl.id = m.from_location_id
       JOIN locations tl ON tl.id = m.to_location_id
       LEFT JOIN users u ON u.id = m.user_id
       ${where}
       ORDER BY m.seq DESC
       LIMIT $${params.length + 1}`,
      [...params, limit],
    );
    return res.rows;
  }

  async getValuation(locationId?: string) {
    const method = await this.config.getValue<'WEIGHTED_AVERAGE' | 'FIFO'>(
      'INV.VALUATION_METHOD',
      null,
    );
    const items = await this.getStockOnHand({ locationId, includeZero: false });
    const totalCostValue = items.reduce(
      (acc, r: any) => addDec(acc, r.total_cost_value ?? 0),
      dec(0),
    );
    return {
      valuationMethod: method,
      locationId: locationId ?? null,
      lineCount: items.length,
      totalCostValue: formatMoney(totalCostValue),
      items,
    };
  }
}
