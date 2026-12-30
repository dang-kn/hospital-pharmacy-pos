import { Controller, Get, Query } from '@nestjs/common';
import { PERMISSIONS } from '@pharmacy/shared';
import { AuditService } from './audit.service';
import { RequirePermission } from '../identity/auth.types';

@Controller('api/audit')
export class AuditController {
  constructor(private readonly audit: AuditService) {}

  @Get()
  @RequirePermission(PERMISSIONS.AUDIT_VIEW)
  async list(
    @Query('action') action?: string,
    @Query('entityType') entityType?: string,
    @Query('entityId') entityId?: string,
    @Query('outcome') outcome?: string,
    @Query('locationId') locationId?: string,
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
  ) {
    return this.audit.list({
      action: action || undefined,
      entityType: entityType || undefined,
      entityId: entityId || undefined,
      outcome: outcome || undefined,
      locationId: locationId || undefined,
      limit: limit ? Number(limit) : 50,
      offset: offset ? Number(offset) : 0,
    });
  }

  @Get('verify')
  @RequirePermission(PERMISSIONS.AUDIT_VERIFY)
  async verify() {
    return this.audit.verifyChain();
  }
}
