import { Body, Controller, Get, NotFoundException, Param, Post, Query, Req } from '@nestjs/common';
import { PERMISSIONS } from '@pharmacy/shared';
import { ClinicalService } from './clinical.service';
import { RequirePermission } from '../identity/auth.types';
import { AuthenticatedRequest } from '../identity/auth.guard';

@Controller('api/clinical')
export class ClinicalController {
  constructor(private readonly clinical: ClinicalService) {}

  private actorFrom(req: AuthenticatedRequest) {
    const u = req.user!;
    return {
      userId: u.userId,
      username: u.username,
      roles: u.roles,
      permissions: u.effectivePermissions,
      deviceId: u.deviceId,
      ipAddress: req.ip,
    };
  }

  // --- Patients & Allergies ---

  @Get('patients')
  @RequirePermission(PERMISSIONS.PATIENTS_VIEW)
  async searchPatients(
    @Query('q') q?: string,
    @Query('admissionStatus') admissionStatus?: string,
  ) {
    return { items: await this.clinical.searchPatients(q, admissionStatus) };
  }

  @Post('patients')
  @RequirePermission(PERMISSIONS.PATIENTS_MANAGE)
  async createPatient(
    @Body()
    body: {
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
    },
    @Req() req: AuthenticatedRequest,
  ) {
    return this.clinical.createPatient({ ...body, actor: this.actorFrom(req) });
  }

  @Get('patients/:id')
  @RequirePermission(PERMISSIONS.PATIENTS_VIEW)
  async getPatient(@Param('id') id: string, @Req() req: AuthenticatedRequest) {
    return this.clinical.getPatient(id, this.actorFrom(req));
  }

  @Post('patients/:id/allergies')
  @RequirePermission(PERMISSIONS.PATIENTS_MANAGE)
  async addAllergy(
    @Param('id') id: string,
    @Body()
    body: {
      allergenName: string;
      genericId?: string | null;
      severity?: 'MILD' | 'MODERATE' | 'SEVERE' | 'ANAPHYLAXIS';
      reaction?: string;
    },
    @Req() req: AuthenticatedRequest,
  ) {
    return this.clinical.addPatientAllergy({ patientId: id, ...body, actor: this.actorFrom(req) });
  }

  @Post('patients/:id/admission')
  @RequirePermission(PERMISSIONS.PATIENTS_MANAGE)
  async updateAdmission(
    @Param('id') id: string,
    @Body()
    body: {
      admissionStatus: 'OUTPATIENT' | 'INPATIENT' | 'DISCHARGED';
      wardLocationId?: string | null;
      bedNumber?: string;
    },
    @Req() req: AuthenticatedRequest,
  ) {
    return this.clinical.updateAdmissionStatus({ patientId: id, ...body, actor: this.actorFrom(req) });
  }

  // --- Outpatient Prescriptions ---

  @Get('prescriptions')
  @RequirePermission(PERMISSIONS.PATIENTS_VIEW)
  async listPrescriptions(
    @Query('locationId') locationId?: string,
    @Query('status') status?: string,
  ) {
    return { items: await this.clinical.listPrescriptions(locationId || undefined, status || undefined) };
  }

  @Get('prescriptions/:id')
  @RequirePermission(PERMISSIONS.PATIENTS_VIEW)
  async getPrescription(@Param('id') id: string) {
    const rx = await this.clinical.getPrescription(id);
    if (!rx) throw new NotFoundException('Prescription not found.');
    return rx;
  }

  @Post('prescriptions')
  @RequirePermission(PERMISSIONS.DISPENSE_PERFORM, 'locationId')
  async createPrescription(
    @Body()
    body: {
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
    },
    @Req() req: AuthenticatedRequest,
  ) {
    return this.clinical.createPrescription({ ...body, actor: this.actorFrom(req) });
  }

  @Post('prescriptions/:id/verify')
  @RequirePermission(PERMISSIONS.PRESCRIPTION_VERIFY)
  async verifyPrescription(
    @Param('id') id: string,
    @Body() body: { approve: boolean; notes?: string },
    @Req() req: AuthenticatedRequest,
  ) {
    return this.clinical.verifyPrescription({
      prescriptionId: id,
      approve: body.approve !== false,
      notes: body.notes,
      actor: this.actorFrom(req),
    });
  }

  @Post('prescriptions/:id/dispense')
  @RequirePermission(PERMISSIONS.DISPENSE_PERFORM)
  async dispensePrescription(
    @Param('id') id: string,
    @Body() body: { witnessUserId?: string | null; saleId?: string | null; overrideReason?: string },
    @Req() req: AuthenticatedRequest,
  ) {
    return this.clinical.dispensePrescription({
      prescriptionId: id,
      witnessUserId: body.witnessUserId,
      saleId: body.saleId,
      overrideReason: body.overrideReason,
      actor: this.actorFrom(req),
    });
  }

