import { Body, Controller, Get, NotFoundException, Param, Post, Query, Req } from '@nestjs/common';
import { PERMISSIONS, StockState } from '@pharmacy/shared';
import { ProcurementService } from './procurement.service';
import { RequirePermission } from '../identity/auth.types';
import { AuthenticatedRequest } from '../identity/auth.guard';

@Controller('api/procurement')
export class ProcurementController {
  constructor(private readonly procurement: ProcurementService) {}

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

  @Get('suppliers')
  @RequirePermission(PERMISSIONS.INVENTORY_VIEW)
  async listSuppliers() {
    return { items: await this.procurement.listSuppliers() };
  }

  @Post('suppliers')
  @RequirePermission(PERMISSIONS.PROCUREMENT_SUPPLIERS_MANAGE)
  async createSupplier(
    @Body()
    body: {
      code: string;
      name: string;
      contactName?: string;
      phone?: string;
      email?: string;
      address?: string;
      paymentTermsDays?: number;
      licenceNumber?: string;
    },
    @Req() req: AuthenticatedRequest,
  ) {
    return this.procurement.createSupplier({ ...body, actor: this.actorFrom(req) });
  }

  @Get('purchase-orders')
  @RequirePermission(PERMISSIONS.INVENTORY_VIEW)
  async listPos() {
    return { items: await this.procurement.listPurchaseOrders() };
  }

  @Get('purchase-orders/:id')
  @RequirePermission(PERMISSIONS.INVENTORY_VIEW)
  async getPo(@Param('id') id: string) {
    const po = await this.procurement.getPurchaseOrder(id);
    if (!po) throw new NotFoundException('Purchase order not found.');
    return po;
  }

  @Post('purchase-orders')
  @RequirePermission(PERMISSIONS.PROCUREMENT_PO_CREATE)
  async createPo(
    @Body()
    body: {
      supplierId: string;
      locationId: string;
      expectedDate?: string | null;
      notes?: string;
      lines: Array<{
        productId: string;
        packId?: string | null;
        quantity: string | number;
        unitCostBase: string | number;
      }>;
    },
    @Req() req: AuthenticatedRequest,
  ) {
    return this.procurement.createPurchaseOrder({ ...body, actor: this.actorFrom(req) });
  }

  @Post('purchase-orders/:id/approve')
  @RequirePermission(PERMISSIONS.PROCUREMENT_PO_APPROVE)
  async approvePo(@Param('id') id: string, @Req() req: AuthenticatedRequest) {
    return this.procurement.approvePurchaseOrder(id, this.actorFrom(req));
  }

  @Get('grns')
  @RequirePermission(PERMISSIONS.INVENTORY_VIEW)
  async listGrns() {
    return { items: await this.procurement.listGrns() };
  }

  @Get('grns/:id')
  @RequirePermission(PERMISSIONS.INVENTORY_VIEW)
  async getGrn(@Param('id') id: string) {
    const grn = await this.procurement.getGrn(id);
    if (!grn) throw new NotFoundException('GRN not found.');
    return grn;
  }

  @Post('grns')
  @RequirePermission(PERMISSIONS.PROCUREMENT_GRN_CREATE)
  async postGrn(
    @Body()
    body: {
      poId?: string | null;
      supplierId: string;
      locationId: string;
      deliveryNoteRef?: string;
      notes?: string;
      lines: Array<{
        poLineId?: string | null;
        productId: string;
        lotNumber: string;
        expiryDate?: string | null;
        packId?: string | null;
        acceptedQty: string | number;
        damagedQty?: string | number;
        rejectedQty?: string | number;
        unitCostBase: string | number;
        notes?: string;
      }>;
    },
    @Req() req: AuthenticatedRequest,
  ) {
    const idemp = typeof req.headers['idempotency-key'] === 'string' ? req.headers['idempotency-key'] : undefined;
    return this.procurement.postGrn({ ...body, idempotencyKey: idemp, actor: this.actorFrom(req) });
  }

  @Post('supplier-returns')
  @RequirePermission(PERMISSIONS.PROCUREMENT_RETURN_MANAGE)
  async postSupplierReturn(
    @Body()
    body: {
      supplierId: string;
      grnId?: string | null;
      locationId: string;
      reason: string;
      lines: Array<{
        productId: string;
        batchId: string;
        sourceState: StockState;
        qtyBase: string | number;
        unitCostBase: string | number;
      }>;
    },
    @Req() req: AuthenticatedRequest,
  ) {
    return this.procurement.postSupplierReturn({ ...body, actor: this.actorFrom(req) });
  }

  @Post('drug-loans')
  @RequirePermission(PERMISSIONS.PROCUREMENT_RETURN_MANAGE)
  async createLoan(
    @Body()
    body: {
      direction: 'IN' | 'OUT';
      counterpartyName: string;
      locationId: string;
      dueDate?: string | null;
      notes?: string;
      lines: Array<{
        productId: string;
        lotNumber: string;
        expiryDate?: string | null;
        qtyBase: string | number;
        unitCostBase: string | number;
      }>;
    },
    @Req() req: AuthenticatedRequest,
  ) {
    return this.procurement.createDrugLoan({ ...body, actor: this.actorFrom(req) });
  }

  @Get('reorder-recommendations')
  @RequirePermission(PERMISSIONS.INVENTORY_VIEW)
  async reorderRecommendations(@Query('locationId') locationId: string) {
    return { items: await this.procurement.getReorderRecommendations(locationId) };
  }
}
