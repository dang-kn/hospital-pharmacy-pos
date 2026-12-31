import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { addDec, dec, formatMoney, formatQty, mulDec, subDec } from '@pharmacy/shared';
import { DatabaseService } from '../database/database.service';
import { DbClient } from '../database/db.interface';
import { AuditService } from '../audit/audit.service';
import { ConfigService } from '../config/config.service';
import { LedgerService, LedgerActor } from '../ledger/ledger.service';
import { NumberingService } from '../organisation/numbering.service';
import { SegregationOfDutiesService } from '../identity/segregation.service';
import { uuid } from '../common/crypto';

export type OrderKind =
  | 'UNIT_TO_STORE'
  | 'DISPENSARY_TO_UNIT'
  | 'DISPENSARY_TO_STORE'
  | 'WARD_TO_UNIT'
  | 'EMERGENCY'
  | 'THEATRE'
  | 'UNIT_TRANSFER_REQUEST'
  | 'UNIT_TRANSFER_OFFER'
  | 'RETURN_TO_STORE';

@Injectable()
export class OrderingService {
  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
    private readonly config: ConfigService,
    private readonly ledger: LedgerService,
    private readonly numbering: NumberingService,
    private readonly sod: SegregationOfDutiesService,
  ) {}

  private async recordHistory(
    tx: DbClient,
    requisitionId: string,
    fromStatus: string | null,
    toStatus: string,
    actor: LedgerActor,
    reason = '',
    metadata: Record<string, unknown> = {},
  ) {
    await tx.query(
      `INSERT INTO requisition_history (id, requisition_id, from_status, to_status, actor_user_id, actor_username, reason, metadata)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb)`,
      [
        uuid(),
        requisitionId,
        fromStatus,
        toStatus,
        actor.userId,
        actor.username,
        reason,
        JSON.stringify(metadata),
      ],
    );
  }

  async createRequisition(input: {
    orderKind: OrderKind;
    requestingLocationId: string;
    supplyingLocationId: string;
    priority?: 'ROUTINE' | 'EMERGENCY';
    notes?: string;
    submitNow?: boolean;
    lines: Array<{
      productId: string;
      packId?: string | null;
      quantity: string | number;
    }>;
    actor: LedgerActor;
  }) {
    if (!input.lines || input.lines.length === 0) {
      throw new BadRequestException('Requisition must include at least one product line.');
    }
    if (input.requestingLocationId === input.supplyingLocationId) {
      throw new BadRequestException('Requesting and supplying locations must be different.');
    }

    const reqId = uuid();
    await this.db.transaction(async (tx) => {
      const locsRes = await tx.query<{ id: string; code: string; type: string; parent_id: string | null; is_active: boolean }>(
        'SELECT id, code, type, parent_id, is_active FROM locations WHERE id = ANY($1::uuid[]) AND is_virtual = FALSE',
        [[input.requestingLocationId, input.supplyingLocationId]],
      );
      const reqLoc = locsRes.rows.find((l) => l.id === input.requestingLocationId);
      const supLoc = locsRes.rows.find((l) => l.id === input.supplyingLocationId);
      if (!reqLoc || !supLoc || !reqLoc.is_active || !supLoc.is_active) {
        throw new BadRequestException('Both requesting and supplying locations must be active physical locations.');
      }

      // Enforce live Configuration Engine workflow rules
      if (input.orderKind === 'WARD_TO_UNIT' || reqLoc.type === 'WARD') {
        const wardOn = await this.config.getValue<boolean>('WF.WARD_ORDERING', reqLoc.id, tx);
        if (!wardOn) {
          throw new ForbiddenException('Ward stock ordering is currently disabled (WF.WARD_ORDERING = false).');
        }
      }

      if (input.orderKind === 'EMERGENCY' || input.priority === 'EMERGENCY') {
        const emgOn = await this.config.getValue<boolean>('WF.EMERGENCY_ORDERS', reqLoc.id, tx);
        if (!emgOn) {
          throw new ForbiddenException('Emergency requisitions are disabled (WF.EMERGENCY_ORDERS = false).');
        }
      }

      if (input.orderKind === 'THEATRE') {
        const thOn = await this.config.getValue<boolean>('WF.THEATRE_ORDERS', reqLoc.id, tx);
        if (!thOn) {
          throw new ForbiddenException('Theatre requisitions are disabled (WF.THEATRE_ORDERS = false).');
        }
      }

      if (reqLoc.type === 'DISPENSARY' && input.orderKind !== 'RETURN_TO_STORE') {
        const dispSource = await this.config.getValue<string>('ORD.DISPENSARY_SOURCES', reqLoc.id, tx);
        const isParent = supLoc.id === reqLoc.parent_id;
        const isMainStore = supLoc.type === 'MAIN_STORE';
        if (!isParent) {
          if (!(isMainStore && dispSource === 'PARENT_OR_MAIN_STORE')) {
            throw new ForbiddenException(
              `Dispensary ${reqLoc.code} may only order from its parent unit under policy ORD.DISPENSARY_SOURCES (${dispSource}).`,
            );
          }
        }
      }

      if (input.orderKind === 'UNIT_TRANSFER_REQUEST' || input.orderKind === 'UNIT_TRANSFER_OFFER') {
        const trfOn = await this.config.getValue<boolean>('TRF.UNIT_TO_UNIT', reqLoc.id, tx);
        if (!trfOn) {
          throw new ForbiddenException('Unit-to-unit transfers are disabled (TRF.UNIT_TO_UNIT = false).');
        }
        const trfMode = await this.config.getValue<string>('TRF.MODE', reqLoc.id, tx);
        if (input.orderKind === 'UNIT_TRANSFER_REQUEST' && trfMode === 'OFFER') {
          throw new ForbiddenException('Transfer requests are disabled under TRF.MODE = OFFER.');
        }
        if (input.orderKind === 'UNIT_TRANSFER_OFFER' && trfMode === 'REQUEST') {
          throw new ForbiddenException('Transfer offers are disabled under TRF.MODE = REQUEST.');
        }
      }

      const policySnapshot = await this.config.capturePolicySnapshot(
        reqLoc.id,
        [
          'WF.DEPT_APPROVAL',
          'WF.PARTIAL_FULFILMENT',
          'WF.ORDER_EDIT_RULES',
          'ORD.TRANSFER_RECEIPT',
          'ORD.RESERVE_ON_APPROVAL',
          'TRF.INVOICE_TRIGGER',
          'TRF.INVOICE_PRICE_BASIS',
        ],
        tx,
      );

      const docType =
        input.orderKind === 'UNIT_TRANSFER_REQUEST' || input.orderKind === 'UNIT_TRANSFER_OFFER'
          ? 'TRF'
          : 'REQ';
      const docNumber = await this.numbering.nextNumber(docType, reqLoc.id, tx);
      const initialStatus = input.submitNow ? 'SUBMITTED' : 'DRAFT';

      await tx.query(
        `INSERT INTO requisitions (
          id, document_number, order_kind, requesting_location_id, supplying_location_id,
          priority, status, policy_snapshot, notes, created_by, submitted_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,$10,$11)`,
        [
          reqId,
          docNumber,
          input.orderKind,
          input.requestingLocationId,
          input.supplyingLocationId,
          input.priority ?? 'ROUTINE',
          initialStatus,
          JSON.stringify(policySnapshot),
          input.notes?.trim() || '',
          input.actor.userId,
          input.submitNow ? new Date().toISOString() : null,
        ],
      );

      for (const line of input.lines) {
        let packConv = dec(1);
        if (line.packId) {
          const pRes = await tx.query<{ units_per_pack: string }>(
            'SELECT units_per_pack FROM product_packs WHERE id = $1 AND product_id = $2',
            [line.packId, line.productId],
          );
          if (!pRes.rows[0]) throw new BadRequestException('Invalid packId on requisition line.');
          packConv = dec(pRes.rows[0].units_per_pack);
        }
        const reqQtyBase = mulDec(line.quantity, packConv);
        if (reqQtyBase.lte(0)) throw new BadRequestException('Requested quantity must be positive.');

        await tx.query(
          `INSERT INTO requisition_lines (id, requisition_id, product_id, pack_id, pack_conversion_used, requested_qty_base)
           VALUES ($1,$2,$3,$4,$5,$6)`,
          [uuid(), reqId, line.productId, line.packId ?? null, formatQty(packConv), formatQty(reqQtyBase)],
        );
      }

      await this.recordHistory(tx, reqId, null, initialStatus, input.actor, input.notes || 'Order created');

      await this.audit.record(
        {
          actorUserId: input.actor.userId,
          actorUsername: input.actor.username,
          actorRoles: input.actor.roles,
          locationId: input.requestingLocationId,
          action: 'REQUISITION_CREATED',
          entityType: 'requisition',
          entityId: reqId,
          outcome: 'SUCCESS',
          ipAddress: input.actor.ipAddress,
          metadata: { documentNumber: docNumber, orderKind: input.orderKind, status: initialStatus },
        },
        tx,
      );
    });

    return this.getRequisition(reqId);
  }

  async editDraft(input: {
    requisitionId: string;
    notes?: string;
    lines: Array<{ productId: string; packId?: string | null; quantity: string | number }>;
    actor: LedgerActor;
  }) {
    const req = await this.getRequisition(input.requisitionId);
    if (!req) throw new NotFoundException('Requisition not found.');
    if (req.status !== 'DRAFT') {
      throw new ForbiddenException(
        `Order ${req.document_number} is in status ${req.status} and cannot be edited directly. Use documented amendment or cancellation.`,
      );
    }

    await this.db.transaction(async (tx) => {
      await tx.query('DELETE FROM requisition_lines WHERE requisition_id = $1', [input.requisitionId]);
      for (const line of input.lines) {
        let packConv = dec(1);
        if (line.packId) {
          const pRes = await tx.query<{ units_per_pack: string }>(
            'SELECT units_per_pack FROM product_packs WHERE id = $1 AND product_id = $2',
            [line.packId, line.productId],
          );
          if (!pRes.rows[0]) throw new BadRequestException('Invalid packId on edited line.');
          packConv = dec(pRes.rows[0].units_per_pack);
        }
        const qtyBase = mulDec(line.quantity, packConv);
        await tx.query(
          `INSERT INTO requisition_lines (id, requisition_id, product_id, pack_id, pack_conversion_used, requested_qty_base)
           VALUES ($1,$2,$3,$4,$5,$6)`,
          [uuid(), input.requisitionId, line.productId, line.packId ?? null, formatQty(packConv), formatQty(qtyBase)],
        );
      }
      await tx.query('UPDATE requisitions SET notes = COALESCE($1, notes), updated_at = NOW() WHERE id = $2', [
        input.notes ?? null,
        input.requisitionId,
      ]);
      await this.recordHistory(tx, input.requisitionId, 'DRAFT', 'DRAFT', input.actor, 'Draft lines updated');
    });

    return this.getRequisition(input.requisitionId);
  }

  async submitRequisition(requisitionId: string, actor: LedgerActor) {
    const req = await this.getRequisition(requisitionId);
    if (!req) throw new NotFoundException('Requisition not found.');
    if (req.status !== 'DRAFT') {
      throw new ConflictException(`Only DRAFT orders can be submitted (current: ${req.status}).`);
    }

    await this.db.transaction(async (tx) => {
      await tx.query(
        `UPDATE requisitions SET status = 'SUBMITTED', submitted_at = NOW(), updated_at = NOW() WHERE id = $1`,
        [requisitionId],
      );
      await this.recordHistory(tx, requisitionId, 'DRAFT', 'SUBMITTED', actor, 'Submitted for approval');
    });

    return this.getRequisition(requisitionId);
  }

  async cancelRequisition(requisitionId: string, reason: string, actor: LedgerActor) {
    const req = await this.getRequisition(requisitionId);
    if (!req) throw new NotFoundException('Requisition not found.');
    if (!['DRAFT', 'SUBMITTED'].includes(req.status as string)) {
      throw new ConflictException(`Cannot cancel order in status ${req.status}.`);
    }

    await this.db.transaction(async (tx) => {
      await tx.query(`UPDATE requisitions SET status = 'CANCELLED', updated_at = NOW() WHERE id = $1`, [
        requisitionId,
      ]);
      await this.recordHistory(tx, requisitionId, req.status as string, 'CANCELLED', actor, reason || 'Cancelled');
    });

    return this.getRequisition(requisitionId);
  }

  async approveRequisition(input: {
    requisitionId: string;
    reject?: boolean;
    reason?: string;
    lineDecisions?: Array<{ lineId: string; approvedQtyBase: string | number; reductionReason?: string }>;
    actor: LedgerActor;
  }) {
    const req = await this.getRequisition(input.requisitionId);
    if (!req) throw new NotFoundException('Requisition not found.');
    if (req.status !== 'SUBMITTED') {
      throw new ConflictException(`Order must be SUBMITTED to approve or reject (current: ${req.status}).`);
    }

    // Enforce Segregation of Duties (no self-approval)
    await this.sod.assertDistinctActor({
      action: 'REQUISITION_APPROVE',
      entityType: 'requisition',
      entityId: input.requisitionId,
      creatorUserId: req.created_by as string,
      approverUserId: input.actor.userId,
      approverUsername: input.actor.username,
      approverRoles: input.actor.roles,
      locationId: req.requesting_location_id as string,
      ipAddress: input.actor.ipAddress,
    });

    if (input.reject) {
      if (!input.reason || input.reason.trim().length < 3) {
        throw new BadRequestException('A rejection reason is required.');
      }
      await this.db.transaction(async (tx) => {
        await tx.query(
          `UPDATE requisitions SET status = 'REJECTED', approved_by = $1, approved_at = NOW(), updated_at = NOW() WHERE id = $2`,
          [input.actor.userId, input.requisitionId],
        );
        await this.recordHistory(tx, input.requisitionId, 'SUBMITTED', 'REJECTED', input.actor, (input.reason || '').trim());
      });
      return this.getRequisition(input.requisitionId);
    }

    const lines = req.lines as Array<{ id: string; requested_qty_base: string }>;
    const decisionMap = new Map((input.lineDecisions ?? []).map((d) => [d.lineId, d]));
    let isPartial = false;

    await this.db.transaction(async (tx) => {
      const partialAllowed = await this.config.getValue<boolean>(
        'WF.PARTIAL_FULFILMENT',
        req.requesting_location_id as string,
        tx,
      );

      for (const line of lines) {
        const decItem = decisionMap.get(line.id);
        const requested = dec(line.requested_qty_base);
        const approved = decItem ? dec(decItem.approvedQtyBase) : requested;
        if (approved.lt(0) || approved.gt(requested)) {
          throw new BadRequestException('Approved quantity must be between 0 and requested quantity.');
        }
        if (approved.lt(requested)) {
          if (!partialAllowed) {
            throw new ForbiddenException('Partial approval is disabled (WF.PARTIAL_FULFILMENT = false).');
          }
          if (!decItem?.reductionReason || decItem.reductionReason.trim().length < 3) {
            throw new BadRequestException('A reduction reason is required when reducing requested quantity (OR-02).');
          }
          isPartial = true;
        }
        await tx.query(
          `UPDATE requisition_lines SET approved_qty_base = $1, reduction_reason = $2 WHERE id = $3`,
          [formatQty(approved), decItem?.reductionReason?.trim() || '', line.id],
        );
      }

      const nextStatus = isPartial ? 'PARTIALLY_APPROVED' : 'APPROVED';
      await tx.query(
        `UPDATE requisitions SET status = $1, approved_by = $2, approved_at = NOW(), updated_at = NOW() WHERE id = $3`,
        [nextStatus, input.actor.userId, input.requisitionId],
      );
      await this.recordHistory(
        tx,
        input.requisitionId,
        'SUBMITTED',
        nextStatus,
        input.actor,
        input.reason || 'Approved',
      );
    });

    return this.getRequisition(input.requisitionId);
  }

  /**
   * Supplying store picks FEFO batches and issues stock.
   * Under default ORD.TRANSFER_RECEIPT = CONFIRMATION_REQUIRED, stock sits in V_IN_TRANSIT (IN_TRANSIT)
   * and is NOT sellable at destination until confirmReceipt() is posted.
   */
  async issueRequisition(input: {
    requisitionId: string;
    lines?: Array<{
      requisitionLineId: string;
      issueQtyBase: string | number;
      backorderAction?: 'BACKORDER' | 'CLOSE_SHORT';
      overrideBatchId?: string | null;
      overrideReason?: string | null;
    }>;
    idempotencyKey?: string;
    actor: LedgerActor;
  }) {
    const req = await this.getRequisition(input.requisitionId);
    if (!req) throw new NotFoundException('Requisition not found.');
    if (!['APPROVED', 'PARTIALLY_APPROVED', 'UNDER_REVIEW', 'PICKING', 'PARTIALLY_ISSUED'].includes(req.status as string)) {
      throw new ConflictException(`Cannot issue order in status ${req.status}.`);
    }

    const issueId = uuid();
    await this.db.transaction(async (tx) => {
      const virtualInTransitId = await this.ledger.getVirtualLocationId('V_IN_TRANSIT', tx);
      const transferReceiptMode = await this.config.getValue<string>(
        'ORD.TRANSFER_RECEIPT',
        req.requesting_location_id as string,
        tx,
      );
      const autoReceive = transferReceiptMode === 'AUTO_RECEIVE';

      const docNumber = await this.numbering.nextNumber('ISS', req.supplying_location_id as string, tx);
      await tx.query(
        `INSERT INTO stock_issues (id, document_number, requisition_id, from_location_id, to_location_id, status, picked_by, issued_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$7)`,
        [
          issueId,
          docNumber,
          input.requisitionId,
          req.supplying_location_id,
          req.requesting_location_id,
          autoReceive ? 'RECEIVED' : 'IN_TRANSIT',
          input.actor.userId,
        ],
      );

      const reqLines = req.lines as Array<{
        id: string;
        product_id: string;
        approved_qty_base: string;
        issued_qty_base: string;
      }>;
      const lineReqMap = new Map((input.lines ?? []).map((l) => [l.requisitionLineId, l]));
      let anyRemainingBackorder = false;

      for (let idx = 0; idx < reqLines.length; idx++) {
        const rl = reqLines[idx]!;
        const remainingAllowed = subDec(rl.approved_qty_base, rl.issued_qty_base);
        if (remainingAllowed.lte(0)) continue;

        const custom = lineReqMap.get(rl.id);
        const qtyToIssue = custom ? dec(custom.issueQtyBase) : remainingAllowed;
        if (qtyToIssue.lte(0)) {
          if (custom?.backorderAction === 'CLOSE_SHORT') {
            await tx.query(`UPDATE requisition_lines SET backorder_action = 'CLOSE_SHORT' WHERE id = $1`, [rl.id]);
          } else {
            anyRemainingBackorder = true;
          }
          continue;
        }
        if (qtyToIssue.gt(remainingAllowed)) {
          throw new BadRequestException('Issue quantity exceeds remaining approved quantity.');
        }

        const plan = await this.ledger.allocateFefo(
          {
            locationId: req.supplying_location_id as string,
            productId: rl.product_id,
            quantityBase: formatQty(qtyToIssue),
            overrideBatchId: custom?.overrideBatchId ?? null,
            overrideReason: custom?.overrideReason ?? null,
            actor: input.actor,
          },
          tx,
        );

        for (let aIdx = 0; aIdx < plan.allocations.length; aIdx++) {
          const alloc = plan.allocations[aIdx]!;
          const issueLineId = uuid();
          // UD-05: Record active unit selling price in force at issue when issuing from Unit -> Dispensary
          const priceRes = await tx.query<{ unit_price: string }>(
            `SELECT unit_price FROM price_versions
             WHERE unit_id = $1 AND product_id = $2 AND pack_id IS NULL AND status = 'ACTIVE'
             LIMIT 1`,
            [req.supplying_location_id, rl.product_id],
          );
          const sellPriceAtIssue = priceRes.rows[0]?.unit_price ?? null;

          await tx.query(
            `INSERT INTO stock_issue_lines (id, issue_id, requisition_line_id, product_id, batch_id, qty_base, unit_cost_base, unit_selling_price_at_issue)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
            [issueLineId, issueId, rl.id, rl.product_id, alloc.batchId, alloc.quantityBase, alloc.unitCost, sellPriceAtIssue],
          );

          await this.ledger.postMovement(
            {
              productId: rl.product_id,
              batchId: alloc.batchId,
              quantityBase: alloc.quantityBase,
              fromLocationId: req.supplying_location_id as string,
              fromState: 'AVAILABLE',
              toLocationId: autoReceive ? (req.requesting_location_id as string) : virtualInTransitId,
              toState: autoReceive ? 'AVAILABLE' : 'IN_TRANSIT',
              unitCost: alloc.unitCost,
              movementType: 'STOCK_ISSUE',
              sourceType: 'STOCK_ISSUE',
              sourceId: issueId,
              sourceLineId: issueLineId,
              referenceNumber: docNumber,
              idempotencyKey: input.idempotencyKey ? `${input.idempotencyKey}:${idx}:${aIdx}` : null,
              notes: `Issued for ${req.document_number}`,
              actor: input.actor,
            },
            tx,
          );
        }

        const newIssued = addDec(rl.issued_qty_base, qtyToIssue);
        const stillShort = newIssued.lt(dec(rl.approved_qty_base));
        const boAction = stillShort ? custom?.backorderAction || 'BACKORDER' : 'NONE';
        if (stillShort && boAction === 'BACKORDER') anyRemainingBackorder = true;

        await tx.query(
          `UPDATE requisition_lines SET issued_qty_base = $1, backorder_action = $2 WHERE id = $3`,
          [formatQty(newIssued), boAction, rl.id],
        );
      }

      const nextStatus = autoReceive
        ? 'RECEIVED'
        : anyRemainingBackorder
          ? 'PARTIALLY_ISSUED'
          : 'ISSUED';

      await tx.query(`UPDATE requisitions SET status = $1, updated_at = NOW() WHERE id = $2`, [
        nextStatus,
        input.requisitionId,
      ]);
      await this.recordHistory(
        tx,
        input.requisitionId,
        req.status as string,
        nextStatus,
        input.actor,
        `Issued via ${docNumber}`,
        { issueId, documentNumber: docNumber },
      );
    });

    return this.getIssue(issueId);
  }

  /**
   * Receiving location confirms accepted, short, damaged, and rejected quantities.
   * Moves accepted stock from V_IN_TRANSIT -> destination AVAILABLE (preserving batch, expiry, cost).
   * Automatically generates an immutable internal_invoice for Main Store -> Unit and Unit -> Unit transfers
   * strictly for ACCEPTED quantities (TR-05..TR-08).
   */
  async confirmReceipt(input: {
    issueId: string;
    notes?: string;
    idempotencyKey?: string;
    lines: Array<{
      issueLineId: string;
      acceptedQtyBase: string | number;
      shortQtyBase?: string | number;
      damagedQtyBase?: string | number;
      rejectedQtyBase?: string | number;
      notes?: string;
    }>;
    actor: LedgerActor;
  }) {
    const issue = await this.getIssue(input.issueId);
    if (!issue) throw new NotFoundException('Stock issue not found.');
    if (issue.status !== 'IN_TRANSIT') {
      throw new ConflictException(`Stock issue ${issue.document_number} is already ${issue.status}.`);
    }

    const receiptId = uuid();
    let generatedInvoiceId: string | null = null;

    await this.db.transaction(async (tx) => {
      const virtualInTransitId = await this.ledger.getVirtualLocationId('V_IN_TRANSIT', tx);
      const docNumber = await this.numbering.nextNumber('REC', issue.to_location_id as string, tx);

      await tx.query(
        `INSERT INTO stock_receipts (id, document_number, requisition_id, issue_id, receiving_location_id, notes, received_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [
          receiptId,
          docNumber,
          issue.requisition_id,
          input.issueId,
          issue.to_location_id,
          input.notes?.trim() || '',
          input.actor.userId,
        ],
      );

      const issueLines = issue.lines as Array<{
        id: string;
        requisition_line_id: string;
        product_id: string;
        batch_id: string;
        expiry_date: string | null;
        qty_base: string;
        unit_cost_base: string;
      }>;
      const lineInputMap = new Map(input.lines.map((l) => [l.issueLineId, l]));

      let hasDiscrepancy = false;
      const acceptedForInvoice: Array<{
        receiptLineId: string;
        issueLineId: string;
        productId: string;
        batchId: string;
        expiryDate: string | null;
        qtyBase: string;
        unitCostBase: string;
      }> = [];

      for (let i = 0; i < issueLines.length; i++) {
        const il = issueLines[i]!;
        const recInput = lineInputMap.get(il.id);
        if (recInput && (recInput.acceptedQtyBase === null || recInput.acceptedQtyBase === undefined)) {
          throw new BadRequestException('acceptedQtyBase must be a valid non-negative number.');
        }
        const accepted = recInput ? dec(recInput.acceptedQtyBase) : dec(il.qty_base);
        const shortQty = recInput ? dec(recInput.shortQtyBase ?? 0) : dec(0);
        const damagedQty = recInput ? dec(recInput.damagedQtyBase ?? 0) : dec(0);
        const rejectedQty = recInput ? dec(recInput.rejectedQtyBase ?? 0) : dec(0);

        const totalAccounted = addDec(addDec(accepted, shortQty), addDec(damagedQty, rejectedQty));
        if (!totalAccounted.eq(dec(il.qty_base))) {
          throw new BadRequestException(
            `Receipt quantities (accepted + short + damaged + rejected = ${formatQty(totalAccounted)}) must equal issued quantity (${il.qty_base}).`,
          );
        }

        const receiptLineId = uuid();
        await tx.query(
          `INSERT INTO stock_receipt_lines (
            id, receipt_id, issue_line_id, product_id, batch_id,
            accepted_qty_base, short_qty_base, damaged_qty_base, rejected_qty_base, notes
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
          [
            receiptLineId,
            receiptId,
            il.id,
            il.product_id,
            il.batch_id,
            formatQty(accepted),
            formatQty(shortQty),
            formatQty(damagedQty),
            formatQty(rejectedQty),
            recInput?.notes?.trim() || '',
          ],
        );

        // Accepted -> destination AVAILABLE
        if (accepted.gt(0)) {
          await this.ledger.postMovement(
            {
              productId: il.product_id,
              batchId: il.batch_id,
              quantityBase: formatQty(accepted),
              fromLocationId: virtualInTransitId,
              fromState: 'IN_TRANSIT',
              toLocationId: issue.to_location_id as string,
              toState: 'AVAILABLE',
              unitCost: il.unit_cost_base,
              movementType: 'DEPARTMENTAL_RECEIPT',
              sourceType: 'STOCK_RECEIPT',
              sourceId: receiptId,
              sourceLineId: receiptLineId,
              referenceNumber: docNumber,
              idempotencyKey: input.idempotencyKey ? `${input.idempotencyKey}:acc:${i}` : null,
              notes: `Receipt confirmed for ${issue.document_number}`,
              actor: input.actor,
            },
            tx,
          );
          acceptedForInvoice.push({
            receiptLineId,
            issueLineId: il.id,
            productId: il.product_id,
            batchId: il.batch_id,
            expiryDate: il.expiry_date,
            qtyBase: formatQty(accepted),
            unitCostBase: il.unit_cost_base,
          });
        }

        // Damaged -> destination DAMAGED + discrepancy
        if (damagedQty.gt(0)) {
          hasDiscrepancy = true;
          await this.ledger.postMovement(
            {
              productId: il.product_id,
              batchId: il.batch_id,
              quantityBase: formatQty(damagedQty),
              fromLocationId: virtualInTransitId,
              fromState: 'IN_TRANSIT',
              toLocationId: issue.to_location_id as string,
              toState: 'DAMAGED',
              unitCost: il.unit_cost_base,
              movementType: 'RECEIPT_DAMAGED',
              sourceType: 'STOCK_RECEIPT',
              sourceId: receiptId,
              sourceLineId: receiptLineId,
              referenceNumber: docNumber,
              actor: input.actor,
            },
            tx,
          );
          await tx.query(
            `INSERT INTO stock_discrepancies (id, requisition_id, receipt_id, issue_line_id, product_id, batch_id, discrepancy_type, qty_base, unit_cost_base, status)
             VALUES ($1,$2,$3,$4,$5,$6,'DAMAGED',$7,$8,'OPEN')`,
            [uuid(), issue.requisition_id, receiptId, il.id, il.product_id, il.batch_id, formatQty(damagedQty), il.unit_cost_base],
          );
        }

        // Rejected -> destination QUARANTINED + discrepancy
        if (rejectedQty.gt(0)) {
          hasDiscrepancy = true;
          await this.ledger.postMovement(
            {
              productId: il.product_id,
              batchId: il.batch_id,
              quantityBase: formatQty(rejectedQty),
              fromLocationId: virtualInTransitId,
              fromState: 'IN_TRANSIT',
              toLocationId: issue.to_location_id as string,
              toState: 'QUARANTINED',
              unitCost: il.unit_cost_base,
              movementType: 'RECEIPT_REJECTED',
              sourceType: 'STOCK_RECEIPT',
              sourceId: receiptId,
              sourceLineId: receiptLineId,
              referenceNumber: docNumber,
              actor: input.actor,
            },
            tx,
          );
          await tx.query(
            `INSERT INTO stock_discrepancies (id, requisition_id, receipt_id, issue_line_id, product_id, batch_id, discrepancy_type, qty_base, unit_cost_base, status)
             VALUES ($1,$2,$3,$4,$5,$6,'REJECTED',$7,$8,'OPEN')`,
            [uuid(), issue.requisition_id, receiptId, il.id, il.product_id, il.batch_id, formatQty(rejectedQty), il.unit_cost_base],
          );
        }

        // Short -> held in discrepancy until resolved (stays in V_IN_TRANSIT)
        if (shortQty.gt(0)) {
          hasDiscrepancy = true;
          await tx.query(
            `INSERT INTO stock_discrepancies (id, requisition_id, receipt_id, issue_line_id, product_id, batch_id, discrepancy_type, qty_base, unit_cost_base, status)
             VALUES ($1,$2,$3,$4,$5,$6,'SHORT',$7,$8,'OPEN')`,
            [uuid(), issue.requisition_id, receiptId, il.id, il.product_id, il.batch_id, formatQty(shortQty), il.unit_cost_base],
          );
        }

        await tx.query(
          `UPDATE requisition_lines
           SET received_accepted_qty_base = received_accepted_qty_base + $1,
               received_short_qty_base = received_short_qty_base + $2,
               received_damaged_qty_base = received_damaged_qty_base + $3,
               received_rejected_qty_base = received_rejected_qty_base + $4
           WHERE id = $5`,
          [
            formatQty(accepted),
            formatQty(shortQty),
            formatQty(damagedQty),
            formatQty(rejectedQty),
            il.requisition_line_id,
          ],
        );
      }

      await tx.query('UPDATE stock_issues SET status = $1 WHERE id = $2', [
        hasDiscrepancy ? 'DISCREPANCY' : 'RECEIVED',
        input.issueId,
      ]);

      const nextReqStatus = hasDiscrepancy ? 'DISCREPANCY' : 'RECEIVED';
      await tx.query('UPDATE requisitions SET status = $1, updated_at = NOW() WHERE id = $2', [
        nextReqStatus,
        issue.requisition_id,
      ]);
      await this.recordHistory(
        tx,
        issue.requisition_id as string,
        'ISSUED',
        nextReqStatus,
        input.actor,
        `Receipt ${docNumber} posted`,
        { receiptId, hasDiscrepancy },
      );

      // TR-05: Generate Internal Invoice on receipt for Main Store -> Unit and Unit -> Unit transfers
      const locsRes = await tx.query<{ id: string; type: string }>(
        'SELECT id, type FROM locations WHERE id = ANY($1::uuid[])',
        [[issue.from_location_id, issue.to_location_id]],
      );
      const fromType = locsRes.rows.find((l) => l.id === issue.from_location_id)?.type;
      const toType = locsRes.rows.find((l) => l.id === issue.to_location_id)?.type;
      const shouldInvoice =
        acceptedForInvoice.length > 0 &&
        ((fromType === 'MAIN_STORE' && toType === 'UNIT') ||
          (fromType === 'UNIT' && toType === 'UNIT'));

      if (shouldInvoice) {
        const basisCfg = await this.config.getValue<{
          storeToUnit?: string;
          unitToUnit?: string;
          markupPercent?: number;
        }>('TRF.INVOICE_PRICE_BASIS', issue.from_location_id as string, tx);

        const basis =
          fromType === 'MAIN_STORE'
            ? basisCfg?.storeToUnit || 'COST'
            : basisCfg?.unitToUnit || 'COST';
        const markup = Number(basisCfg?.markupPercent ?? 0);

        const invId = uuid();
        const invNumber = await this.numbering.nextNumber('INV', issue.from_location_id as string, tx);
        let invTotal = dec(0);

        // Compute total first because internal_invoices is immutable once inserted!
        const computedLines = acceptedForInvoice.map((al) => {
          const basePrice = dec(al.unitCostBase);
          const unitPrice =
            basis === 'COST_PLUS_MARKUP'
              ? basePrice.times(dec(1).plus(dec(markup).dividedBy(100)))
              : basePrice;
          const amount = mulDec(al.qtyBase, unitPrice);
          invTotal = addDec(invTotal, amount);
          return { ...al, unitPrice: formatQty(unitPrice), lineAmount: formatMoney(amount) };
        });

        await tx.query(
          `INSERT INTO internal_invoices (id, invoice_number, from_location_id, to_location_id, requisition_id, issue_id, receipt_id, price_basis, total_amount, created_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
          [
            invId,
            invNumber,
            issue.from_location_id,
            issue.to_location_id,
            issue.requisition_id,
            input.issueId,
            receiptId,
            basis,
            formatMoney(invTotal),
            input.actor.userId,
          ],
        );

        for (const cl of computedLines) {
          await tx.query(
            `INSERT INTO internal_invoice_lines (id, invoice_id, receipt_line_id, issue_line_id, product_id, batch_id, expiry_date, qty_base, unit_price, line_amount)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
            [
              uuid(),
              invId,
              cl.receiptLineId,
              cl.issueLineId,
              cl.productId,
              cl.batchId,
              cl.expiryDate || null,
              cl.qtyBase,
              cl.unitPrice,
              cl.lineAmount,
            ],
          );
        }

        generatedInvoiceId = invId;
        await this.audit.record(
          {
            actorUserId: input.actor.userId,
            actorUsername: input.actor.username,
            actorRoles: input.actor.roles,
            locationId: issue.from_location_id as string,
            action: 'INTERNAL_INVOICE_CREATED',
            entityType: 'internal_invoice',
            entityId: invId,
            outcome: 'SUCCESS',
            ipAddress: input.actor.ipAddress,
            metadata: { invoiceNumber: invNumber, totalAmount: formatMoney(invTotal), priceBasis: basis },
          },
          tx,
        );
      }
    });

    const receipt = await this.getReceipt(receiptId);
    const invoice = generatedInvoiceId ? await this.getInternalInvoice(generatedInvoiceId) : null;
    return { receipt, internalInvoice: invoice };
  }

  async resolveDiscrepancy(input: {
    discrepancyId: string;
    resolution: 'RESOLVED_WRITEOFF' | 'RESOLVED_RETURNED';
    notes: string;
    actor: LedgerActor;
  }) {
    if (!input.notes || input.notes.trim().length < 3) {
      throw new BadRequestException('Resolution notes are required.');
    }

    return this.db.transaction(async (tx) => {
      const res = await tx.query<{
        id: string;
        requisition_id: string;
        receipt_id: string;
        product_id: string;
        batch_id: string;
        discrepancy_type: 'SHORT' | 'DAMAGED' | 'REJECTED';
        qty_base: string;
        unit_cost_base: string;
        status: string;
      }>('SELECT * FROM stock_discrepancies WHERE id = $1 FOR UPDATE', [input.discrepancyId]);
      const disc = res.rows[0];
      if (!disc) throw new NotFoundException('Discrepancy not found.');
      if (disc.status !== 'OPEN') throw new ConflictException('Discrepancy is already resolved.');

      const reqRes = await tx.query<{ requesting_location_id: string; supplying_location_id: string }>(
        'SELECT requesting_location_id, supplying_location_id FROM requisitions WHERE id = $1',
        [disc.requisition_id],
      );
      const reqRow = reqRes.rows[0]!;
      const virtualInTransitId = await this.ledger.getVirtualLocationId('V_IN_TRANSIT', tx);
      const virtualWastageId = await this.ledger.getVirtualLocationId('V_WASTAGE', tx);

      const fromLocId = disc.discrepancy_type === 'SHORT' ? virtualInTransitId : reqRow.requesting_location_id;
      const fromState =
        disc.discrepancy_type === 'SHORT'
          ? 'IN_TRANSIT'
          : disc.discrepancy_type === 'DAMAGED'
            ? 'DAMAGED'
            : 'QUARANTINED';

      if (input.resolution === 'RESOLVED_WRITEOFF') {
        await this.ledger.postMovement(
          {
            productId: disc.product_id,
            batchId: disc.batch_id,
            quantityBase: disc.qty_base,
            fromLocationId: fromLocId,
            fromState,
            toLocationId: virtualWastageId,
            toState: 'DAMAGED',
            unitCost: disc.unit_cost_base,
            movementType: 'DISCREPANCY_WRITEOFF',
            sourceType: 'STOCK_DISCREPANCY',
            sourceId: disc.id,
            referenceNumber: `DISC-${disc.id.slice(0, 8)}`,
            allowNonActiveFromAvailable: true,
            notes: input.notes.trim(),
            actor: input.actor,
          },
          tx,
        );
      } else {
        await this.ledger.postMovement(
          {
            productId: disc.product_id,
            batchId: disc.batch_id,
            quantityBase: disc.qty_base,
            fromLocationId: fromLocId,
            fromState,
            toLocationId: reqRow.supplying_location_id,
            toState: 'AVAILABLE',
            unitCost: disc.unit_cost_base,
            movementType: 'DISCREPANCY_RETURN',
            sourceType: 'STOCK_DISCREPANCY',
            sourceId: disc.id,
            referenceNumber: `DISC-${disc.id.slice(0, 8)}`,
            allowNonActiveFromAvailable: true,
            notes: input.notes.trim(),
            actor: input.actor,
          },
          tx,
        );
      }

      await tx.query(
        `UPDATE stock_discrepancies
         SET status = $1, resolution_notes = $2, resolved_by = $3, resolved_at = NOW()
         WHERE id = $4`,
        [input.resolution, input.notes.trim(), input.actor.userId, disc.id],
      );

      const remaining = await tx.query<{ cnt: string }>(
        `SELECT COUNT(*)::text AS cnt FROM stock_discrepancies WHERE requisition_id = $1 AND status = 'OPEN'`,
        [disc.requisition_id],
      );
      if (Number(remaining.rows[0]?.cnt ?? 0) === 0) {
        await tx.query(`UPDATE requisitions SET status = 'RESOLVED', updated_at = NOW() WHERE id = $1`, [
          disc.requisition_id,
        ]);
        await this.recordHistory(
          tx,
          disc.requisition_id,
          'DISCREPANCY',
          'RESOLVED',
          input.actor,
          'All discrepancies resolved',
        );
      }

      return { id: disc.id, status: input.resolution };
    });
  }

  async getRequisition(id: string): Promise<Record<string, any> | null> {
    const res = await this.db.query(
      `SELECT r.*, rl.name AS requesting_location_name, rl.code AS requesting_location_code,
              sl.name AS supplying_location_name, sl.code AS supplying_location_code,
              u.full_name AS created_by_name, au.full_name AS approved_by_name
       FROM requisitions r
       JOIN locations rl ON rl.id = r.requesting_location_id
       JOIN locations sl ON sl.id = r.supplying_location_id
       JOIN users u ON u.id = r.created_by
       LEFT JOIN users au ON au.id = r.approved_by
       WHERE r.id = $1`,
      [id],
    );
    const req = res.rows[0];
    if (!req) return null;

    const [lines, history, issues, discrepancies] = await Promise.all([
      this.db.query(
        `SELECT rl.*, p.sku, p.brand_name, p.strength, p.base_unit, df.name AS dosage_form_name
         FROM requisition_lines rl
         JOIN products p ON p.id = rl.product_id
         JOIN dosage_forms df ON df.id = p.dosage_form_id
         WHERE rl.requisition_id = $1`,
        [id],
      ),
      this.db.query(
        'SELECT * FROM requisition_history WHERE requisition_id = $1 ORDER BY occurred_at ASC',
        [id],
      ),
      this.db.query('SELECT * FROM stock_issues WHERE requisition_id = $1 ORDER BY issued_at DESC', [
        id,
      ]),
      this.db.query(
        `SELECT d.*, p.brand_name, b.lot_number
         FROM stock_discrepancies d
         JOIN products p ON p.id = d.product_id
         JOIN batches b ON b.id = d.batch_id
         WHERE d.requisition_id = $1`,
        [id],
      ),
    ]);

    return {
      ...req,
      lines: lines.rows,
      history: history.rows,
      issues: issues.rows,
      discrepancies: discrepancies.rows,
    };
  }

  async listRequisitions(filters: { locationId?: string; status?: string }) {
    const clauses: string[] = [];
    const params: unknown[] = [];
    if (filters.locationId) {
      params.push(filters.locationId);
      clauses.push(`(r.requesting_location_id = $${params.length} OR r.supplying_location_id = $${params.length})`);
    }
    if (filters.status) {
      params.push(filters.status);
      clauses.push(`r.status = $${params.length}`);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const res = await this.db.query(
      `SELECT r.*, rl.name AS requesting_location_name, rl.code AS requesting_location_code,
              sl.name AS supplying_location_name, sl.code AS supplying_location_code,
              u.full_name AS created_by_name
       FROM requisitions r
       JOIN locations rl ON rl.id = r.requesting_location_id
       JOIN locations sl ON sl.id = r.supplying_location_id
       JOIN users u ON u.id = r.created_by
       ${where}
       ORDER BY r.created_at DESC LIMIT 100`,
      params,
    );
    return res.rows;
  }

  async getIssue(issueId: string): Promise<Record<string, any> | null> {
    const res = await this.db.query(
      `SELECT i.*, fl.name AS from_location_name, fl.code AS from_location_code,
              tl.name AS to_location_name, tl.code AS to_location_code,
              r.document_number AS requisition_number
       FROM stock_issues i
       JOIN locations fl ON fl.id = i.from_location_id
       JOIN locations tl ON tl.id = i.to_location_id
       JOIN requisitions r ON r.id = i.requisition_id
       WHERE i.id = $1`,
      [issueId],
    );
    const issue = res.rows[0];
    if (!issue) return null;

    const lines = await this.db.query(
      `SELECT il.*, p.sku, p.brand_name, p.strength, p.base_unit, b.lot_number, b.expiry_date
       FROM stock_issue_lines il
       JOIN products p ON p.id = il.product_id
       JOIN batches b ON b.id = il.batch_id
       WHERE il.issue_id = $1`,
      [issueId],
    );
    return { ...issue, lines: lines.rows };
  }

  async getReceipt(receiptId: string): Promise<Record<string, any> | null> {
    const res = await this.db.query(
      `SELECT sr.*, l.name AS receiving_location_name, i.document_number AS issue_number
       FROM stock_receipts sr
       JOIN locations l ON l.id = sr.receiving_location_id
       JOIN stock_issues i ON i.id = sr.issue_id
       WHERE sr.id = $1`,
      [receiptId],
    );
    const rec = res.rows[0];
    if (!rec) return null;

    const lines = await this.db.query(
      `SELECT srl.*, p.brand_name, b.lot_number
       FROM stock_receipt_lines srl
       JOIN products p ON p.id = srl.product_id
       JOIN batches b ON b.id = srl.batch_id
       WHERE srl.receipt_id = $1`,
      [receiptId],
    );
    return { ...rec, lines: lines.rows };
  }

  async getInternalInvoice(invoiceId: string): Promise<Record<string, any> | null> {
    const res = await this.db.query(
      `SELECT inv.*, fl.name AS from_location_name, tl.name AS to_location_name, r.document_number AS order_reference
       FROM internal_invoices inv
       JOIN locations fl ON fl.id = inv.from_location_id
       JOIN locations tl ON tl.id = inv.to_location_id
       JOIN requisitions r ON r.id = inv.requisition_id
       WHERE inv.id = $1`,
      [invoiceId],
    );
    const inv = res.rows[0];
    if (!inv) return null;

    const lines = await this.db.query(
      `SELECT il.*, p.sku, p.brand_name, p.strength, b.lot_number
       FROM internal_invoice_lines il
       JOIN products p ON p.id = il.product_id
       JOIN batches b ON b.id = il.batch_id
       WHERE il.invoice_id = $1`,
      [invoiceId],
    );
    return { ...inv, lines: lines.rows };
  }

  async listInternalInvoices(locationId?: string) {
    const params: unknown[] = [];
    const where = locationId
      ? (params.push(locationId), 'WHERE inv.from_location_id = $1 OR inv.to_location_id = $1')
      : '';
    const res = await this.db.query(
      `SELECT inv.*, fl.name AS from_location_name, tl.name AS to_location_name, r.document_number AS order_reference
       FROM internal_invoices inv
       JOIN locations fl ON fl.id = inv.from_location_id
       JOIN locations tl ON tl.id = inv.to_location_id
       JOIN requisitions r ON r.id = inv.requisition_id
       ${where}
       ORDER BY inv.issued_at DESC LIMIT 100`,
      params,
    );
    return res.rows;
  }
}
