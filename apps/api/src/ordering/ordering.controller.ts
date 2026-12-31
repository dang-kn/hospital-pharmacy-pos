import { Body, Controller, Get, NotFoundException, Param, Post, Put, Query, Req } from '@nestjs/common';
import { PERMISSIONS } from '@pharmacy/shared';
import { OrderingService, OrderKind } from './ordering.service';
import { RequirePermission } from '../identity/auth.types';
import { AuthenticatedRequest } from '../identity/auth.guard';

@Controller('api/orders')
export class OrderingController {
  constructor(private readonly ordering: OrderingService) {}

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

  @Get('requisitions')
  @RequirePermission(PERMISSIONS.INVENTORY_VIEW)
  async list(@Query('locationId') locationId?: string, @Query('status') status?: string) {
    return {
      items: await this.ordering.listRequisitions({
        locationId: locationId || undefined,
        status: status || undefined,
      }),
    };
  }

  @Get('requisitions/:id')
  @RequirePermission(PERMISSIONS.INVENTORY_VIEW)
  async get(@Param('id') id: string) {
    const r = await this.ordering.getRequisition(id);
    if (!r) throw new NotFoundException('Requisition not found.');
    return r;
  }

  @Post('requisitions')
  @RequirePermission(PERMISSIONS.INVENTORY_VIEW)
  async create(
    @Body()
    body: {
      orderKind: OrderKind;
      requestingLocationId: string;
      supplyingLocationId: string;
      priority?: 'ROUTINE' | 'EMERGENCY';
      notes?: string;
      submitNow?: boolean;
      lines: Array<{ productId: string; packId?: string | null; quantity: string | number }>;
    },
    @Req() req: AuthenticatedRequest,
  ) {
    return this.ordering.createRequisition({ ...body, actor: this.actorFrom(req) });
  }

  @Put('requisitions/:id')
  @RequirePermission(PERMISSIONS.INVENTORY_VIEW)
  async editDraft(
    @Param('id') id: string,
    @Body()
    body: {
      notes?: string;
      lines: Array<{ productId: string; packId?: string | null; quantity: string | number }>;
    },
    @Req() req: AuthenticatedRequest,
  ) {
    return this.ordering.editDraft({ requisitionId: id, ...body, actor: this.actorFrom(req) });
  }

  @Post('requisitions/:id/submit')
  @RequirePermission(PERMISSIONS.INVENTORY_VIEW)
  async submit(@Param('id') id: string, @Req() req: AuthenticatedRequest) {
    return this.ordering.submitRequisition(id, this.actorFrom(req));
  }

  @Post('requisitions/:id/cancel')
  @RequirePermission(PERMISSIONS.INVENTORY_VIEW)
  async cancel(
    @Param('id') id: string,
    @Body() body: { reason?: string },
    @Req() req: AuthenticatedRequest,
  ) {
    return this.ordering.cancelRequisition(id, body?.reason || '', this.actorFrom(req));
  }

  @Post('requisitions/:id/approve')
  @RequirePermission(PERMISSIONS.INVENTORY_VIEW)
  async approve(
    @Param('id') id: string,
    @Body()
    body: {
      reject?: boolean;
      reason?: string;
      lineDecisions?: Array<{ lineId: string; approvedQtyBase: string | number; reductionReason?: string }>;
    },
    @Req() req: AuthenticatedRequest,
  ) {
    return this.ordering.approveRequisition({
      requisitionId: id,
      ...body,
      actor: this.actorFrom(req),
    });
  }

  @Post('requisitions/:id/issue')
  @RequirePermission(PERMISSIONS.INVENTORY_VIEW)
  async issue(
    @Param('id') id: string,
    @Body()
    body: {
      lines?: Array<{
        requisitionLineId: string;
        issueQtyBase: string | number;
        backorderAction?: 'BACKORDER' | 'CLOSE_SHORT';
        overrideBatchId?: string | null;
        overrideReason?: string | null;
      }>;
    },
    @Req() req: AuthenticatedRequest,
  ) {
    const idemp = typeof req.headers['idempotency-key'] === 'string' ? req.headers['idempotency-key'] : undefined;
    return this.ordering.issueRequisition({
      requisitionId: id,
      lines: body?.lines,
      idempotencyKey: idemp,
      actor: this.actorFrom(req),
    });
  }

  @Get('issues/:id')
  @RequirePermission(PERMISSIONS.INVENTORY_VIEW)
  async getIssue(@Param('id') id: string) {
    const issue = await this.ordering.getIssue(id);
    if (!issue) throw new NotFoundException('Stock issue not found.');
    return issue;
  }

  @Post('issues/:id/receive')
  @RequirePermission(PERMISSIONS.ORDER_RECEIPT_CONFIRM)
  async confirmReceipt(
    @Param('id') id: string,
    @Body()
    body: {
      notes?: string;
      lines: Array<{
        issueLineId: string;
        acceptedQtyBase: string | number;
        shortQtyBase?: string | number;
        damagedQtyBase?: string | number;
        rejectedQtyBase?: string | number;
        notes?: string;
      }>;
    },
    @Req() req: AuthenticatedRequest,
  ) {
    const idemp = typeof req.headers['idempotency-key'] === 'string' ? req.headers['idempotency-key'] : undefined;
    return this.ordering.confirmReceipt({
      issueId: id,
      notes: body.notes,
      lines: body.lines,
      idempotencyKey: idemp,
      actor: this.actorFrom(req),
    });
  }

  @Post('discrepancies/:id/resolve')
  @RequirePermission(PERMISSIONS.ORDER_DISCREPANCY_RESOLVE)
  async resolveDiscrepancy(
    @Param('id') id: string,
    @Body() body: { resolution: 'RESOLVED_WRITEOFF' | 'RESOLVED_RETURNED'; notes: string },
    @Req() req: AuthenticatedRequest,
  ) {
    return this.ordering.resolveDiscrepancy({
      discrepancyId: id,
      resolution: body.resolution,
      notes: body.notes,
      actor: this.actorFrom(req),
    });
  }

  @Get('internal-invoices')
  @RequirePermission(PERMISSIONS.INVENTORY_VIEW)
  async listInvoices(@Query('locationId') locationId?: string) {
    return { items: await this.ordering.listInternalInvoices(locationId || undefined) };
  }

  @Get('internal-invoices/:id')
  @RequirePermission(PERMISSIONS.INVENTORY_VIEW)
  async getInvoice(@Param('id') id: string) {
    const inv = await this.ordering.getInternalInvoice(id);
    if (!inv) throw new NotFoundException('Internal invoice not found.');
    return inv;
  }
}
