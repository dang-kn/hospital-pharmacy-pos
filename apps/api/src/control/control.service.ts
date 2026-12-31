import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { addDec, dec, formatMoney, formatQty, mulDec, subDec, StockState } from '@pharmacy/shared';
import { DatabaseService } from '../database/database.service';
import { AuditService } from '../audit/audit.service';
import { ConfigService } from '../config/config.service';
import { LedgerService, LedgerActor } from '../ledger/ledger.service';
import { NumberingService } from '../organisation/numbering.service';
import { SegregationOfDutiesService } from '../identity/segregation.service';
import { uuid } from '../common/crypto';

@Injectable()
export class ControlService {
  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
    private readonly config: ConfigService,
    private readonly ledger: LedgerService,
    private readonly numbering: NumberingService,
    private readonly sod: SegregationOfDutiesService,
  ) {}

  // --- Stocktaking (IN-03 / Section 6.6) ---
  async startStockCount(input: {
    locationId: string;
    countType: 'FULL' | 'CYCLE';
    productIds?: string[];
    notes?: string;
    actor: LedgerActor;
  }) {
    const countId = uuid();
    await this.db.transaction(async (tx) => {
      const isBlind = await this.config.getValue<boolean>('INV.BLIND_COUNT', input.locationId, tx);
      const countNumber = await this.numbering.nextNumber('CNT', input.locationId, tx);

      await tx.query(
        `INSERT INTO stock_counts (id, count_number, location_id, count_type, is_blind, status, notes, started_by)
         VALUES ($1,$2,$3,$4,$5,'IN_PROGRESS',$6,$7)`,
        [countId, countNumber, input.locationId, input.countType, isBlind, input.notes?.trim() || '', input.actor.userId],
      );

      const params: unknown[] = [input.locationId];
      let prodFilter = '';
      if (input.productIds && input.productIds.length > 0) {
        params.push(input.productIds);
        prodFilter = 'AND sb.product_id = ANY($2::uuid[])';
      }

      const snap = await tx.query<{
        product_id: string;
        batch_id: string;
        quantity_base: string;
        avg_unit_cost: string;
      }>(
        `SELECT sb.product_id, sb.batch_id, sb.quantity_base, sb.avg_unit_cost
         FROM stock_balance sb
         WHERE sb.location_id = $1 AND sb.state = 'AVAILABLE' AND sb.quantity_base > 0 ${prodFilter}`,
        params,
      );

      for (const row of snap.rows) {
        await tx.query(
          `INSERT INTO stock_count_lines (id, count_id, product_id, batch_id, system_qty_base, unit_cost_base)
           VALUES ($1,$2,$3,$4,$5,$6)`,
          [uuid(), countId, row.product_id, row.batch_id, row.quantity_base, row.avg_unit_cost],
        );
      }

      await this.audit.record(
        {
          actorUserId: input.actor.userId,
          actorUsername: input.actor.username,
          actorRoles: input.actor.roles,
          locationId: input.locationId,
          action: 'STOCK_COUNT_STARTED',
          entityType: 'stock_count',
          entityId: countId,
          outcome: 'SUCCESS',
          ipAddress: input.actor.ipAddress,
          metadata: { countNumber, isBlind, lineCount: snap.rows.length },
        },
        tx,
      );
    });

    return this.getStockCount(countId, true);
  }

  async recordCountEntries(input: {
    countId: string;
    isRecount?: boolean;
    lines: Array<{ countLineId: string; countedQtyBase: string | number; notes?: string }>;
    actor: LedgerActor;
  }) {
    const count = await this.getStockCount(input.countId, false);
    if (!count) throw new NotFoundException('Stock count not found.');
    if (!['IN_PROGRESS', 'COUNTED'].includes(count.status)) {
      throw new ConflictException(`Cannot enter counts in status ${count.status}.`);
    }

    await this.db.transaction(async (tx) => {
      for (const ln of input.lines) {
        const rowRes = await tx.query<{ system_qty_base: string; unit_cost_base: string }>(
          'SELECT system_qty_base, unit_cost_base FROM stock_count_lines WHERE id = $1 AND count_id = $2',
          [ln.countLineId, input.countId],
        );
        const existing = rowRes.rows[0];
        if (!existing) throw new BadRequestException(`Invalid countLineId ${ln.countLineId}.`);

        const counted = dec(ln.countedQtyBase);
        if (counted.lt(0)) throw new BadRequestException('Counted quantity cannot be negative.');
        const variance = subDec(counted, existing.system_qty_base);
        const varVal = mulDec(variance, existing.unit_cost_base);

        if (input.isRecount) {
          await tx.query(
            `UPDATE stock_count_lines
             SET recount_qty_base = $1, variance_qty_base = $2, variance_value = $3, notes = COALESCE($4, notes)
             WHERE id = $5`,
            [formatQty(counted), formatQty(variance), formatMoney(varVal), ln.notes ?? null, ln.countLineId],
          );
        } else {
          await tx.query(
            `UPDATE stock_count_lines
             SET counted_qty_base = $1, variance_qty_base = $2, variance_value = $3, notes = COALESCE($4, notes)
             WHERE id = $5`,
            [formatQty(counted), formatQty(variance), formatMoney(varVal), ln.notes ?? null, ln.countLineId],
          );
        }
      }

      await tx.query(`UPDATE stock_counts SET status = 'COUNTED', updated_at = NOW() WHERE id = $1`, [
        input.countId,
      ]);
    });

    return this.getStockCount(input.countId, false);
  }

  async verifyStockCount(countId: string, actor: LedgerActor) {
    const count = await this.getStockCount(countId, false);
    if (!count) throw new NotFoundException('Stock count not found.');
    if (count.status !== 'COUNTED') {
      throw new ConflictException(`Stock count must be COUNTED before verification (current: ${count.status}).`);
    }

    await this.sod.assertDistinctActor({
      action: 'STOCK_COUNT_VERIFY',
      entityType: 'stock_count',
      entityId: countId,
      creatorUserId: count.started_by,
      approverUserId: actor.userId,
      approverUsername: actor.username,
      approverRoles: actor.roles,
      locationId: count.location_id,
      ipAddress: actor.ipAddress,
    });

    await this.db.query(
      `UPDATE stock_counts SET status = 'VERIFIED', verified_by = $1, verified_at = NOW(), updated_at = NOW() WHERE id = $2`,
      [actor.userId, countId],
    );
    return this.getStockCount(countId, false);
  }

  async approveAndPostStockCount(countId: string, actor: LedgerActor) {
    const count = await this.getStockCount(countId, false);
    if (!count) throw new NotFoundException('Stock count not found.');
    if (count.status !== 'VERIFIED') {
      throw new ConflictException(`Stock count must be independently VERIFIED before posting adjustments.`);
    }

    await this.sod.assertDistinctActor({
      action: 'STOCK_COUNT_APPROVE',
      entityType: 'stock_count',
      entityId: countId,
      creatorUserId: count.started_by,
      approverUserId: actor.userId,
      approverUsername: actor.username,
      approverRoles: actor.roles,
      locationId: count.location_id,
      ipAddress: actor.ipAddress,
    });

    const varianceLines = (count.lines as any[]).filter((l) => !dec(l.variance_qty_base).eq(0));

    await this.db.transaction(async (tx) => {
      const virtualAdjId = await this.ledger.getVirtualLocationId('V_ADJUSTMENT', tx);

      if (varianceLines.length > 0) {
        const adjId = uuid();
        const adjNo = await this.numbering.nextNumber('ADJ', count.location_id, tx);
        let totalImpact = dec(0);

        for (const vl of varianceLines) {
          totalImpact = addDec(totalImpact, vl.variance_value);
        }

        await tx.query(
          `INSERT INTO stock_adjustments (id, adjustment_number, location_id, stock_count_id, adjustment_type, reason, status, total_value_impact, created_by, approved_by, approved_at, posted_at)
           VALUES ($1,$2,$3,$4,'STOCKTAKE_VARIANCE',$5,'POSTED',$6,$7,$8,NOW(),NOW())`,
          [
            adjId,
            adjNo,
            count.location_id,
            countId,
            `Verified stocktake ${count.count_number}`,
            formatMoney(totalImpact),
            count.started_by,
            actor.userId,
          ],
        );

        for (const vl of varianceLines) {
          const delta = dec(vl.variance_qty_base);
          const isGain = delta.gt(0);
          const absQty = delta.abs();

          const mv = await this.ledger.postMovement(
            {
              productId: vl.product_id,
              batchId: vl.batch_id,
              quantityBase: formatQty(absQty),
              fromLocationId: isGain ? virtualAdjId : count.location_id,
              fromState: 'AVAILABLE',
              toLocationId: isGain ? count.location_id : virtualAdjId,
              toState: 'AVAILABLE',
              unitCost: vl.unit_cost_base,
              movementType: 'STOCKTAKE_ADJUSTMENT',
              sourceType: 'STOCK_ADJUSTMENT',
              sourceId: adjId,
              referenceNumber: adjNo,
              notes: `Stocktake ${count.count_number} variance`,
              actor,
            },
            tx,
          );

          await tx.query(
            `INSERT INTO stock_adjustment_lines (id, adjustment_id, product_id, batch_id, source_state, delta_qty_base, unit_cost_base, movement_id)
             VALUES ($1,$2,$3,$4,'AVAILABLE',$5,$6,$7)`,
            [uuid(), adjId, vl.product_id, vl.batch_id, formatQty(delta), vl.unit_cost_base, mv.movement!.id],
          );
        }
      }

      await tx.query(
        `UPDATE stock_counts SET status = 'POSTED', approved_by = $1, approved_at = NOW(), posted_at = NOW(), updated_at = NOW() WHERE id = $2`,
        [actor.userId, countId],
      );
    });

    return this.getStockCount(countId, false);
  }

  async getStockCount(countId: string, hideBlindSystemQty: boolean): Promise<Record<string, any> | null> {
    const res = await this.db.query(
      `SELECT sc.*, l.name AS location_name, l.code AS location_code
       FROM stock_counts sc
       JOIN locations l ON l.id = sc.location_id
       WHERE sc.id = $1`,
      [countId],
    );
    const row = res.rows[0] as Record<string, any> | undefined;
    if (!row) return null;

    const lines = await this.db.query(
      `SELECT scl.*, p.sku, p.brand_name, p.strength, p.base_unit, b.lot_number, b.expiry_date
       FROM stock_count_lines scl
       JOIN products p ON p.id = scl.product_id
       JOIN batches b ON b.id = scl.batch_id
       WHERE scl.count_id = $1
       ORDER BY p.brand_name ASC`,
      [countId],
    );

    const blindMask = hideBlindSystemQty && row.is_blind && row.status === 'IN_PROGRESS';
    return {
      ...row,
      lines: lines.rows.map((l: any) =>
        blindMask ? { ...l, system_qty_base: null, variance_qty_base: null, variance_value: null } : l,
      ),
    };
  }

  async listStockCounts(locationId?: string) {
    const params: unknown[] = [];
    const where = locationId ? (params.push(locationId), 'WHERE sc.location_id = $1') : '';
    const res = await this.db.query(
      `SELECT sc.*, l.name AS location_name FROM stock_counts sc JOIN locations l ON l.id = sc.location_id ${where} ORDER BY sc.created_at DESC LIMIT 100`,
      params,
    );
    return res.rows;
  }

  // --- Direct Stock Adjustments & Write-Offs (Must-Pass Test #8: no self-approval!) ---
  async createAdjustment(input: {
    locationId: string;
    adjustmentType: 'DAMAGE_WRITEOFF' | 'EXPIRY_WRITEOFF' | 'MANUAL_ADJUSTMENT';
    reason: string;
    lines: Array<{ productId: string; batchId: string; sourceState?: StockState; deltaQtyBase: string | number }>;
    actor: LedgerActor;
  }) {
    if (!input.reason || input.reason.trim().length < 3) {
      throw new BadRequestException('A documented reason is required for any stock adjustment.');
    }
    const adjId = uuid();
    await this.db.transaction(async (tx) => {
      const adjNo = await this.numbering.nextNumber('ADJ', input.locationId, tx);
      let impact = dec(0);

      await tx.query(
        `INSERT INTO stock_adjustments (id, adjustment_number, location_id, adjustment_type, reason, status, created_by)
         VALUES ($1,$2,$3,$4,$5,'PENDING_APPROVAL',$6)`,
        [adjId, adjNo, input.locationId, input.adjustmentType, input.reason.trim(), input.actor.userId],
      );

      for (const ln of input.lines) {
        const bRes = await tx.query<{ unit_cost: string }>('SELECT unit_cost FROM batches WHERE id = $1', [
          ln.batchId,
        ]);
        const cost = bRes.rows[0]?.unit_cost ?? '0';
        impact = addDec(impact, mulDec(ln.deltaQtyBase, cost));
        await tx.query(
          `INSERT INTO stock_adjustment_lines (id, adjustment_id, product_id, batch_id, source_state, delta_qty_base, unit_cost_base)
           VALUES ($1,$2,$3,$4,$5,$6,$7)`,
          [uuid(), adjId, ln.productId, ln.batchId, ln.sourceState || 'AVAILABLE', formatQty(ln.deltaQtyBase), cost],
        );
      }

      await tx.query('UPDATE stock_adjustments SET total_value_impact = $1 WHERE id = $2', [
        formatMoney(impact),
        adjId,
      ]);
    });

    return this.getAdjustment(adjId);
  }

  async approveAdjustment(adjustmentId: string, actor: LedgerActor) {
    const adj = await this.getAdjustment(adjustmentId);
    if (!adj) throw new NotFoundException('Adjustment not found.');
    if (adj.status !== 'PENDING_APPROVAL') {
      throw new ConflictException(`Adjustment is already ${adj.status}.`);
    }

    // MUST-PASS TEST #8: A user cannot approve their own adjustment!
    await this.sod.assertDistinctActor({
      action: 'ADJUSTMENT_APPROVE',
      entityType: 'stock_adjustment',
      entityId: adjustmentId,
      creatorUserId: adj.created_by,
      approverUserId: actor.userId,
      approverUsername: actor.username,
      approverRoles: actor.roles,
      locationId: adj.location_id,
      ipAddress: actor.ipAddress,
    });

    // High-value threshold check from INV.ADJUSTMENT_APPROVAL
    const policy = await this.config.getValue<{ highValueThreshold?: number; highValueRole?: string }>(
      'INV.ADJUSTMENT_APPROVAL',
      adj.location_id,
    );
    const threshold = Number(policy?.highValueThreshold ?? 50000);
    if (Math.abs(Number(adj.total_value_impact)) >= threshold) {
      const highRole = policy?.highValueRole || 'CP';
      if (!actor.roles.includes(highRole) && !actor.roles.includes('PD')) {
        throw new ForbiddenException(
          `Adjustment value (${adj.total_value_impact}) exceeds threshold (${threshold}) and requires ${highRole} approval.`,
        );
      }
    }

    await this.db.transaction(async (tx) => {
      const virtualWastageId = await this.ledger.getVirtualLocationId('V_WASTAGE', tx);
      const virtualAdjId = await this.ledger.getVirtualLocationId('V_ADJUSTMENT', tx);

      for (const ln of adj.lines as any[]) {
        const delta = dec(ln.delta_qty_base);
        const isGain = delta.gt(0);
        const targetVirtual =
          adj.adjustment_type === 'DAMAGE_WRITEOFF' || adj.adjustment_type === 'EXPIRY_WRITEOFF'
            ? virtualWastageId
            : virtualAdjId;

        const mv = await this.ledger.postMovement(
          {
            productId: ln.product_id,
            batchId: ln.batch_id,
            quantityBase: formatQty(delta.abs()),
            fromLocationId: isGain ? targetVirtual : adj.location_id,
            fromState: isGain ? 'AVAILABLE' : (ln.source_state as StockState),
            toLocationId: isGain ? adj.location_id : targetVirtual,
            toState: isGain ? 'AVAILABLE' : adj.adjustment_type === 'EXPIRY_WRITEOFF' ? 'EXPIRED' : 'DAMAGED',
            unitCost: ln.unit_cost_base,
            movementType: adj.adjustment_type,
            sourceType: 'STOCK_ADJUSTMENT',
            sourceId: adjustmentId,
            referenceNumber: adj.adjustment_number,
            allowNonActiveFromAvailable: true,
            notes: adj.reason,
            actor,
          },
          tx,
        );
        await tx.query('UPDATE stock_adjustment_lines SET movement_id = $1 WHERE id = $2', [
          mv.movement!.id,
          ln.id,
        ]);
      }

      await tx.query(
        `UPDATE stock_adjustments SET status = 'POSTED', approved_by = $1, approved_at = NOW(), posted_at = NOW() WHERE id = $2`,
        [actor.userId, adjustmentId],
      );
    });

    return this.getAdjustment(adjustmentId);
  }

  async getAdjustment(id: string): Promise<Record<string, any> | null> {
    const res = await this.db.query(
      `SELECT a.*, l.name AS location_name FROM stock_adjustments a JOIN locations l ON l.id = a.location_id WHERE a.id = $1`,
      [id],
    );
    const row = res.rows[0] as Record<string, any> | undefined;
    if (!row) return null;
    const lines = await this.db.query(
      `SELECT al.*, p.brand_name, b.lot_number FROM stock_adjustment_lines al JOIN products p ON p.id = al.product_id JOIN batches b ON b.id = al.batch_id WHERE al.adjustment_id = $1`,
      [id],
    );
    return { ...row, lines: lines.rows };
  }

  // --- Expiry & Near-Expiry Monitor + Batch Recall (IN-04) ---
  async getExpiryMonitor(locationId?: string) {
    const bands = await this.config.getValue<number[]>('INV.EXPIRY_WARNING_DAYS', locationId ?? null);
    const maxDays = Math.max(...(Array.isArray(bands) && bands.length > 0 ? bands : [180, 90, 30]));
    const params: unknown[] = [maxDays];
    const locFilter = locationId ? (params.push(locationId), 'AND sb.location_id = $2') : '';

    const res = await this.db.query(
      `SELECT sb.location_id, l.name AS location_name, p.sku, p.brand_name, p.strength,
              b.id AS batch_id, b.lot_number, b.expiry_date, b.status AS batch_status,
              sb.state, sb.quantity_base, sb.avg_unit_cost,
              (sb.quantity_base * sb.avg_unit_cost)::numeric(14,2) AS cost_value,
              (b.expiry_date - CURRENT_DATE) AS days_remaining
       FROM stock_balance sb
       JOIN locations l ON l.id = sb.location_id AND l.is_virtual = FALSE
       JOIN products p ON p.id = sb.product_id
       JOIN batches b ON b.id = sb.batch_id
       WHERE sb.quantity_base > 0
         AND b.expiry_date IS NOT NULL
         AND (b.expiry_date - CURRENT_DATE) <= $1
         ${locFilter}
       ORDER BY b.expiry_date ASC`,
      params,
    );
    return { warningBandsDays: bands, items: res.rows };
  }

  async initiateBatchRecall(input: {
    batchId: string;
    reason: string;
    authorityRef?: string;
    actor: LedgerActor;
  }) {
    const batchRes = await this.db.query<{ id: string; product_id: string; lot_number: string }>(
      'SELECT id, product_id, lot_number FROM batches WHERE id = $1',
      [input.batchId],
    );
    const batch = batchRes.rows[0];
    if (!batch) throw new NotFoundException('Batch not found.');

    // 1. Block batch everywhere via LedgerService
    await this.ledger.setBatchStatus({
      batchId: batch.id,
      status: 'RECALLED',
      reason: input.reason,
      actor: input.actor,
    });

    // 2. Trace every location, transfer, and sale involving this batch
    const [locationsHeld, movements, sales] = await Promise.all([
      this.db.query(
        `SELECT l.code, l.name, sb.state, sb.quantity_base
         FROM stock_balance sb JOIN locations l ON l.id = sb.location_id
         WHERE sb.batch_id = $1 AND l.is_virtual = FALSE AND sb.quantity_base > 0`,
        [batch.id],
      ),
      this.db.query(
        `SELECT m.posted_at, m.movement_type, m.reference_number, m.quantity_base,
                fl.code AS from_loc, tl.code AS to_loc
         FROM stock_movement m
         JOIN locations fl ON fl.id = m.from_location_id
         JOIN locations tl ON tl.id = m.to_location_id
         WHERE m.batch_id = $1 ORDER BY m.seq ASC`,
        [batch.id],
      ),
      this.db.query(
        `SELECT s.receipt_number, s.customer_name, s.customer_sex, s.completed_at, slb.qty_base
         FROM sale_line_batches slb
         JOIN sale_lines sl ON sl.id = slb.sale_line_id
         JOIN sales s ON s.id = sl.sale_id
         WHERE slb.batch_id = $1`,
        [batch.id],
      ),
    ]);

    const recallId = uuid();
    const recallNumber = await this.numbering.nextNumber('RCL', null);
    const traceSnapshot = {
      locationsHeld: locationsHeld.rows,
      movementsCount: movements.rows.length,
      movements: movements.rows,
      affectedSales: sales.rows,
    };

    await this.db.query(
      `INSERT INTO batch_recalls (id, recall_number, batch_id, product_id, reason, authority_ref, status, trace_snapshot, initiated_by)
       VALUES ($1,$2,$3,$4,$5,$6,'ACTIVE',$7::jsonb,$8)`,
      [
        recallId,
        recallNumber,
        batch.id,
        batch.product_id,
        input.reason.trim(),
        input.authorityRef?.trim() || '',
        JSON.stringify(traceSnapshot),
        input.actor.userId,
      ],
    );

    const res = await this.db.query('SELECT * FROM batch_recalls WHERE id = $1', [recallId]);
    return res.rows[0];
  }

  // --- Supplier 3-Way Invoice Match & Liabilities (MS-04) ---
  async recordSupplierInvoice(input: {
    invoiceNumber: string;
    supplierId: string;
    poId?: string | null;
    grnId?: string | null;
    invoiceDate?: string;
    dueDate?: string;
    invoiceAmount: string | number;
    notes?: string;
    actor: LedgerActor;
  }) {
    let grnExpected = dec(0);
    if (input.grnId) {
      const grnRes = await this.db.query<{ total_accepted_value: string }>(
        'SELECT total_accepted_value FROM grns WHERE id = $1',
        [input.grnId],
      );
      if (!grnRes.rows[0]) throw new NotFoundException('Referenced GRN not found.');
      grnExpected = dec(grnRes.rows[0].total_accepted_value);
    }

    const invAmt = dec(input.invoiceAmount);
    const variance = subDec(invAmt, grnExpected);
    const matchStatus = !input.grnId || variance.eq(0) ? 'MATCHED' : 'MISMATCH_HOLD';

    const id = uuid();
    await this.db.query(
      `INSERT INTO supplier_invoices (
        id, invoice_number, supplier_id, po_id, grn_id, invoice_date, due_date,
        invoice_amount, grn_expected_amount, variance_amount, match_status, notes, created_by
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
      [
        id,
        input.invoiceNumber.trim(),
        input.supplierId,
        input.poId ?? null,
        input.grnId ?? null,
        input.invoiceDate || new Date().toISOString().slice(0, 10),
        input.dueDate || null,
        formatMoney(invAmt),
        formatMoney(grnExpected),
        formatMoney(variance),
        matchStatus,
        input.notes?.trim() || '',
        input.actor.userId,
      ],
    );

    const res = await this.db.query('SELECT * FROM supplier_invoices WHERE id = $1', [id]);
    return res.rows[0];
  }

  async paySupplierInvoice(input: {
    invoiceId: string;
    amount: string | number;
    paymentMethod: string;
    externalRef?: string;
    actor: LedgerActor;
  }) {
    return this.db.transaction(async (tx) => {
      const invRes = await tx.query<{
        id: string;
        supplier_id: string;
        invoice_amount: string;
        paid_amount: string;
        match_status: string;
      }>('SELECT * FROM supplier_invoices WHERE id = $1 FOR UPDATE', [input.invoiceId]);
      const inv = invRes.rows[0];
      if (!inv) throw new NotFoundException('Supplier invoice not found.');
      if (inv.match_status === 'MISMATCH_HOLD') {
        throw new ConflictException('Invoice is on MISMATCH_HOLD and requires Director override approval before payment.');
      }

      const payAmt = dec(input.amount);
      const newPaid = addDec(inv.paid_amount, payAmt);
      if (newPaid.gt(dec(inv.invoice_amount))) {
        throw new BadRequestException('Payment exceeds outstanding invoice balance.');
      }

      const payRef = await this.numbering.nextNumber('PAY', null, tx);
      await tx.query(
        `INSERT INTO supplier_payments (id, payment_ref, supplier_invoice_id, supplier_id, amount, payment_method, external_ref, paid_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [uuid(), payRef, inv.id, inv.supplier_id, formatMoney(payAmt), input.paymentMethod, input.externalRef || '', input.actor.userId],
      );

      const nextStatus = newPaid.eq(dec(inv.invoice_amount)) ? 'PAID' : inv.match_status;
      await tx.query('UPDATE supplier_invoices SET paid_amount = $1, match_status = $2 WHERE id = $3', [
        formatMoney(newPaid),
        nextStatus,
        inv.id,
      ]);

      const updated = await tx.query('SELECT * FROM supplier_invoices WHERE id = $1', [inv.id]);
      return updated.rows[0];
    });
  }
}