  // --- Inpatient Orders, Ward Administration & Unused Returns ---

  @Get('medication-orders')
  @RequirePermission(PERMISSIONS.PATIENTS_VIEW)
  async listMedicationOrders(@Query('wardLocationId') wardLocationId?: string) {
    return { items: await this.clinical.listMedicationOrders(wardLocationId || undefined) };
  }

  @Get('medication-orders/:id')
  @RequirePermission(PERMISSIONS.PATIENTS_VIEW)
  async getMedicationOrder(@Param('id') id: string) {
    const order = await this.clinical.getMedicationOrder(id);
    if (!order) throw new NotFoundException('Medication order not found.');
    return order;
  }

  @Post('medication-orders')
  @RequirePermission(PERMISSIONS.DISPENSE_PERFORM)
  async createMedicationOrder(
    @Body()
    body: {
      patientId: string;
      wardLocationId: string;
      supplyingLocationId: string;
      prescriberName: string;
      overrideReason?: string;
      lines: Array<{ productId: string; quantityBase: string | number; directions?: string }>;
    },
    @Req() req: AuthenticatedRequest,
  ) {
    return this.clinical.createMedicationOrder({ ...body, actor: this.actorFrom(req) });
  }

  @Post('medication-orders/:id/review')
  @RequirePermission(PERMISSIONS.PRESCRIPTION_VERIFY)
  async reviewMedicationOrder(
    @Param('id') id: string,
    @Body() body: { notes?: string },
    @Req() req: AuthenticatedRequest,
  ) {
    return this.clinical.reviewMedicationOrder(id, body.notes || '', this.actorFrom(req));
  }

  @Post('medication-orders/:id/dispense')
  @RequirePermission(PERMISSIONS.DISPENSE_PERFORM)
  async dispenseMedicationOrder(
    @Param('id') id: string,
    @Body() body: { witnessUserId?: string | null },
    @Req() req: AuthenticatedRequest,
  ) {
    return this.clinical.dispenseMedicationOrder({
      orderId: id,
      witnessUserId: body.witnessUserId,
      actor: this.actorFrom(req),
    });
  }

  @Post('medication-orders/:id/administer')
  @RequirePermission(PERMISSIONS.ORDER_RECEIPT_CONFIRM)
  async administer(
    @Param('id') id: string,
    @Body() body: { orderLineId: string; batchId: string; qtyAdministeredBase: string | number; notes?: string },
    @Req() req: AuthenticatedRequest,
  ) {
    return this.clinical.recordAdministration({ orderId: id, ...body, actor: this.actorFrom(req) });
  }

  @Post('medication-orders/:id/returns')
  @RequirePermission(PERMISSIONS.ORDER_RECEIPT_CONFIRM)
  async returnUnused(
    @Param('id') id: string,
    @Body() body: { orderLineId: string; batchId: string; qtyReturnedBase: string | number; notes?: string },
    @Req() req: AuthenticatedRequest,
  ) {
    return this.clinical.returnUnusedInpatientMedication({ orderId: id, ...body, actor: this.actorFrom(req) });
  }

  @Post('inpatient-returns/:returnId/inspect')
  @RequirePermission(PERMISSIONS.PRESCRIPTION_VERIFY)
  async inspectReturn(
    @Param('returnId') returnId: string,
    @Body() body: { disposition: 'RESTOCKED' | 'DESTROYED'; witnessUserId?: string | null; notes?: string },
    @Req() req: AuthenticatedRequest,
  ) {
    return this.clinical.inspectInpatientReturn({ returnId, ...body, actor: this.actorFrom(req) });
  }

  // --- Ward Stock Consumption ---

  @Post('ward-consumption')
  @RequirePermission(PERMISSIONS.ORDER_WARD_CREATE, 'wardLocationId')
  async recordWardConsumption(
    @Body() body: { wardLocationId: string; productId: string; quantityBase: string | number; notes?: string },
    @Req() req: AuthenticatedRequest,
  ) {
    return this.clinical.recordWardConsumption({ ...body, actor: this.actorFrom(req) });
  }

  // --- Controlled Drug Register & End-to-End Traceability ---

  @Get('controlled-register')
  @RequirePermission(PERMISSIONS.INVENTORY_VIEW)
  async listControlledRegister(
    @Query('locationId') locationId?: string,
    @Query('productId') productId?: string,
  ) {
    return {
      items: await this.clinical.listControlledDrugRegister(
        locationId || undefined,
        productId || undefined,
      ),
    };
  }

  @Get('trace/dispense/:dispenseId')
  @RequirePermission(PERMISSIONS.PATIENTS_VIEW)
  async traceDispense(@Param('dispenseId') dispenseId: string) {
    return this.clinical.traceDispenseToSupplier(dispenseId);
  }
}
