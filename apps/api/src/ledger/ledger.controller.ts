import { Body, Controller, Get, Param, Post, Query, Req } from '@nestjs/common';
import { PERMISSIONS, StockState } from '@pharmacy/shared';
import { LedgerService } from './ledger.service';
import { RequirePermission } from '../identity/auth.types';
import { AuthenticatedRequest } from '../identity/auth.guard';

@Controller('api/inventory')
export class LedgerController {
  constructor(private readonly ledger: LedgerService) {}

  @Get('balances')
  @RequirePermission(PERMISSIONS.INVENTORY_VIEW)
  async balances(
    @Query('locationId') locationId?: string,
    @Query('productId') productId?: string,
    @Query('state') state?: StockState,
    @Query('includeZero') includeZero?: string,
  ) {
    return {
      items: await this.ledger.getStockOnHand({
        locationId: locationId || undefined,
        productId: productId || undefined,
        state: state || undefined,
        includeZero: includeZero === 'true',
      }),
    };
  }

  @Get('movements')
  @RequirePermission(PERMISSIONS.INVENTORY_VIEW)
  async movements(
    @Query('locationId') locationId?: string,
    @Query('productId') productId?: string,
    @Query('batchId') batchId?: string,
    @Query('limit') limit?: string,
  ) {
    return {
      items: await this.ledger.getMovements({
        locationId: locationId || undefined,
        productId: productId || undefined,
        batchId: batchId || undefined,
        limit: limit ? Number(limit) : 100,
      }),
    };
  }

  @Get('valuation')
  @RequirePermission(PERMISSIONS.INVENTORY_VIEW)
  async valuation(@Query('locationId') locationId?: string) {
    return this.ledger.getValuation(locationId || undefined);
  }

  @Post('opening-import')
  @RequirePermission(PERMISSIONS.INVENTORY_OPENING_IMPORT)
  async openingImport(
    @Body()
    body: {
      locationId: string;
      notes?: string;
      lines: Array<{
        productId: string;
        lotNumber: string;
        expiryDate?: string | null;
        quantity: string | number;
        packId?: string | null;
        unitCostBase: string | number;
      }>;
    },
    @Req() req: AuthenticatedRequest,
  ) {
    const u = req.user!;
    const idemp = typeof req.headers['idempotency-key'] === 'string' ? req.headers['idempotency-key'] : undefined;
    return this.ledger.postOpeningStockImport({
      ...body,
      idempotencyKey: idemp,
      actor: {
        userId: u.userId,
        username: u.username,
        roles: u.roles,
        permissions: u.effectivePermissions,
        deviceId: u.deviceId,
        ipAddress: req.ip,
      },
    });
  }

  @Post('issue')
  @RequirePermission(PERMISSIONS.ORDER_STORE_PICK_ISSUE)
  async issueStock(
    @Body()
    body: {
      fromLocationId: string;
      toLocationId: string;
      toState?: StockState;
      productId: string;
      quantity: string | number;
      packId?: string | null;
      overrideBatchId?: string | null;
      overrideReason?: string | null;
      referenceNumber?: string;
    },
    @Req() req: AuthenticatedRequest,
  ) {
    const u = req.user!;
    const idemp = typeof req.headers['idempotency-key'] === 'string' ? req.headers['idempotency-key'] : null;
    return this.ledger.issueStock({
      ...body,
      idempotencyKey: idemp,
      actor: {
        userId: u.userId,
        username: u.username,
        roles: u.roles,
        permissions: u.effectivePermissions,
        deviceId: u.deviceId,
        ipAddress: req.ip,
      },
    });
  }

  @Post('movements/:id/reverse')
  @RequirePermission(PERMISSIONS.ADJUSTMENT_APPROVE)
  async reverseMovement(
    @Param('id') id: string,
    @Body() body: { reason: string },
    @Req() req: AuthenticatedRequest,
  ) {
    const u = req.user!;
    return this.ledger.reverseMovement(id, body.reason, {
      userId: u.userId,
      username: u.username,
      roles: u.roles,
      permissions: u.effectivePermissions,
      deviceId: u.deviceId,
      ipAddress: req.ip,
    });
  }

  @Post('batches/:id/status')
  @RequirePermission(PERMISSIONS.INVENTORY_RECALL)
  async setBatchStatus(
    @Param('id') id: string,
    @Body() body: { status: 'ACTIVE' | 'QUARANTINED' | 'RECALLED' | 'EXPIRED'; reason: string },
    @Req() req: AuthenticatedRequest,
  ) {
    const u = req.user!;
    return this.ledger.setBatchStatus({
      batchId: id,
      status: body.status,
      reason: body.reason,
      actor: {
        userId: u.userId,
        username: u.username,
        roles: u.roles,
        permissions: u.effectivePermissions,
        deviceId: u.deviceId,
        ipAddress: req.ip,
      },
    });
  }

  @Post('reservations')
  @RequirePermission(PERMISSIONS.INVENTORY_VIEW)
  async reserve(
    @Body()
    body: {
      locationId: string;
      productId: string;
      quantityBase: string | number;
      sourceType: string;
      sourceId: string;
    },
    @Req() req: AuthenticatedRequest,
  ) {
    const u = req.user!;
    return this.ledger.reserveStock({
      ...body,
      actor: {
        userId: u.userId,
        username: u.username,
        roles: u.roles,
        permissions: u.effectivePermissions,
        deviceId: u.deviceId,
        ipAddress: req.ip,
      },
    });
  }

  @Post('reservations/:id/release')
  @RequirePermission(PERMISSIONS.INVENTORY_VIEW)
  async releaseReservation(@Param('id') id: string, @Req() req: AuthenticatedRequest) {
    const u = req.user!;
    return this.ledger.releaseReservation(id, {
      userId: u.userId,
      username: u.username,
      roles: u.roles,
      permissions: u.effectivePermissions,
      deviceId: u.deviceId,
      ipAddress: req.ip,
    });
  }

  @Get('verify-ledger')
  @RequirePermission(PERMISSIONS.INVENTORY_REBUILD_VERIFY)
  async verifyLedger() {
    return this.ledger.rebuildBalancesFromLedger(false);
  }

  @Post('rebuild-balances')
  @RequirePermission(PERMISSIONS.INVENTORY_REBUILD_VERIFY)
  async rebuildBalances(@Req() req: AuthenticatedRequest) {
    const u = req.user!;
    return this.ledger.rebuildBalancesFromLedger(true, {
      userId: u.userId,
      username: u.username,
      roles: u.roles,
      permissions: u.effectivePermissions,
      deviceId: u.deviceId,
      ipAddress: req.ip,
    });
  }
}
