import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { dec, formatMoney, formatQty, mulDec } from '@pharmacy/shared';
import { DatabaseService } from '../database/database.service';
import { DbClient } from '../database/db.interface';
import { AuditService } from '../audit/audit.service';
import { ConfigService } from '../config/config.service';
import { SegregationOfDutiesService } from '../identity/segregation.service';
import { LedgerActor } from '../ledger/ledger.service';
import { uuid } from '../common/crypto';

@Injectable()
export class PricingService {
  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
    private readonly config: ConfigService,
    private readonly sod: SegregationOfDutiesService,
  ) {}

  /**
   * Resolves the supplying Pharmacy Unit responsible for setting selling prices
   * for a given location (UD-04, UD-06, UD-09).
   */
  async resolvePricingUnit(locationId: string, tx?: DbClient): Promise<{ id: string; code: string; name: string }> {
    const client = tx ?? this.db;
    const res = await client.query<{ id: string; code: string; name: string; type: string; parent_id: string | null }>(
      'SELECT id, code, name, type, parent_id FROM locations WHERE id = $1',
      [locationId],
    );
    const loc = res.rows[0];
    if (!loc) throw new NotFoundException('Location not found.');
    if (loc.type === 'UNIT') return { id: loc.id, code: loc.code, name: loc.name };
    if (loc.type === 'DISPENSARY' && loc.parent_id) {
      const parentRes = await client.query<{ id: string; code: string; name: string }>(
        'SELECT id, code, name FROM locations WHERE id = $1',
        [loc.parent_id],
      );
      if (parentRes.rows[0]) return parentRes.rows[0];
    }
    return { id: loc.id, code: loc.code, name: loc.name };
  }

  /**
   * Proposes or activates a unit dispensary price (UD-04, UD-08, UD-10).
   */
  async setUnitPrice(input: {
    unitId: string;
    productId: string;
    packId?: string | null;
    unitPrice: string | number;
    packPrice?: string | number | null;
    reason: string;
    actor: LedgerActor;
  }) {
    const unitPrice = dec(input.unitPrice);
    if (unitPrice.lt(0)) throw new BadRequestException('Selling price cannot be negative.');
    if (!input.reason || input.reason.trim().length < 3) {
      throw new BadRequestException('A reason is required when setting or changing a price.');
    }

    const priceId = uuid();
    await this.db.transaction(async (tx) => {
      const locRes = await tx.query<{ id: string; type: string; name: string }>(
        'SELECT id, type, name FROM locations WHERE id = $1',
        [input.unitId],
      );
      const unitLoc = locRes.rows[0];
      if (!unitLoc || unitLoc.type !== 'UNIT') {
        throw new BadRequestException(
          'Dispensary selling prices can only be set at a Pharmacy Unit (not directly at a dispensary).',
        );
      }

      // Compute reference unit cost from latest batch/balance
      const costRes = await tx.query<{ avg_cost: string | null }>(
        `SELECT COALESCE(
           (SELECT AVG(avg_unit_cost) FROM stock_balance WHERE product_id = $1 AND quantity_base > 0),
           (SELECT unit_cost FROM batches WHERE product_id = $1 ORDER BY created_at DESC LIMIT 1),
           0
         )::numeric(14,4)::text AS avg_cost`,
        [input.productId],
      );
      const refCost = dec(costRes.rows[0]?.avg_cost ?? '0');

      const belowCostPolicy = await this.config.getValue<'ALLOW' | 'WARN' | 'BLOCK'>(
        'PRICE.BELOW_COST',
        null,
        tx,
      );
      const isBelowCost = refCost.gt(0) && unitPrice.lt(refCost);
      if (isBelowCost && belowCostPolicy === 'BLOCK') {
        throw new BadRequestException(
          `Unit price ${formatMoney(unitPrice)} is below reference cost ${formatMoney(refCost)} and blocked by PRICE.BELOW_COST policy.`,
        );
      }

      let packPriceVal: string | null = null;
      if (input.packPrice !== undefined && input.packPrice !== null) {
        packPriceVal = formatMoney(input.packPrice);
      } else if (input.packId) {
        const pk = await tx.query<{ units_per_pack: string }>(
          'SELECT units_per_pack FROM product_packs WHERE id = $1 AND product_id = $2',
          [input.packId, input.productId],
        );
        if (!pk.rows[0]) throw new BadRequestException('Invalid packId for product.');
        packPriceVal = formatMoney(mulDec(unitPrice, pk.rows[0].units_per_pack));
      }

      const approvalRequired = await this.config.getValue<boolean>(
        'PRICE.CHANGE_APPROVAL',
        null,
        tx,
      );

      const verRes = await tx.query<{ max_ver: number | null }>(
        `SELECT MAX(version_number) AS max_ver FROM price_versions
         WHERE unit_id = $1 AND product_id = $2
           AND (($3::uuid IS NULL AND pack_id IS NULL) OR pack_id = $3::uuid)`,
        [input.unitId, input.productId, input.packId ?? null],
      );
      const nextVer = Number(verRes.rows[0]?.max_ver ?? 0) + 1;

      const status = approvalRequired ? 'PENDING_APPROVAL' : 'ACTIVE';

      if (status === 'ACTIVE') {
        await tx.query(
          `UPDATE price_versions
           SET status = 'SUPERSEDED', effective_to = NOW()
           WHERE unit_id = $1 AND product_id = $2
             AND (($3::uuid IS NULL AND pack_id IS NULL) OR pack_id = $3::uuid)
             AND status = 'ACTIVE'`,
          [input.unitId, input.productId, input.packId ?? null],
        );
      }

      await tx.query(
        `INSERT INTO price_versions (
          id, unit_id, product_id, pack_id, pack_price, unit_price, version_number,
          status, below_cost_warning, reference_cost, set_by, approved_by, approved_at, reason
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
        [
          priceId,
          input.unitId,
          input.productId,
          input.packId ?? null,
          packPriceVal,
          formatMoney(unitPrice),
          nextVer,
          status,
          isBelowCost,
          formatQty(refCost),
          input.actor.userId,
          status === 'ACTIVE' ? input.actor.userId : null,
          status === 'ACTIVE' ? new Date().toISOString() : null,
          input.reason.trim(),
        ],
      );

      await this.audit.record(
        {
          actorUserId: input.actor.userId,
          actorUsername: input.actor.username,
          actorRoles: input.actor.roles,
          locationId: input.unitId,
          action: status === 'ACTIVE' ? 'UNIT_PRICE_ACTIVATED' : 'UNIT_PRICE_PROPOSED',
          entityType: 'price_version',
          entityId: priceId,
          outcome: 'SUCCESS',
          ipAddress: input.actor.ipAddress,
          metadata: {
            productId: input.productId,
            unitPrice: formatMoney(unitPrice),
            packPrice: packPriceVal,
            versionNumber: nextVer,
            belowCostWarning: isBelowCost,
            reason: input.reason.trim(),
          },
        },
        tx,
      );
    });

    return this.getPriceVersion(priceId);
  }

  async approvePriceChange(input: {
    priceVersionId: string;
    reject?: boolean;
    reason?: string;
    actor: LedgerActor;
  }) {
    const pv = await this.getPriceVersion(input.priceVersionId);
    if (!pv) throw new NotFoundException('Price version not found.');
    if (pv.status !== 'PENDING_APPROVAL') {
      throw new ConflictException(`Price version is already ${pv.status}.`);
    }

    await this.sod.assertDistinctActor({
      action: 'PRICE_APPROVE',
      entityType: 'price_version',
      entityId: input.priceVersionId,
      creatorUserId: pv.set_by as string,
      approverUserId: input.actor.userId,
      approverUsername: input.actor.username,
      approverRoles: input.actor.roles,
      locationId: pv.unit_id as string,
      ipAddress: input.actor.ipAddress,
    });

    await this.db.transaction(async (tx) => {
      if (input.reject) {
        await tx.query(
          `UPDATE price_versions SET status = 'REJECTED', approved_by = $1, approved_at = NOW() WHERE id = $2`,
          [input.actor.userId, input.priceVersionId],
        );
      } else {
        await tx.query(
          `UPDATE price_versions
           SET status = 'SUPERSEDED', effective_to = NOW()
           WHERE unit_id = $1 AND product_id = $2
             AND (($3::uuid IS NULL AND pack_id IS NULL) OR pack_id = $3::uuid)
             AND status = 'ACTIVE'`,
          [pv.unit_id, pv.product_id, pv.pack_id ?? null],
        );
        await tx.query(
          `UPDATE price_versions
           SET status = 'ACTIVE', effective_from = NOW(), approved_by = $1, approved_at = NOW()
           WHERE id = $2`,
          [input.actor.userId, input.priceVersionId],
        );
      }

      await this.audit.record(
        {
          actorUserId: input.actor.userId,
          actorUsername: input.actor.username,
          actorRoles: input.actor.roles,
          locationId: pv.unit_id as string,
          action: input.reject ? 'UNIT_PRICE_REJECTED' : 'UNIT_PRICE_APPROVED',
          entityType: 'price_version',
          entityId: input.priceVersionId,
          outcome: 'SUCCESS',
          ipAddress: input.actor.ipAddress,
          metadata: { reason: input.reason || '' },
        },
        tx,
      );
    });

    return this.getPriceVersion(input.priceVersionId);
  }

  /**
   * Resolves authoritative active selling price for a dispensary POS sale (UD-06, UD-07, UD-09).
   */
  async resolveSellingPrice(
    input: {
      locationId: string;
      productId: string;
      packId?: string | null;
      payerCode?: string | null;
    },
    tx?: DbClient,
  ) {
    const client = tx ?? this.db;
    const unit = await this.resolvePricingUnit(input.locationId, tx);

    // Optional insurance payer tariff override (PRICE.PAYER_TARIFF_OVERRIDE)
    if (input.payerCode) {
      const tariffOverride = await this.config.getValue<boolean>(
        'PRICE.PAYER_TARIFF_OVERRIDE',
        null,
        tx,
      );
      if (tariffOverride) {
        const tRes = await client.query<{ id: string; unit_price: string; pack_price: string | null }>(
          `SELECT id, unit_price, pack_price FROM payer_tariffs
           WHERE payer_code = $1 AND product_id = $2 AND is_active = TRUE
           ORDER BY effective_from DESC LIMIT 1`,
          [input.payerCode, input.productId],
        );
        if (tRes.rows[0]) {
          return {
            unitId: unit.id,
            priceVersionId: null as string | null,
            unitPrice: formatMoney(tRes.rows[0].unit_price),
            packPrice: tRes.rows[0].pack_price ? formatMoney(tRes.rows[0].pack_price) : null,
            source: 'PAYER_TARIFF' as const,
            versionTag: `TARIFF-${input.payerCode}`,
          };
        }
      }
    }

    // Active unit price (try exact pack match first, then base-unit price)
    const pvRes = await client.query<{
      id: string;
      unit_price: string;
      pack_price: string | null;
      version_number: number;
      pack_id: string | null;
    }>(
      `SELECT id, unit_price, pack_price, version_number, pack_id
       FROM price_versions
       WHERE unit_id = $1 AND product_id = $2 AND status = 'ACTIVE'
         AND (pack_id = $3::uuid OR pack_id IS NULL)
       ORDER BY (CASE WHEN pack_id = $3::uuid THEN 0 ELSE 1 END) ASC
       LIMIT 1`,
      [unit.id, input.productId, input.packId ?? null],
    );

    const active = pvRes.rows[0];
    if (!active) {
      throw new BadRequestException(
        `No active selling price is configured for this product under ${unit.name} (${unit.code}). Contact the Unit Head of ${unit.name} to set and get an approved price before selling.`,
      );
    }

    return {
      unitId: unit.id,
      priceVersionId: active.id,
      unitPrice: formatMoney(active.unit_price),
      packPrice: active.pack_price ? formatMoney(active.pack_price) : null,
      source: 'UNIT_PRICE_LIST' as const,
      versionTag: `${unit.code}-v${active.version_number}`,
    };
  }

  async getPriceVersion(id: string): Promise<Record<string, any> | null> {
    const res = await this.db.query(
      `SELECT pv.*, l.name AS unit_name, l.code AS unit_code,
              p.sku, p.brand_name, p.strength, p.base_unit,
              u.full_name AS set_by_name, au.full_name AS approved_by_name
       FROM price_versions pv
       JOIN locations l ON l.id = pv.unit_id
       JOIN products p ON p.id = pv.product_id
       JOIN users u ON u.id = pv.set_by
       LEFT JOIN users au ON au.id = pv.approved_by
       WHERE pv.id = $1`,
      [id],
    );
    return (res.rows[0] as Record<string, any>) ?? null;
  }

  async listPrices(filters: { unitId?: string; status?: string; belowCostOnly?: boolean }) {
    const clauses: string[] = [];
    const params: unknown[] = [];
    if (filters.unitId) {
      params.push(filters.unitId);
      clauses.push(`pv.unit_id = $${params.length}`);
    }
    if (filters.status) {
      params.push(filters.status);
      clauses.push(`pv.status = $${params.length}`);
    }
    if (filters.belowCostOnly) {
      clauses.push('pv.below_cost_warning = TRUE');
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const res = await this.db.query(
      `SELECT pv.*, l.name AS unit_name, l.code AS unit_code,
              p.sku, p.brand_name, p.strength, p.base_unit,
              u.full_name AS set_by_name, au.full_name AS approved_by_name
       FROM price_versions pv
       JOIN locations l ON l.id = pv.unit_id
       JOIN products p ON p.id = pv.product_id
       JOIN users u ON u.id = pv.set_by
       LEFT JOIN users au ON au.id = pv.approved_by
       ${where}
       ORDER BY pv.created_at DESC LIMIT 200`,
      params,
    );
    return res.rows;
  }
}
