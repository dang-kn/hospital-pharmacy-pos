import {
  Controller,
  Delete,
  Get,
  Param,
  Put,
  Query,
  Body,
  Req,
} from '@nestjs/common';
import { PERMISSIONS, SettingScope } from '@pharmacy/shared';
import { ConfigService } from './config.service';
import { RequirePermission } from '../identity/auth.types';
import { AuthenticatedRequest } from '../identity/auth.guard';

@Controller('api/settings')
export class ConfigController {
  constructor(private readonly config: ConfigService) {}

  @Get()
  @RequirePermission(PERMISSIONS.SETTINGS_VIEW)
  async list(
    @Req() req: AuthenticatedRequest,
    @Query('locationId') locationId?: string,
    @Query('group') group?: string,
  ) {
    const items = await this.config.listSettings({
      locationId: locationId || null,
      group: group || undefined,
      actorPermissions: req.user!.effectivePermissions,
    });
    return {
      configVersion: this.config.getConfigVersion(),
      items,
    };
  }

  @Get(':id/effective')
  @RequirePermission(PERMISSIONS.SETTINGS_VIEW)
  async getEffective(@Param('id') id: string, @Query('locationId') locationId?: string) {
    return this.config.getEffective(id, locationId || null);
  }

  @Get(':id/history')
  @RequirePermission(PERMISSIONS.SETTINGS_VIEW)
  async getHistory(@Param('id') id: string, @Query('locationId') locationId?: string) {
    const items = await this.config.getHistory(id, locationId || null);
    return { items };
  }

  @Put(':id')
  @RequirePermission(PERMISSIONS.SETTINGS_VIEW)
  async update(
    @Param('id') id: string,
    @Body()
    body: {
      scope: SettingScope;
      locationId?: string | null;
      value: unknown;
      reason: string;
    },
    @Req() req: AuthenticatedRequest,
  ) {
    const user = req.user!;
    return this.config.updateSetting({
      settingId: id,
      scope: body.scope,
      locationId: body.locationId ?? null,
      value: body.value,
      reason: body.reason,
      actor: {
        userId: user.userId,
        username: user.username,
        roles: user.roles,
        permissions: user.effectivePermissions,
        ipAddress: req.ip,
      },
    });
  }

  @Delete(':id/override')
  @RequirePermission(PERMISSIONS.SETTINGS_VIEW)
  async clearOverride(
    @Param('id') id: string,
    @Query('locationId') locationId: string,
    @Body() body: { reason: string },
    @Req() req: AuthenticatedRequest,
  ) {
    const user = req.user!;
    return this.config.clearLocationOverride({
      settingId: id,
      locationId,
      reason: body?.reason || '',
      actor: {
        userId: user.userId,
        username: user.username,
        roles: user.roles,
        permissions: user.effectivePermissions,
        ipAddress: req.ip,
      },
    });
  }
}
