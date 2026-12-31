import { Body, Controller, Get, Param, Post, Query, Req } from '@nestjs/common';
import { PERMISSIONS } from '@pharmacy/shared';
import { PricingService } from './pricing.service';
import { RequirePermission } from '../identity/auth.types';
import { AuthenticatedRequest } from '../identity/auth.guard';

@Controller('api/pricing')
export class PricingController {
  constructor(private readonly pricing: PricingService) {}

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

  @Get('unit-prices')
  @RequirePermission(PERMISSIONS.PRICING_VIEW)
  async list(
    @Query('unitId') unitId?: string,
    @Query('status') status?: string,
    @Query('belowCostOnly') belowCostOnly?: string,
  ) {
    return {
      items: await this.pricing.listPrices({
        unitId: unitId || undefined,
        status: status || undefined,
        belowCostOnly: belowCostOnly === 'true',
      }),
    };
  }

  @Get('resolve')
  @RequirePermission(PERMISSIONS.PRICING_VIEW)
  async resolve(
    @Query('locationId') locationId: string,
    @Query('productId') productId: string,
    @Query('packId') packId?: string,
    @Query('payerCode') payerCode?: string,
  ) {
    return this.pricing.resolveSellingPrice({
      locationId,
      productId,
      packId: packId || null,
      payerCode: payerCode || null,
    });
  }

  @Post('unit-prices')
  @RequirePermission(PERMISSIONS.PRICING_SET_UNIT, 'unitId')
  async proposePrice(
    @Body()
    body: {
      unitId: string;
      productId: string;
      packId?: string | null;
      unitPrice: string | number;
      packPrice?: string | number | null;
      reason: string;
    },
    @Req() req: AuthenticatedRequest,
  ) {
    return this.pricing.setUnitPrice({ ...body, actor: this.actorFrom(req) });
  }

  @Post('unit-prices/:id/approve')
  @RequirePermission(PERMISSIONS.PRICING_APPROVE)
  async approve(
    @Param('id') id: string,
    @Body() body: { reject?: boolean; reason?: string },
    @Req() req: AuthenticatedRequest,
  ) {
    return this.pricing.approvePriceChange({
      priceVersionId: id,
      reject: body?.reject,
      reason: body?.reason,
      actor: this.actorFrom(req),
    });
  }
}
