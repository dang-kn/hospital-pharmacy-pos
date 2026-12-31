import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { addDec, dec, formatMoney, formatQty, mulDec, subDec, StockState } from '@pharmacy/shared';
import { DatabaseService } from '../database/database.service';
import { AuditService } from '../audit/audit.service';
import { LedgerService, LedgerActor } from '../ledger/ledger.service';
import { NumberingService } from '../organisation/numbering.service';
import { SegregationOfDutiesService } from '../identity/segregation.service';
import { uuid } from '../common/crypto';

@Injectable()
export class ProcurementService {
  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
    private readonly ledger: LedgerService,
    private readonly numbering: NumberingService,
    private readonly sod: SegregationOfDutiesService,
  ) {}

  // --- Suppliers (MS-01) ---
  async createSupplier(input: {
    code: string;
    name: string;
    contactName?: string;
    phone?: string;
    email?: string;
    address?: string;
    paymentTermsDays?: number;
    licenceNumber?: string;
    actor: LedgerActor;
  }) {
    const code = input.code.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '');
    if (code.length < 2) throw new BadRequestException('Supplier code must be at least 2 characters.');
    if (!input.name.trim()) throw new BadRequestException('Supplier name is required.');

    const id = uuid();
    await this.db.transaction(async (tx) => {
      await tx.query(
        `INSERT INTO suppliers (id, code, name, contact_name, phone, email, address, payment_terms_days, licence_number, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [
          id,
          code,
          input.name.trim(),
          input.contactName?.trim() || '',
          input.phone?.trim() || '',
          input.email?.trim() || '',
          input.address?.trim() || '',
          input.paymentTermsDays ?? 30,
          input.licenceNumber?.trim() || '',
          input.actor.userId,
        ],
      );
      await this.audit.record(
        {
          actorUserId: input.actor.userId,
          actorUsername: input.actor.username,
          actorRoles: input.actor.roles,
          action: 'SUPPLIER_CREATED',
          entityType: 'supplier',
          entityId: id,
          outcome: 'SUCCESS',
          ipAddress: input.actor.ipAddress,
          metadata: { code, name: input.name.trim() },
        },
        tx,
      );
    });
    const res = await this.db.query('SELECT * FROM suppliers WHERE id = $1', [id]);
    return res.rows[0];
  }

  async listSuppliers() {
    const res = await this.db.query('SELECT * FROM suppliers ORDER BY name ASC');
    return res.rows;
  }

  // --- Purchase Requisitions & Purchase Orders (MS-02) ---
  async createPurchaseOrder(input: {
    supplierId: string;
    locationId: string;
    expectedDate?: string | null;
    notes?: string;
    lines: Array<{
      productId: string;
      packId?: string | null;
      quantity: string | number;
      unitCostBase: string | number;
    }>;
    actor: LedgerActor;
  }) {
    if (!input.lines || input.lines.length === 0) {
      throw new BadRequestException('Purchase order requires at least one line.');
    }

    const poId = uuid();
    await this.db.transaction(async (tx) => {
      const docNumber = await this.numbering.nextNumber('PO', input.locationId, tx);
      let total = dec(0);

      await tx.query(
        `INSERT INTO purchase_orders (id, document_number, supplier_id, location_id, status, expected_date, notes, created_by)
         VALUES ($1,$2,$3,$4,'SUBMITTED',$5,$6,$7)`,
        [
          poId,
          docNumber,
          input.supplierId,
          input.locationId,
          input.expectedDate || null,
          input.notes?.trim() || '',
          input.actor.userId,
        ],
      );

      for (const line of input.lines) {
        let packConv = dec(1);
        if (line.packId) {
          const pRes = await tx.query<{ units_per_pack: string }>(
            'SELECT units_per_pack FROM product_packs WHERE id = $1 AND product_id = $2',
            [line.packId, line.productId],
          );
          if (!pRes.rows[0]) throw new BadRequestException('Invalid packId on PO line.');
          packConv = dec(pRes.rows[0].units_per_pack);
        }
        const orderedBase = mulDec(line.quantity, packConv);
        const lineTotal = mulDec(orderedBase, line.unitCostBase);
        total = addDec(total, lineTotal);

        await tx.query(
          `INSERT INTO purchase_order_lines (id, po_id, product_id, pack_id, pack_conversion_used, ordered_qty_base, unit_cost_base, line_total)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
          [
            uuid(),
            poId,
            line.productId,
            line.packId ?? null,
            formatQty(packConv),
            formatQty(orderedBase),
            formatQty(line.unitCostBase),
            formatMoney(lineTotal),
          ],
        );
      }

      await tx.query('UPDATE purchase_orders SET total_amount = $1 WHERE id = $2', [
        formatMoney(total),
        poId,
      ]);

      await this.audit.record(
        {
          actorUserId: input.actor.userId,
          actorUsername: input.actor.username,
          actorRoles: input.actor.roles,
          locationId: input.locationId,
          action: 'PO_CREATED',
          entityType: 'purchase_order',
          entityId: poId,
          outcome: 'SUCCESS',
          ipAddress: input.actor.ipAddress,
          metadata: { documentNumber: docNumber, totalAmount: formatMoney(total) },
        },
        tx,
      );
    });

    return this.getPurchaseOrder(poId);
  }

  async approvePurchaseOrder(poId: string, actor: LedgerActor) {
    const po = await this.getPurchaseOrder(poId);
    if (!po) throw new NotFoundException('Purchase order not found.');
    if (po.status !== 'SUBMITTED' && po.status !== 'DRAFT') {
      throw new ConflictException(`Purchase order is already ${po.status}.`);
    }

    await this.sod.assertDistinctActor({
      action: 'PO_APPROVE',
      entityType: 'purchase_order',
      entityId: poId,
      creatorUserId: po.created_by as string,
      approverUserId: actor.userId,
      approverUsername: actor.username,
      approverRoles: actor.roles,
      locationId: po.location_id as string,
      ipAddress: actor.ipAddress,
    });

    await this.db.transaction(async (tx) => {
      await tx.query(
        `UPDATE purchase_orders SET status = 'APPROVED', approved_by = $1, approved_at = NOW(), updated_at = NOW()
         WHERE id = $2`,
        [actor.userId, poId],
      );
      await this.audit.record(
        {
          actorUserId: actor.userId,
          actorUsername: actor.username,
          actorRoles: actor.roles,
          locationId: po.location_id as string,
          action: 'PO_APPROVED',
          entityType: 'purchase_order',
          entityId: poId,
          outcome: 'SUCCESS',
          ipAddress: actor.ipAddress,
        },
        tx,
      );
    });

    return this.getPurchaseOrder(poId);
  }

  async getPurchaseOrder(poId: string): Promise<Record<string, any> | null> {
    const poRes = await this.db.query(
      `SELECT po.*, s.name AS supplier_name, s.code AS supplier_code,
              l.name AS location_name, l.code AS location_code,
              u.full_name AS created_by_name, au.full_name AS approved_by_name
       FROM purchase_orders po
       JOIN suppliers s ON s.id = po.supplier_id
       JOIN locations l ON l.id = po.location_id
       JOIN users u ON u.id = po.created_by
       LEFT JOIN users au ON au.id = po.approved_by
       WHERE po.id = $1`,
      [poId],
    );
    const po = poRes.rows[0];
    if (!po) return null;

    const lines = await this.db.query(
      `SELECT pol.*, p.sku, p.brand_name, p.strength, p.base_unit
       FROM purchase_order_lines pol
       JOIN products p ON p.id = pol.product_id
       WHERE pol.po_id = $1`,
      [poId],
    );
    return { ...po, lines: lines.rows };
  }

  async listPurchaseOrders() {
    const res = await this.db.query(
      `SELECT po.*, s.name AS supplier_name, l.name AS location_name
       FROM purchase_orders po
       JOIN suppliers s ON s.id = po.supplier_id
       JOIN locations l ON l.id = po.location_id
       ORDER BY po.created_at DESC LIMIT 100`,
    );
    return res.rows;
  }

  // --- Goods Received Note (MS-03) ---
  async postGrn(input: {
    poId?: string | null;
    supplierId: string;
    locationId: string;
    deliveryNoteRef?: string;
    notes?: string;
    idempotencyKey?: string;
    lines: Array<{
      poLineId?: string | null;
      productId: string;
      lotNumber: string;
      expiryDate?: string | null;
      packId?: string | null;
      acceptedQty: string | number;
      damagedQty?: string | number;
      rejectedQty?: string | number;
      unitCostBase: string | number;
      notes?: string;
    }>;
    actor: LedgerActor;
  }) {
    if (!input.lines || input.lines.length === 0) {
      throw new BadRequestException('GRN requires at least one received line.');
    }

    const grnId = uuid();
    await this.db.transaction(async (tx) => {
      if (input.poId) {
        const poCheck = await tx.query<{ status: string }>(
          'SELECT status FROM purchase_orders WHERE id = $1 FOR UPDATE',
          [input.poId],
        );
        const poRow = poCheck.rows[0];
        if (!poRow) throw new NotFoundException('Linked Purchase Order not found.');
        if (!['APPROVED', 'PARTIALLY_RECEIVED'].includes(poRow.status)) {
          throw new ConflictException(
            `Cannot receive goods against PO in status ${poRow.status}. PO must be APPROVED.`,
          );
        }
      }

      const virtualSupplierId = await this.ledger.getVirtualLocationId('V_SUPPLIER', tx);
      const docNumber = await this.numbering.nextNumber('GRN', input.locationId, tx);
      let totalAcceptedValue = dec(0);

      await tx.query(
        `INSERT INTO grns (id, document_number, po_id, supplier_id, location_id, delivery_note_ref, status, notes, received_by, approved_by, posted_at)
         VALUES ($1,$2,$3,$4,$5,$6,'POSTED',$7,$8,$8,NOW())`,
        [
          grnId,
          docNumber,
          input.poId ?? null,
          input.supplierId,
          input.locationId,
          input.deliveryNoteRef?.trim() || '',
          input.notes?.trim() || '',
          input.actor.userId,
        ],
      );

      for (let i = 0; i < input.lines.length; i++) {
        const line = input.lines[i]!;
        let packConv = dec(1);
        if (line.packId) {
          const pRes = await tx.query<{ units_per_pack: string }>(
            'SELECT units_per_pack FROM product_packs WHERE id = $1 AND product_id = $2',
            [line.packId, line.productId],
          );
          if (!pRes.rows[0]) throw new BadRequestException(`Invalid packId on GRN line ${i + 1}.`);
          packConv = dec(pRes.rows[0].units_per_pack);
        }

        const acceptedBase = mulDec(line.acceptedQty, packConv);
        const damagedBase = mulDec(line.damagedQty ?? 0, packConv);
        const rejectedBase = mulDec(line.rejectedQty ?? 0, packConv);

        if (acceptedBase.lte(0) && damagedBase.lte(0) && rejectedBase.lte(0)) {
          throw new BadRequestException(`GRN line ${i + 1} must have at least one positive quantity.`);
        }

        const batch = await this.ledger.findOrCreateBatch(
          {
            productId: line.productId,
            lotNumber: line.lotNumber,
            expiryDate: line.expiryDate ?? null,
            unitCost: line.unitCostBase,
            supplierId: input.supplierId,
          },
          tx,
        );

        const grnLineId = uuid();
        await tx.query(
          `INSERT INTO grn_lines (
            id, grn_id, po_line_id, product_id, batch_id, lot_number, expiry_date,
            pack_id, pack_conversion_used, accepted_qty_base, damaged_qty_base, rejected_qty_base, unit_cost_base, notes
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
          [
            grnLineId,
            grnId,
            line.poLineId ?? null,
            line.productId,
            batch.id,
            batch.lot_number,
            line.expiryDate || null,
            line.packId ?? null,
            formatQty(packConv),
            formatQty(acceptedBase),
            formatQty(damagedBase),
            formatQty(rejectedBase),
            formatQty(line.unitCostBase),
            line.notes?.trim() || '',
          ],
        );

        if (acceptedBase.gt(0)) {
          await this.ledger.postMovement(
            {
              productId: line.productId,
              batchId: batch.id,
              quantityBase: formatQty(acceptedBase),
              fromLocationId: virtualSupplierId,
              fromState: 'AVAILABLE',
              toLocationId: input.locationId,
              toState: 'AVAILABLE',
              unitCost: line.unitCostBase,
              movementType: 'PROCUREMENT_RECEIPT',
              sourceType: 'GRN',
              sourceId: grnId,
              sourceLineId: grnLineId,
              referenceNumber: docNumber,
              packId: line.packId ?? null,
              packConversionUsed: formatQty(packConv),
              idempotencyKey: input.idempotencyKey ? `${input.idempotencyKey}:acc:${i}` : null,
              notes: `GRN accepted from supplier`,
              actor: input.actor,
            },
            tx,
          );
          totalAcceptedValue = addDec(totalAcceptedValue, mulDec(acceptedBase, line.unitCostBase));
        }

        if (damagedBase.gt(0)) {
          await this.ledger.postMovement(
            {
              productId: line.productId,
              batchId: batch.id,
              quantityBase: formatQty(damagedBase),
              fromLocationId: virtualSupplierId,
              fromState: 'AVAILABLE',
              toLocationId: input.locationId,
              toState: 'DAMAGED',
              unitCost: line.unitCostBase,
              movementType: 'PROCUREMENT_DAMAGED',
              sourceType: 'GRN',
              sourceId: grnId,
              sourceLineId: grnLineId,
              referenceNumber: docNumber,
              packId: line.packId ?? null,
              packConversionUsed: formatQty(packConv),
              idempotencyKey: input.idempotencyKey ? `${input.idempotencyKey}:dmg:${i}` : null,
              notes: `GRN damaged on delivery`,
              actor: input.actor,
            },
            tx,
          );
        }

        // Update PO line received quantity (accepted counts toward PO fulfilment)
        if (line.poLineId && acceptedBase.gt(0)) {
          await tx.query(
            `UPDATE purchase_order_lines SET received_qty_base = received_qty_base + $1 WHERE id = $2`,
            [formatQty(acceptedBase), line.poLineId],
          );
        }
      }

      await tx.query('UPDATE grns SET total_accepted_value = $1 WHERE id = $2', [
        formatMoney(totalAcceptedValue),
        grnId,
      ]);

      // Update PO status (PARTIALLY_RECEIVED vs RECEIVED)
      if (input.poId) {
        const poLines = await tx.query<{ ordered_qty_base: string; received_qty_base: string }>(
          'SELECT ordered_qty_base, received_qty_base FROM purchase_order_lines WHERE po_id = $1',
          [input.poId],
        );
        const allReceived = poLines.rows.every((l) =>
          dec(l.received_qty_base).gte(dec(l.ordered_qty_base)),
        );
        await tx.query(
          `UPDATE purchase_orders SET status = $1, updated_at = NOW() WHERE id = $2`,
          [allReceived ? 'RECEIVED' : 'PARTIALLY_RECEIVED', input.poId],
        );
      }

      await this.audit.record(
        {
          actorUserId: input.actor.userId,
          actorUsername: input.actor.username,
          actorRoles: input.actor.roles,
          locationId: input.locationId,
          action: 'GRN_POSTED',
          entityType: 'grn',
          entityId: grnId,
          outcome: 'SUCCESS',
          ipAddress: input.actor.ipAddress,
          metadata: { documentNumber: docNumber, totalAcceptedValue: formatMoney(totalAcceptedValue) },
        },
        tx,
      );
    });

    return this.getGrn(grnId);
  }

  async getGrn(grnId: string) {
    const res = await this.db.query(
      `SELECT g.*, s.name AS supplier_name, l.name AS location_name, po.document_number AS po_number
       FROM grns g
       JOIN suppliers s ON s.id = g.supplier_id
       JOIN locations l ON l.id = g.location_id
       LEFT JOIN purchase_orders po ON po.id = g.po_id
       WHERE g.id = $1`,
      [grnId],
    );
    const grn = res.rows[0];
    if (!grn) return null;

    const lines = await this.db.query(
      `SELECT gl.*, p.sku, p.brand_name, p.strength, p.base_unit
       FROM grn_lines gl
       JOIN products p ON p.id = gl.product_id
       WHERE gl.grn_id = $1`,
      [grnId],
    );
    return { ...grn, lines: lines.rows };
  }

  async listGrns() {
    const res = await this.db.query(
      `SELECT g.*, s.name AS supplier_name, l.name AS location_name, po.document_number AS po_number
       FROM grns g
       JOIN suppliers s ON s.id = g.supplier_id
       JOIN locations l ON l.id = g.location_id
       LEFT JOIN purchase_orders po ON po.id = g.po_id
       ORDER BY g.created_at DESC LIMIT 100`,
    );
    return res.rows;
  }

  // --- Supplier Returns (MS-05) ---
  async postSupplierReturn(input: {
    supplierId: string;
    grnId?: string | null;
    locationId: string;
    reason: string;
    lines: Array<{
      productId: string;
      batchId: string;
      sourceState: StockState;
      qtyBase: string | number;
      unitCostBase: string | number;
    }>;
    actor: LedgerActor;
  }) {
    if (!input.reason || input.reason.trim().length < 3) {
      throw new BadRequestException('Supplier return requires a reason.');
    }
    const retId = uuid();

    await this.db.transaction(async (tx) => {
      const virtualSupplierId = await this.ledger.getVirtualLocationId('V_SUPPLIER', tx);
      const docNumber = await this.numbering.nextNumber('SRET', input.locationId, tx);
      let expectedCredit = dec(0);

      await tx.query(
        `INSERT INTO supplier_returns (id, document_number, supplier_id, grn_id, location_id, status, reason, created_by, approved_by, posted_at)
         VALUES ($1,$2,$3,$4,$5,'POSTED',$6,$7,$7,NOW())`,
        [retId, docNumber, input.supplierId, input.grnId ?? null, input.locationId, input.reason.trim(), input.actor.userId],
      );

      for (const line of input.lines) {
        const lineId = uuid();
        await tx.query(
          `INSERT INTO supplier_return_lines (id, return_id, product_id, batch_id, source_state, qty_base, unit_cost_base)
           VALUES ($1,$2,$3,$4,$5,$6,$7)`,
          [lineId, retId, line.productId, line.batchId, line.sourceState, formatQty(line.qtyBase), formatQty(line.unitCostBase)],
        );

        await this.ledger.postMovement(
          {
            productId: line.productId,
            batchId: line.batchId,
            quantityBase: line.qtyBase,
            fromLocationId: input.locationId,
            fromState: line.sourceState,
            toLocationId: virtualSupplierId,
            toState: 'AVAILABLE',
            unitCost: line.unitCostBase,
            movementType: 'SUPPLIER_RETURN',
            sourceType: 'SUPPLIER_RETURN',
            sourceId: retId,
            sourceLineId: lineId,
            referenceNumber: docNumber,
            allowNonActiveFromAvailable: true,
            notes: input.reason.trim(),
            actor: input.actor,
          },
          tx,
        );
        expectedCredit = addDec(expectedCredit, mulDec(line.qtyBase, line.unitCostBase));
      }

      await tx.query('UPDATE supplier_returns SET expected_credit_amount = $1 WHERE id = $2', [
        formatMoney(expectedCredit),
        retId,
      ]);
    });

    const res = await this.db.query('SELECT * FROM supplier_returns WHERE id = $1', [retId]);
    return res.rows[0];
  }

  // --- Drug Loans In & Out (MS-06) ---
  async createDrugLoan(input: {
    direction: 'IN' | 'OUT';
    counterpartyName: string;
    locationId: string;
    dueDate?: string | null;
    notes?: string;
    lines: Array<{
      productId: string;
      lotNumber: string;
      expiryDate?: string | null;
      qtyBase: string | number;
      unitCostBase: string | number;
    }>;
    actor: LedgerActor;
  }) {
    const loanId = uuid();
    await this.db.transaction(async (tx) => {
      const virtualSupplierId = await this.ledger.getVirtualLocationId('V_SUPPLIER', tx);
      const docNumber = await this.numbering.nextNumber('TRF', input.locationId, tx);

      await tx.query(
        `INSERT INTO drug_loans (id, document_number, direction, counterparty_name, location_id, due_date, status, notes, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,'OPEN',$7,$8)`,
        [loanId, docNumber, input.direction, input.counterpartyName.trim(), input.locationId, input.dueDate || null, input.notes || '', input.actor.userId],
      );

      for (const line of input.lines) {
        const batch = await this.ledger.findOrCreateBatch(
          {
            productId: line.productId,
            lotNumber: line.lotNumber,
            expiryDate: line.expiryDate ?? null,
            unitCost: line.unitCostBase,
          },
          tx,
        );
        const lineId = uuid();
        await tx.query(
          `INSERT INTO drug_loan_lines (id, loan_id, product_id, batch_id, loaned_qty_base, unit_cost_base)
           VALUES ($1,$2,$3,$4,$5,$6)`,
          [lineId, loanId, line.productId, batch.id, formatQty(line.qtyBase), formatQty(line.unitCostBase)],
        );

        await this.ledger.postMovement(
          {
            productId: line.productId,
            batchId: batch.id,
            quantityBase: line.qtyBase,
            fromLocationId: input.direction === 'IN' ? virtualSupplierId : input.locationId,
            fromState: 'AVAILABLE',
            toLocationId: input.direction === 'IN' ? input.locationId : virtualSupplierId,
            toState: 'AVAILABLE',
            unitCost: line.unitCostBase,
            movementType: input.direction === 'IN' ? 'DRUG_LOAN_IN' : 'DRUG_LOAN_OUT',
            sourceType: 'DRUG_LOAN',
            sourceId: loanId,
            sourceLineId: lineId,
            referenceNumber: docNumber,
            notes: `Drug loan ${input.direction} (${input.counterpartyName})`,
            actor: input.actor,
          },
          tx,
        );
      }
    });

    const res = await this.db.query('SELECT * FROM drug_loans WHERE id = $1', [loanId]);
    return res.rows[0];
  }

  // --- Reorder Recommendations (MS-07) ---
  async getReorderRecommendations(locationId: string) {
    const res = await this.db.query<{
      product_id: string;
      sku: string;
      brand_name: string;
      strength: string;
      base_unit: string;
      min_qty_base: string;
      max_qty_base: string;
      reorder_point_base: string;
      on_hand: string;
      on_order: string;
    }>(
      `SELECT pll.product_id, p.sku, p.brand_name, p.strength, p.base_unit,
              pll.min_qty_base, pll.max_qty_base, pll.reorder_point_base,
              COALESCE((
                SELECT SUM(sb.quantity_base) FROM stock_balance sb
                WHERE sb.location_id = pll.location_id AND sb.product_id = pll.product_id AND sb.state = 'AVAILABLE'
              ), 0)::numeric(14,4)::text AS on_hand,
              COALESCE((
                SELECT SUM(pol.ordered_qty_base - pol.received_qty_base)
                FROM purchase_order_lines pol
                JOIN purchase_orders po ON po.id = pol.po_id
                WHERE po.location_id = pll.location_id AND pol.product_id = pll.product_id
                  AND po.status IN ('SUBMITTED', 'APPROVED', 'PARTIALLY_RECEIVED')
              ), 0)::numeric(14,4)::text AS on_order
       FROM product_location_levels pll
       JOIN products p ON p.id = pll.product_id
       WHERE pll.location_id = $1`,
      [locationId],
    );

    return res.rows
      .map((r) => {
        const position = addDec(r.on_hand, r.on_order);
        const reorderPt = dec(r.reorder_point_base).gt(0) ? dec(r.reorder_point_base) : dec(r.min_qty_base);
        const maxQty = dec(r.max_qty_base);
        const suggestedQty = position.lte(reorderPt) && maxQty.gt(position) ? subDec(maxQty, position) : dec(0);
        return {
          ...r,
          stockPosition: formatQty(position),
          suggestedOrderQtyBase: formatQty(suggestedQty),
          needsReorder: suggestedQty.gt(0),
        };
      })
      .filter((r) => r.needsReorder);
  }
}
