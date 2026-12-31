import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { addDec, dec, formatMoney, formatQty, mulDec, subDec } from '@pharmacy/shared';
import { DatabaseService } from '../database/database.service';
import { AuditService } from '../audit/audit.service';
import { ConfigService } from '../config/config.service';
import { LedgerService, LedgerActor } from '../ledger/ledger.service';
import { PricingService } from '../pricing/pricing.service';
import { NumberingService } from '../organisation/numbering.service';
import { SegregationOfDutiesService } from '../identity/segregation.service';
import { uuid } from '../common/crypto';

export type PaymentMethod = 'CASH' | 'CARD' | 'TRANSFER' | 'INSURANCE' | 'CREDIT';

@Injectable()
export class PosService {
  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
    private readonly config: ConfigService,
    private readonly ledger: LedgerService,
    private readonly pricing: PricingService,
    private readonly numbering: NumberingService,
    private readonly sod: SegregationOfDutiesService,
  ) {}

  // --- Cashier Shifts (POS-07) ---
  async openShift(input: {
    locationId: string;
    openingFloat: string | number;
    notes?: string;
    actor: LedgerActor;
  }) {
    const floatDec = dec(input.openingFloat);
    if (floatDec.lt(0)) throw new BadRequestException('Opening float cannot be negative.');

    const existing = await this.db.query(
      `SELECT id, shift_number FROM cashier_shifts
       WHERE location_id = $1 AND cashier_user_id = $2 AND status = 'OPEN'`,
      [input.locationId, input.actor.userId],
    );
    if (existing.rows[0]) {
      throw new ConflictException(`You already have an open shift (${existing.rows[0].shift_number}).`);
    }

    const shiftId = uuid();
    await this.db.transaction(async (tx) => {
      const shiftNumber = await this.numbering.nextNumber('SHF', input.locationId, tx);
      await tx.query(
        `INSERT INTO cashier_shifts (id, shift_number, location_id, cashier_user_id, device_id, status, opening_float, expected_cash, notes)
         VALUES ($1,$2,$3,$4,$5,'OPEN',$6,$6,$7)`,
        [
          shiftId,
          shiftNumber,
          input.locationId,
          input.actor.userId,
          input.actor.deviceId ?? null,
          formatMoney(floatDec),
          input.notes?.trim() || '',
        ],
      );
      await this.audit.record(
        {
          actorUserId: input.actor.userId,
          actorUsername: input.actor.username,
          actorRoles: input.actor.roles,
          locationId: input.locationId,
          action: 'SHIFT_OPENED',
          entityType: 'cashier_shift',
          entityId: shiftId,
          outcome: 'SUCCESS',
          ipAddress: input.actor.ipAddress,
          metadata: { shiftNumber, openingFloat: formatMoney(floatDec) },
        },
        tx,
      );
    });

    return this.getShift(shiftId);
  }

  async closeShift(input: {
    shiftId: string;
    countedCash: string | number;
    notes?: string;
    actor: LedgerActor;
  }) {
    const counted = dec(input.countedCash);
    if (counted.lt(0)) throw new BadRequestException('Counted cash cannot be negative.');

    await this.db.transaction(async (tx) => {
      const shRes = await tx.query<{
        id: string;
        location_id: string;
        status: string;
        opening_float: string;
      }>('SELECT id, location_id, status, opening_float FROM cashier_shifts WHERE id = $1 FOR UPDATE', [
        input.shiftId,
      ]);
      const sh = shRes.rows[0];
      if (!sh) throw new NotFoundException('Shift not found.');
      if (sh.status !== 'OPEN') throw new ConflictException(`Shift is already ${sh.status}.`);

      const payRes = await tx.query<{ cash_in: string }>(
        `SELECT COALESCE(SUM(amount), 0)::numeric(14,2)::text AS cash_in
         FROM payments WHERE shift_id = $1 AND method = 'CASH'`,
        [input.shiftId],
      );
      const refRes = await tx.query<{ cash_out: string }>(
        `SELECT COALESCE(SUM(refund_amount), 0)::numeric(14,2)::text AS cash_out
         FROM sale_returns_refunds WHERE shift_id = $1 AND refund_method = 'CASH' AND status = 'COMPLETED'`,
        [input.shiftId],
      );
      const salesRes = await tx.query<{ total: string }>(
        `SELECT COALESCE(SUM(total_amount), 0)::numeric(14,2)::text AS total FROM sales WHERE shift_id = $1`,
        [input.shiftId],
      );
      const totalRefRes = await tx.query<{ total: string }>(
        `SELECT COALESCE(SUM(refund_amount), 0)::numeric(14,2)::text AS total
         FROM sale_returns_refunds WHERE shift_id = $1 AND status = 'COMPLETED'`,
        [input.shiftId],
      );

      // Net cash expected = opening_float + cash_payments - cash_change_given - cash_refunds
      const changeRes = await tx.query<{ chg: string }>(
        `SELECT COALESCE(SUM(change_amount), 0)::numeric(14,2)::text AS chg FROM sales WHERE shift_id = $1`,
        [input.shiftId],
      );

      const expectedCash = subDec(
        subDec(addDec(sh.opening_float, payRes.rows[0]!.cash_in), changeRes.rows[0]!.chg),
        refRes.rows[0]!.cash_out,
      );
      const variance = subDec(counted, expectedCash);

      await tx.query(
        `UPDATE cashier_shifts
         SET status = 'CLOSED',
             expected_cash = $1,
             counted_cash = $2,
             cash_variance = $3,
             total_sales = $4,
             total_refunds = $5,
             notes = CASE WHEN $6 <> '' THEN $6 ELSE notes END,
             closed_at = NOW(),
             closed_by = $7
         WHERE id = $8`,
        [
          formatMoney(expectedCash),
          formatMoney(counted),
          formatMoney(variance),
          salesRes.rows[0]!.total,
          totalRefRes.rows[0]!.total,
          input.notes?.trim() || '',
          input.actor.userId,
          input.shiftId,
        ],
      );

      await this.audit.record(
        {
          actorUserId: input.actor.userId,
          actorUsername: input.actor.username,
          actorRoles: input.actor.roles,
          locationId: sh.location_id,
          action: 'SHIFT_CLOSED',
          entityType: 'cashier_shift',
          entityId: input.shiftId,
          outcome: 'SUCCESS',
          ipAddress: input.actor.ipAddress,
          metadata: {
            expectedCash: formatMoney(expectedCash),
            countedCash: formatMoney(counted),
            cashVariance: formatMoney(variance),
          },
        },
        tx,
      );
    });

    return this.getShiftReconciliation(input.shiftId);
  }

  async reconcileShift(shiftId: string, notes: string, actor: LedgerActor) {
    const sh = await this.getShift(shiftId);
    if (!sh) throw new NotFoundException('Shift not found.');
    if (sh.status !== 'CLOSED') {
      throw new ConflictException(`Shift must be CLOSED before Finance reconciliation (current: ${sh.status}).`);
    }

    await this.sod.assertDistinctActor({
      action: 'SHIFT_RECONCILE',
      entityType: 'cashier_shift',
      entityId: shiftId,
      creatorUserId: sh.cashier_user_id as string,
      approverUserId: actor.userId,
      approverUsername: actor.username,
      approverRoles: actor.roles,
      locationId: sh.location_id as string,
      ipAddress: actor.ipAddress,
    });

    await this.db.transaction(async (tx) => {
      await tx.query(
        `UPDATE cashier_shifts SET status = 'RECONCILED', reconciled_by = $1, reconciled_at = NOW(), notes = COALESCE($2, notes) WHERE id = $3`,
        [actor.userId, notes || null, shiftId],
      );
      await this.audit.record(
        {
          actorUserId: actor.userId,
          actorUsername: actor.username,
          actorRoles: actor.roles,
          locationId: sh.location_id as string,
          action: 'SHIFT_RECONCILED',
          entityType: 'cashier_shift',
          entityId: shiftId,
          outcome: 'SUCCESS',
          ipAddress: actor.ipAddress,
        },
        tx,
      );
    });

    return this.getShiftReconciliation(shiftId);
  }

  async getShift(shiftId: string): Promise<Record<string, any> | null> {
    const res = await this.db.query(
      `SELECT cs.*, l.name AS location_name, l.code AS location_code,
              u.full_name AS cashier_name, u.username AS cashier_username
       FROM cashier_shifts cs
       JOIN locations l ON l.id = cs.location_id
       JOIN users u ON u.id = cs.cashier_user_id
       WHERE cs.id = $1`,
      [shiftId],
    );
    return (res.rows[0] as Record<string, any>) ?? null;
  }

  async listShifts(locationId?: string) {
    const params: unknown[] = [];
    const where = locationId ? (params.push(locationId), 'WHERE cs.location_id = $1') : '';
    const res = await this.db.query(
      `SELECT cs.*, l.name AS location_name, u.full_name AS cashier_name
       FROM cashier_shifts cs
       JOIN locations l ON l.id = cs.location_id
       JOIN users u ON u.id = cs.cashier_user_id
       ${where}
       ORDER BY cs.opened_at DESC LIMIT 100`,
      params,
    );
    return res.rows;
  }

  async getShiftReconciliation(shiftId: string) {
    const shift = await this.getShift(shiftId);
    if (!shift) throw new NotFoundException('Shift not found.');

    const [byMethod, salesCount, stockOut, refunds] = await Promise.all([
      this.db.query(
        `SELECT method, COUNT(*)::int AS count, SUM(amount)::numeric(14,2)::text AS total
         FROM payments WHERE shift_id = $1 GROUP BY method`,
        [shiftId],
      ),
      this.db.query<{ cnt: number; gross: string; discount: string; net: string; change_total: string }>(
        `SELECT COUNT(*)::int AS cnt,
                COALESCE(SUM(subtotal), 0)::numeric(14,2)::text AS gross,
                COALESCE(SUM(discount_amount), 0)::numeric(14,2)::text AS discount,
                COALESCE(SUM(total_amount), 0)::numeric(14,2)::text AS net,
                COALESCE(SUM(change_amount), 0)::numeric(14,2)::text AS change_total
         FROM sales WHERE shift_id = $1`,
        [shiftId],
      ),
      this.db.query(
        `SELECT sl.product_id, p.sku, p.brand_name,
                SUM(sl.quantity_base)::numeric(14,4)::text AS qty_sold_base,
                SUM(sl.line_total)::numeric(14,2)::text AS sales_value
         FROM sale_lines sl
         JOIN sales s ON s.id = sl.sale_id
         JOIN products p ON p.id = sl.product_id
         WHERE s.shift_id = $1
         GROUP BY sl.product_id, p.sku, p.brand_name`,
        [shiftId],
      ),
      this.db.query(
        `SELECT * FROM sale_returns_refunds WHERE shift_id = $1 ORDER BY created_at DESC`,
        [shiftId],
      ),
    ]);

    return {
      shift,
      salesSummary: salesCount.rows[0],
      paymentsByMethod: byMethod.rows,
      stockDispensed: stockOut.rows,
      refunds: refunds.rows,
    };
  }

  // --- Complete POS Sale (POS-01..POS-08, UD-06..UD-09) ---
  async createSale(input: {
    locationId: string;
    shiftId?: string | null;
    saleType?: 'OTC' | 'PRESCRIPTION' | 'CREDIT' | 'INSURANCE';
    patientId?: string | null;
    customerName?: string;
    prescriptionId?: string | null;
    payerCode?: string | null;
    discountPercent?: number;
    discountReason?: string;
    offlineReceiptNumber?: string | null;
    offlineException?: boolean;
    idempotencyKey?: string | null;
    lines: Array<{
      productId: string;
      packId?: string | null;
      quantity: string | number;
      overrideBatchId?: string | null;
      overrideReason?: string | null;
      // Forbidden fields checked explicitly to enforce UD-06!
      unitPrice?: unknown;
      price?: unknown;
      overridePrice?: unknown;
    }>;
    payments: Array<{
      method: PaymentMethod;
      amount: string | number;
      externalReference?: string;
      payerAuthCode?: string;
    }>;
    actor: LedgerActor;
  }) {
    if (!input.lines || input.lines.length === 0) {
      throw new BadRequestException('POS sale must include at least one item.');
    }

    // MUST-PASS TEST #3 (UD-06): A dispensary user CANNOT alter the unit price through the screen or API!
    for (const line of input.lines) {
      if (
        line.unitPrice !== undefined ||
        line.price !== undefined ||
        line.overridePrice !== undefined
      ) {
        await this.audit.record({
          actorUserId: input.actor.userId,
          actorUsername: input.actor.username,
          actorRoles: input.actor.roles,
          locationId: input.locationId,
          action: 'POS_PRICE_OVERRIDE_BLOCKED',
          entityType: 'sale',
          outcome: 'DENIED',
          ipAddress: input.actor.ipAddress,
          metadata: { productId: line.productId },
        });
        throw new ForbiddenException(
          'Dispensary POS cannot alter or override the supplying unit price (UD-06).',
        );
      }
    }

    const saleId = uuid();

    await this.db.transaction(async (tx) => {
      // Idempotency check
      if (input.idempotencyKey) {
        const dup = await tx.query<{ id: string }>(
          'SELECT id FROM sales WHERE idempotency_key = $1',
          [input.idempotencyKey],
        );
        if (dup.rows[0]) {
          return;
        }
      }

      // 1. Shift policy check (POS.SHIFTS)
      const shiftPolicy = await this.config.getValue<{ required?: boolean }>(
        'POS.SHIFTS',
        input.locationId,
        tx,
      );
      let activeShiftId = input.shiftId ?? null;
      if (shiftPolicy?.required && !input.offlineReceiptNumber) {
        if (!activeShiftId) {
          const openRes = await tx.query<{ id: string }>(
            `SELECT id FROM cashier_shifts WHERE location_id = $1 AND cashier_user_id = $2 AND status = 'OPEN' LIMIT 1`,
            [input.locationId, input.actor.userId],
          );
          activeShiftId = openRes.rows[0]?.id ?? null;
        }
        if (!activeShiftId) {
          throw new BadRequestException(
            'An open cashier shift is required before completing a sale (POS.SHIFTS). Open a shift first.',
          );
        }
      }

      // 2. Payment methods policy check (POS.PAY_*, POS.SPLIT_PAYMENTS)
      const paymentsList = input.payments ?? [];
      if (paymentsList.length === 0) {
        throw new BadRequestException('At least one payment entry is required.');
      }
      if (paymentsList.length > 1) {
        const splitOn = await this.config.getValue<boolean>('POS.SPLIT_PAYMENTS', input.locationId, tx);
        if (!splitOn) {
          throw new ForbiddenException('Split payments are disabled (POS.SPLIT_PAYMENTS = false).');
        }
      }

      for (const pay of paymentsList) {
        if (dec(pay.amount).lte(0)) throw new BadRequestException('Payment amount must be positive.');
        if (pay.method === 'CASH') {
          if (!(await this.config.getValue<boolean>('POS.PAY_CASH', input.locationId, tx))) {
            throw new ForbiddenException('Cash payments are disabled at this location.');
          }
        } else if (pay.method === 'CARD') {
          if (!(await this.config.getValue<boolean>('POS.PAY_CARD', input.locationId, tx))) {
            throw new ForbiddenException('Card/POS terminal payments are disabled at this location.');
          }
        } else if (pay.method === 'TRANSFER') {
          if (!(await this.config.getValue<boolean>('POS.PAY_TRANSFER', input.locationId, tx))) {
            throw new ForbiddenException('Bank transfer payments are disabled at this location.');
          }
        } else if (pay.method === 'INSURANCE') {
          if (!(await this.config.getValue<boolean>('POS.PAY_INSURANCE', input.locationId, tx))) {
            throw new ForbiddenException('Insurance/HMO payments are disabled at this location.');
          }
          if (!pay.payerAuthCode?.trim()) {
            throw new BadRequestException('Insurance/HMO payment requires an authorisation code.');
          }
        } else if (pay.method === 'CREDIT') {
          const creditCfg = await this.config.getValue<{ enabled?: boolean; maxCreditLimit?: number }>(
            'POS.CREDIT_SALES',
            input.locationId,
            tx,
          );
          if (!creditCfg?.enabled) {
            throw new ForbiddenException('Credit sales are disabled at this location (POS.CREDIT_SALES).');
          }
        }
      }

      // 3. Resolve pricing unit & prescription rules
      const pricingUnit = await this.pricing.resolvePricingUnit(input.locationId, tx);
      const rxRequiredClasses = await this.config.getValue<string[]>(
        'WF.PRESCRIPTION_REQUIRED',
        null,
        tx,
      );

      let subtotal = dec(0);
      const preparedLines: Array<{
        lineId: string;
        productId: string;
        packId: string | null;
        packConv: string;
        qtySold: string;
        qtyBase: string;
        priceVersionId: string | null;
        unitPriceCharged: string;
        lineSubtotal: string;
        versionTag: string;
        overrideBatchId: string | null;
        overrideReason: string | null;
      }> = [];

      for (const line of input.lines) {
        const prodRes = await tx.query<{ id: string; brand_name: string; control_class: string }>(
          'SELECT id, brand_name, control_class FROM products WHERE id = $1 AND is_active = TRUE',
          [line.productId],
        );
        const prod = prodRes.rows[0];
        if (!prod) throw new NotFoundException(`Product ${line.productId} not found or inactive.`);

        // Block OTC sale of prescription-only or controlled items without prescriptionId
        if (rxRequiredClasses.includes(prod.control_class) && !input.prescriptionId) {
          throw new ForbiddenException(
            `${prod.brand_name} (${prod.control_class}) requires a valid prescription and cannot be sold over the counter.`,
          );
        }

        let packConv = dec(1);
        if (line.packId) {
          const pkRes = await tx.query<{ units_per_pack: string }>(
            'SELECT units_per_pack FROM product_packs WHERE id = $1 AND product_id = $2',
            [line.packId, line.productId],
          );
          if (!pkRes.rows[0]) throw new BadRequestException('Invalid packId on POS line.');
          packConv = dec(pkRes.rows[0].units_per_pack);
        }

        const resolvedPrice = await this.pricing.resolveSellingPrice(
          {
            locationId: input.locationId,
            productId: line.productId,
            packId: line.packId ?? null,
            payerCode: input.payerCode ?? null,
          },
          tx,
        );

        const qtySold = dec(line.quantity);
        if (qtySold.lte(0)) throw new BadRequestException('Quantity must be greater than zero.');
        const qtyBase = mulDec(qtySold, packConv);

        // Price per sold unit (pack price if pack sold, else base unit price)
        const sellUnitPrice =
          line.packId && resolvedPrice.packPrice
            ? dec(resolvedPrice.packPrice)
            : mulDec(resolvedPrice.unitPrice, packConv);
        const lineSub = mulDec(qtySold, sellUnitPrice);
        subtotal = addDec(subtotal, lineSub);

        preparedLines.push({
          lineId: uuid(),
          productId: line.productId,
          packId: line.packId ?? null,
          packConv: formatQty(packConv),
          qtySold: formatQty(qtySold),
          qtyBase: formatQty(qtyBase),
          priceVersionId: resolvedPrice.priceVersionId,
          unitPriceCharged: formatMoney(sellUnitPrice),
          lineSubtotal: formatMoney(lineSub),
          versionTag: resolvedPrice.versionTag,
          overrideBatchId: line.overrideBatchId ?? null,
          overrideReason: line.overrideReason ?? null,
        });
      }

      // 4. Discount policy validation (POS.DISCOUNTS)
      let discountAmount = dec(0);
      const discPct = Number(input.discountPercent ?? 0);
      if (discPct > 0) {
        const discCfg = await this.config.getValue<{
          enabled?: boolean;
          maxPercentByRole?: Record<string, number>;
        }>('POS.DISCOUNTS', input.locationId, tx);
        if (!discCfg?.enabled) {
          throw new ForbiddenException('POS discounts are disabled (POS.DISCOUNTS).');
        }
        const maxRolePct = Math.max(
          0,
          ...input.actor.roles.map((r) => Number(discCfg.maxPercentByRole?.[r] ?? 0)),
        );
        if (discPct > maxRolePct) {
          throw new ForbiddenException(
            `Requested discount (${discPct}%) exceeds your role limit (${maxRolePct}%).`,
          );
        }
        if (!input.discountReason || input.discountReason.trim().length < 3) {
          throw new BadRequestException('A reason is required when applying a discount.');
        }
        discountAmount = subtotal.times(dec(discPct).dividedBy(100));
      }

      const totalAmount = subDec(subtotal, discountAmount);
      const nonCreditPaid = paymentsList
        .filter((p) => p.method !== 'CREDIT')
        .reduce((acc, p) => addDec(acc, p.amount), dec(0));
      const creditAmount = paymentsList
        .filter((p) => p.method === 'CREDIT')
        .reduce((acc, p) => addDec(acc, p.amount), dec(0));
      const totalTendered = addDec(nonCreditPaid, creditAmount);

      if (totalTendered.lt(totalAmount)) {
        throw new BadRequestException(
          `Tendered amount (${formatMoney(totalTendered)}) is less than sale total (${formatMoney(totalAmount)}).`,
        );
      }

      const changeAmount = nonCreditPaid.gt(totalAmount) ? subDec(nonCreditPaid, totalAmount) : dec(0);
      const balanceDue = creditAmount;

      const receiptNumber =
        input.offlineReceiptNumber?.trim() ||
        (await this.numbering.nextNumber('SAL', input.locationId, tx));
      const policySnapshot = await this.config.capturePolicySnapshot(
        input.locationId,
        ['INV.FEFO_MODE', 'PRICE.DISPENSARY_BASIS', 'POS.SHIFTS', 'POS.DISCOUNTS'],
        tx,
      );

      // 5. Insert immutable Sale row
      await tx.query(
        `INSERT INTO sales (
          id, receipt_number, location_id, unit_id, shift_id, device_id, sale_type,
          patient_id, customer_name, prescription_id, subtotal, discount_amount, discount_reason,
          total_amount, paid_amount, change_amount, balance_due, price_list_version,
          is_offline_sale, offline_exception, policy_snapshot, cashier_user_id, idempotency_key
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21::jsonb,$22,$23)`,
        [
          saleId,
          receiptNumber,
          input.locationId,
          pricingUnit.id,
          activeShiftId,
          input.actor.deviceId ?? null,
          input.saleType ?? (input.prescriptionId ? 'PRESCRIPTION' : 'OTC'),
          input.patientId ?? null,
          input.customerName?.trim() || 'Walk-in Customer',
          input.prescriptionId ?? null,
          formatMoney(subtotal),
          formatMoney(discountAmount),
          input.discountReason?.trim() || '',
          formatMoney(totalAmount),
          formatMoney(nonCreditPaid),
          formatMoney(changeAmount),
          formatMoney(balanceDue),
          preparedLines[0]?.versionTag || '',
          Boolean(input.offlineReceiptNumber),
          Boolean(input.offlineException),
          JSON.stringify(policySnapshot),
          input.actor.userId,
          input.idempotencyKey ?? null,
        ],
      );

      // 6. Deduct stock via FEFO + LedgerService (dispensary AVAILABLE -> V_PATIENT AVAILABLE)
      const virtualPatientId = await this.ledger.getVirtualLocationId('V_PATIENT', tx);

      for (let i = 0; i < preparedLines.length; i++) {
        const pl = preparedLines[i]!;
        await tx.query(
          `INSERT INTO sale_lines (
            id, sale_id, product_id, pack_id, pack_conversion_used,
            quantity_sold, quantity_base, price_version_id, unit_price,
            line_subtotal, line_discount, line_total
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,0,$10)`,
          [
            pl.lineId,
            saleId,
            pl.productId,
            pl.packId,
            pl.packConv,
            pl.qtySold,
            pl.qtyBase,
            pl.priceVersionId,
            pl.unitPriceCharged,
            pl.lineSubtotal,
          ],
        );

        let allocations;
        try {
          const plan = await this.ledger.allocateFefo(
            {
              locationId: input.locationId,
              productId: pl.productId,
              quantityBase: pl.qtyBase,
              overrideBatchId: pl.overrideBatchId,
              overrideReason: pl.overrideReason,
              actor: input.actor,
            },
            tx,
          );
          allocations = plan.allocations;
        } catch (err) {
          // Offline completed sale causing shortfall: post exception movement on latest batch rather than discarding!
          if (input.offlineException) {
            const fallbackBatch = await tx.query<{ id: string; unit_cost: string }>(
              'SELECT id, unit_cost FROM batches WHERE product_id = $1 ORDER BY created_at DESC LIMIT 1',
              [pl.productId],
            );
            if (!fallbackBatch.rows[0]) throw err;
            allocations = [
              {
                batchId: fallbackBatch.rows[0].id,
                quantityBase: pl.qtyBase,
                unitCost: fallbackBatch.rows[0].unit_cost,
              },
            ];
          } else {
            throw err;
          }
        }

        for (let bIdx = 0; bIdx < allocations.length; bIdx++) {
          const alloc = allocations[bIdx]!;
          const mvRes = await this.ledger.postMovement(
            {
              productId: pl.productId,
              batchId: alloc.batchId,
              quantityBase: alloc.quantityBase,
              fromLocationId: input.locationId,
              fromState: 'AVAILABLE',
              toLocationId: virtualPatientId,
              toState: 'AVAILABLE',
              unitCost: alloc.unitCost,
              movementType: 'POS_SALE',
              sourceType: 'SALE',
              sourceId: saleId,
              sourceLineId: pl.lineId,
              referenceNumber: receiptNumber,
              packId: pl.packId,
              packConversionUsed: pl.packConv,
              idempotencyKey: input.idempotencyKey ? `${input.idempotencyKey}:l${i}:b${bIdx}` : null,
              allowNegativeException: Boolean(input.offlineException),
              actor: input.actor,
            },
            tx,
          );

          await tx.query(
            `INSERT INTO sale_line_batches (id, sale_line_id, batch_id, qty_base, unit_cost_base, movement_id)
             VALUES ($1,$2,$3,$4,$5,$6)`,
            [uuid(), pl.lineId, alloc.batchId, alloc.quantityBase, alloc.unitCost, mvRes.movement!.id],
          );
        }
      }

      // 7. Insert immutable Payment rows
      for (const pay of paymentsList) {
        const payRef = await this.numbering.nextNumber('PAY', input.locationId, tx);
        await tx.query(
          `INSERT INTO payments (id, payment_ref, sale_id, shift_id, location_id, method, amount, external_reference, payer_auth_code, received_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
          [
            uuid(),
            payRef,
            saleId,
            activeShiftId,
            input.locationId,
            pay.method,
            formatMoney(pay.amount),
            pay.externalReference?.trim() || '',
            pay.payerAuthCode?.trim() || '',
            input.actor.userId,
          ],
        );
      }

      // 8. Receivable if credit / balance due
      if (balanceDue.gt(0)) {
        await tx.query(
          `INSERT INTO receivables (id, sale_id, patient_id, customer_name, location_id, original_amount, paid_amount, balance_due, status)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
          [
            uuid(),
            saleId,
            input.patientId ?? null,
            input.customerName?.trim() || 'Credit Customer',
            input.locationId,
            formatMoney(totalAmount),
            formatMoney(nonCreditPaid),
            formatMoney(balanceDue),
            nonCreditPaid.gt(0) ? 'PARTIAL' : 'OPEN',
          ],
        );
      }

      // 9. Audit log
      await this.audit.record(
        {
          actorUserId: input.actor.userId,
          actorUsername: input.actor.username,
          actorRoles: input.actor.roles,
          deviceId: input.actor.deviceId ?? null,
          locationId: input.locationId,
          action: 'POS_SALE_COMPLETED',
          entityType: 'sale',
          entityId: saleId,
          outcome: 'SUCCESS',
          ipAddress: input.actor.ipAddress,
          metadata: {
            receiptNumber,
            totalAmount: formatMoney(totalAmount),
            paymentMethods: paymentsList.map((p) => p.method),
          },
        },
        tx,
      );
    });

    if (input.idempotencyKey) {
      const existing = await this.db.query<{ id: string }>(
        'SELECT id FROM sales WHERE idempotency_key = $1',
        [input.idempotencyKey],
      );
      if (existing.rows[0]) return this.getSale(existing.rows[0].id);
    }
    return this.getSale(saleId);
  }

  // --- Returns & Refunds (POS-06: returned medicines go strictly to QUARANTINED) ---
  async requestRefund(input: {
    saleId: string;
    shiftId?: string | null;
    reason: string;
    refundMethod: 'CASH' | 'CARD' | 'TRANSFER' | 'CREDIT_NOTE';
    lines: Array<{ saleLineId: string; qtyBase: string | number }>;
    actor: LedgerActor;
  }) {
    if (!input.reason || input.reason.trim().length < 3) {
      throw new BadRequestException('A reason is required for a sale return / refund.');
    }
    const sale = await this.getSale(input.saleId);
    if (!sale) throw new NotFoundException('Original sale not found.');

    const refundCfg = await this.config.getValue<{ enabled?: boolean }>('POS.REFUNDS', sale.location_id);
    if (!refundCfg?.enabled) {
      throw new ForbiddenException('POS refunds are disabled (POS.REFUNDS).');
    }

    const approvalReq = await this.config.getValue<boolean>('WF.REFUND_APPROVAL', sale.location_id);
    const refundId = uuid();

    await this.db.transaction(async (tx) => {
      const refundNumber = await this.numbering.nextNumber('REF', sale.location_id, tx);
      const saleLines = sale.lines as Array<{
        id: string;
        product_id: string;
        quantity_base: string;
        line_total: string;
        batches: Array<{ batch_id: string; unit_cost_base: string }>;
      }>;

      let totalRefund = dec(0);
      const prepared = [];

      for (const reqLine of input.lines) {
        const sl = saleLines.find((x) => x.id === reqLine.saleLineId);
        if (!sl) throw new BadRequestException(`Sale line ${reqLine.saleLineId} not found.`);
        const retQty = dec(reqLine.qtyBase);
        if (retQty.lte(0) || retQty.gt(dec(sl.quantity_base))) {
          throw new BadRequestException('Return quantity must be positive and not exceed sold quantity.');
        }
        const ratio = retQty.dividedBy(dec(sl.quantity_base));
        const lineRefAmt = mulDec(sl.line_total, ratio);
        totalRefund = addDec(totalRefund, lineRefAmt);
        const batchId = sl.batches[0]?.batch_id;
        const unitCost = sl.batches[0]?.unit_cost_base ?? '0';
        if (!batchId) throw new BadRequestException('Cannot trace batch for returned line.');
        prepared.push({ sl, retQty, lineRefAmt, batchId, unitCost });
      }

      const status = approvalReq ? 'PENDING_APPROVAL' : 'COMPLETED';
      await tx.query(
        `INSERT INTO sale_returns_refunds (
          id, refund_number, sale_id, shift_id, location_id, reason, refund_method,
          refund_amount, status, requested_by, approved_by, approved_at, completed_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
        [
          refundId,
          refundNumber,
          input.saleId,
          input.shiftId ?? sale.shift_id ?? null,
          sale.location_id,
          input.reason.trim(),
          input.refundMethod,
          formatMoney(totalRefund),
          status,
          input.actor.userId,
          status === 'COMPLETED' ? input.actor.userId : null,
          status === 'COMPLETED' ? new Date().toISOString() : null,
          status === 'COMPLETED' ? new Date().toISOString() : null,
        ],
      );

      const virtualPatientId = await this.ledger.getVirtualLocationId('V_PATIENT', tx);

      for (const item of prepared) {
        let movementId: string | null = null;
        if (status === 'COMPLETED') {
          const mv = await this.ledger.postMovement(
            {
              productId: item.sl.product_id,
              batchId: item.batchId,
              quantityBase: formatQty(item.retQty),
              fromLocationId: virtualPatientId,
              fromState: 'AVAILABLE',
              toLocationId: sale.location_id,
              toState: 'QUARANTINED', // POS-06: returned medicines ALWAYS go to QUARANTINE
              unitCost: item.unitCost,
              movementType: 'SALE_RETURN_QUARANTINE',
              sourceType: 'SALE_REFUND',
              sourceId: refundId,
              referenceNumber: refundNumber,
              notes: `Customer return: ${input.reason.trim()}`,
              actor: input.actor,
            },
            tx,
          );
          movementId = mv.movement!.id as string;
        }
        await tx.query(
          `INSERT INTO sale_return_lines (id, refund_id, sale_line_id, product_id, batch_id, qty_base, refund_amount, movement_id)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
          [
            uuid(),
            refundId,
            item.sl.id,
            item.sl.product_id,
            item.batchId,
            formatQty(item.retQty),
            formatMoney(item.lineRefAmt),
            movementId,
          ],
        );
      }
    });

    return this.getRefund(refundId);
  }

  async approveRefund(refundId: string, actor: LedgerActor) {
    const ref = await this.getRefund(refundId);
    if (!ref) throw new NotFoundException('Refund not found.');
    if (ref.status !== 'PENDING_APPROVAL') {
      throw new ConflictException(`Refund is already ${ref.status}.`);
    }

    await this.sod.assertDistinctActor({
      action: 'REFUND_APPROVE',
      entityType: 'sale_returns_refunds',
      entityId: refundId,
      creatorUserId: ref.requested_by as string,
      approverUserId: actor.userId,
      approverUsername: actor.username,
      approverRoles: actor.roles,
      locationId: ref.location_id as string,
      ipAddress: actor.ipAddress,
    });

    await this.db.transaction(async (tx) => {
      const virtualPatientId = await this.ledger.getVirtualLocationId('V_PATIENT', tx);
      for (const line of ref.lines as any[]) {
        const mv = await this.ledger.postMovement(
          {
            productId: line.product_id,
            batchId: line.batch_id,
            quantityBase: line.qty_base,
            fromLocationId: virtualPatientId,
            fromState: 'AVAILABLE',
            toLocationId: ref.location_id as string,
            toState: 'QUARANTINED',
            movementType: 'SALE_RETURN_QUARANTINE',
            sourceType: 'SALE_REFUND',
            sourceId: refundId,
            referenceNumber: ref.refund_number as string,
            notes: `Approved customer return: ${ref.reason}`,
            actor,
          },
          tx,
        );
        await tx.query('UPDATE sale_return_lines SET movement_id = $1 WHERE id = $2', [
          mv.movement!.id,
          line.id,
        ]);
      }

      await tx.query(
        `UPDATE sale_returns_refunds SET status = 'COMPLETED', approved_by = $1, approved_at = NOW(), completed_at = NOW() WHERE id = $2`,
        [actor.userId, refundId],
      );

      await this.audit.record(
        {
          actorUserId: actor.userId,
          actorUsername: actor.username,
          actorRoles: actor.roles,
          locationId: ref.location_id as string,
          action: 'REFUND_APPROVED_AND_POSTED',
          entityType: 'sale_returns_refunds',
          entityId: refundId,
          outcome: 'SUCCESS',
          ipAddress: actor.ipAddress,
        },
        tx,
      );
    });

    return this.getRefund(refundId);
  }

  async getRefund(refundId: string): Promise<Record<string, any> | null> {
    const res = await this.db.query('SELECT * FROM sale_returns_refunds WHERE id = $1', [refundId]);
    const ref = res.rows[0];
    if (!ref) return null;
    const lines = await this.db.query('SELECT * FROM sale_return_lines WHERE refund_id = $1', [
      refundId,
    ]);
    return { ...(ref as Record<string, any>), lines: lines.rows };
  }

  // --- Held Sales (POS-05) ---
  async holdSale(input: {
    locationId: string;
    customerName?: string;
    payload: Record<string, unknown>;
    actor: LedgerActor;
  }) {
    const id = uuid();
    const holdRef = `HOLD-${Date.now().toString(36).toUpperCase()}`;
    await this.db.query(
      `INSERT INTO held_sales (id, hold_ref, location_id, user_id, customer_name, payload, reserves_stock, status)
       VALUES ($1,$2,$3,$4,$5,$6::jsonb,FALSE,'HELD')`,
      [id, holdRef, input.locationId, input.actor.userId, input.customerName || 'Walk-in Customer', JSON.stringify(input.payload)],
    );
    const res = await this.db.query('SELECT * FROM held_sales WHERE id = $1', [id]);
    return res.rows[0];
  }

  async listHeldSales(locationId: string) {
    const res = await this.db.query(
      `SELECT * FROM held_sales WHERE location_id = $1 AND status = 'HELD' ORDER BY created_at DESC`,
      [locationId],
    );
    return res.rows;
  }

  async getSale(saleId: string): Promise<Record<string, any> | null> {
    const res = await this.db.query(
      `SELECT s.*, l.name AS location_name, l.code AS location_code,
              ul.name AS unit_name, u.full_name AS cashier_name
       FROM sales s
       JOIN locations l ON l.id = s.location_id
       JOIN locations ul ON ul.id = s.unit_id
       JOIN users u ON u.id = s.cashier_user_id
       WHERE s.id = $1`,
      [saleId],
    );
    const sale = res.rows[0];
    if (!sale) return null;

    const [lines, payments] = await Promise.all([
      this.db.query(
        `SELECT sl.*, p.sku, p.brand_name, p.strength, p.base_unit, pp.pack_name
         FROM sale_lines sl
         JOIN products p ON p.id = sl.product_id
         LEFT JOIN product_packs pp ON pp.id = sl.pack_id
         WHERE sl.sale_id = $1`,
        [saleId],
      ),
      this.db.query('SELECT * FROM payments WHERE sale_id = $1 ORDER BY received_at ASC', [saleId]),
    ]);

    const linesWithBatches = [];
    for (const ln of lines.rows) {
      const bRes = await this.db.query(
        `SELECT slb.*, b.lot_number, b.expiry_date
         FROM sale_line_batches slb
         JOIN batches b ON b.id = slb.batch_id
         WHERE slb.sale_line_id = $1`,
        [ln.id],
      );
      linesWithBatches.push({ ...(ln as Record<string, any>), batches: bRes.rows });
    }

    return { ...(sale as Record<string, any>), lines: linesWithBatches, payments: payments.rows };
  }

  async listSales(locationId?: string) {
    const params: unknown[] = [];
    const where = locationId ? (params.push(locationId), 'WHERE s.location_id = $1') : '';
    const res = await this.db.query(
      `SELECT s.*, l.name AS location_name, u.full_name AS cashier_name
       FROM sales s
       JOIN locations l ON l.id = s.location_id
       JOIN users u ON u.id = s.cashier_user_id
       ${where}
       ORDER BY s.completed_at DESC LIMIT 100`,
      params,
    );
    return res.rows;
  }

  /**
   * Dispensary Accountability Report (Spec Page 4):
   * At selling price: opening + received - returned - sold - approved write-offs + revaluation = expected closing.
   * Compares expected closing with current book stock, and compares sales with money collected.
   */
  async getDispensaryAccountabilityReport(dispensaryLocationId: string) {
    const unit = await this.pricing.resolvePricingUnit(dispensaryLocationId);

    // Current selling prices for this dispensary's parent unit
    const activePrices = await this.db.query<{ product_id: string; unit_price: string }>(
      `SELECT product_id, unit_price FROM price_versions
       WHERE unit_id = $1 AND status = 'ACTIVE' AND pack_id IS NULL`,
      [unit.id],
    );
    const priceMap = new Map(activePrices.rows.map((r) => [r.product_id, dec(r.unit_price)]));

    const movements = await this.db.query<{
      product_id: string;
      movement_type: string;
      from_location_id: string;
      to_location_id: string;
      to_state: string;
      quantity_base: string;
    }>(
      `SELECT product_id, movement_type, from_location_id, to_location_id, to_state, quantity_base
       FROM stock_movement
       WHERE from_location_id = $1 OR to_location_id = $1`,
      [dispensaryLocationId],
    );

    let receivedAtSelling = dec(0);
    let returnedAtSelling = dec(0);
    let writeoffsAtSelling = dec(0);
    let soldAtCurrentPrice = dec(0);

    for (const m of movements.rows) {
      const sp = priceMap.get(m.product_id) ?? dec(0);
      const val = mulDec(m.quantity_base, sp);
      if (m.to_location_id === dispensaryLocationId && m.to_state === 'AVAILABLE') {
        if (m.movement_type === 'DEPARTMENTAL_RECEIPT' || m.movement_type === 'OPENING_STOCK') {
          receivedAtSelling = addDec(receivedAtSelling, val);
        }
      } else if (m.from_location_id === dispensaryLocationId) {
        if (m.movement_type === 'POS_SALE') {
          soldAtCurrentPrice = addDec(soldAtCurrentPrice, val);
        } else if (m.movement_type.includes('RETURN')) {
          returnedAtSelling = addDec(returnedAtSelling, val);
        } else if (m.movement_type.includes('WRITEOFF')) {
          writeoffsAtSelling = addDec(writeoffsAtSelling, val);
        }
      }
    }

    const salesAgg = await this.db.query<{ sold_actual: string; change_total: string }>(
      `SELECT COALESCE(SUM(total_amount), 0)::numeric(14,2)::text AS sold_actual,
              COALESCE(SUM(change_amount), 0)::numeric(14,2)::text AS change_total
       FROM sales WHERE location_id = $1`,
      [dispensaryLocationId],
    );
    const payAgg = await this.db.query<{ collected_gross: string }>(
      `SELECT COALESCE(SUM(amount), 0)::numeric(14,2)::text AS collected_gross
       FROM payments WHERE location_id = $1 AND method <> 'CREDIT'`,
      [dispensaryLocationId],
    );
    const refAgg = await this.db.query<{ refunded: string }>(
      `SELECT COALESCE(SUM(refund_amount), 0)::numeric(14,2)::text AS refunded
       FROM sale_returns_refunds WHERE location_id = $1 AND status = 'COMPLETED'`,
      [dispensaryLocationId],
    );

    const actualSoldValue = dec(salesAgg.rows[0]!.sold_actual);
    const netMoneyCollected = subDec(
      subDec(payAgg.rows[0]!.collected_gross, salesAgg.rows[0]!.change_total),
      refAgg.rows[0]!.refunded,
    );

    // Price revaluation line: difference between current-price valuation of sold units vs actual historical sale receipts
    const revaluationLine = subDec(actualSoldValue, soldAtCurrentPrice);

    const expectedClosingAtSelling = addDec(
      subDec(subDec(subDec(receivedAtSelling, returnedAtSelling), actualSoldValue), writeoffsAtSelling),
      revaluationLine,
    );

    // Current book AVAILABLE stock valued at current unit selling price
    const curStock = await this.db.query<{ product_id: string; quantity_base: string }>(
      `SELECT product_id, quantity_base FROM stock_balance
       WHERE location_id = $1 AND state = 'AVAILABLE' AND quantity_base > 0`,
      [dispensaryLocationId],
    );
    const bookClosingAtSelling = curStock.rows.reduce(
      (acc, r) => addDec(acc, mulDec(r.quantity_base, priceMap.get(r.product_id) ?? dec(0))),
      dec(0),
    );

    return {
      dispensaryLocationId,
      pricingUnit: unit,
      atSellingPrice: {
        opening: '0.00',
        received: formatMoney(receivedAtSelling),
        returned: formatMoney(returnedAtSelling),
        sold: formatMoney(actualSoldValue),
        writeoffs: formatMoney(writeoffsAtSelling),
        revaluation: formatMoney(revaluationLine),
        expectedClosing: formatMoney(expectedClosingAtSelling),
        currentBookClosing: formatMoney(bookClosingAtSelling),
        variance: formatMoney(subDec(bookClosingAtSelling, expectedClosingAtSelling)),
      },
      financialComparison: {
        netSales: formatMoney(subDec(actualSoldValue, refAgg.rows[0]!.refunded)),
        netMoneyCollected: formatMoney(netMoneyCollected),
        collectionVariance: formatMoney(
          subDec(netMoneyCollected, subDec(actualSoldValue, refAgg.rows[0]!.refunded)),
        ),
      },
    };
  }
}
