import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import ExcelJS from 'exceljs';
import { addDec, dec, formatMoney, formatQty, mulDec, subDec } from '@pharmacy/shared';
import { DatabaseService } from '../database/database.service';
import { AuditService } from '../audit/audit.service';
import { ConfigService } from '../config/config.service';
import { LedgerActor } from '../ledger/ledger.service';
import { PosService } from '../pos/pos.service';
import { ControlService } from '../control/control.service';
import { uuid } from '../common/crypto';

export interface ReportTableResult {
  title: string;
  generatedAt: string;
  filters: Record<string, unknown>;
  columns: Array<{ key: string; label: string; align?: 'left' | 'right' }>;
  rows: Array<Record<string, unknown>>;
  totals: Record<string, string | number>;
}

@Injectable()
export class ReportsService {
  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
    private readonly config: ConfigService,
    private readonly pos: PosService,
    private readonly control: ControlService,
  ) {}

  // --- Unit-to-Unit Reconciliation (Spec Section 2.8, Spec 2.11 Test #2) ---
  async generateUnitReconciliation(input: {
    unitAId: string;
    unitBId: string;
    periodStart: string;
    periodEnd: string;
    actor: LedgerActor;
  }) {
    if (input.unitAId === input.unitBId) {
      throw new BadRequestException('Select two distinct pharmacy units for reconciliation.');
    }

    const invoices = await this.db.query<{
      id: string;
      invoice_number: string;
      from_location_id: string;
      to_location_id: string;
      total_amount: string;
      issued_at: string;
      order_reference: string;
    }>(
      `SELECT inv.id, inv.invoice_number, inv.from_location_id, inv.to_location_id,
              inv.total_amount, inv.issued_at, r.document_number AS order_reference
       FROM internal_invoices inv
       JOIN requisitions r ON r.id = inv.requisition_id
       WHERE ((inv.from_location_id = $1 AND inv.to_location_id = $2)
           OR (inv.from_location_id = $2 AND inv.to_location_id = $1))
         AND inv.issued_at::date >= $3::date
         AND inv.issued_at::date <= $4::date
       ORDER BY inv.issued_at ASC`,
      [input.unitAId, input.unitBId, input.periodStart, input.periodEnd],
    );

    let aChargedB = dec(0);
    let bChargedA = dec(0);
    for (const inv of invoices.rows) {
      if (inv.from_location_id === input.unitAId) {
        aChargedB = addDec(aChargedB, inv.total_amount);
      } else {
        bChargedA = addDec(bChargedA, inv.total_amount);
      }
    }

    // Net balance from A's perspective (positive = B owes A; from B's perspective = exact opposite!)
    const netAToB = subDec(aChargedB, bChargedA);
    const netBToA = netAToB.negated();

    const transfers = await this.db.query(
      `SELECT r.document_number, r.requesting_location_id, r.supplying_location_id, r.status,
              rl.requested_qty_base, rl.issued_qty_base,
              rl.received_accepted_qty_base, rl.received_short_qty_base,
              rl.received_damaged_qty_base, rl.received_rejected_qty_base,
              p.sku, p.brand_name
       FROM requisitions r
       JOIN requisition_lines rl ON rl.requisition_id = r.id
       JOIN products p ON p.id = rl.product_id
       WHERE ((r.requesting_location_id = $1 AND r.supplying_location_id = $2)
           OR (r.requesting_location_id = $2 AND r.supplying_location_id = $1))
         AND r.created_at::date >= $3::date
         AND r.created_at::date <= $4::date
       ORDER BY r.created_at ASC`,
      [input.unitAId, input.unitBId, input.periodStart, input.periodEnd],
    );

    const payload = {
      unitAId: input.unitAId,
      unitBId: input.unitBId,
      periodStart: input.periodStart,
      periodEnd: input.periodEnd,
      unitAChargedUnitB: formatMoney(aChargedB),
      unitBChargedUnitA: formatMoney(bChargedA),
      netBalancePerspectiveA: formatMoney(netAToB),
      netBalancePerspectiveB: formatMoney(netBToA),
      invoices: invoices.rows,
      transfers: transfers.rows,
    };

    const stmtId = uuid();
    const stmtNo = `RECON-${input.periodStart.replace(/-/g, '')}-${stmtId.slice(0, 6).toUpperCase()}`;

    await this.db.query(
      `INSERT INTO unit_reconciliation_statements (
        id, statement_number, unit_a_id, unit_b_id, period_start, period_end,
        status, net_balance_a_to_b, statement_payload, prepared_by
      ) VALUES ($1,$2,$3,$4,$5,$6,'DRAFT',$7,$8::jsonb,$9)`,
      [
        stmtId,
        stmtNo,
        input.unitAId,
        input.unitBId,
        input.periodStart,
        input.periodEnd,
        formatMoney(netAToB),
        JSON.stringify(payload),
        input.actor.userId,
      ],
    );

    return this.getUnitReconciliation(stmtId);
  }

  async confirmUnitReconciliation(statementId: string, side: 'A' | 'B', actor: LedgerActor) {
    const stmt = await this.getUnitReconciliation(statementId);
    if (!stmt) throw new NotFoundException('Reconciliation statement not found.');
    if (stmt.status === 'CONFIRMED_LOCKED') {
      throw new ConflictException('Statement is already confirmed and locked.');
    }

    if (side === 'A') {
      await this.db.query(
        `UPDATE unit_reconciliation_statements SET unit_a_confirmed_by = $1, unit_a_confirmed_at = NOW() WHERE id = $2`,
        [actor.userId, statementId],
      );
    } else {
      await this.db.query(
        `UPDATE unit_reconciliation_statements SET unit_b_confirmed_by = $1, unit_b_confirmed_at = NOW() WHERE id = $2`,
        [actor.userId, statementId],
      );
    }

    const updated = await this.getUnitReconciliation(statementId);
    if (updated && updated.unit_a_confirmed_at && updated.unit_b_confirmed_at) {
      await this.db.query(
        `UPDATE unit_reconciliation_statements SET status = 'CONFIRMED_LOCKED' WHERE id = $1`,
        [statementId],
      );
    }
    return this.getUnitReconciliation(statementId);
  }

  async getUnitReconciliation(id: string): Promise<Record<string, any> | null> {
    const res = await this.db.query(
      `SELECT s.*, ua.name AS unit_a_name, ub.name AS unit_b_name
       FROM unit_reconciliation_statements s
       JOIN locations ua ON ua.id = s.unit_a_id
       JOIN locations ub ON ub.id = s.unit_b_id
       WHERE s.id = $1`,
      [id],
    );
    return (res.rows[0] as Record<string, any>) ?? null;
  }

  // --- Monthly Stock Report & Month Close Freeze (MR-01..MR-06, Spec 2.11 Test #4) ---
  async getMonthlyStockReport(input: {
    periodKey: string; // YYYY-MM
    locationId?: string | null;
    consolidated?: boolean;
  }) {
    if (!/^\d{4}-\d{2}$/.test(input.periodKey)) {
      throw new BadRequestException('periodKey must be in YYYY-MM format.');
    }
    const [yearStr, monthStr] = input.periodKey.split('-');
    const year = Number(yearStr);
    const month = Number(monthStr);
    const startDate = `${input.periodKey}-01`;
    const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
    const endDate = `${input.periodKey}-${String(lastDay).padStart(2, '0')}`;

    const prevDate = new Date(Date.UTC(year, month - 2, 1));
    const prevKey = `${prevDate.getUTCFullYear()}-${String(prevDate.getUTCMonth() + 1).padStart(2, '0')}`;

    // Load previous closed period balances as opening (MR-04)
    const prevOpeningMap = new Map<string, string>();
    const prevPeriodRes = await this.db.query<{ id: string }>(
      `SELECT id FROM stock_periods WHERE period_key = $1 AND status = 'CLOSED'`,
      [prevKey],
    );
    if (prevPeriodRes.rows[0]) {
      const pbRows = await this.db.query<{ product_id: string; location_id: string; closing_qty_base: string }>(
        'SELECT product_id, location_id, closing_qty_base FROM period_balances WHERE period_id = $1',
        [prevPeriodRes.rows[0].id],
      );
      for (const r of pbRows.rows) {
        const key = input.consolidated ? r.product_id : `${r.location_id}:${r.product_id}`;
        prevOpeningMap.set(key, formatQty(addDec(prevOpeningMap.get(key) ?? '0', r.closing_qty_base)));
      }
    }

    // Aggregate all ledger movements in the period
    const params: unknown[] = [startDate, endDate];
    const locFilter =
      !input.consolidated && input.locationId
        ? (params.push(input.locationId), `AND (m.from_location_id = $3 OR m.to_location_id = $3)`)
        : '';

    const mvRes = await this.db.query<{
      product_id: string;
      sku: string;
      brand_name: string;
      from_location_id: string;
      from_is_virtual: boolean;
      to_location_id: string;
      to_is_virtual: boolean;
      movement_type: string;
      quantity_base: string;
      unit_cost: string;
    }>(
      `SELECT m.product_id, p.sku, p.brand_name,
              m.from_location_id, fl.is_virtual AS from_is_virtual,
              m.to_location_id, tl.is_virtual AS to_is_virtual,
              m.movement_type, m.quantity_base, m.unit_cost
       FROM stock_movement m
       JOIN products p ON p.id = m.product_id
       JOIN locations fl ON fl.id = m.from_location_id
       JOIN locations tl ON tl.id = m.to_location_id
       WHERE m.business_date >= $1::date AND m.business_date <= $2::date ${locFilter}`,
      params,
    );

    const acc = new Map<
      string,
      {
        productId: string;
        sku: string;
        brandName: string;
        opening: ReturnType<typeof dec>;
        received: ReturnType<typeof dec>;
        transfersIn: ReturnType<typeof dec>;
        returnsIn: ReturnType<typeof dec>;
        sales: ReturnType<typeof dec>;
        transfersOut: ReturnType<typeof dec>;
        returnsOut: ReturnType<typeof dec>;
        writeoffs: ReturnType<typeof dec>;
        adjustments: ReturnType<typeof dec>;
        unitCost: ReturnType<typeof dec>;
      }
    >();

    const ensure = (pid: string, sku: string, brand: string, cost: string) => {
      let row = acc.get(pid);
      if (!row) {
        const openKey = input.consolidated ? pid : `${input.locationId}:${pid}`;
        row = {
          productId: pid,
          sku,
          brandName: brand,
          opening: dec(prevOpeningMap.get(openKey) ?? '0'),
          received: dec(0),
          transfersIn: dec(0),
          returnsIn: dec(0),
          sales: dec(0),
          transfersOut: dec(0),
          returnsOut: dec(0),
          writeoffs: dec(0),
          adjustments: dec(0),
          unitCost: dec(cost),
        };
        acc.set(pid, row);
      }
      if (dec(cost).gt(0)) row.unitCost = dec(cost);
      return row;
    };

    for (const m of mvRes.rows) {
      const row = ensure(m.product_id, m.sku, m.brand_name, m.unit_cost);
      const qty = dec(m.quantity_base);

      if (input.consolidated) {
        // MR-05: Consolidated view eliminates internal physical-to-physical transfers & in-transit pairs
        if (!m.from_is_virtual && !m.to_is_virtual) continue;
        if (m.from_is_virtual && !m.to_is_virtual) {
          if (m.movement_type === 'PROCUREMENT_RECEIPT' || m.movement_type === 'OPENING_STOCK') {
            row.received = addDec(row.received, qty);
          } else if (m.movement_type.includes('RETURN')) {
            row.returnsIn = addDec(row.returnsIn, qty);
          } else if (m.movement_type === 'STOCKTAKE_ADJUSTMENT' || m.movement_type === 'MANUAL_ADJUSTMENT') {
            row.adjustments = addDec(row.adjustments, qty);
          } else if (m.movement_type === 'DEPARTMENTAL_RECEIPT' || m.movement_type === 'RECEIPT_DAMAGED' || m.movement_type === 'RECEIPT_REJECTED') {
            // Arrived from V_IN_TRANSIT
            row.transfersIn = addDec(row.transfersIn, qty);
          }
        } else if (!m.from_is_virtual && m.to_is_virtual) {
          if (m.movement_type === 'POS_SALE') {
            row.sales = addDec(row.sales, qty);
          } else if (m.movement_type === 'SUPPLIER_RETURN') {
            row.returnsOut = addDec(row.returnsOut, qty);
          } else if (m.movement_type.includes('WRITEOFF')) {
            row.writeoffs = addDec(row.writeoffs, qty);
          } else if (m.movement_type === 'STOCKTAKE_ADJUSTMENT' || m.movement_type === 'MANUAL_ADJUSTMENT') {
            row.adjustments = subDec(row.adjustments, qty);
          } else if (m.movement_type === 'STOCK_ISSUE') {
            // Sent into V_IN_TRANSIT
            row.transfersOut = addDec(row.transfersOut, qty);
          }
        }
      } else if (input.locationId) {
        const isIn = m.to_location_id === input.locationId;
        const isOut = m.from_location_id === input.locationId;
        if (isIn && isOut) continue; // Internal state change within same location (e.g. AVAILABLE <-> RESERVED)
        if (isIn) {
          if (m.movement_type === 'PROCUREMENT_RECEIPT' || m.movement_type === 'OPENING_STOCK') {
            row.received = addDec(row.received, qty);
          } else if (m.movement_type === 'DEPARTMENTAL_RECEIPT' || m.movement_type === 'STOCK_ISSUE') {
            row.transfersIn = addDec(row.transfersIn, qty);
          } else if (m.movement_type.includes('RETURN')) {
            row.returnsIn = addDec(row.returnsIn, qty);
          } else {
            row.adjustments = addDec(row.adjustments, qty);
          }
        } else if (isOut) {
          if (m.movement_type === 'POS_SALE') {
            row.sales = addDec(row.sales, qty);
          } else if (m.movement_type === 'STOCK_ISSUE') {
            row.transfersOut = addDec(row.transfersOut, qty);
          } else if (m.movement_type.includes('RETURN')) {
            row.returnsOut = addDec(row.returnsOut, qty);
          } else if (m.movement_type.includes('WRITEOFF')) {
            row.writeoffs = addDec(row.writeoffs, qty);
          } else {
            row.adjustments = subDec(row.adjustments, qty);
          }
        }
      }
    }

    const lines = [];
    let grandClosingCost = dec(0);
    for (const r of acc.values()) {
      // MR-01 exact formula:
      // closing = opening + received + transfers_in + returns_in - sales - transfers_out - returns_out - writeoffs +/- adjustments
      const closing = addDec(
        subDec(
          subDec(
            subDec(
              subDec(addDec(addDec(addDec(r.opening, r.received), r.transfersIn), r.returnsIn), r.sales),
              r.transfersOut,
            ),
            r.returnsOut,
          ),
          r.writeoffs,
        ),
        r.adjustments,
      );
      const closingCostVal = mulDec(closing, r.unitCost);
      grandClosingCost = addDec(grandClosingCost, closingCostVal);
      lines.push({
        productId: r.productId,
        sku: r.sku,
        brandName: r.brandName,
        opening: formatQty(r.opening),
        received: formatQty(r.received),
        transfersIn: formatQty(r.transfersIn),
        returnsIn: formatQty(r.returnsIn),
        sales: formatQty(r.sales),
        transfersOut: formatQty(r.transfersOut),
        returnsOut: formatQty(r.returnsOut),
        writeoffs: formatQty(r.writeoffs),
        adjustments: formatQty(r.adjustments),
        closing: formatQty(closing),
        closingCostValue: formatMoney(closingCostVal),
      });
    }

    return {
      periodKey: input.periodKey,
      startDate,
      endDate,
      locationId: input.locationId ?? null,
      consolidated: Boolean(input.consolidated),
      totalClosingCostValue: formatMoney(grandClosingCost),
      lines,
    };
  }

  async closeStockPeriod(periodKey: string, notes: string, actor: LedgerActor) {
    if (!/^\d{4}-\d{2}$/.test(periodKey)) {
      throw new BadRequestException('periodKey must be YYYY-MM.');
    }
    const [y, m] = periodKey.split('-').map(Number);
    const startDate = `${periodKey}-01`;
    const endDate = `${periodKey}-${String(new Date(Date.UTC(y!, m!, 0)).getUTCDate()).padStart(2, '0')}`;

    const periodId = uuid();
    await this.db.transaction(async (tx) => {
      const existing = await tx.query<{ status: string }>(
        'SELECT status FROM stock_periods WHERE period_key = $1',
        [periodKey],
      );
      if (existing.rows[0]?.status === 'CLOSED') {
        throw new ConflictException(`Period ${periodKey} is already closed and frozen.`);
      }

      await tx.query(
        `INSERT INTO stock_periods (id, period_key, start_date, end_date, status, closed_by, closed_at, notes)
         VALUES ($1,$2,$3,$4,'CLOSED',$5,NOW(),$6)
         ON CONFLICT (period_key) DO UPDATE SET status = 'CLOSED', closed_by = $5, closed_at = NOW(), notes = $6`,
        [periodId, periodKey, startDate, endDate, actor.userId, notes || ''],
      );

      const pRow = await tx.query<{ id: string }>(
        'SELECT id FROM stock_periods WHERE period_key = $1',
        [periodKey],
      );
      const activePeriodId = pRow.rows[0]!.id;

      // Freeze exact current ledger balances per (location, product, batch)
      const bals = await tx.query<{
        location_id: string;
        product_id: string;
        batch_id: string;
        qty: string;
        cost: string;
      }>(`
        SELECT sb.location_id, sb.product_id, sb.batch_id,
               SUM(sb.quantity_base)::numeric(14,4)::text AS qty,
               MAX(sb.avg_unit_cost)::numeric(14,4)::text AS cost
        FROM stock_balance sb
        JOIN locations l ON l.id = sb.location_id AND l.is_virtual = FALSE
        GROUP BY sb.location_id, sb.product_id, sb.batch_id
      `);

      for (const b of bals.rows) {
        await tx.query(
          `INSERT INTO period_balances (id, period_id, location_id, product_id, batch_id, closing_qty_base, unit_cost_base, closing_cost_value)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
           ON CONFLICT (period_id, location_id, product_id, batch_id) DO UPDATE SET
             closing_qty_base = EXCLUDED.closing_qty_base,
             closing_cost_value = EXCLUDED.closing_cost_value`,
          [
            uuid(),
            activePeriodId,
            b.location_id,
            b.product_id,
            b.batch_id,
            b.qty,
            b.cost,
            formatMoney(mulDec(b.qty, b.cost)),
          ],
        );
      }

      await this.audit.record(
        {
          actorUserId: actor.userId,
          actorUsername: actor.username,
          actorRoles: actor.roles,
          action: 'STOCK_PERIOD_CLOSED',
          entityType: 'stock_period',
          entityId: activePeriodId,
          outcome: 'SUCCESS',
          ipAddress: actor.ipAddress,
          metadata: { periodKey, frozenLines: bals.rows.length },
        },
        tx,
      );
    });

    const res = await this.db.query('SELECT * FROM stock_periods WHERE period_key = $1', [periodKey]);
    return res.rows[0];
  }

  // --- Unified Report Generator (Drives Preview, PDF, Excel & A4 Print with matching totals!) ---
  async buildReport(
    reportType: string,
    filters: { locationId?: string; periodKey?: string; date?: string },
  ): Promise<ReportTableResult> {
    const now = new Date().toISOString();

    switch (reportType) {
      case 'daily-sales': {
        const date = filters.date || now.slice(0, 10);
        const params: unknown[] = [date];
        const locClause = filters.locationId ? (params.push(filters.locationId), 'AND s.location_id = $2') : '';
        const res = await this.db.query(
          `SELECT s.receipt_number, l.name AS location_name, s.customer_name, s.customer_sex,
                  s.total_amount, s.paid_amount, s.balance_due, u.full_name AS cashier_name, s.completed_at
           FROM sales s JOIN locations l ON l.id = s.location_id JOIN users u ON u.id = s.cashier_user_id
           WHERE s.completed_at::date = $1::date ${locClause}
           ORDER BY s.completed_at DESC`,
          params,
        );
        const sumTotal = res.rows.reduce((a, r: any) => addDec(a, r.total_amount), dec(0));
        return {
          title: `Daily Sales Report (${date})`,
          generatedAt: now,
          filters,
          columns: [
            { key: 'receipt_number', label: 'Receipt No' },
            { key: 'location_name', label: 'Dispensary' },
            { key: 'customer_name', label: 'Customer' },
            { key: 'customer_sex', label: 'Sex' },
            { key: 'cashier_name', label: 'Cashier' },
            { key: 'total_amount', label: 'Total (NGN)', align: 'right' },
          ],
          rows: res.rows,
          totals: { count: res.rows.length, total_amount: formatMoney(sumTotal) },
        };
      }

      case 'stock-balances':
      case 'valuation': {
        const params: unknown[] = [];
        const locClause = filters.locationId ? (params.push(filters.locationId), 'AND sb.location_id = $1') : '';
        const res = await this.db.query(
          `SELECT l.name AS location_name, p.sku, p.brand_name, b.lot_number, b.expiry_date,
                  sb.state, sb.quantity_base, sb.avg_unit_cost,
                  (sb.quantity_base * sb.avg_unit_cost)::numeric(14,2)::text AS total_cost_value
           FROM stock_balance sb
           JOIN locations l ON l.id = sb.location_id AND l.is_virtual = FALSE
           JOIN products p ON p.id = sb.product_id
           JOIN batches b ON b.id = sb.batch_id
           WHERE sb.quantity_base <> 0 ${locClause}
           ORDER BY l.name ASC, p.brand_name ASC`,
          params,
        );
        const sumQty = res.rows.reduce((a, r: any) => addDec(a, r.quantity_base), dec(0));
        const sumVal = res.rows.reduce((a, r: any) => addDec(a, r.total_cost_value), dec(0));
        return {
          title: reportType === 'valuation' ? 'Inventory Valuation Report' : 'Stock Balances Report',
          generatedAt: now,
          filters,
          columns: [
            { key: 'location_name', label: 'Location' },
            { key: 'sku', label: 'SKU' },
            { key: 'brand_name', label: 'Medication' },
            { key: 'lot_number', label: 'Batch' },
            { key: 'state', label: 'State' },
            { key: 'quantity_base', label: 'Qty Base', align: 'right' },
            { key: 'total_cost_value', label: 'Cost Value (NGN)', align: 'right' },
          ],
          rows: res.rows,
          totals: { total_qty: formatQty(sumQty), total_cost_value: formatMoney(sumVal) },
        };
      }

      case 'expiry':
      case 'near-expiry': {
        const exp = await this.control.getExpiryMonitor(filters.locationId || undefined);
        const sumVal = exp.items.reduce((a, r: any) => addDec(a, r.cost_value), dec(0));
        return {
          title: 'Expiry & Near-Expiry Exposure Report',
          generatedAt: now,
          filters,
          columns: [
            { key: 'location_name', label: 'Location' },
            { key: 'brand_name', label: 'Medication' },
            { key: 'lot_number', label: 'Batch' },
            { key: 'expiry_date', label: 'Expiry' },
            { key: 'days_remaining', label: 'Days Left', align: 'right' },
            { key: 'quantity_base', label: 'Qty', align: 'right' },
            { key: 'cost_value', label: 'Value (NGN)', align: 'right' },
          ],
          rows: exp.items,
          totals: { batch_count: exp.items.length, total_exposure_value: formatMoney(sumVal) },
        };
      }

      case 'payment-reconciliation': {
        const res = await this.db.query(
          `SELECT method, COUNT(*)::int AS transactions, SUM(amount)::numeric(14,2)::text AS total_collected
           FROM payments GROUP BY method ORDER BY method ASC`,
        );
        const sumAll = res.rows.reduce((a, r: any) => addDec(a, r.total_collected), dec(0));
        return {
          title: 'Payment Reconciliation Summary by Method',
          generatedAt: now,
          filters,
          columns: [
            { key: 'method', label: 'Payment Method' },
            { key: 'transactions', label: 'Transactions', align: 'right' },
            { key: 'total_collected', label: 'Total Collected (NGN)', align: 'right' },
          ],
          rows: res.rows,
          totals: { total_collected: formatMoney(sumAll) },
        };
      }

      case 'internal-invoices': {
        const res = await this.db.query(
          `SELECT inv.invoice_number, fl.name AS from_location, tl.name AS to_location,
                  inv.price_basis, inv.total_amount, inv.issued_at
           FROM internal_invoices inv
           JOIN locations fl ON fl.id = inv.from_location_id
           JOIN locations tl ON tl.id = inv.to_location_id
           ORDER BY inv.issued_at DESC`,
        );
        const sumInv = res.rows.reduce((a, r: any) => addDec(a, r.total_amount), dec(0));
        return {
          title: 'Internal Transfer Invoice Register',
          generatedAt: now,
          filters,
          columns: [
            { key: 'invoice_number', label: 'Invoice No' },
            { key: 'from_location', label: 'From' },
            { key: 'to_location', label: 'To' },
            { key: 'price_basis', label: 'Basis' },
            { key: 'total_amount', label: 'Amount (NGN)', align: 'right' },
          ],
          rows: res.rows,
          totals: { count: res.rows.length, total_amount: formatMoney(sumInv) },
        };
      }

      case 'supplier-liabilities': {
        const res = await this.db.query(
          `SELECT s.name AS supplier_name, si.invoice_number, si.match_status,
                  si.invoice_amount, si.paid_amount,
                  (si.invoice_amount - si.paid_amount)::numeric(14,2)::text AS balance_due
           FROM supplier_invoices si JOIN suppliers s ON s.id = si.supplier_id
           ORDER BY si.created_at DESC`,
        );
        const sumDue = res.rows.reduce((a, r: any) => addDec(a, r.balance_due), dec(0));
        return {
          title: 'Supplier Liabilities & 3-Way Match Report',
          generatedAt: now,
          filters,
          columns: [
            { key: 'supplier_name', label: 'Supplier' },
            { key: 'invoice_number', label: 'Invoice No' },
            { key: 'match_status', label: 'Match Status' },
            { key: 'invoice_amount', label: 'Invoice Amt', align: 'right' },
            { key: 'paid_amount', label: 'Paid Amt', align: 'right' },
            { key: 'balance_due', label: 'Balance Due', align: 'right' },
          ],
          rows: res.rows,
          totals: { total_balance_due: formatMoney(sumDue) },
        };
      }

      case 'monthly-stock': {
        const periodKey = filters.periodKey || now.slice(0, 7);
        const rpt = await this.getMonthlyStockReport({
          periodKey,
          locationId: filters.locationId || null,
          consolidated: !filters.locationId,
        });
        return {
          title: `Monthly Stock Report (${periodKey}${rpt.consolidated ? ' — Consolidated' : ''})`,
          generatedAt: now,
          filters,
          columns: [
            { key: 'sku', label: 'SKU' },
            { key: 'brandName', label: 'Medication' },
            { key: 'opening', label: 'Opening', align: 'right' },
            { key: 'received', label: 'Received', align: 'right' },
            { key: 'sales', label: 'Sales', align: 'right' },
            { key: 'closing', label: 'Closing Qty', align: 'right' },
            { key: 'closingCostValue', label: 'Closing Cost (NGN)', align: 'right' },
          ],
          rows: rpt.lines,
          totals: { total_closing_cost: rpt.totalClosingCostValue },
        };
      }

      case 'eod-summaries': {
        const items = await this.pos.listEodSummaries({
          unitId: filters.locationId || undefined,
          businessDate: filters.date || undefined,
        });
        const sumNet = items.reduce((a, r: any) => addDec(a, r.net_sales), dec(0));
        const sumSup = items.reduce((a, r: any) => addDec(a, r.unit_supply_selling_value), dec(0));
        return {
          title: 'Dispensary End-of-Day & Unit Daily Supply Register',
          generatedAt: now,
          filters,
          columns: [
            { key: 'summary_number', label: 'Summary No' },
            { key: 'dispensary_name', label: 'Dispensary' },
            { key: 'unit_name', label: 'Parent Unit' },
            { key: 'business_date', label: 'Date' },
            { key: 'net_sales', label: 'Net Sales (NGN)', align: 'right' },
            { key: 'unit_supply_qty_base', label: 'Unit Supply Qty', align: 'right' },
            { key: 'unit_supply_selling_value', label: 'Unit Supply Amt', align: 'right' },
          ],
          rows: items,
          totals: { total_net_sales: formatMoney(sumNet), total_unit_supply_selling: formatMoney(sumSup) },
        };
      }

      default: {
        // Management Summary fallback covering consolidated KPIs
        const [stockVal, salesTot, openDisc] = await Promise.all([
          this.db.query<{ val: string }>(
            `SELECT COALESCE(SUM(sb.quantity_base * sb.avg_unit_cost), 0)::numeric(14,2)::text AS val
             FROM stock_balance sb JOIN locations l ON l.id = sb.location_id AND l.is_virtual = FALSE`,
          ),
          this.db.query<{ val: string; cnt: number }>(
            `SELECT COUNT(*)::int AS cnt, COALESCE(SUM(total_amount), 0)::numeric(14,2)::text AS val FROM sales`,
          ),
          this.db.query<{ cnt: number }>(
            `SELECT COUNT(*)::int AS cnt FROM stock_discrepancies WHERE status = 'OPEN'`,
          ),
        ]);
        return {
          title: 'Pharmacy Management Executive Summary',
          generatedAt: now,
          filters,
          columns: [
            { key: 'metric', label: 'KPI Metric' },
            { key: 'value', label: 'Value', align: 'right' },
          ],
          rows: [
            { metric: 'Total Inventory Valuation (Cost)', value: `NGN ${stockVal.rows[0]!.val}` },
            { metric: 'Cumulative POS Sales Count', value: salesTot.rows[0]!.cnt },
            { metric: 'Cumulative POS Sales Revenue', value: `NGN ${salesTot.rows[0]!.val}` },
            { metric: 'Open Transfer Discrepancies', value: openDisc.rows[0]!.cnt },
          ],
          totals: { total_stock_value: stockVal.rows[0]!.val, total_sales: salesTot.rows[0]!.val },
        };
      }
    }
  }

  /**
   * Generates a genuine binary PDF Buffer using PDFKit with hospital header, table, totals, and signature lines.
   */
  async exportReportPdf(report: ReportTableResult, printedBy: string): Promise<Buffer> {
    const hospital = await this.config.getValue<{ name?: string }>('GEN.HOSPITAL_PROFILE', null);
    const pdfMod = await (Function('return import("pdfkit")')() as Promise<any>);
    const PDFDocument = pdfMod.default ?? pdfMod;
    return new Promise((resolve, reject) => {
      const doc = new PDFDocument({ margin: 40, size: 'A4' });
      const chunks: Buffer[] = [];
      doc.on('data', (c: Buffer) => chunks.push(c));
      doc.on('end', () => resolve(Buffer.concat(chunks)));
      doc.on('error', reject);

      doc.fontSize(16).font('Helvetica-Bold').text((hospital?.name || 'General Teaching Hospital').toUpperCase());
      doc.fontSize(13).text(report.title);
      doc.fontSize(9).font('Helvetica').text(`Generated: ${report.generatedAt}   |   Printed by: ${printedBy}`);
      doc.moveDown(0.8);

      // Header row
      const colWidth = Math.floor((doc.page.width - 80) / Math.max(report.columns.length, 1));
      const startY = doc.y;
      doc.font('Helvetica-Bold').fontSize(9);
      report.columns.forEach((col, i) => {
        doc.text(col.label, 40 + i * colWidth, startY, {
          width: colWidth - 4,
          align: col.align === 'right' ? 'right' : 'left',
        });
      });
      doc.moveDown(0.6);
      doc.moveTo(40, doc.y).lineTo(doc.page.width - 40, doc.y).stroke();
      doc.moveDown(0.4);

      doc.font('Helvetica').fontSize(8.5);
      for (const row of report.rows.slice(0, 150)) {
        const y = doc.y;
        if (y > doc.page.height - 100) doc.addPage();
        const rowY = doc.y;
        report.columns.forEach((col, i) => {
          const val = row[col.key] ?? '';
          doc.text(String(val).slice(0, 28), 40 + i * colWidth, rowY, {
            width: colWidth - 4,
            align: col.align === 'right' ? 'right' : 'left',
          });
        });
        doc.moveDown(0.4);
      }

      doc.moveDown(0.8);
      doc.moveTo(40, doc.y).lineTo(doc.page.width - 40, doc.y).stroke();
      doc.moveDown(0.4);
      doc.font('Helvetica-Bold').fontSize(10).text(`Totals: ${JSON.stringify(report.totals)}`);
      doc.moveDown(1.5);
      doc.font('Helvetica').fontSize(9).text('Prepared by: ___________________   Verified by: ___________________   Approved by: ___________________');
      doc.end();
    });
  }

  /**
   * Generates a genuine binary Excel (.xlsx) Buffer using ExcelJS with matching totals.
   */
  async exportReportExcel(report: ReportTableResult, printedBy: string): Promise<Buffer> {
    const wb = new ExcelJS.Workbook();
    wb.creator = printedBy;
    wb.created = new Date();
    const ws = wb.addWorksheet(report.title.slice(0, 31));

    ws.addRow([report.title]);
    ws.addRow([`Generated: ${report.generatedAt}`, `Printed by: ${printedBy}`]);
    ws.addRow([]);
    const headerRow = ws.addRow(report.columns.map((c) => c.label));
    headerRow.font = { bold: true };

    for (const row of report.rows) {
      ws.addRow(report.columns.map((c) => row[c.key] ?? ''));
    }
    ws.addRow([]);
    const totRow = ws.addRow(['TOTALS', JSON.stringify(report.totals)]);
    totRow.font = { bold: true };

    const arrayBuf = await wb.xlsx.writeBuffer();
    return Buffer.from(arrayBuf);
  }
}
