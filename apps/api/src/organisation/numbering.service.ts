import { Injectable, BadRequestException, NotFoundException } from '@nestjs/common';
import { DocumentTypeCode } from '@pharmacy/shared';
import { DatabaseService } from '../database/database.service';
import { DbClient } from '../database/db.interface';
import { ConfigService } from '../config/config.service';
import { uuid } from '../common/crypto';

interface NumberingConfig {
  pattern?: string;
  seqPadding?: number;
  resetPeriod?: 'YEARLY' | 'MONTHLY' | 'NEVER';
}

@Injectable()
export class NumberingService {
  constructor(
    private readonly db: DatabaseService,
    private readonly config: ConfigService,
  ) {}

  async nextNumber(
    docType: DocumentTypeCode,
    locationId: string | null,
    tx?: DbClient,
  ): Promise<string> {
    const cfg = await this.config.getValue<NumberingConfig>('GEN.DOC_NUMBERING', locationId, tx);
    const pattern = cfg?.pattern || '{TYPE}-{LOC}-{YEAR}-{SEQ}';
    const padding = Math.min(Math.max(Number(cfg?.seqPadding ?? 6), 3), 10);
    const resetPeriod = cfg?.resetPeriod || 'YEARLY';

    const now = new Date();
    const year = String(now.getUTCFullYear());
    const month = String(now.getUTCMonth() + 1).padStart(2, '0');
    const periodKey =
      resetPeriod === 'NEVER' ? 'ALL' : resetPeriod === 'MONTHLY' ? `${year}${month}` : year;

    const run = async (client: DbClient): Promise<string> => {
      let locCode = 'SYS';
      if (locationId) {
        const locRes = await client.query<{ code: string }>(
          'SELECT code FROM locations WHERE id = $1',
          [locationId],
        );
        if (!locRes.rows[0]) {
          throw new NotFoundException(`Location ${locationId} not found for numbering.`);
        }
        locCode = locRes.rows[0].code;
      }

      // Ensure sequence row exists then lock it atomically
      const existing = await client.query<{ id: string; next_number: string | number }>(
        `SELECT id, next_number FROM document_sequences
         WHERE doc_type = $1
           AND (($2::uuid IS NULL AND location_id IS NULL) OR location_id = $2::uuid)
           AND period_key = $3
         FOR UPDATE`,
        [docType, locationId, periodKey],
      );

      let seqValue: number;
      if (existing.rows[0]) {
        seqValue = Number(existing.rows[0].next_number);
        await client.query(
          'UPDATE document_sequences SET next_number = next_number + 1, updated_at = NOW() WHERE id = $1',
          [existing.rows[0].id],
        );
      } else {
        seqValue = 1;
        await client.query(
          `INSERT INTO document_sequences (id, doc_type, location_id, period_key, next_number)
           VALUES ($1, $2, $3, $4, 2)`,
          [uuid(), docType, locationId, periodKey],
        );
      }

      const seqStr = String(seqValue).padStart(padding, '0');
      return pattern
        .replace('{TYPE}', docType)
        .replace('{LOC}', locCode)
        .replace('{YEAR}', year)
        .replace('{MONTH}', month)
        .replace('{SEQ}', seqStr);
    };

    if (tx) return run(tx);
    return this.db.transaction(run);
  }

  async listSequences() {
    const res = await this.db.query(
      `SELECT ds.*, l.code AS location_code, l.name AS location_name
       FROM document_sequences ds
       LEFT JOIN locations l ON l.id = ds.location_id
       ORDER BY ds.doc_type ASC, ds.period_key DESC`,
    );
    return res.rows;
  }

  async previewNext(docType: DocumentTypeCode, locationId?: string | null): Promise<string> {
    if (!docType) throw new BadRequestException('docType is required.');
    const cfg = await this.config.getValue<NumberingConfig>('GEN.DOC_NUMBERING', locationId ?? null);
    const pattern = cfg?.pattern || '{TYPE}-{LOC}-{YEAR}-{SEQ}';
    const padding = Math.min(Math.max(Number(cfg?.seqPadding ?? 6), 3), 10);
    const resetPeriod = cfg?.resetPeriod || 'YEARLY';
    const now = new Date();
    const year = String(now.getUTCFullYear());
    const month = String(now.getUTCMonth() + 1).padStart(2, '0');
    const periodKey =
      resetPeriod === 'NEVER' ? 'ALL' : resetPeriod === 'MONTHLY' ? `${year}${month}` : year;

    let locCode = 'SYS';
    if (locationId) {
      const locRes = await this.db.query<{ code: string }>('SELECT code FROM locations WHERE id = $1', [
        locationId,
      ]);
      if (locRes.rows[0]) locCode = locRes.rows[0].code;
    }

    const existing = await this.db.query<{ next_number: string | number }>(
      `SELECT next_number FROM document_sequences
       WHERE doc_type = $1
         AND (($2::uuid IS NULL AND location_id IS NULL) OR location_id = $2::uuid)
         AND period_key = $3`,
      [docType, locationId ?? null, periodKey],
    );
    const seqValue = existing.rows[0] ? Number(existing.rows[0].next_number) : 1;
    const seqStr = String(seqValue).padStart(padding, '0');
    return pattern
      .replace('{TYPE}', docType)
      .replace('{LOC}', locCode)
      .replace('{YEAR}', year)
      .replace('{MONTH}', month)
      .replace('{SEQ}', seqStr);
  }
}
