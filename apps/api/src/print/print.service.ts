import { Injectable, NotFoundException } from '@nestjs/common';
import { DatabaseService } from '../database/database.service';
import { AuditService } from '../audit/audit.service';
import { ConfigService } from '../config/config.service';
import { OrderingService } from '../ordering/ordering.service';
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
}
