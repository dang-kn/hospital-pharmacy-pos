import { Body, Controller, Get, NotFoundException, Param, Post, Query, Req } from '@nestjs/common';
import { PERMISSIONS } from '@pharmacy/shared';
import { PosService, PaymentMethod } from './pos.service';
import { RequirePermission } from '../identity/auth.types';
import { AuthenticatedRequest } from '../identity/auth.guard';

@Controller('api/pos')
export class PosController {
  constructor(private readonly pos: PosService) {}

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

  @Get('shifts')
  @RequirePermission(PERMISSIONS.INVENTORY_VIEW)
  async listShifts(@Query('locationId') locationId?: string) {
    return { items: await this.pos.listShifts(locationId || undefined) };
  }

  @Post('shifts/open')
  @RequirePermission(PERMISSIONS.POS_SHIFT_OPERATE, 'locationId')
  async openShift(
    @Body() body: { locationId: string; openingFloat: string | number; notes?: string },
    @Req() req: AuthenticatedRequest,
  ) {
    return this.pos.openShift({ ...body, actor: this.actorFrom(req) });
  }

  @Post('shifts/:id/close')
  @RequirePermission(PERMISSIONS.POS_SHIFT_OPERATE)
  async closeShift(
    @Param('id') id: string,
    @Body() body: { countedCash: string | number; notes?: string },
    @Req() req: AuthenticatedRequest,
  ) {
    return this.pos.closeShift({ shiftId: id, ...body, actor: this.actorFrom(req) });
  }

  @Post('shifts/:id/reconcile')
  @RequirePermission(PERMISSIONS.POS_SHIFT_RECONCILE)
  async reconcileShift(
    @Param('id') id: string,
    @Body() body: { notes?: string },
    @Req() req: AuthenticatedRequest,
  ) {
    return this.pos.reconcileShift(id, body?.notes || '', this.actorFrom(req));
  }

  @Get('shifts/:id/reconciliation')
  @RequirePermission(PERMISSIONS.INVENTORY_VIEW)
  async shiftReconciliation(@Param('id') id: string) {
    return this.pos.getShiftReconciliation(id);
  }

  @Get('sales')
  @RequirePermission(PERMISSIONS.INVENTORY_VIEW)
  async listSales(@Query('locationId') locationId?: string) {
    return { items: await this.pos.listSales(locationId || undefined) };
  }

  @Get('sales/:id')
  @RequirePermission(PERMISSIONS.INVENTORY_VIEW)
  async getSale(@Param('id') id: string) {
    const s = await this.pos.getSale(id);
    if (!s) throw new NotFoundException('Sale not found.');
    return s;
  }

  @Post('sales')
  @RequirePermission(PERMISSIONS.POS_SALE_CREATE, 'locationId')
  async createSale(
    @Body()
    body: {
      locationId: string;
      shiftId?: string | null;
      saleType?: 'OTC' | 'PRESCRIPTION' | 'CREDIT' | 'INSURANCE';
      patientId?: string | null;
      customerName?: string;
      prescriptionId?: string | null;
      payerCode?: string | null;
      discountPercent?: number;
      discountReason?: string;
      lines: Array<{
        productId: string;
        packId?: string | null;
        quantity: string | number;
        overrideBatchId?: string | null;
        overrideReason?: string | null;
        unitPrice?: unknown;
        price?: unknown;
        overridePrice?: unknown;
      }>;
      payments: Array<{
        method: PaymentMethod;
        amount: string | number;
        externalReference?: string;
        payerAuthCode?: string;
      }>;
    },
    @Req() req: AuthenticatedRequest,
  ) {
    const idemp = typeof req.headers['idempotency-key'] === 'string' ? req.headers['idempotency-key'] : null;
    return this.pos.createSale({ ...body, idempotencyKey: idemp, actor: this.actorFrom(req) });
  }

  @Post('refunds')
  @RequirePermission(PERMISSIONS.POS_REFUND_REQUEST)
  async requestRefund(
    @Body()
    body: {
      saleId: string;
      shiftId?: string | null;
      reason: string;
      refundMethod: 'CASH' | 'CARD' | 'TRANSFER' | 'CREDIT_NOTE';
      lines: Array<{ saleLineId: string; qtyBase: string | number }>;
    },
    @Req() req: AuthenticatedRequest,
  ) {
    return this.pos.requestRefund({ ...body, actor: this.actorFrom(req) });
  }

  @Post('refunds/:id/approve')
  @RequirePermission(PERMISSIONS.POS_REFUND_APPROVE)
  async approveRefund(@Param('id') id: string, @Req() req: AuthenticatedRequest) {
    return this.pos.approveRefund(id, this.actorFrom(req));
  }

  @Post('held-sales')
  @RequirePermission(PERMISSIONS.POS_SALE_CREATE, 'locationId')
  async holdSale(
    @Body() body: { locationId: string; customerName?: string; payload: Record<string, unknown> },
    @Req() req: AuthenticatedRequest,
  ) {
    return this.pos.holdSale({ ...body, actor: this.actorFrom(req) });
  }

  @Get('held-sales')
  @RequirePermission(PERMISSIONS.INVENTORY_VIEW)
  async listHeldSales(@Query('locationId') locationId: string) {
    return { items: await this.pos.listHeldSales(locationId) };
  }

  @Get('accountability')
  @RequirePermission(PERMISSIONS.REPORTS_VIEW)
  async accountability(@Query('locationId') locationId: string) {
    return this.pos.getDispensaryAccountabilityReport(locationId);
  }
}
