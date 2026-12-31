import { Body, Controller, Get, NotFoundException, Param, Post, Query, Req } from '@nestjs/common';
import { PERMISSIONS, StockState } from '@pharmacy/shared';
import { ControlService } from './control.service';
import { RequirePermission } from '../identity/auth.types';
import { AuthenticatedRequest } from '../identity/auth.guard';

@Controller('api/control')
export class ControlController {
  constructor(private readonly control: ControlService) {}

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

  @Get('stock-counts')
  @RequirePermission(PERMISSIONS.INVENTORY_VIEW)
  async listCounts(@Query('locationId') locationId?: string) {
    return { items: await this.control.listStockCounts(locationId || undefined) };
  }

  @Get('stock-counts/:id')
  @RequirePermission(PERMISSIONS.INVENTORY_VIEW)
  async getCount(@Param('id') id: string) {
    const c = await this.control.getStockCount(id, true);
    if (!c) throw new NotFoundException('Stock count not found.');
    return c;
  }

  @Post('stock-counts')
  @RequirePermission(PERMISSIONS.STOCKCOUNT_ENTER, 'locationId')
  async startCount(
    @Body() body: { locationId: string; countType: 'FULL' | 'CYCLE'; productIds?: string[]; notes?: string },
    @Req() req: AuthenticatedRequest,
  ) {
    return this.control.startStockCount({ ...body, actor: this.actorFrom(req) });
  }

  @Post('stock-counts/:id/entries')
  @RequirePermission(PERMISSIONS.STOCKCOUNT_ENTER)
  async recordEntries(
    @Param('id') id: string,
    @Body()
    body: {
      isRecount?: boolean;
      lines: Array<{ countLineId: string; countedQtyBase: string | number; notes?: string }>;
    },
    @Req() req: AuthenticatedRequest,
  ) {
    return this.control.recordCountEntries({ countId: id, ...body, actor: this.actorFrom(req) });
  }

  @Post('stock-counts/:id/verify')
  @RequirePermission(PERMISSIONS.STOCKCOUNT_VERIFY)
  async verifyCount(@Param('id') id: string, @Req() req: AuthenticatedRequest) {
    return this.control.verifyStockCount(id, this.actorFrom(req));
  }

  @Post('stock-counts/:id/post')
  @RequirePermission(PERMISSIONS.ADJUSTMENT_APPROVE)
  async postCount(@Param('id') id: string, @Req() req: AuthenticatedRequest) {
    return this.control.approveAndPostStockCount(id, this.actorFrom(req));
  }

  @Post('adjustments')
  @RequirePermission(PERMISSIONS.ADJUSTMENT_CREATE, 'locationId')
  async createAdjustment(
    @Body()
    body: {
      locationId: string;
      adjustmentType: 'DAMAGE_WRITEOFF' | 'EXPIRY_WRITEOFF' | 'MANUAL_ADJUSTMENT';
      reason: string;
      lines: Array<{ productId: string; batchId: string; sourceState?: StockState; deltaQtyBase: string | number }>;
    },
    @Req() req: AuthenticatedRequest,
  ) {
    return this.control.createAdjustment({ ...body, actor: this.actorFrom(req) });
  }

  @Post('adjustments/:id/approve')
  @RequirePermission(PERMISSIONS.ADJUSTMENT_APPROVE)
  async approveAdjustment(@Param('id') id: string, @Req() req: AuthenticatedRequest) {
    return this.control.approveAdjustment(id, this.actorFrom(req));
  }

  @Get('expiry-monitor')
  @RequirePermission(PERMISSIONS.INVENTORY_VIEW)
  async expiryMonitor(@Query('locationId') locationId?: string) {
    return this.control.getExpiryMonitor(locationId || undefined);
  }

  @Post('recalls')
  @RequirePermission(PERMISSIONS.INVENTORY_RECALL)
  async recall(
    @Body() body: { batchId: string; reason: string; authorityRef?: string },
    @Req() req: AuthenticatedRequest,
  ) {
    return this.control.initiateBatchRecall({ ...body, actor: this.actorFrom(req) });
  }

  @Post('supplier-invoices')
  @RequirePermission(PERMISSIONS.PROCUREMENT_INVOICE_MANAGE)
  async createSupplierInvoice(
    @Body()
    body: {
      invoiceNumber: string;
      supplierId: string;
      poId?: string | null;
      grnId?: string | null;
      invoiceDate?: string;
      dueDate?: string;
      invoiceAmount: string | number;
      notes?: string;
    },
    @Req() req: AuthenticatedRequest,
  ) {
    return this.control.recordSupplierInvoice({ ...body, actor: this.actorFrom(req) });
  }

  @Post('supplier-invoices/:id/pay')
  @RequirePermission(PERMISSIONS.PROCUREMENT_INVOICE_MANAGE)
  async paySupplierInvoice(
    @Param('id') id: string,
    @Body() body: { amount: string | number; paymentMethod: string; externalRef?: string },
    @Req() req: AuthenticatedRequest,
  ) {
    return this.control.paySupplierInvoice({ invoiceId: id, ...body, actor: this.actorFrom(req) });
  }
}
