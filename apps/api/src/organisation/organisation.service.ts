import { Injectable, BadRequestException, NotFoundException } from '@nestjs/common';
import { LocationType, PHYSICAL_LOCATION_TYPES, VIRTUAL_LOCATION_TYPES } from '@pharmacy/shared';
import { DatabaseService } from '../database/database.service';
import { AuditService } from '../audit/audit.service';
import { ConfigService } from '../config/config.service';
import { uuid } from '../common/crypto';

export interface LocationRow {
  id: string;
  hospital_id: string;
  code: string;
  name: string;
  type: LocationType;
  parent_id: string | null;
  is_virtual: boolean;
  is_active: boolean;
  building: string;
  phone: string;
  licence_number: string;
  created_at: string;
  updated_at: string;
  [column: string]: unknown;
}

@Injectable()
export class OrganisationService {
  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
    private readonly config: ConfigService,
  ) {}

  async getHospital() {
    const res = await this.db.query('SELECT * FROM hospitals ORDER BY created_at ASC LIMIT 1');
    return res.rows[0] ?? null;
  }

  async listLocations(includeVirtual = false) {
    const where = includeVirtual ? '' : 'WHERE l.is_virtual = FALSE';
    const res = await this.db.query(
      `SELECT l.*, p.name AS parent_name, p.code AS parent_code
       FROM locations l
       LEFT JOIN locations p ON p.id = l.parent_id
       ${where}
       ORDER BY l.is_virtual ASC,
                CASE l.type
                  WHEN 'HOSPITAL' THEN 1
                  WHEN 'MAIN_STORE' THEN 2
                  WHEN 'UNIT' THEN 3
                  WHEN 'DISPENSARY' THEN 4
                  WHEN 'WARD' THEN 5
                  ELSE 6
                END,
                l.name ASC`,
    );
    return res.rows;
  }

  async getLocationById(id: string): Promise<LocationRow | null> {
    const res = await this.db.query<LocationRow>('SELECT * FROM locations WHERE id = $1', [id]);
    return res.rows[0] ?? null;
  }

  async getLocationByCode(code: string): Promise<LocationRow | null> {
    const res = await this.db.query<LocationRow>('SELECT * FROM locations WHERE code = $1', [
      code.trim().toUpperCase(),
    ]);
    return res.rows[0] ?? null;
  }

  async createLocation(input: {
    code: string;
    name: string;
    type: LocationType;
    parentId?: string | null;
    building?: string;
    phone?: string;
    licenceNumber?: string;
    actor: { userId: string; username: string; roles: string[]; ipAddress?: string };
  }) {
    if (!PHYSICAL_LOCATION_TYPES.includes(input.type)) {
      throw new BadRequestException(
        `Invalid physical location type '${input.type}'. Must be one of: ${PHYSICAL_LOCATION_TYPES.join(', ')}.`,
      );
    }

    const hospital = await this.getHospital();
    if (!hospital) {
      throw new BadRequestException('Hospital profile must be initialised before creating locations.');
    }

    const code = input.code.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '');
    if (code.length < 2) {
      throw new BadRequestException('Location code must be at least 2 alphanumeric characters.');
    }

    // Enforce parent-child hierarchy rules from Spec UD-01
    if (input.type === 'DISPENSARY') {
      if (!input.parentId) {
        throw new BadRequestException('A Dispensary must belong to a parent Unit.');
      }
      const parent = await this.getLocationById(input.parentId);
      if (!parent || parent.type !== 'UNIT') {
        throw new BadRequestException('A Dispensary parent must be an active Pharmacy Unit.');
      }
    } else if (input.parentId) {
      const parent = await this.getLocationById(input.parentId);
      if (!parent || parent.is_virtual) {
        throw new BadRequestException('Invalid parent location.');
      }
    }

    const id = uuid();
    await this.db.transaction(async (tx) => {
      await tx.query(
        `INSERT INTO locations (id, hospital_id, code, name, type, parent_id, is_virtual, is_active, building, phone, licence_number)
         VALUES ($1, $2, $3, $4, $5, $6, FALSE, TRUE, $7, $8, $9)`,
        [
          id,
          hospital.id,
          code,
          input.name.trim(),
          input.type,
          input.parentId ?? null,
          input.building?.trim() || '',
          input.phone?.trim() || '',
          input.licenceNumber?.trim() || '',
        ],
      );

      await this.audit.record(
        {
          actorUserId: input.actor.userId,
          actorUsername: input.actor.username,
          actorRoles: input.actor.roles,
          locationId: id,
          action: 'LOCATION_CREATED',
          entityType: 'location',
          entityId: id,
          outcome: 'SUCCESS',
          ipAddress: input.actor.ipAddress,
          metadata: { code, name: input.name.trim(), type: input.type, parentId: input.parentId ?? null },
        },
        tx,
      );
    });

    return this.getLocationById(id);
  }

  async updateLocation(input: {
    id: string;
    name?: string;
    isActive?: boolean;
    building?: string;
    phone?: string;
    licenceNumber?: string;
    actor: { userId: string; username: string; roles: string[]; ipAddress?: string };
  }) {
    const existing = await this.getLocationById(input.id);
    if (!existing) throw new NotFoundException('Location not found.');
    if (existing.is_virtual) {
      throw new BadRequestException('Virtual ledger locations cannot be modified.');
    }

    await this.db.transaction(async (tx) => {
      await tx.query(
        `UPDATE locations
         SET name = COALESCE($1, name),
             is_active = COALESCE($2, is_active),
             building = COALESCE($3, building),
             phone = COALESCE($4, phone),
             licence_number = COALESCE($5, licence_number),
             updated_at = NOW()
         WHERE id = $6`,
        [
          input.name?.trim() ?? null,
          input.isActive ?? null,
          input.building?.trim() ?? null,
          input.phone?.trim() ?? null,
          input.licenceNumber?.trim() ?? null,
          input.id,
        ],
      );

      await this.audit.record(
        {
          actorUserId: input.actor.userId,
          actorUsername: input.actor.username,
          actorRoles: input.actor.roles,
          locationId: input.id,
          action: 'LOCATION_UPDATED',
          entityType: 'location',
          entityId: input.id,
          outcome: 'SUCCESS',
          ipAddress: input.actor.ipAddress,
          metadata: { name: input.name, isActive: input.isActive },
        },
        tx,
      );
    });

    return this.getLocationById(input.id);
  }

  /**
   * Computes allowed ordering destinations for a given requesting location,
   * strictly consulting live Configuration Engine policies (WF.WARD_ORDERING, ORD.DISPENSARY_SOURCES).
   */
  async getAllowedSupplySources(requestingLocationId: string) {
    const loc = await this.getLocationById(requestingLocationId);
    if (!loc || loc.is_virtual || !loc.is_active) {
      throw new NotFoundException('Active requesting location not found.');
    }

    if (loc.type === 'WARD') {
      const wardOrderingOn = await this.config.getValue<boolean>('WF.WARD_ORDERING', loc.id);
      if (!wardOrderingOn) {
        return {
          allowed: false,
          reason: 'Ward stock ordering is disabled by policy (WF.WARD_ORDERING = false).',
          sources: [],
        };
      }
      const units = await this.db.query<LocationRow>(
        `SELECT * FROM locations WHERE type IN ('UNIT', 'MAIN_STORE') AND is_active = TRUE ORDER BY name ASC`,
      );
      return { allowed: true, reason: null, sources: units.rows };
    }

    if (loc.type === 'DISPENSARY') {
      const sourcePolicy = await this.config.getValue<string>('ORD.DISPENSARY_SOURCES', loc.id);
      const sources: LocationRow[] = [];
      if (loc.parent_id) {
        const parent = await this.getLocationById(loc.parent_id);
        if (parent && parent.is_active) sources.push(parent);
      }
      if (sourcePolicy === 'PARENT_OR_MAIN_STORE') {
        const mainStore = await this.db.query<LocationRow>(
          `SELECT * FROM locations WHERE type = 'MAIN_STORE' AND is_active = TRUE`,
        );
        for (const ms of mainStore.rows) {
          if (!sources.some((s) => s.id === ms.id)) sources.push(ms);
        }
      }
      return { allowed: true, policy: sourcePolicy, sources };
    }

    if (loc.type === 'UNIT') {
      const mainStore = await this.db.query<LocationRow>(
        `SELECT * FROM locations WHERE type = 'MAIN_STORE' AND is_active = TRUE`,
      );
      return { allowed: true, policy: 'MAIN_STORE', sources: mainStore.rows };
    }

    return { allowed: false, reason: `Location type ${loc.type} does not submit internal stock requisitions.`, sources: [] };
  }

  async ensureVirtualLocations(hospitalId: string) {
    const virtualSpecs: Array<{ code: string; name: string; type: LocationType }> = [
      { code: 'V_SUPPLIER', name: 'External Suppliers (Virtual)', type: 'VIRTUAL_SUPPLIER' },
      { code: 'V_PATIENT', name: 'Patients & Customers (Virtual)', type: 'VIRTUAL_PATIENT' },
      { code: 'V_IN_TRANSIT', name: 'Stock In Transit (Virtual)', type: 'VIRTUAL_IN_TRANSIT' },
      { code: 'V_WASTAGE', name: 'Expiry & Damage Wastage (Virtual)', type: 'VIRTUAL_WASTAGE' },
      { code: 'V_ADJUSTMENT', name: 'Stocktake Adjustments (Virtual)', type: 'VIRTUAL_ADJUSTMENT' },
    ];
    for (const v of virtualSpecs) {
      if (!VIRTUAL_LOCATION_TYPES.includes(v.type)) continue;
      await this.db.query(
        `INSERT INTO locations (id, hospital_id, code, name, type, is_virtual, is_active)
         VALUES ($1, $2, $3, $4, $5, TRUE, TRUE)
         ON CONFLICT (code) DO NOTHING`,
        [uuid(), hospitalId, v.code, v.name, v.type],
      );
    }
  }
}
