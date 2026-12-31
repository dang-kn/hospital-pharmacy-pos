import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PERMISSIONS, addDec, dec, formatQty, subDec } from '@pharmacy/shared';
import { DatabaseService } from '../database/database.service';
import { DbClient } from '../database/db.interface';
import { AuditService } from '../audit/audit.service';
import { ConfigService } from '../config/config.service';
import { NumberingService } from '../organisation/numbering.service';
import { LedgerActor, LedgerService } from '../ledger/ledger.service';
import { PatientFieldCrypto } from './patient-crypto';
import { uuid } from '../common/crypto';

export interface ClinicalSafetyResult {
  allergyAlerts: Array<{
    productId: string;
    brandName: string;
    allergenName: string;
    severity: string;
    reaction: string;
  }>;
  duplicateAlerts: Array<{
    productId: string;
    brandName: string;
    genericName: string;
    existingReference: string;
  }>;
}

@Injectable()
export class ClinicalService {
  private readonly crypto = new PatientFieldCrypto();

  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
    private readonly config: ConfigService,
    private readonly numbering: NumberingService,
    private readonly ledger: LedgerService,
  ) {}

  // ==================== PATIENTS & ALLERGIES ====================

  async createPatient(input: {
    mrn?: string;
    fullName: string;
    sex?: 'MALE' | 'FEMALE' | 'OTHER' | 'UNSPECIFIED';
    dateOfBirth?: string | null;
    phone?: string;
    address?: string;
    nationalId?: string;
    admissionStatus?: 'OUTPATIENT' | 'INPATIENT' | 'DISCHARGED';
    wardLocationId?: string | null;
    bedNumber?: string;
    actor: LedgerActor;
  }) {
    if (!input.fullName?.trim()) {
      throw new BadRequestException('Patient full name is required.');
    }
    const id = uuid();
    const mrn =
      input.mrn?.trim() || (await this.numbering.nextNumber('PT', null));

    await this.db.transaction(async (tx) => {
      await tx.query(
        `INSERT INTO patients (
           id, mrn, full_name, sex, date_of_birth, phone_enc, address_enc, national_id_enc,
           encryption_key_id, admission_status, ward_location_id, bed_number, created_by
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
        [
          id,
          mrn,
          input.fullName.trim(),
          input.sex || 'UNSPECIFIED',
          input.dateOfBirth || null,
          this.crypto.encrypt(input.phone),
          this.crypto.encrypt(input.address),
          this.crypto.encrypt(input.nationalId),
          this.crypto.keyId,
          input.admissionStatus || 'OUTPATIENT',
          input.wardLocationId || null,
          input.bedNumber || '',
          input.actor.userId,
        ],
      );

      await this.audit.record(
        {
          actorUserId: input.actor.userId,
          actorUsername: input.actor.username,
          actorRoles: input.actor.roles,
          action: 'PATIENT_CREATED',
          entityType: 'patient',
          entityId: id,
          outcome: 'SUCCESS',
          ipAddress: input.actor.ipAddress,
          metadata: { mrn, admissionStatus: input.admissionStatus || 'OUTPATIENT' },
        },
        tx,
      );
    });

    return this.getPatient(id, input.actor);
  }

  async searchPatients(q?: string, admissionStatus?: string) {
    const params: unknown[] = [];
    const clauses: string[] = [];
    if (q?.trim()) {
      params.push(`%${q.trim().toLowerCase()}%`);
      clauses.push(`(LOWER(p.full_name) LIKE $${params.length} OR LOWER(p.mrn) LIKE $${params.length})`);
    }
    if (admissionStatus) {
      params.push(admissionStatus);
      clauses.push(`p.admission_status = $${params.length}`);
    }
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    const res = await this.db.query(
      `SELECT p.id, p.mrn, p.full_name, p.sex, p.date_of_birth, p.admission_status,
              p.ward_location_id, l.name AS ward_name, p.bed_number, p.created_at,
              (SELECT COUNT(*)::int FROM patient_allergies pa WHERE pa.patient_id = p.id) AS allergy_count
       FROM patients p
       LEFT JOIN locations l ON l.id = p.ward_location_id
       ${where}
       ORDER BY p.created_at DESC
       LIMIT 100`,
      params,
    );
    return res.rows;
  }

  /**
   * Reads a patient record with decrypted PII and ALWAYS writes an audited PATIENT_VIEW entry.
   */
  async getPatient(patientId: string, actor: LedgerActor) {
    const res = await this.db.query<any>(
      `SELECT p.*, l.name AS ward_name
       FROM patients p
       LEFT JOIN locations l ON l.id = p.ward_location_id
       WHERE p.id = $1`,
      [patientId],
    );
    const row = res.rows[0];
    if (!row) throw new NotFoundException('Patient not found.');

    const allergies = await this.db.query(
      `SELECT pa.*, g.name AS generic_name, u.full_name AS recorded_by_name
       FROM patient_allergies pa
       LEFT JOIN generics g ON g.id = pa.generic_id
       JOIN users u ON u.id = pa.recorded_by
       WHERE pa.patient_id = $1
       ORDER BY pa.recorded_at DESC`,
      [patientId],
    );

    await this.audit.record({
      actorUserId: actor.userId,
      actorUsername: actor.username,
      actorRoles: actor.roles,
      action: 'PATIENT_VIEW',
      entityType: 'patient',
      entityId: patientId,
      outcome: 'SUCCESS',
      ipAddress: actor.ipAddress,
      metadata: { mrn: row.mrn },
    });

    return {
      id: row.id,
      mrn: row.mrn,
      fullName: row.full_name,
      sex: row.sex,
      dateOfBirth: row.date_of_birth,
      phone: this.crypto.decrypt(row.phone_enc),
      address: this.crypto.decrypt(row.address_enc),
      nationalId: this.crypto.decrypt(row.national_id_enc),
      admissionStatus: row.admission_status,
      wardLocationId: row.ward_location_id,
      wardName: row.ward_name,
      bedNumber: row.bed_number,
      allergies: allergies.rows,
      createdAt: row.created_at,
    };
  }

  async addPatientAllergy(input: {
    patientId: string;
    allergenName: string;
    genericId?: string | null;
    severity?: 'MILD' | 'MODERATE' | 'SEVERE' | 'ANAPHYLAXIS';
    reaction?: string;
    actor: LedgerActor;
  }) {
    if (!input.allergenName?.trim()) {
      throw new BadRequestException('Allergen name is required.');
    }
    const id = uuid();
    await this.db.transaction(async (tx) => {
      const exists = await tx.query('SELECT id FROM patients WHERE id = $1', [input.patientId]);
      if (!exists.rows[0]) throw new NotFoundException('Patient not found.');

      await tx.query(
        `INSERT INTO patient_allergies (id, patient_id, allergen_name, generic_id, severity, reaction, recorded_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [
          id,
          input.patientId,
          input.allergenName.trim(),
          input.genericId || null,
          input.severity || 'MODERATE',
          input.reaction || '',
          input.actor.userId,
        ],
      );

      await this.audit.record(
        {
          actorUserId: input.actor.userId,
          actorUsername: input.actor.username,
          actorRoles: input.actor.roles,
          action: 'PATIENT_ALLERGY_ADDED',
          entityType: 'patient',
          entityId: input.patientId,
          outcome: 'SUCCESS',
          ipAddress: input.actor.ipAddress,
          metadata: { allergenName: input.allergenName, severity: input.severity || 'MODERATE' },
        },
        tx,
      );
    });
    return this.getPatient(input.patientId, input.actor);
  }

  async updateAdmissionStatus(input: {
    patientId: string;
    admissionStatus: 'OUTPATIENT' | 'INPATIENT' | 'DISCHARGED';
    wardLocationId?: string | null;
    bedNumber?: string;
    actor: LedgerActor;
  }) {
    await this.db.query(
      `UPDATE patients SET admission_status = $2, ward_location_id = $3, bed_number = $4, updated_at = NOW()
       WHERE id = $1`,
      [input.patientId, input.admissionStatus, input.wardLocationId || null, input.bedNumber || ''],
    );
    await this.audit.record({
      actorUserId: input.actor.userId,
      actorUsername: input.actor.username,
      actorRoles: input.actor.roles,
      action: 'PATIENT_ADMISSION_UPDATED',
      entityType: 'patient',
      entityId: input.patientId,
      outcome: 'SUCCESS',
      ipAddress: input.actor.ipAddress,
      metadata: { admissionStatus: input.admissionStatus, wardLocationId: input.wardLocationId },
    });
    return this.getPatient(input.patientId, input.actor);
  }

  // ==================== CLINICAL SAFETY CHECKS ====================

  async evaluateClinicalChecks(
    patientId: string,
    productIds: string[],
    tx?: DbClient,
  ): Promise<ClinicalSafetyResult> {
    const client = tx ?? this.db;
    if (!productIds.length) return { allergyAlerts: [], duplicateAlerts: [] };

    const [allergiesRes, productsRes, recentRxRes] = await Promise.all([
      client.query<{
        allergen_name: string;
        generic_id: string | null;
        severity: string;
        reaction: string;
      }>('SELECT allergen_name, generic_id, severity, reaction FROM patient_allergies WHERE patient_id = $1', [
        patientId,
      ]),
      client.query<{
        id: string;
        brand_name: string;
        generic_id: string;
        generic_name: string;
      }>(
        `SELECT p.id, p.brand_name, p.generic_id, g.name AS generic_name
         FROM products p JOIN generics g ON g.id = p.generic_id
         WHERE p.id = ANY($1::uuid[])`,
        [productIds],
      ),
      client.query<{ generic_id: string; rx_number: string }>(
        `SELECT DISTINCT p.generic_id, rx.rx_number
         FROM prescriptions rx
         JOIN prescription_lines pl ON pl.prescription_id = rx.id
         JOIN products p ON p.id = pl.product_id
         WHERE rx.patient_id = $1
           AND rx.status NOT IN ('CANCELLED', 'REJECTED')
           AND rx.created_at >= NOW() - INTERVAL '7 days'`,
        [patientId],
      ),
    ]);

    const allergyAlerts: ClinicalSafetyResult['allergyAlerts'] = [];
    const duplicateAlerts: ClinicalSafetyResult['duplicateAlerts'] = [];

    for (const prod of productsRes.rows) {
      for (const al of allergiesRes.rows) {
        const needle = al.allergen_name.toLowerCase();
        const matchesGeneric = al.generic_id && al.generic_id === prod.generic_id;
        const matchesName =
          prod.generic_name.toLowerCase().includes(needle) ||
          prod.brand_name.toLowerCase().includes(needle) ||
          needle.includes(prod.generic_name.toLowerCase());
        if (matchesGeneric || matchesName) {
          allergyAlerts.push({
            productId: prod.id,
            brandName: prod.brand_name,
            allergenName: al.allergen_name,
            severity: al.severity,
            reaction: al.reaction,
          });
        }
      }

      const dup = recentRxRes.rows.find((r) => r.generic_id === prod.generic_id);
      if (dup) {
        duplicateAlerts.push({
          productId: prod.id,
          brandName: prod.brand_name,
          genericName: prod.generic_name,
          existingReference: dup.rx_number,
        });
      }
    }

    return { allergyAlerts, duplicateAlerts };
  }

  // ==================== CONTROLLED DRUG WITNESS & REGISTER ====================

  private async verifyControlledDrugAuthority(
    locationId: string,
    actor: LedgerActor,
    witnessUserId?: string | null,
    tx?: DbClient,
  ) {
    const client = tx ?? this.db;
    const controlledCfg = await this.config.getValue<{
      witnessRequired?: boolean;
      allowedRoles?: string[];
    }>('WF.CONTROLLED_RULES', locationId, client);

    const hasOperatePerm =
      actor.permissions?.has(PERMISSIONS.CONTROLLED_DRUG_OPERATE) ||
      actor.roles.includes('PH') ||
      actor.roles.includes('CP');
    if (!hasOperatePerm) {
      throw new ForbiddenException(
        'Only an authorised Pharmacist or Chief Pharmacist may dispense or record Controlled Drugs (WF.CONTROLLED_RULES).',
      );
    }

    const witnessRequired = controlledCfg?.witnessRequired !== false;
    if (witnessRequired) {
      if (!witnessUserId) {
        throw new BadRequestException(
          'A second Pharmacist witness (witnessUserId) is required for Controlled Drug transactions.',
        );
      }
      if (witnessUserId === actor.userId) {
        throw new ForbiddenException(
          'Segregation of duties: the Pharmacist dispensing a Controlled Drug cannot witness their own transaction.',
        );
      }
      const wRes = await client.query<{ code: string }>(
        `SELECT r.code FROM user_roles ur JOIN roles r ON r.id = ur.role_id
         WHERE ur.user_id = $1 AND r.code IN ('PH', 'CP')`,
        [witnessUserId],
      );
      if (!wRes.rows.length) {
        throw new ForbiddenException(
          'The designated witness must hold a Pharmacist (PH) or Chief Pharmacist (CP) role.',
        );
      }
    }
  }

  private async appendControlledRegisterEntry(
    input: {
      locationId: string;
      productId: string;
      batchId: string;
      stockMovementId: string;
      movementType: 'RECEIPT' | 'DISPENSE' | 'ISSUE' | 'RETURN' | 'DESTRUCTION' | 'ADJUSTMENT';
      patientId?: string | null;
      referenceNumber: string;
      qtyInBase: string | number;
      qtyOutBase: string | number;
      balanceAfterBase: string | number;
      pharmacistUserId: string;
      witnessUserId?: string | null;
      notes?: string;
    },
    tx: DbClient,
  ) {
    const entryNumber = await this.numbering.nextNumber('DDA', input.locationId, tx);
    await tx.query(
      `INSERT INTO controlled_drug_register (
         id, entry_number, location_id, product_id, batch_id, stock_movement_id,
         movement_type, patient_id, reference_number, qty_in_base, qty_out_base,
         balance_after_base, pharmacist_user_id, witness_user_id, notes
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
      [
        uuid(),
        entryNumber,
        input.locationId,
        input.productId,
        input.batchId,
        input.stockMovementId,
        input.movementType,
        input.patientId || null,
        input.referenceNumber,
        formatQty(dec(input.qtyInBase)),
        formatQty(dec(input.qtyOutBase)),
        formatQty(dec(input.balanceAfterBase)),
        input.pharmacistUserId,
        input.witnessUserId || null,
        input.notes || '',
      ],
    );
  }

  // ==================== OUTPATIENT PRESCRIPTIONS ====================

  async createPrescription(input: {
    patientId: string;
    locationId: string;
    prescriberName: string;
    prescriberLicence?: string;
    rxType?: 'OUTPATIENT' | 'INPATIENT' | 'EMERGENCY';
    overrideReason?: string;
    lines: Array<{
      productId: string;
      packId?: string | null;
      quantityBase: string | number;
      directions?: string;
      frequency?: string;
      durationDays?: number | null;
    }>;
    actor: LedgerActor;
  }) {
    if (!input.lines?.length) throw new BadRequestException('Prescription must include at least one medication.');
    if (!input.prescriberName?.trim()) throw new BadRequestException('Prescriber name is required.');

    const rxType = input.rxType || 'OUTPATIENT';
    if (rxType === 'OUTPATIENT') {
      const enabled = await this.config.getValue<boolean>('WF.OUTPATIENT_DISPENSING', input.locationId);
      if (!enabled) {
        throw new BadRequestException('Outpatient prescription dispensing is disabled by WF.OUTPATIENT_DISPENSING.');
      }
    }

    const verifyRequired = await this.config.getValue<boolean>(
      'WF.PHARMACIST_VERIFICATION',
      input.locationId,
    );
    const dispenseAfterPayment = await this.config.getValue<boolean>(
      'WF.DISPENSE_AFTER_PAYMENT',
      input.locationId,
    );

    const rxId = uuid();
    await this.db.transaction(async (tx) => {
      const safety = await this.evaluateClinicalChecks(
        input.patientId,
        input.lines.map((l) => l.productId),
        tx,
      );
      const hasWarnings = safety.allergyAlerts.length > 0 || safety.duplicateAlerts.length > 0;
      if (hasWarnings && !input.overrideReason?.trim()) {
        throw new BadRequestException({
          message:
            'Clinical safety alert triggered (allergy or duplicate therapy). Document an explicit overrideReason to proceed.',
          allergyAlerts: safety.allergyAlerts,
          duplicateAlerts: safety.duplicateAlerts,
        });
      }

      const rxNumber = await this.numbering.nextNumber('RX', input.locationId, tx);
      const initialStatus = verifyRequired ? 'PENDING_VERIFICATION' : 'VERIFIED';

      await tx.query(
        `INSERT INTO prescriptions (
           id, rx_number, patient_id, location_id, prescriber_name, prescriber_licence,
           rx_type, status, override_reason, policy_snapshot, created_by
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        [
          rxId,
          rxNumber,
          input.patientId,
          input.locationId,
          input.prescriberName.trim(),
          input.prescriberLicence || '',
          rxType,
          initialStatus,
          input.overrideReason?.trim() || '',
          JSON.stringify({
            pharmacistVerification: verifyRequired,
            dispenseAfterPayment,
            allergyAlertCount: safety.allergyAlerts.length,
            duplicateAlertCount: safety.duplicateAlerts.length,
          }),
          input.actor.userId,
        ],
      );

      const allergyProdIds = new Set(safety.allergyAlerts.map((a) => a.productId));
      const dupProdIds = new Set(safety.duplicateAlerts.map((d) => d.productId));

      for (const ln of input.lines) {
        if (dec(ln.quantityBase).lte(0)) throw new BadRequestException('Quantity must be > 0.');
        await tx.query(
          `INSERT INTO prescription_lines (
             id, prescription_id, product_id, pack_id, quantity_base, directions, frequency,
             duration_days, allergy_overridden, duplicate_overridden, override_reason
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
          [
            uuid(),
            rxId,
            ln.productId,
            ln.packId || null,
            formatQty(dec(ln.quantityBase)),
            ln.directions || 'Take as directed',
            ln.frequency || '',
            ln.durationDays ?? null,
            allergyProdIds.has(ln.productId),
            dupProdIds.has(ln.productId),
            allergyProdIds.has(ln.productId) || dupProdIds.has(ln.productId)
              ? input.overrideReason?.trim() || ''
              : '',
          ],
        );
      }

      await this.audit.record(
        {
          actorUserId: input.actor.userId,
          actorUsername: input.actor.username,
          actorRoles: input.actor.roles,
          locationId: input.locationId,
          action: hasWarnings ? 'PRESCRIPTION_CREATED_WITH_OVERRIDE' : 'PRESCRIPTION_CREATED',
          entityType: 'prescription',
          entityId: rxId,
          outcome: 'SUCCESS',
          ipAddress: input.actor.ipAddress,
          metadata: { rxNumber, status: initialStatus, overrideReason: input.overrideReason || null, safety },
        },
        tx,
      );
    });

    return this.getPrescription(rxId);
  }

  async verifyPrescription(input: {
    prescriptionId: string;
    approve: boolean;
    notes?: string;
    actor: LedgerActor;
  }) {
    await this.db.transaction(async (tx) => {
      const rxRes = await tx.query<any>(
        'SELECT * FROM prescriptions WHERE id = $1 FOR UPDATE',
        [input.prescriptionId],
      );
      const rx = rxRes.rows[0];
      if (!rx) throw new NotFoundException('Prescription not found.');
      if (rx.status !== 'PENDING_VERIFICATION' && rx.status !== 'DRAFT') {
        throw new ConflictException(`Prescription is in status ${rx.status} and cannot be verified.`);
      }

      const nextStatus = input.approve ? 'VERIFIED' : 'REJECTED';
      await tx.query(
        `UPDATE prescriptions SET status = $2, verified_by = $3, verified_at = NOW(), verification_notes = $4, updated_at = NOW()
         WHERE id = $1`,
        [input.prescriptionId, nextStatus, input.actor.userId, input.notes || ''],
      );

      await this.audit.record(
        {
          actorUserId: input.actor.userId,
          actorUsername: input.actor.username,
          actorRoles: input.actor.roles,
          locationId: rx.location_id,
          action: input.approve ? 'PRESCRIPTION_VERIFIED' : 'PRESCRIPTION_REJECTED',
          entityType: 'prescription',
          entityId: input.prescriptionId,
          outcome: 'SUCCESS',
          ipAddress: input.actor.ipAddress,
          metadata: { notes: input.notes || null },
        },
        tx,
      );
    });
    return this.getPrescription(input.prescriptionId);
  }

  async dispensePrescription(input: {
    prescriptionId: string;
    witnessUserId?: string | null;
    saleId?: string | null;
    overrideReason?: string;
    actor: LedgerActor;
  }) {
    const dispenseId = uuid();

    await this.db.transaction(async (tx) => {
      const rxRes = await tx.query<any>(
        'SELECT * FROM prescriptions WHERE id = $1 FOR UPDATE',
        [input.prescriptionId],
      );
      const rx = rxRes.rows[0];
      if (!rx) throw new NotFoundException('Prescription not found.');
      if (rx.status === 'DISPENSED') throw new ConflictException('Prescription has already been dispensed.');
      if (rx.status === 'CANCELLED' || rx.status === 'REJECTED') {
        throw new ConflictException(`Cannot dispense a ${rx.status} prescription.`);
      }

      const verifyRequired = await this.config.getValue<boolean>(
        'WF.PHARMACIST_VERIFICATION',
        rx.location_id,
        tx,
      );
      if (verifyRequired && rx.status !== 'VERIFIED' && rx.status !== 'PAID_RESERVED') {
        throw new BadRequestException(
          'Pharmacist verification is required before dispensing (WF.PHARMACIST_VERIFICATION is enabled).',
        );
      }

      const linesRes = await tx.query<any>(
        `SELECT pl.*, p.brand_name, p.control_class
         FROM prescription_lines pl
         JOIN products p ON p.id = pl.product_id
         WHERE pl.prescription_id = $1`,
        [input.prescriptionId],
      );

      const hasControlled = linesRes.rows.some((l) => l.control_class === 'CONTROLLED');
      if (hasControlled) {
        await this.verifyControlledDrugAuthority(rx.location_id, input.actor, input.witnessUserId, tx);
      }

      const vPatientId = await this.ledger.getVirtualLocationId('V_PATIENT', tx);
      const dispenseNumber = await this.numbering.nextNumber('DSP', rx.location_id, tx);

      await tx.query(
        `INSERT INTO dispenses (
           id, dispense_number, dispense_type, patient_id, prescription_id, sale_id,
           location_id, dispensed_by, witness_user_id, override_reason
         ) VALUES ($1,$2,'OUTPATIENT_RX',$3,$4,$5,$6,$7,$8,$9)`,
        [
          dispenseId,
          dispenseNumber,
          rx.patient_id,
          rx.id,
          input.saleId || rx.sale_id || null,
          rx.location_id,
          input.actor.userId,
          input.witnessUserId || null,
          input.overrideReason || rx.override_reason || '',
        ],
      );

      for (const ln of linesRes.rows) {
        const remaining = subDec(ln.quantity_base, ln.dispensed_qty_base);
        if (remaining.lte(0)) continue;

        const plan = await this.ledger.allocateFefo(
          { locationId: rx.location_id, productId: ln.product_id, quantityBase: formatQty(remaining), actor: input.actor },
          tx,
        );
        for (const a of plan.allocations) {
          const { movement: mv } = await this.ledger.postMovement(
            {
              productId: ln.product_id,
              batchId: a.batchId,
              quantityBase: a.quantityBase,
              fromLocationId: rx.location_id,
              fromState: 'AVAILABLE',
              toLocationId: vPatientId,
              toState: 'AVAILABLE',
              unitCost: a.unitCost,
              movementType: 'DISPENSE_OUTPATIENT',
              sourceType: 'dispense',
              sourceId: dispenseId,
              sourceLineId: ln.id,
              referenceNumber: dispenseNumber,
              notes: `Rx ${rx.rx_number} dispensed`,
              actor: input.actor,
            },
            tx,
          );

          await tx.query(
            `INSERT INTO dispense_lines (id, dispense_id, product_id, batch_id, quantity_base, stock_movement_id, directions)
             VALUES ($1,$2,$3,$4,$5,$6,$7)`,
            [uuid(), dispenseId, ln.product_id, a.batchId, a.quantityBase, mv!.id, ln.directions || ''],
          );

          if (ln.control_class === 'CONTROLLED') {
            await this.appendControlledRegisterEntry(
              {
                locationId: rx.location_id,
                productId: ln.product_id,
                batchId: a.batchId,
                stockMovementId: String(mv!.id),
                movementType: 'DISPENSE',
                patientId: rx.patient_id,
                referenceNumber: dispenseNumber,
                qtyInBase: 0,
                qtyOutBase: a.quantityBase,
                balanceAfterBase: String(mv!.after_from_balance),
                pharmacistUserId: input.actor.userId,
                witnessUserId: input.witnessUserId || null,
                notes: `Outpatient Rx ${rx.rx_number}`,
              },
              tx,
            );
          }
        }

        await tx.query(
          `UPDATE prescription_lines SET dispensed_qty_base = quantity_base WHERE id = $1`,
          [ln.id],
        );
      }

      await tx.query(
        `UPDATE prescriptions SET status = 'DISPENSED', sale_id = COALESCE($2, sale_id), updated_at = NOW() WHERE id = $1`,
        [rx.id, input.saleId || null],
      );

      await this.audit.record(
        {
          actorUserId: input.actor.userId,
          actorUsername: input.actor.username,
          actorRoles: input.actor.roles,
          locationId: rx.location_id,
          action: 'PRESCRIPTION_DISPENSED',
          entityType: 'dispense',
          entityId: dispenseId,
          outcome: 'SUCCESS',
          ipAddress: input.actor.ipAddress,
          metadata: { dispenseNumber, rxNumber: rx.rx_number, hasControlled, witnessUserId: input.witnessUserId || null },
        },
        tx,
      );
    });

    return this.getDispense(dispenseId);
  }

  async listPrescriptions(locationId?: string, status?: string) {
    const params: unknown[] = [];
    const clauses: string[] = [];
    if (locationId) {
      params.push(locationId);
      clauses.push(`rx.location_id = $${params.length}`);
    }
    if (status) {
      params.push(status);
      clauses.push(`rx.status = $${params.length}`);
    }
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    const res = await this.db.query(
      `SELECT rx.*, pt.mrn, pt.full_name AS patient_name, pt.sex AS patient_sex,
              l.name AS location_name, u.full_name AS created_by_name, vu.full_name AS verified_by_name
       FROM prescriptions rx
       JOIN patients pt ON pt.id = rx.patient_id
       JOIN locations l ON l.id = rx.location_id
       JOIN users u ON u.id = rx.created_by
       LEFT JOIN users vu ON vu.id = rx.verified_by
       ${where}
       ORDER BY rx.created_at DESC
       LIMIT 100`,
      params,
    );
    return res.rows;
  }

  async getPrescription(prescriptionId: string) {
    const rxRes = await this.db.query<any>(
      `SELECT rx.*, pt.mrn, pt.full_name AS patient_name, pt.sex AS patient_sex,
              l.name AS location_name
       FROM prescriptions rx
       JOIN patients pt ON pt.id = rx.patient_id
       JOIN locations l ON l.id = rx.location_id
       WHERE rx.id = $1`,
      [prescriptionId],
    );
    if (!rxRes.rows[0]) return null;
    const lines = await this.db.query(
      `SELECT pl.*, p.sku, p.brand_name, p.strength, p.control_class, g.name AS generic_name
       FROM prescription_lines pl
       JOIN products p ON p.id = pl.product_id
       JOIN generics g ON g.id = p.generic_id
       WHERE pl.prescription_id = $1`,
      [prescriptionId],
    );
    return { ...rxRes.rows[0], lines: lines.rows };
  }

  async getDispense(dispenseId: string) {
    const dRes = await this.db.query<any>(
      `SELECT d.*, pt.mrn, pt.full_name AS patient_name, pt.sex AS patient_sex,
              l.name AS location_name, wl.name AS ward_name,
              u.full_name AS dispensed_by_name, wu.full_name AS witness_name
       FROM dispenses d
       JOIN patients pt ON pt.id = d.patient_id
       JOIN locations l ON l.id = d.location_id
       LEFT JOIN locations wl ON wl.id = d.destination_ward_id
       JOIN users u ON u.id = d.dispensed_by
       LEFT JOIN users wu ON wu.id = d.witness_user_id
       WHERE d.id = $1`,
      [dispenseId],
    );
    if (!dRes.rows[0]) return null;
    const lines = await this.db.query(
      `SELECT dl.*, p.sku, p.brand_name, p.strength, p.control_class, b.lot_number, b.expiry_date
       FROM dispense_lines dl
       JOIN products p ON p.id = dl.product_id
       JOIN batches b ON b.id = dl.batch_id
       WHERE dl.dispense_id = $1`,
      [dispenseId],
    );
    return { ...dRes.rows[0], lines: lines.rows };
  }

  // ==================== INPATIENT MEDICATION ORDERS, ADMINISTRATION & RETURNS ====================

  async createMedicationOrder(input: {
    patientId: string;
    wardLocationId: string;
    supplyingLocationId: string;
    prescriberName: string;
    overrideReason?: string;
    lines: Array<{ productId: string; quantityBase: string | number; directions?: string }>;
    actor: LedgerActor;
  }) {
    const enabled = await this.config.getValue<boolean>('WF.INPATIENT_DISPENSING', input.wardLocationId);
    if (!enabled) {
      throw new BadRequestException(
        'Inpatient medication dispensing is currently disabled (WF.INPATIENT_DISPENSING = false). Enable it in Settings Centre to create inpatient orders.',
      );
    }
    if (!input.lines?.length) throw new BadRequestException('At least one medication line is required.');

    const orderId = uuid();
    await this.db.transaction(async (tx) => {
      const safety = await this.evaluateClinicalChecks(
        input.patientId,
        input.lines.map((l) => l.productId),
        tx,
      );
      if ((safety.allergyAlerts.length > 0 || safety.duplicateAlerts.length > 0) && !input.overrideReason?.trim()) {
        throw new BadRequestException({
          message: 'Clinical allergy/duplicate alert on inpatient order. Provide overrideReason to proceed.',
          ...safety,
        });
      }

      const orderNumber = await this.numbering.nextNumber('IPO', input.wardLocationId, tx);
      const reviewRequired = await this.config.getValue<boolean>(
        'WF.PHARMACIST_VERIFICATION',
        input.wardLocationId,
        tx,
      );

      await tx.query(
        `INSERT INTO medication_orders (
           id, order_number, patient_id, ward_location_id, supplying_location_id,
           prescriber_name, status, policy_snapshot, created_by
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [
          orderId,
          orderNumber,
          input.patientId,
          input.wardLocationId,
          input.supplyingLocationId,
          input.prescriberName.trim(),
          reviewRequired ? 'ORDERED' : 'PHARMACIST_REVIEWED',
          JSON.stringify({ pharmacistReview: reviewRequired }),
          input.actor.userId,
        ],
      );

      for (const ln of input.lines) {
        await tx.query(
          `INSERT INTO medication_order_lines (id, medication_order_id, product_id, quantity_base, directions)
           VALUES ($1,$2,$3,$4,$5)`,
          [uuid(), orderId, ln.productId, formatQty(dec(ln.quantityBase)), ln.directions || ''],
        );
      }

      await this.audit.record(
        {
          actorUserId: input.actor.userId,
          actorUsername: input.actor.username,
          actorRoles: input.actor.roles,
          locationId: input.wardLocationId,
          action: 'INPATIENT_ORDER_CREATED',
          entityType: 'medication_order',
          entityId: orderId,
          outcome: 'SUCCESS',
          ipAddress: input.actor.ipAddress,
          metadata: { orderNumber },
        },
        tx,
      );
    });

    return this.getMedicationOrder(orderId);
  }

  async reviewMedicationOrder(orderId: string, notes: string, actor: LedgerActor) {
    await this.db.query(
      `UPDATE medication_orders SET status = 'PHARMACIST_REVIEWED', reviewed_by = $2, reviewed_at = NOW(), review_notes = $3, updated_at = NOW()
       WHERE id = $1 AND status = 'ORDERED'`,
      [orderId, actor.userId, notes || ''],
    );
    await this.audit.record({
      actorUserId: actor.userId,
      actorUsername: actor.username,
      actorRoles: actor.roles,
      action: 'INPATIENT_ORDER_REVIEWED',
      entityType: 'medication_order',
      entityId: orderId,
      outcome: 'SUCCESS',
      ipAddress: actor.ipAddress,
    });
    return this.getMedicationOrder(orderId);
  }

  async dispenseMedicationOrder(input: {
    orderId: string;
    witnessUserId?: string | null;
    actor: LedgerActor;
  }) {
    const dispenseId = uuid();
    await this.db.transaction(async (tx) => {
      const oRes = await tx.query<any>(
        'SELECT * FROM medication_orders WHERE id = $1 FOR UPDATE',
        [input.orderId],
      );
      const order = oRes.rows[0];
      if (!order) throw new NotFoundException('Inpatient medication order not found.');
      if (order.status !== 'PHARMACIST_REVIEWED') {
        throw new BadRequestException(
          `Inpatient order must be PHARMACIST_REVIEWED before dispensing (current: ${order.status}).`,
        );
      }

      const linesRes = await tx.query<any>(
        `SELECT mol.*, p.control_class
         FROM medication_order_lines mol JOIN products p ON p.id = mol.product_id
         WHERE mol.medication_order_id = $1`,
        [order.id],
      );
      const hasControlled = linesRes.rows.some((l) => l.control_class === 'CONTROLLED');
      if (hasControlled) {
        await this.verifyControlledDrugAuthority(
          order.supplying_location_id,
          input.actor,
          input.witnessUserId,
          tx,
        );
      }

      const dispenseNumber = await this.numbering.nextNumber(
        'DSP',
        order.supplying_location_id,
        tx,
      );

      await tx.query(
        `INSERT INTO dispenses (
           id, dispense_number, dispense_type, patient_id, medication_order_id,
           location_id, destination_ward_id, dispensed_by, witness_user_id
         ) VALUES ($1,$2,'INPATIENT_ORDER',$3,$4,$5,$6,$7,$8)`,
        [
          dispenseId,
          dispenseNumber,
          order.patient_id,
          order.id,
          order.supplying_location_id,
          order.ward_location_id,
          input.actor.userId,
          input.witnessUserId || null,
        ],
      );

      for (const ln of linesRes.rows) {
        const plan = await this.ledger.allocateFefo(
          {
            locationId: order.supplying_location_id,
            productId: ln.product_id,
            quantityBase: formatQty(dec(ln.quantity_base)),
            actor: input.actor,
          },
          tx,
        );
        for (const a of plan.allocations) {
          const { movement: mv } = await this.ledger.postMovement(
            {
              productId: ln.product_id,
              batchId: a.batchId,
              quantityBase: a.quantityBase,
              fromLocationId: order.supplying_location_id,
              fromState: 'AVAILABLE',
              toLocationId: order.ward_location_id,
              toState: 'AVAILABLE',
              unitCost: a.unitCost,
              movementType: 'INPATIENT_ISSUE_TO_WARD',
              sourceType: 'dispense',
              sourceId: dispenseId,
              sourceLineId: ln.id,
              referenceNumber: dispenseNumber,
              notes: `Inpatient order ${order.order_number} issued to ward`,
              actor: input.actor,
            },
            tx,
          );

          await tx.query(
            `INSERT INTO dispense_lines (id, dispense_id, product_id, batch_id, quantity_base, stock_movement_id, directions)
             VALUES ($1,$2,$3,$4,$5,$6,$7)`,
            [uuid(), dispenseId, ln.product_id, a.batchId, a.quantityBase, mv!.id, ln.directions || ''],
          );

          if (ln.control_class === 'CONTROLLED') {
            await this.appendControlledRegisterEntry(
              {
                locationId: order.supplying_location_id,
                productId: ln.product_id,
                batchId: a.batchId,
                stockMovementId: String(mv!.id),
                movementType: 'ISSUE',
                patientId: order.patient_id,
                referenceNumber: dispenseNumber,
                qtyInBase: 0,
                qtyOutBase: a.quantityBase,
                balanceAfterBase: String(mv!.after_from_balance),
                pharmacistUserId: input.actor.userId,
                witnessUserId: input.witnessUserId || null,
                notes: `Inpatient order ${order.order_number} to ward`,
              },
              tx,
            );
          }
        }

        await tx.query(
          `UPDATE medication_order_lines SET dispensed_qty_base = quantity_base WHERE id = $1`,
          [ln.id],
        );
      }

      await tx.query(
        `UPDATE medication_orders SET status = 'DISPENSED', updated_at = NOW() WHERE id = $1`,
        [order.id],
      );
    });

    return { order: await this.getMedicationOrder(input.orderId), dispense: await this.getDispense(dispenseId) };
  }

  async recordAdministration(input: {
    orderId: string;
    orderLineId: string;
    batchId: string;
    qtyAdministeredBase: string | number;
    notes?: string;
    actor: LedgerActor;
  }) {
    const adminId = uuid();
    await this.db.transaction(async (tx) => {
      const oRes = await tx.query<any>('SELECT * FROM medication_orders WHERE id = $1 FOR UPDATE', [
        input.orderId,
      ]);
      const order = oRes.rows[0];
      if (!order) throw new NotFoundException('Medication order not found.');

      const lRes = await tx.query<any>(
        'SELECT * FROM medication_order_lines WHERE id = $1 AND medication_order_id = $2 FOR UPDATE',
        [input.orderLineId, order.id],
      );
      const ln = lRes.rows[0];
      if (!ln) throw new NotFoundException('Medication order line not found.');

      const qty = dec(input.qtyAdministeredBase);
      const remaining = subDec(subDec(ln.dispensed_qty_base, ln.administered_qty_base), ln.returned_qty_base);
      if (qty.lte(0) || qty.gt(remaining)) {
        throw new BadRequestException(`Cannot administer ${qty.toString()}; only ${remaining.toString()} unadministered on ward.`);
      }

      const vPatientId = await this.ledger.getVirtualLocationId('V_PATIENT', tx);
      const { movement: mv } = await this.ledger.postMovement(
        {
          productId: ln.product_id,
          batchId: input.batchId,
          quantityBase: formatQty(qty),
          fromLocationId: order.ward_location_id,
          fromState: 'AVAILABLE',
          toLocationId: vPatientId,
          toState: 'AVAILABLE',
          movementType: 'INPATIENT_ADMINISTRATION',
          sourceType: 'medication_administration',
          sourceId: adminId,
          sourceLineId: ln.id,
          referenceNumber: order.order_number,
          notes: input.notes || 'Administered on ward',
          actor: input.actor,
        },
        tx,
      );

      await tx.query(
        `INSERT INTO medication_administrations (
           id, medication_order_id, medication_order_line_id, patient_id, ward_location_id,
           product_id, batch_id, qty_administered_base, stock_movement_id, administered_by, notes
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        [
          adminId,
          order.id,
          ln.id,
          order.patient_id,
          order.ward_location_id,
          ln.product_id,
          input.batchId,
          formatQty(qty),
          mv!.id,
          input.actor.userId,
          input.notes || '',
        ],
      );

      await tx.query(
        `UPDATE medication_order_lines SET administered_qty_base = $2 WHERE id = $1`,
        [ln.id, formatQty(addDec(ln.administered_qty_base, qty))],
      );
    });
    return this.getMedicationOrder(input.orderId);
  }

  async returnUnusedInpatientMedication(input: {
    orderId: string;
    orderLineId: string;
    batchId: string;
    qtyReturnedBase: string | number;
    notes?: string;
    actor: LedgerActor;
  }) {
    const retId = uuid();
    await this.db.transaction(async (tx) => {
      const oRes = await tx.query<any>('SELECT * FROM medication_orders WHERE id = $1 FOR UPDATE', [
        input.orderId,
      ]);
      const order = oRes.rows[0];
      if (!order) throw new NotFoundException('Medication order not found.');

      const lRes = await tx.query<any>(
        'SELECT * FROM medication_order_lines WHERE id = $1 AND medication_order_id = $2 FOR UPDATE',
        [input.orderLineId, order.id],
      );
      const ln = lRes.rows[0];
      if (!ln) throw new NotFoundException('Medication order line not found.');

      const qty = dec(input.qtyReturnedBase);
      const remaining = subDec(subDec(ln.dispensed_qty_base, ln.administered_qty_base), ln.returned_qty_base);
      if (qty.lte(0) || qty.gt(remaining)) {
        throw new BadRequestException(`Cannot return ${qty.toString()}; only ${remaining.toString()} unused.`);
      }

      const retNumber = await this.numbering.nextNumber('IPR', order.ward_location_id, tx);
      const { movement: mv } = await this.ledger.postMovement(
        {
          productId: ln.product_id,
          batchId: input.batchId,
          quantityBase: formatQty(qty),
          fromLocationId: order.ward_location_id,
          fromState: 'AVAILABLE',
          toLocationId: order.supplying_location_id,
          toState: 'QUARANTINED',
          movementType: 'INPATIENT_UNUSED_RETURN',
          sourceType: 'inpatient_return',
          sourceId: retId,
          sourceLineId: ln.id,
          referenceNumber: retNumber,
          notes: input.notes || 'Unused inpatient medication returned to pharmacy quarantine',
          actor: input.actor,
        },
        tx,
      );

      await tx.query(
        `INSERT INTO inpatient_returns (
           id, return_number, medication_order_id, medication_order_line_id, patient_id,
           ward_location_id, pharmacy_location_id, product_id, batch_id, qty_returned_base,
           quarantine_movement_id, status, returned_by, inspection_notes
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'QUARANTINED',$12,$13)`,
        [
          retId,
          retNumber,
          order.id,
          ln.id,
          order.patient_id,
          order.ward_location_id,
          order.supplying_location_id,
          ln.product_id,
          input.batchId,
          formatQty(qty),
          mv!.id,
          input.actor.userId,
          input.notes || '',
        ],
      );

      await tx.query(
        `UPDATE medication_order_lines SET returned_qty_base = $2 WHERE id = $1`,
        [ln.id, formatQty(addDec(ln.returned_qty_base, qty))],
      );
      await tx.query(
        `UPDATE medication_orders SET status = 'PARTIALLY_RETURNED', updated_at = NOW() WHERE id = $1`,
        [order.id],
      );
    });

    const res = await this.db.query('SELECT * FROM inpatient_returns WHERE id = $1', [retId]);
    return res.rows[0];
  }

  async inspectInpatientReturn(input: {
    returnId: string;
    disposition: 'RESTOCKED' | 'DESTROYED';
    witnessUserId?: string | null;
    notes?: string;
    actor: LedgerActor;
  }) {
    await this.db.transaction(async (tx) => {
      const rRes = await tx.query<any>(
        `SELECT ir.*, p.control_class
         FROM inpatient_returns ir JOIN products p ON p.id = ir.product_id
         WHERE ir.id = $1 FOR UPDATE`,
        [input.returnId],
      );
      const ret = rRes.rows[0];
      if (!ret) throw new NotFoundException('Inpatient return not found.');
      if (ret.status !== 'QUARANTINED') {
        throw new ConflictException(`Return is already ${ret.status}.`);
      }

      if (ret.control_class === 'CONTROLLED') {
        await this.verifyControlledDrugAuthority(
          ret.pharmacy_location_id,
          input.actor,
          input.witnessUserId,
          tx,
        );
      }

      let destLoc = ret.pharmacy_location_id;
      let destState: 'AVAILABLE' | 'DAMAGED' = 'AVAILABLE';
      let mvType = 'QUARANTINE_RESTOCK';
      if (input.disposition === 'DESTROYED') {
        destLoc = await this.ledger.getVirtualLocationId('V_WASTAGE', tx);
        destState = 'DAMAGED';
        mvType = 'QUARANTINE_DESTRUCTION';
      }

      const { movement: mv } = await this.ledger.postMovement(
        {
          productId: ret.product_id,
          batchId: ret.batch_id,
          quantityBase: ret.qty_returned_base,
          fromLocationId: ret.pharmacy_location_id,
          fromState: 'QUARANTINED',
          toLocationId: destLoc,
          toState: destState,
          movementType: mvType,
          sourceType: 'inpatient_return_inspection',
          sourceId: ret.id,
          referenceNumber: ret.return_number,
          notes: input.notes || `Quarantine inspection: ${input.disposition}`,
          actor: input.actor,
        },
        tx,
      );

      await tx.query(
        `UPDATE inpatient_returns
         SET status = $2, disposition_movement_id = $3, inspected_by = $4,
             witness_user_id = $5, inspection_notes = $6, inspected_at = NOW()
         WHERE id = $1`,
        [
          ret.id,
          input.disposition,
          mv!.id,
          input.actor.userId,
          input.witnessUserId || null,
          input.notes || '',
        ],
      );

      if (ret.control_class === 'CONTROLLED') {
        await this.appendControlledRegisterEntry(
          {
            locationId: ret.pharmacy_location_id,
            productId: ret.product_id,
            batchId: ret.batch_id,
            stockMovementId: String(mv!.id),
            movementType: input.disposition === 'RESTOCKED' ? 'RETURN' : 'DESTRUCTION',
            patientId: ret.patient_id,
            referenceNumber: ret.return_number,
            qtyInBase: input.disposition === 'RESTOCKED' ? ret.qty_returned_base : 0,
            qtyOutBase: input.disposition === 'DESTROYED' ? ret.qty_returned_base : 0,
            balanceAfterBase: String(input.disposition === 'RESTOCKED' ? mv!.after_to_balance : mv!.after_from_balance),
            pharmacistUserId: input.actor.userId,
            witnessUserId: input.witnessUserId || null,
            notes: `Inpatient return ${input.disposition}`,
          },
          tx,
        );
      }
    });

    const out = await this.db.query('SELECT * FROM inpatient_returns WHERE id = $1', [input.returnId]);
    return out.rows[0];
  }

  async listMedicationOrders(wardLocationId?: string) {
    const params: unknown[] = [];
    const where = wardLocationId ? (params.push(wardLocationId), 'WHERE mo.ward_location_id = $1') : '';
    const res = await this.db.query(
      `SELECT mo.*, pt.mrn, pt.full_name AS patient_name,
              wl.name AS ward_name, sl.name AS supplying_location_name
       FROM medication_orders mo
       JOIN patients pt ON pt.id = mo.patient_id
       JOIN locations wl ON wl.id = mo.ward_location_id
       JOIN locations sl ON sl.id = mo.supplying_location_id
       ${where}
       ORDER BY mo.created_at DESC LIMIT 100`,
      params,
    );
    return res.rows;
  }

  async getMedicationOrder(orderId: string) {
    const oRes = await this.db.query<any>(
      `SELECT mo.*, pt.mrn, pt.full_name AS patient_name,
              wl.name AS ward_name, sl.name AS supplying_location_name
       FROM medication_orders mo
       JOIN patients pt ON pt.id = mo.patient_id
       JOIN locations wl ON wl.id = mo.ward_location_id
       JOIN locations sl ON sl.id = mo.supplying_location_id
       WHERE mo.id = $1`,
      [orderId],
    );
    if (!oRes.rows[0]) return null;
    const [lines, admins, returns] = await Promise.all([
      this.db.query(
        `SELECT mol.*, p.sku, p.brand_name, p.strength, p.control_class
         FROM medication_order_lines mol JOIN products p ON p.id = mol.product_id
         WHERE mol.medication_order_id = $1`,
        [orderId],
      ),
      this.db.query(
        `SELECT ma.*, b.lot_number, u.full_name AS administered_by_name
         FROM medication_administrations ma
         JOIN batches b ON b.id = ma.batch_id
         JOIN users u ON u.id = ma.administered_by
         WHERE ma.medication_order_id = $1 ORDER BY ma.administered_at DESC`,
        [orderId],
      ),
      this.db.query(
        `SELECT ir.*, b.lot_number FROM inpatient_returns ir JOIN batches b ON b.id = ir.batch_id
         WHERE ir.medication_order_id = $1 ORDER BY ir.returned_at DESC`,
        [orderId],
      ),
    ]);
    return { ...oRes.rows[0], lines: lines.rows, administrations: admins.rows, returns: returns.rows };
  }

  // ==================== WARD STOCK CONSUMPTION ====================

  async recordWardConsumption(input: {
    wardLocationId: string;
    productId: string;
    quantityBase: string | number;
    notes?: string;
    actor: LedgerActor;
  }) {
    const wardEnabled = await this.config.getValue<boolean>('WF.WARD_ORDERING', input.wardLocationId);
    if (!wardEnabled) {
      throw new BadRequestException('Ward stock ordering & consumption is disabled (WF.WARD_ORDERING = false).');
    }

    const records: any[] = [];
    await this.db.transaction(async (tx) => {
      const vPatientId = await this.ledger.getVirtualLocationId('V_PATIENT', tx);
      const plan = await this.ledger.allocateFefo(
        {
          locationId: input.wardLocationId,
          productId: input.productId,
          quantityBase: formatQty(dec(input.quantityBase)),
          actor: input.actor,
        },
        tx,
      );
      const num = await this.numbering.nextNumber('WCS', input.wardLocationId, tx);

      for (const a of plan.allocations) {
        const id = uuid();
        const { movement: mv } = await this.ledger.postMovement(
          {
            productId: input.productId,
            batchId: a.batchId,
            quantityBase: a.quantityBase,
            fromLocationId: input.wardLocationId,
            fromState: 'AVAILABLE',
            toLocationId: vPatientId,
            toState: 'AVAILABLE',
            unitCost: a.unitCost,
            movementType: 'WARD_CONSUMPTION',
            sourceType: 'ward_consumption',
            sourceId: id,
            referenceNumber: num,
            notes: input.notes || 'Ward stock consumption',
            actor: input.actor,
          },
          tx,
        );
        await tx.query(
          `INSERT INTO ward_consumptions (id, consumption_number, ward_location_id, product_id, batch_id, qty_base, stock_movement_id, recorded_by, notes)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
          [id, num, input.wardLocationId, input.productId, a.batchId, a.quantityBase, mv!.id, input.actor.userId, input.notes || ''],
        );
        records.push({ id, consumptionNumber: num, batchId: a.batchId, qtyBase: a.quantityBase, movementId: mv!.id });
      }
    });

    return { items: records };
  }

  // ==================== CONTROLLED DRUG REGISTER & END-TO-END TRACEABILITY ====================

  async listControlledDrugRegister(locationId?: string, productId?: string) {
    const params: unknown[] = [];
    const clauses: string[] = [];
    if (locationId) {
      params.push(locationId);
      clauses.push(`cdr.location_id = $${params.length}`);
    }
    if (productId) {
      params.push(productId);
      clauses.push(`cdr.product_id = $${params.length}`);
    }
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    const res = await this.db.query(
      `SELECT cdr.*, l.name AS location_name, p.sku, p.brand_name, p.strength,
              b.lot_number, b.expiry_date, pt.mrn, pt.full_name AS patient_name,
              pu.full_name AS pharmacist_name, wu.full_name AS witness_name
       FROM controlled_drug_register cdr
       JOIN locations l ON l.id = cdr.location_id
       JOIN products p ON p.id = cdr.product_id
       JOIN batches b ON b.id = cdr.batch_id
       LEFT JOIN patients pt ON pt.id = cdr.patient_id
       JOIN users pu ON pu.id = cdr.pharmacist_user_id
       LEFT JOIN users wu ON wu.id = cdr.witness_user_id
       ${where}
       ORDER BY cdr.seq DESC
       LIMIT 200`,
      params,
    );
    return res.rows;
  }

  /**
   * Phase 4 Mandatory Exit Gate: traces every dispensed batch end-to-end
   * from Patient -> Dispense -> Stock Movement -> Batch -> Supplier GRN & PO.
   */
  async traceDispenseToSupplier(dispenseId: string) {
    const dispense = await this.getDispense(dispenseId);
    if (!dispense) throw new NotFoundException('Dispense record not found.');

    const batchTraces = [];
    for (const ln of dispense.lines as any[]) {
      const provenance = await this.db.query<any>(
        `SELECT b.id AS batch_id, b.lot_number, b.expiry_date,
                g.id AS grn_id, g.document_number AS grn_number, g.posted_at AS received_at,
                po.id AS po_id, po.document_number AS po_number,
                s.id AS supplier_id, s.code AS supplier_code, s.name AS supplier_name
         FROM batches b
         LEFT JOIN grn_lines gl ON gl.batch_id = b.id
         LEFT JOIN grns g ON g.id = gl.grn_id
         LEFT JOIN purchase_orders po ON po.id = g.po_id
         LEFT JOIN suppliers s ON s.id = COALESCE(g.supplier_id, b.supplier_id)
         WHERE b.id = $1
         ORDER BY g.posted_at ASC NULLS LAST
         LIMIT 1`,
        [ln.batch_id],
      );

      const movements = await this.db.query<any>(
        `SELECT sm.seq, sm.posted_at, sm.movement_type, sm.quantity_base, sm.reference_number,
                fl.name AS from_location, sm.from_state, tl.name AS to_location, sm.to_state
         FROM stock_movement sm
         JOIN locations fl ON fl.id = sm.from_location_id
         JOIN locations tl ON tl.id = sm.to_location_id
         WHERE sm.batch_id = $1
         ORDER BY sm.seq ASC`,
        [ln.batch_id],
      );

      batchTraces.push({
        productId: ln.product_id,
        sku: ln.sku,
        brandName: ln.brand_name,
        lotNumber: ln.lot_number,
        expiryDate: ln.expiry_date,
        dispensedQtyBase: ln.quantity_base,
        dispenseMovementId: ln.stock_movement_id,
        supplierOrigin: provenance.rows[0] || null,
        fullChainOfCustody: movements.rows,
      });
    }

    return {
      dispenseId: dispense.id,
      dispenseNumber: dispense.dispense_number,
      dispenseType: dispense.dispense_type,
      dispensedAt: dispense.dispensed_at,
      dispensedBy: dispense.dispensed_by_name,
      witness: dispense.witness_name || null,
      patient: {
        id: dispense.patient_id,
        mrn: dispense.mrn,
        fullName: dispense.patient_name,
        sex: dispense.patient_sex,
      },
      batches: batchTraces,
    };
  }
}
