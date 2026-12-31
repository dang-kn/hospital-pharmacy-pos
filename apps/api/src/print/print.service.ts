import { Injectable, NotFoundException } from '@nestjs/common';
import { DatabaseService } from '../database/database.service';
import { AuditService } from '../audit/audit.service';
import { ConfigService } from '../config/config.service';
import { OrderingService } from '../ordering/ordering.service';
import { PosService } from '../pos/pos.service';
import { LedgerActor } from '../ledger/ledger.service';
import { uuid } from '../common/crypto';

/**
 * Thermal (80mm / 58mm ESC/POS) & A4 Print Service (TP-01..TP-05).
 * Automatically tracks copy count in print_jobs, marks every reprint DUPLICATE,
 * logs every print to audit_log, and never modifies or repeats the underlying document.
 */
@Injectable()
export class PrintService {
  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
    private readonly config: ConfigService,
    private readonly ordering: OrderingService,
    private readonly pos: PosService,
  ) {}

  private async logPrintJob(input: {
    documentType: string;
    documentId: string;
    documentNumber: string;
    format: 'THERMAL_80MM' | 'THERMAL_58MM' | 'A4' | 'LABEL';
    actor: LedgerActor;
  }) {
    return this.db.transaction(async (tx) => {
      const prev = await tx.query<{ cnt: string }>(
        'SELECT COUNT(*)::text AS cnt FROM print_jobs WHERE document_type = $1 AND document_id = $2',
        [input.documentType, input.documentId],
      );
      const copyNumber = Number(prev.rows[0]?.cnt ?? 0) + 1;
      const isDuplicate = copyNumber > 1;
      const jobId = uuid();

      await tx.query(
        `INSERT INTO print_jobs (id, document_type, document_id, document_number, format, copy_number, is_duplicate, printed_by, device_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [
          jobId,
          input.documentType,
          input.documentId,
          input.documentNumber,
          input.format,
          copyNumber,
          isDuplicate,
          input.actor.userId,
          input.actor.deviceId ?? null,
        ],
      );

      await this.audit.record(
        {
          actorUserId: input.actor.userId,
          actorUsername: input.actor.username,
          actorRoles: input.actor.roles,
          deviceId: input.actor.deviceId ?? null,
          action: isDuplicate ? 'DOCUMENT_REPRINTED_DUPLICATE' : 'DOCUMENT_PRINTED',
          entityType: input.documentType,
          entityId: input.documentId,
          outcome: 'SUCCESS',
          ipAddress: input.actor.ipAddress,
          metadata: {
            documentNumber: input.documentNumber,
            format: input.format,
            copyNumber,
            isDuplicate,
          },
        },
        tx,
      );

      return { jobId, copyNumber, isDuplicate };
    });
  }

  /**
   * Renders a Pharmacy Order Slip on 80mm (42 cols) or 58mm (32 cols) matching Spec Page 9.
   */
  async printOrderSlip(requisitionId: string, actor: LedgerActor, widthOverride?: '80mm' | '58mm') {
    const req = await this.ordering.getRequisition(requisitionId);
    if (!req) throw new NotFoundException('Requisition not found.');

    const width =
      widthOverride ||
      (await this.config.getValue<'80mm' | '58mm'>(
        'PRINT.THERMAL_WIDTH',
        req.requesting_location_id as string,
      ));
    const hospitalProfile = await this.config.getValue<{ name?: string }>('GEN.HOSPITAL_PROFILE', null);
    const cols = width === '58mm' ? 32 : 42;
    const hr = '-'.repeat(cols);

    const job = await this.logPrintJob({
      documentType: 'requisition',
      documentId: requisitionId,
      documentNumber: req.document_number as string,
      format: width === '58mm' ? 'THERMAL_58MM' : 'THERMAL_80MM',
      actor,
    });

    const linesOut: string[] = [];
    linesOut.push((hospitalProfile?.name || 'GENERAL TEACHING HOSPITAL').toUpperCase());
    if (job.isDuplicate) {
      linesOut.push(`*** DUPLICATE COPY #${job.copyNumber} ***`);
    }
    linesOut.push(`PHARMACY ORDER ${req.document_number} [${req.status}]`);
    linesOut.push(`From: ${req.requesting_location_name}`);
    linesOut.push(`To:   ${req.supplying_location_name}`);
    linesOut.push(`Priority: ${req.priority}`);
    linesOut.push(`Date: ${new Date(req.created_at as string).toLocaleString()}`);
    linesOut.push(`By: ${req.created_by_name}`);
    linesOut.push(hr);

    for (const line of req.lines as any[]) {
      linesOut.push(`${line.brand_name} ${line.strength || ''} (${line.dosage_form_name})`);
      linesOut.push(
        `  Req: ${Number(line.requested_qty_base)}  App: ${Number(line.approved_qty_base)}  Iss: ${Number(line.issued_qty_base)}`,
      );
    }

    linesOut.push(hr);
    linesOut.push('Picked by:   __________________');
    linesOut.push('Issued by:   __________________');
    linesOut.push('Received by: __________________');
    linesOut.push(`BARCODE: *${req.document_number}*`);

    const plainText = linesOut.join('\n');
    // Minimal ESC/POS payload (ESC @ init + text + feed + partial cut GS V 1)
    const escPosBuffer = Buffer.concat([
      Buffer.from([0x1b, 0x40]),
      Buffer.from(`${plainText}\n\n\n`, 'utf8'),
      Buffer.from([0x1d, 0x56, 0x01]),
    ]);

    return {
      ...job,
      width,
      documentNumber: req.document_number,
      plainText,
      escPosBase64: escPosBuffer.toString('base64'),
    };
  }

  async printInternalInvoiceA4(invoiceId: string, actor: LedgerActor) {
    const inv = await this.ordering.getInternalInvoice(invoiceId);
    if (!inv) throw new NotFoundException('Internal invoice not found.');

    const hospitalProfile = await this.config.getValue<{ name?: string; address?: string }>(
      'GEN.HOSPITAL_PROFILE',
      null,
    );
    const job = await this.logPrintJob({
      documentType: 'internal_invoice',
      documentId: invoiceId,
      documentNumber: inv.invoice_number as string,
      format: 'A4',
      actor,
    });

    const rowsHtml = (inv.lines as any[])
      .map(
        (l) => `<tr>
          <td>${l.brand_name} ${l.strength || ''} (${l.sku})</td>
          <td>${l.lot_number}</td>
          <td>${l.expiry_date ? String(l.expiry_date).slice(0, 10) : '—'}</td>
          <td style="text-align:right">${Number(l.qty_base)}</td>
          <td style="text-align:right">${Number(l.unit_price).toFixed(2)}</td>
          <td style="text-align:right">${Number(l.line_amount).toFixed(2)}</td>
        </tr>`,
      )
      .join('');

    const html = `<!doctype html>
<html><head><meta charset="utf-8"><title>Internal Invoice ${inv.invoice_number}</title>
<style>
  body { font-family: Inter, Arial, sans-serif; color: #111827; padding: 24px; font-size: 14px; }
  h1 { margin: 0 0 4px 0; font-size: 20px; }
  .dup { border: 2px solid #B91C1C; color: #B91C1C; padding: 4px 10px; font-weight: 700; display: inline-block; margin-bottom: 10px; }
  table { width: 100%; border-collapse: collapse; margin-top: 16px; }
  th, td { border: 1px solid #6B7280; padding: 8px; }
  th { background: #EEF2F6; text-align: left; }
</style></head><body>
  <h1>${hospitalProfile?.name || 'General Teaching Hospital'} — INTERNAL TRANSFER INVOICE</h1>
  ${job.isDuplicate ? `<div class="dup">DUPLICATE COPY #${job.copyNumber}</div>` : ''}
  <p><strong>Invoice No:</strong> ${inv.invoice_number} | <strong>Date:</strong> ${new Date(inv.issued_at as string).toLocaleDateString()} | <strong>Order Ref:</strong> ${inv.order_reference}</p>
  <p><strong>From:</strong> ${inv.from_location_name} &nbsp;→&nbsp; <strong>To:</strong> ${inv.to_location_name} | <strong>Valuation Basis:</strong> ${inv.price_basis}</p>
  <table>
    <thead><tr><th>Product</th><th>Batch</th><th>Expiry</th><th>Qty (Base)</th><th>Unit Price</th><th>Amount</th></tr></thead>
    <tbody>${rowsHtml}</tbody>
    <tfoot><tr><th colspan="5" style="text-align:right">TOTAL</th><th style="text-align:right">${Number(inv.total_amount).toFixed(2)}</th></tr></tfoot>
  </table>
  <p style="margin-top:32px">Prepared by: _______________________ &nbsp;&nbsp; Verified by: _______________________ &nbsp;&nbsp; Received by: _______________________</p>
</body></html>`;

    return { ...job, documentNumber: inv.invoice_number, html };
  }

  /**
   * Renders a Payment Receipt on 80mm (42 cols) or 58mm (32 cols) matching Spec Page 9.
   * Reprints are stamped DUPLICATE and audited without modifying or repeating the sale.
   */
  async printPaymentReceipt(saleId: string, actor: LedgerActor, widthOverride?: '80mm' | '58mm') {
    const sale = await this.pos.getSale(saleId);
    if (!sale) throw new NotFoundException('Sale not found.');

    const width =
      widthOverride ||
      (await this.config.getValue<'80mm' | '58mm'>('PRINT.THERMAL_WIDTH', sale.location_id));
    const hospitalProfile = await this.config.getValue<{ name?: string; footerText?: string }>(
      'GEN.HOSPITAL_PROFILE',
      null,
    );
    const currency = await this.config.getValue<{ code?: string }>('GEN.CURRENCY', null);
    const cols = width === '58mm' ? 32 : 42;
    const hr = '-'.repeat(cols);

    const job = await this.logPrintJob({
      documentType: 'sale_receipt',
      documentId: saleId,
      documentNumber: sale.receipt_number,
      format: width === '58mm' ? 'THERMAL_58MM' : 'THERMAL_80MM',
      actor,
    });

    const linesOut: string[] = [];
    linesOut.push((hospitalProfile?.name || 'GENERAL TEACHING HOSPITAL').toUpperCase());
    linesOut.push(`${sale.unit_name} - ${sale.location_name}`);
    if (job.isDuplicate) {
      linesOut.push(`*** DUPLICATE RECEIPT #${job.copyNumber} ***`);
    }
    linesOut.push(hr);
    linesOut.push(`RECEIPT ${sale.receipt_number}`);
    linesOut.push(`Date: ${new Date(sale.completed_at).toLocaleString()}`);
    linesOut.push(`Customer: ${sale.customer_name}${sale.customer_sex && sale.customer_sex !== 'UNSPECIFIED' ? ` (${sale.customer_sex})` : ''}`);
    linesOut.push(`Cashier: ${sale.cashier_name}`);
    linesOut.push(hr);
    linesOut.push('Item                Qty   Price    Amount');

    for (const ln of sale.lines as any[]) {
      const title = `${ln.brand_name} ${ln.strength || ''}`.slice(0, 20).padEnd(20);
      const qtyStr = String(Number(ln.quantity_sold)).padStart(3);
      const priceStr = Number(ln.unit_price).toFixed(2).padStart(7);
      const amtStr = Number(ln.line_total).toFixed(2).padStart(9);
      linesOut.push(`${title}${qtyStr} ${priceStr} ${amtStr}`);
    }

    linesOut.push(hr);
    linesOut.push(`Subtotal: ${Number(sale.subtotal).toFixed(2).padStart(cols - 10)}`);
    if (Number(sale.discount_amount) > 0) {
      linesOut.push(`Discount: -${Number(sale.discount_amount).toFixed(2).padStart(cols - 11)}`);
    }
    linesOut.push(
      `TOTAL ${currency?.code || 'NGN'}: ${Number(sale.total_amount).toFixed(2).padStart(cols - 11)}`,
    );
    for (const p of sale.payments as any[]) {
      linesOut.push(
        `Paid (${p.method}${p.external_reference ? ' ' + p.external_reference : ''}): ${Number(p.amount).toFixed(2)}`,
      );
    }
    linesOut.push(`Change: ${Number(sale.change_amount).toFixed(2).padStart(cols - 8)}`);
    linesOut.push(`Balance due: ${Number(sale.balance_due).toFixed(2).padStart(cols - 13)}`);
    linesOut.push(hr);
    linesOut.push(hospitalProfile?.footerText || 'Thank you. Subject to hospital return policy.');
    linesOut.push(`BARCODE: *${sale.receipt_number}*`);

    const plainText = linesOut.join('\n');
    const escPosBuffer = Buffer.concat([
      Buffer.from([0x1b, 0x40]),
      Buffer.from(`${plainText}\n\n\n`, 'utf8'),
      Buffer.from([0x1d, 0x56, 0x01]),
    ]);

    return {
      ...job,
      width,
      receiptNumber: sale.receipt_number,
      plainText,
      escPosBase64: escPosBuffer.toString('base64'),
    };
  }

  /**
   * Generates printable Dispensing Labels (Spec Section 9):
   * Patient, medicine, strength, directions, quantity, batch, expiry, date.
   */
  async printDispensingLabels(dispenseId: string, actor: LedgerActor) {
    const dRes = await this.db.query<any>(
      `SELECT d.*, pt.mrn, pt.full_name AS patient_name, l.name AS location_name, u.full_name AS dispensed_by_name
       FROM dispenses d
       JOIN patients pt ON pt.id = d.patient_id
       JOIN locations l ON l.id = d.location_id
       JOIN users u ON u.id = d.dispensed_by
       WHERE d.id = $1`,
      [dispenseId],
    );
    const disp = dRes.rows[0];
    if (!disp) throw new NotFoundException('Dispense record not found.');

    const linesRes = await this.db.query<any>(
      `SELECT dl.*, p.brand_name, p.strength, b.lot_number, b.expiry_date
       FROM dispense_lines dl
       JOIN products p ON p.id = dl.product_id
       JOIN batches b ON b.id = dl.batch_id
       WHERE dl.dispense_id = $1`,
      [dispenseId],
    );

    const hospitalProfile = await this.config.getValue<{ name?: string }>('GEN.HOSPITAL_PROFILE', null);
    const job = await this.logPrintJob({
      documentType: 'dispensing_label',
      documentId: dispenseId,
      documentNumber: disp.dispense_number,
      format: 'LABEL',
      actor,
    });

    const labels = linesRes.rows.map((ln) => {
      const exp = ln.expiry_date ? String(ln.expiry_date).slice(0, 10) : 'N/A';
      const dateStr = new Date(disp.dispensed_at).toISOString().slice(0, 10);
      const text = [
        (hospitalProfile?.name || 'GENERAL TEACHING HOSPITAL').toUpperCase(),
        `${disp.location_name}${job.isDuplicate ? ` [DUPLICATE #${job.copyNumber}]` : ''}`,
        `--------------------------------`,
        `PATIENT: ${disp.patient_name} (${disp.mrn})`,
        `MEDICINE: ${ln.brand_name} ${ln.strength || ''}`.trim(),
        `QTY: ${Number(ln.quantity_base)}   BATCH: ${ln.lot_number}`,
        `EXPIRY: ${exp}   DATE: ${dateStr}`,
        `DIRECTIONS: ${ln.directions || 'Take as directed'}`,
        `DISPENSED BY: ${disp.dispensed_by_name}`,
        `KEEP OUT OF REACH OF CHILDREN`,
      ].join('\n');
      return {
        productName: `${ln.brand_name} ${ln.strength || ''}`.trim(),
        lotNumber: ln.lot_number,
        expiryDate: exp,
        quantityBase: Number(ln.quantity_base),
        directions: ln.directions || 'Take as directed',
        plainText: text,
      };
    });

    return {
      ...job,
      dispenseNumber: disp.dispense_number,
      patientName: disp.patient_name,
      mrn: disp.mrn,
      labels,
      plainText: labels.map((l) => l.plainText).join('\n\n================================\n\n'),
    };
  }
}
