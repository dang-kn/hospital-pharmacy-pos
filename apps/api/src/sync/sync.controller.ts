import { Body, Controller, Get, Param, Post, Query, Req } from '@nestjs/common';
import { PERMISSIONS } from '@pharmacy/shared';
import { SyncService, OfflineSyncOperationInput } from './sync.service';
import { RequirePermission } from '../identity/auth.types';
import { AuthenticatedRequest } from '../identity/auth.guard';

@Controller('api/sync')
export class SyncController {
  constructor(private readonly sync: SyncService) {}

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

  @Post('replay')
  @RequirePermission(PERMISSIONS.SYNC_EXECUTE)
  async replay(
    @Body() body: { deviceId: string; operations: OfflineSyncOperationInput[] },
    @Req() req: AuthenticatedRequest,
  ) {
    return this.sync.replayOperations({ ...body, actor: this.actorFrom(req) });
  }

  @Get('conflicts')
  @RequirePermission(PERMISSIONS.INVENTORY_VIEW)
  async listConflicts(@Query('locationId') locationId?: string, @Query('status') status?: string) {
    return {
      items: await this.sync.listConflicts({
        locationId: locationId || undefined,
        status: status || undefined,
      }),
    };
  }

  @Post('conflicts/:id/resolve')
  @RequirePermission(PERMISSIONS.SYNC_CONFLICT_RESOLVE)
  async resolve(
    @Param('id') id: string,
    @Body() body: { resolutionNotes: string },
    @Req() req: AuthenticatedRequest,
  ) {
    return this.sync.resolveConflict(id, body.resolutionNotes, this.actorFrom(req));
  }
}
