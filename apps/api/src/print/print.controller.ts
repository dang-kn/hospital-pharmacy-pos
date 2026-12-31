import { Controller, Get, Param, Query, Req } from '@nestjs/common';
import { PERMISSIONS } from '@pharmacy/shared';
import { PrintService } from './print.service';
import { RequirePermission } from '../identity/auth.types';
import { AuthenticatedRequest } from '../identity/auth.guard';

@Controller('api/print')
export class PrintController {
  constructor(private readonly print: PrintService) {}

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

  @Get('order-slip/:requisitionId')
  @RequirePermission(PERMISSIONS.INVENTORY_VIEW)
  async orderSlip(
    @Param('requisitionId') requisitionId: string,
    @Query('width') width: '80mm' | '58mm' | undefined,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.print.printOrderSlip(requisitionId, this.actorFrom(req), width);
  }

  @Get('internal-invoice/:invoiceId')
  @RequirePermission(PERMISSIONS.INVENTORY_VIEW)
  async internalInvoice(@Param('invoiceId') invoiceId: string, @Req() req: AuthenticatedRequest) {
    return this.print.printInternalInvoiceA4(invoiceId, this.actorFrom(req));
  }

  @Get('receipt/:saleId')
  @RequirePermission(PERMISSIONS.INVENTORY_VIEW)
  async receipt(
    @Param('saleId') saleId: string,
    @Query('width') width: '80mm' | '58mm' | undefined,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.print.printPaymentReceipt(saleId, this.actorFrom(req), width);
  }

  @Get('dispensing-label/:dispenseId')
  @RequirePermission(PERMISSIONS.PATIENTS_VIEW)
  async dispensingLabel(@Param('dispenseId') dispenseId: string, @Req() req: AuthenticatedRequest) {
    return this.print.printDispensingLabels(dispenseId, this.actorFrom(req));
  }
}
