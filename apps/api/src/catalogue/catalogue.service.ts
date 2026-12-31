import {
  Injectable,
  BadRequestException,
  NotFoundException,
  OnModuleInit,
} from '@nestjs/common';
import { dec, formatQty } from '@pharmacy/shared';
import { DatabaseService } from '../database/database.service';
import { AuditService } from '../audit/audit.service';
import { ConfigService } from '../config/config.service';
import { uuid } from '../common/crypto';

export type ControlClass = 'OTC' | 'PRESCRIPTION_ONLY' | 'CONTROLLED';

export interface CatalogueActor {
  userId: string;
  username: string;
  roles: string[];
  ipAddress?: string;
}

@Injectable()
export class CatalogueService implements OnModuleInit {
  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
    private readonly config: ConfigService,
  ) {}

  async onModuleInit(): Promise<void> {
    await this.db.init();
    await this.seedStarterLists();
  }

  async seedStarterLists(): Promise<void> {
    const lists = await this.config.getValue<{
      categories?: string[];
      dosageForms?: string[];
    }>('GEN.CATALOGUE_LISTS', null);

    const categories = lists?.categories ?? [
      'Analgesics',
      'Antibiotics',
      'Antimalarials',
      'Cardiovascular',
      'IV Fluids',
      'Controlled Drugs',
      'Consumables',
    ];
    for (const name of categories) {
      const code = name.toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_|_$/g, '');
      await this.db.query(
        `INSERT INTO categories (id, code, name) VALUES ($1, $2, $3) ON CONFLICT (code) DO NOTHING`,
        [uuid(), code, name],
      );
    }

    const dosageForms: Array<{ name: string; baseUnit: string }> = [
      { name: 'Tablet', baseUnit: 'Tablet' },
      { name: 'Capsule', baseUnit: 'Capsule' },
      { name: 'Syrup', baseUnit: 'Bottle' },
      { name: 'Suspension', baseUnit: 'Bottle' },
      { name: 'Injection', baseUnit: 'Vial' },
      { name: 'Vial', baseUnit: 'Vial' },
      { name: 'Ampoule', baseUnit: 'Ampoule' },
      { name: 'Infusion', baseUnit: 'Bottle' },
      { name: 'Cream', baseUnit: 'Tube' },
      { name: 'Ointment', baseUnit: 'Tube' },
      { name: 'Drops', baseUnit: 'Bottle' },
      { name: 'Inhaler', baseUnit: 'Unit' },
    ];
    for (const df of dosageForms) {
      const code = df.name.toUpperCase().replace(/[^A-Z0-9]+/g, '_');
      await this.db.query(
        `INSERT INTO dosage_forms (id, code, name, base_unit) VALUES ($1, $2, $3, $4) ON CONFLICT (code) DO NOTHING`,
        [uuid(), code, df.name, df.baseUnit],
      );
    }
  }

  async listMetadata() {
    const [categories, dosageForms, generics] = await Promise.all([
      this.db.query('SELECT * FROM categories WHERE is_active = TRUE ORDER BY name ASC'),
      this.db.query('SELECT * FROM dosage_forms WHERE is_active = TRUE ORDER BY name ASC'),
      this.db.query('SELECT * FROM generics WHERE is_active = TRUE ORDER BY name ASC'),
    ]);
    return {
      categories: categories.rows,
      dosageForms: dosageForms.rows,
      generics: generics.rows,
    };
  }

  async createGeneric(input: {
    code: string;
    name: string;
    therapeuticClass?: string;
    actor: CatalogueActor;
  }) {
    const code = input.code.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '');
    if (code.length < 2) throw new BadRequestException('Generic code must be at least 2 characters.');
    if (!input.name.trim()) throw new BadRequestException('Generic medicine name is required.');

    const id = uuid();
    await this.db.transaction(async (tx) => {
      await tx.query(
        `INSERT INTO generics (id, code, name, therapeutic_class) VALUES ($1, $2, $3, $4)`,
        [id, code, input.name.trim(), input.therapeuticClass?.trim() || ''],
      );
      await this.audit.record(
        {
          actorUserId: input.actor.userId,
          actorUsername: input.actor.username,
          actorRoles: input.actor.roles,
          action: 'GENERIC_CREATED',
          entityType: 'generic',
          entityId: id,
          outcome: 'SUCCESS',
          ipAddress: input.actor.ipAddress,
          metadata: { code, name: input.name.trim() },
        },
        tx,
      );
    });

    const res = await this.db.query('SELECT * FROM generics WHERE id = $1', [id]);
    return res.rows[0];
  }

  async createProduct(input: {
    sku: string;
    genericId: string;
    brandName: string;
    strength?: string;
    dosageFormId: string;
    categoryId: string;
    baseUnit?: string;
    controlClass: ControlClass;
    requiresBatch?: boolean | null;
    requiresExpiry?: boolean | null;
    manufacturer?: string;
    initialPack?: { packName: string; unitsPerPack: number | string; barcode?: string };
    baseBarcode?: string;
    actor: CatalogueActor;
  }) {
    const sku = input.sku.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '');
    if (sku.length < 2) throw new BadRequestException('Product SKU must be at least 2 characters.');
    if (!input.brandName.trim()) throw new BadRequestException('Brand name is required.');
    if (!['OTC', 'PRESCRIPTION_ONLY', 'CONTROLLED'].includes(input.controlClass)) {
      throw new BadRequestException('Invalid controlClass.');
    }

    const dfRes = await this.db.query<{ id: string; base_unit: string }>(
      'SELECT id, base_unit FROM dosage_forms WHERE id = $1',
      [input.dosageFormId],
    );
    const df = dfRes.rows[0];
    if (!df) throw new BadRequestException('Invalid dosageFormId.');

    const baseUnit = input.baseUnit?.trim() || df.base_unit;
    const productId = uuid();

    await this.db.transaction(async (tx) => {
      await tx.query(
        `INSERT INTO products (
          id, sku, generic_id, brand_name, strength, dosage_form_id, category_id,
          base_unit, control_class, requires_batch, requires_expiry, manufacturer, created_by
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
        [
          productId,
          sku,
          input.genericId,
          input.brandName.trim(),
          input.strength?.trim() || '',
          input.dosageFormId,
          input.categoryId,
          baseUnit,
          input.controlClass,
          input.requiresBatch ?? null,
          input.requiresExpiry ?? null,
          input.manufacturer?.trim() || '',
          input.actor.userId,
        ],
      );

      // Create base unit barcode if provided
      if (input.baseBarcode?.trim()) {
        await tx.query(
          `INSERT INTO product_barcodes (id, barcode, product_id, pack_id, is_primary)
           VALUES ($1, $2, $3, NULL, TRUE)`,
          [uuid(), input.baseBarcode.trim(), productId],
        );
      }

      // Create default pack conversion if provided
      if (input.initialPack) {
        const upp = dec(input.initialPack.unitsPerPack);
        if (upp.lte(0)) {
          throw new BadRequestException('unitsPerPack must be greater than zero.');
        }
        const packId = uuid();
        await tx.query(
          `INSERT INTO product_packs (id, product_id, pack_name, units_per_pack, version, is_default, is_active, created_by)
           VALUES ($1, $2, $3, $4, 1, TRUE, TRUE, $5)`,
          [packId, productId, input.initialPack.packName.trim(), formatQty(upp), input.actor.userId],
        );
        if (input.initialPack.barcode?.trim()) {
          await tx.query(
            `INSERT INTO product_barcodes (id, barcode, product_id, pack_id, is_primary)
             VALUES ($1, $2, $3, $4, $5)`,
            [
              uuid(),
              input.initialPack.barcode.trim(),
              productId,
              packId,
              !input.baseBarcode?.trim(),
            ],
          );
        }
      }

      await this.audit.record(
        {
          actorUserId: input.actor.userId,
          actorUsername: input.actor.username,
          actorRoles: input.actor.roles,
          action: 'PRODUCT_CREATED',
          entityType: 'product',
          entityId: productId,
          outcome: 'SUCCESS',
          ipAddress: input.actor.ipAddress,
          metadata: { sku, brandName: input.brandName.trim(), controlClass: input.controlClass },
        },
        tx,
      );
    });

    return this.getProductById(productId);
  }

  async addPackVersion(input: {
    productId: string;
    packName: string;
    unitsPerPack: number | string;
    isDefault?: boolean;
    barcode?: string;
    actor: CatalogueActor;
  }) {
    const product = await this.getProductById(input.productId);
    if (!product) throw new NotFoundException('Product not found.');

    const packPolicy = await this.config.getValue<{
      requirePositiveInteger?: boolean;
    }>('INV.PACK_CONVERSION', null);

    const upp = dec(input.unitsPerPack);
    if (upp.lte(0)) {
      throw new BadRequestException('unitsPerPack must be greater than zero.');
    }
    if (packPolicy?.requirePositiveInteger && !upp.isInteger()) {
      throw new BadRequestException(
        'Policy INV.PACK_CONVERSION requires unitsPerPack to be a positive whole integer.',
      );
    }

    const packId = uuid();
    await this.db.transaction(async (tx) => {
      const prevRes = await tx.query<{ id: string; version: number }>(
        `SELECT id, version FROM product_packs
         WHERE product_id = $1 AND LOWER(pack_name) = LOWER($2) AND is_active = TRUE
         ORDER BY version DESC LIMIT 1`,
        [input.productId, input.packName.trim()],
      );
      const prev = prevRes.rows[0];
      const nextVersion = prev ? prev.version + 1 : 1;

      if (prev) {
        await tx.query(
          `UPDATE product_packs SET is_active = FALSE, effective_to = NOW() WHERE id = $1`,
          [prev.id],
        );
      }
      if (input.isDefault) {
        await tx.query(`UPDATE product_packs SET is_default = FALSE WHERE product_id = $1`, [
          input.productId,
        ]);
      }

      await tx.query(
        `INSERT INTO product_packs (id, product_id, pack_name, units_per_pack, version, is_default, is_active, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, TRUE, $7)`,
        [
          packId,
          input.productId,
          input.packName.trim(),
          formatQty(upp),
          nextVersion,
          Boolean(input.isDefault),
          input.actor.userId,
        ],
      );

      if (input.barcode?.trim()) {
        await tx.query(
          `INSERT INTO product_barcodes (id, barcode, product_id, pack_id, is_primary)
           VALUES ($1, $2, $3, $4, FALSE)`,
          [uuid(), input.barcode.trim(), input.productId, packId],
        );
      }

      await this.audit.record(
        {
          actorUserId: input.actor.userId,
          actorUsername: input.actor.username,
          actorRoles: input.actor.roles,
          action: 'PRODUCT_PACK_VERSIONED',
          entityType: 'product_pack',
          entityId: packId,
          outcome: 'SUCCESS',
          ipAddress: input.actor.ipAddress,
          metadata: {
            productId: input.productId,
            packName: input.packName.trim(),
            unitsPerPack: formatQty(upp),
            version: nextVersion,
          },
        },
        tx,
      );
    });

    return this.getProductById(input.productId);
  }

  async addBarcode(input: {
    productId: string;
    barcode: string;
    packId?: string | null;
    isPrimary?: boolean;
    actor: CatalogueActor;
  }) {
    const code = input.barcode.trim();
    if (!code) throw new BadRequestException('Barcode value is required.');
    const id = uuid();
    await this.db.transaction(async (tx) => {
      await tx.query(
        `INSERT INTO product_barcodes (id, barcode, product_id, pack_id, is_primary)
         VALUES ($1, $2, $3, $4, $5)`,
        [id, code, input.productId, input.packId ?? null, Boolean(input.isPrimary)],
      );
      await this.audit.record(
        {
          actorUserId: input.actor.userId,
          actorUsername: input.actor.username,
          actorRoles: input.actor.roles,
          action: 'PRODUCT_BARCODE_ADDED',
          entityType: 'product',
          entityId: input.productId,
          outcome: 'SUCCESS',
          ipAddress: input.actor.ipAddress,
          metadata: { barcode: code, packId: input.packId ?? null },
        },
        tx,
      );
    });
    return this.getProductById(input.productId);
  }

  async setLocationLevels(input: {
    productId: string;
    locationId: string;
    minQtyBase: number | string;
    maxQtyBase: number | string;
    parQtyBase: number | string;
    reorderPointBase: number | string;
    leadTimeDays?: number;
    actor: CatalogueActor;
  }) {
    await this.db.transaction(async (tx) => {
      await tx.query(
        `INSERT INTO product_location_levels (
          id, product_id, location_id, min_qty_base, max_qty_base, par_qty_base, reorder_point_base, lead_time_days
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
        ON CONFLICT (product_id, location_id) DO UPDATE SET
          min_qty_base = EXCLUDED.min_qty_base,
          max_qty_base = EXCLUDED.max_qty_base,
          par_qty_base = EXCLUDED.par_qty_base,
          reorder_point_base = EXCLUDED.reorder_point_base,
          lead_time_days = EXCLUDED.lead_time_days,
          updated_at = NOW()`,
        [
          uuid(),
          input.productId,
          input.locationId,
          formatQty(input.minQtyBase),
          formatQty(input.maxQtyBase),
          formatQty(input.parQtyBase),
          formatQty(input.reorderPointBase),
          input.leadTimeDays ?? 7,
        ],
      );
      await this.audit.record(
        {
          actorUserId: input.actor.userId,
          actorUsername: input.actor.username,
          actorRoles: input.actor.roles,
          locationId: input.locationId,
          action: 'PRODUCT_LEVELS_UPDATED',
          entityType: 'product',
          entityId: input.productId,
          outcome: 'SUCCESS',
          ipAddress: input.actor.ipAddress,
          metadata: {
            minQtyBase: input.minQtyBase,
            maxQtyBase: input.maxQtyBase,
            parQtyBase: input.parQtyBase,
            reorderPointBase: input.reorderPointBase,
          },
        },
        tx,
      );
    });
    return this.getProductById(input.productId);
  }

  async getProductById(productId: string) {
    const prodRes = await this.db.query(
      `SELECT p.*, g.name AS generic_name, g.code AS generic_code,
              df.name AS dosage_form_name, c.name AS category_name
       FROM products p
       JOIN generics g ON g.id = p.generic_id
       JOIN dosage_forms df ON df.id = p.dosage_form_id
       JOIN categories c ON c.id = p.category_id
       WHERE p.id = $1`,
      [productId],
    );
    const prod = prodRes.rows[0];
    if (!prod) return null;

    const [packs, barcodes, levels] = await Promise.all([
      this.db.query(
        'SELECT * FROM product_packs WHERE product_id = $1 ORDER BY is_active DESC, is_default DESC, version DESC',
        [productId],
      ),
      this.db.query(
        `SELECT pb.*, pp.pack_name, pp.units_per_pack
         FROM product_barcodes pb
         LEFT JOIN product_packs pp ON pp.id = pb.pack_id
         WHERE pb.product_id = $1
         ORDER BY pb.is_primary DESC, pb.barcode ASC`,
        [productId],
      ),
      this.db.query(
        `SELECT pll.*, l.name AS location_name, l.code AS location_code
         FROM product_location_levels pll
         JOIN locations l ON l.id = pll.location_id
         WHERE pll.product_id = $1`,
        [productId],
      ),
    ]);

    return {
      ...prod,
      packs: packs.rows,
      barcodes: barcodes.rows,
      locationLevels: levels.rows,
    };
  }

  async lookupBarcode(barcode: string) {
    const res = await this.db.query<{ product_id: string; pack_id: string | null }>(
      'SELECT product_id, pack_id FROM product_barcodes WHERE barcode = $1',
      [barcode.trim()],
    );
    const match = res.rows[0];
    if (!match) return null;
    const product = await this.getProductById(match.product_id);
    return {
      barcode: barcode.trim(),
      matchedPackId: match.pack_id,
      product,
    };
  }

  async searchProducts(query?: string, limit = 50) {
    const q = query?.trim() || '';
    const safeLimit = Math.min(Math.max(limit, 1), 200);
    let rows;
    if (!q) {
      rows = await this.db.query<{ id: string }>(
        'SELECT id FROM products WHERE is_active = TRUE ORDER BY brand_name ASC LIMIT $1',
        [safeLimit],
      );
    } else {
      const like = `%${q.toLowerCase()}%`;
      rows = await this.db.query<{ id: string }>(
        `SELECT DISTINCT p.id, p.brand_name
         FROM products p
         JOIN generics g ON g.id = p.generic_id
         LEFT JOIN product_barcodes pb ON pb.product_id = p.id
         WHERE p.is_active = TRUE
           AND (
             LOWER(p.brand_name) LIKE $1
             OR LOWER(g.name) LIKE $1
             OR LOWER(p.sku) LIKE $1
             OR LOWER(COALESCE(pb.barcode, '')) = $2
           )
         ORDER BY p.brand_name ASC
         LIMIT $3`,
        [like, q.toLowerCase(), safeLimit],
      );
    }

    const out = [];
    for (const r of rows.rows) {
      const prod = await this.getProductById(r.id);
      if (prod) out.push(prod);
    }
    return out;
  }
}
