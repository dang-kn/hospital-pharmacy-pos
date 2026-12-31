import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { DatabaseService } from '../database/database.service';
import { IdentityService } from '../identity/identity.service';
import { ConfigService } from '../config/config.service';
import { OrganisationService } from './organisation.service';
import { uuid } from '../common/crypto';

/**
 * Idempotent initial bootstrap seeder for hospital topology, virtual ledger locations,
 * and starter operational accounts. Never overwrites existing user or setting data.
 */
@Injectable()
export class SeedService implements OnModuleInit {
  private readonly logger = new Logger(SeedService.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly identity: IdentityService,
    private readonly config: ConfigService,
    private readonly org: OrganisationService,
  ) {}

  async onModuleInit(): Promise<void> {
    if (process.env.SKIP_AUTO_SEED === 'true') return;
    await this.seedBaseline();
  }

  async seedBaseline(): Promise<{
    hospitalId: string;
    locations: Record<string, string>;
  }> {
    await this.db.init();
    await this.config.syncDefinitions();
    await this.identity.syncRolesAndPermissions();

    // 1. Hospital
    let hospRes = await this.db.query<{ id: string }>('SELECT id FROM hospitals WHERE code = $1', [
      'HOSP-MAIN',
    ]);
    let hospitalId = hospRes.rows[0]?.id;
    if (!hospitalId) {
      hospitalId = uuid();
      await this.db.query(
        `INSERT INTO hospitals (id, code, name, address, phone, email, licence_number)
         VALUES ($1, 'HOSP-MAIN', 'General Teaching Hospital', '1 Hospital Road, Central District', '+234-800-000-0000', 'pharmacy@hospital.local', 'PCN-HOSP-001')`,
        [hospitalId],
      );
    }

    // 2. Virtual Ledger Locations (mandatory for double-entry stock_movement ledger)
    await this.org.ensureVirtualLocations(hospitalId);

    // 3. Physical Location Tree: Hospital -> Main Store, Units -> Dispensaries, Ward
    const ensureLoc = async (spec: {
      code: string;
      name: string;
      type: string;
      parentId?: string | null;
      building?: string;
    }): Promise<string> => {
      const existing = await this.db.query<{ id: string }>(
        'SELECT id FROM locations WHERE code = $1',
        [spec.code],
      );
      if (existing.rows[0]) return existing.rows[0].id;
      const id = uuid();
      await this.db.query(
        `INSERT INTO locations (id, hospital_id, code, name, type, parent_id, is_virtual, is_active, building)
         VALUES ($1, $2, $3, $4, $5, $6, FALSE, TRUE, $7)`,
        [id, hospitalId, spec.code, spec.name, spec.type, spec.parentId ?? null, spec.building ?? 'Main Block'],
      );
      return id;
    };

    const hospRootId = await ensureLoc({
      code: 'HOSP',
      name: 'General Teaching Hospital',
      type: 'HOSPITAL',
    });
    const mainStoreId = await ensureLoc({
      code: 'MAIN-STORE',
      name: 'Central Main Pharmacy Store',
      type: 'MAIN_STORE',
      parentId: hospRootId,
      building: 'Central Store Block',
    });
    const opdUnitId = await ensureLoc({
      code: 'UNIT-OPD',
      name: 'Outpatient Pharmacy Unit',
      type: 'UNIT',
      parentId: hospRootId,
      building: 'Outpatient Wing',
    });
    const emgUnitId = await ensureLoc({
      code: 'UNIT-EMG',
      name: 'Emergency & Trauma Pharmacy Unit',
      type: 'UNIT',
      parentId: hospRootId,
      building: 'Accident & Emergency',
    });
    const opdDispId = await ensureLoc({
      code: 'DISP-OPD-1',
      name: 'OPD Main Dispensary',
      type: 'DISPENSARY',
      parentId: opdUnitId,
      building: 'Outpatient Wing',
    });
    const emgDispId = await ensureLoc({
      code: 'DISP-EMG-1',
      name: 'Emergency 24h Dispensary',
      type: 'DISPENSARY',
      parentId: emgUnitId,
      building: 'Accident & Emergency',
    });
    const wardMedId = await ensureLoc({
      code: 'WARD-MED-A',
      name: 'Medical Ward A',
      type: 'WARD',
      parentId: hospRootId,
      building: 'Inpatient Block A',
    });

    // 4. Starter Accounts (only created if username does not yet exist)
    const ensureUser = async (spec: {
      username: string;
      fullName: string;
      email: string;
      password: string;
      pin?: string;
      defaultLocationId: string;
      roles: Array<{ roleCode: string; locationId?: string | null }>;
    }) => {
      const exists = await this.db.query<{ id: string }>(
        'SELECT id FROM users WHERE username = $1',
        [spec.username],
      );
      if (exists.rows[0]) return;
      await this.identity.createUser(spec);
    };

    await ensureUser({
      username: 'sysadmin',
      fullName: 'System Administrator',
      email: 'sysadmin@hospital.local',
      password: 'ChangeMe123!',
      defaultLocationId: hospRootId,
      roles: [{ roleCode: 'SA', locationId: null }],
    });

    await ensureUser({
      username: 'director',
      fullName: 'Dr. Amina Bello (Pharmacy Director)',
      email: 'director@hospital.local',
      password: 'ChangeMe123!',
      defaultLocationId: hospRootId,
      roles: [{ roleCode: 'PD', locationId: null }],
    });

    await ensureUser({
      username: 'chiefpharm',
      fullName: 'Pharm. Chinedu Okafor (Chief Pharmacist)',
      email: 'chiefpharm@hospital.local',
      password: 'ChangeMe123!',
      defaultLocationId: opdUnitId,
      roles: [{ roleCode: 'CP', locationId: null }],
    });

    await ensureUser({
      username: 'storemgr',
      fullName: 'Ibrahim Musa (Main Store Manager)',
      email: 'storemgr@hospital.local',
      password: 'ChangeMe123!',
      defaultLocationId: mainStoreId,
      roles: [{ roleCode: 'SM', locationId: mainStoreId }],
    });

    await ensureUser({
      username: 'storeofficer',
      fullName: 'Yusuf Danjuma (Main Store Officer)',
      email: 'storeofficer@hospital.local',
      password: 'ChangeMe123!',
      defaultLocationId: mainStoreId,
      roles: [{ roleCode: 'SO', locationId: mainStoreId }],
    });

    await ensureUser({
      username: 'pharmacist1',
      fullName: 'Pharm. Halima Usman (OPD Pharmacist)',
      email: 'pharmacist1@hospital.local',
      password: 'ChangeMe123!',
      defaultLocationId: opdDispId,
      roles: [
        { roleCode: 'PH', locationId: opdDispId },
        { roleCode: 'PH', locationId: opdUnitId },
      ],
    });

    await ensureUser({
      username: 'opdhead',
      fullName: 'Pharm. Grace Adeyemi (OPD Unit Head)',
      email: 'opdhead@hospital.local',
      password: 'ChangeMe123!',
      defaultLocationId: opdUnitId,
      roles: [
        { roleCode: 'UH', locationId: opdUnitId },
        { roleCode: 'UH', locationId: opdDispId },
      ],
    });

    await ensureUser({
      username: 'emghead',
      fullName: 'Pharm. Kolawole Sanni (Emergency Unit Head)',
      email: 'emghead@hospital.local',
      password: 'ChangeMe123!',
      defaultLocationId: emgUnitId,
      roles: [
        { roleCode: 'UH', locationId: emgUnitId },
        { roleCode: 'UH', locationId: emgDispId },
      ],
    });

    await ensureUser({
      username: 'dp1',
      fullName: 'Binta Garba (Departmental Pharmacy Officer)',
      email: 'dp1@hospital.local',
      password: 'ChangeMe123!',
      defaultLocationId: opdUnitId,
      roles: [
        { roleCode: 'DP', locationId: opdUnitId },
        { roleCode: 'DP', locationId: emgUnitId },
      ],
    });

    await ensureUser({
      username: 'disp1',
      fullName: 'Chisom Nwachukwu (OPD Dispensary Officer)',
      email: 'disp1@hospital.local',
      password: 'ChangeMe123!',
      defaultLocationId: opdDispId,
      roles: [{ roleCode: 'DO', locationId: opdDispId }],
    });

    await ensureUser({
      username: 'cashier1',
      fullName: 'Tunde Balogun (OPD Cashier)',
      email: 'cashier1@hospital.local',
      password: 'ChangeMe123!',
      pin: '1234',
      defaultLocationId: opdDispId,
      roles: [{ roleCode: 'CA', locationId: opdDispId }],
    });

    await ensureUser({
      username: 'auditor',
      fullName: 'Ngozi Eze (Inventory Auditor)',
      email: 'auditor@hospital.local',
      password: 'ChangeMe123!',
      defaultLocationId: hospRootId,
      roles: [{ roleCode: 'AU', locationId: null }],
    });

    await ensureUser({
      username: 'finance',
      fullName: 'Sadiq Lawal (Finance Officer)',
      email: 'finance@hospital.local',
      password: 'ChangeMe123!',
      defaultLocationId: hospRootId,
      roles: [{ roleCode: 'FO', locationId: null }],
    });

    await ensureUser({
      username: 'wardofficer',
      fullName: 'Nurse Bola Ogunleye (Medical Ward A Officer)',
      email: 'wardofficer@hospital.local',
      password: 'ChangeMe123!',
      defaultLocationId: wardMedId,
      roles: [{ roleCode: 'WO', locationId: wardMedId }],
    });

    await ensureUser({
      username: 'pharmacist2',
      fullName: 'Pharm. Emeka Obi (Witness Pharmacist)',
      email: 'pharmacist2@hospital.local',
      password: 'ChangeMe123!',
      defaultLocationId: opdDispId,
      roles: [
        { roleCode: 'PH', locationId: opdDispId },
        { roleCode: 'PH', locationId: opdUnitId },
        { roleCode: 'PH', locationId: wardMedId },
      ],
    });

    this.logger.log('Baseline hospital topology, virtual locations, settings, and roles ready.');

    return {
      hospitalId,
      locations: {
        HOSP: hospRootId,
        MAIN_STORE: mainStoreId,
        UNIT_OPD: opdUnitId,
        UNIT_EMG: emgUnitId,
        DISP_OPD_1: opdDispId,
        DISP_EMG_1: emgDispId,
        WARD_MED_A: wardMedId,
      },
    };
  }
}
