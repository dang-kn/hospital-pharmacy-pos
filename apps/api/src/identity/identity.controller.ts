import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  Put,
  Req,
  Res,
} from '@nestjs/common';
import { Response } from 'express';
import { PERMISSIONS, PERMISSION_CATALOG } from '@pharmacy/shared';
import { IdentityService } from './identity.service';
import { Public, RequirePermission } from './auth.types';
import { AuthenticatedRequest } from './auth.guard';

function setSessionCookie(res: Response, token: string) {
  res.cookie('hp_session', token, {
    httpOnly: true,
    sameSite: 'strict',
    secure: process.env.NODE_ENV === 'production' && process.env.COOKIE_SECURE !== 'false',
    path: '/',
    maxAge: 12 * 3600 * 1000,
  });
}

function serializeAuthUser(user: AuthenticatedRequest['user']) {
  if (!user) return null;
  return {
    userId: user.userId,
    username: user.username,
    fullName: user.fullName,
    textScale: user.textScale,
    activeLocationId: user.activeLocationId,
    deviceId: user.deviceId,
    roles: user.roles,
    assignments: user.assignments,
    permissions: Array.from(user.effectivePermissions),
    csrfToken: user.csrfToken,
  };
}

@Controller('api')
export class IdentityController {
  constructor(private readonly identity: IdentityService) {}

  @Public()
  @Post('auth/login')
  async login(
    @Body() body: { username: string; password: string; locationId?: string; deviceId?: string },
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.identity.login({
      username: body.username || '',
      password: body.password || '',
      locationId: body.locationId || null,
      deviceId: body.deviceId || null,
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'] || '',
    });
    setSessionCookie(res, result.sessionToken);
    return {
      csrfToken: result.csrfToken,
      user: serializeAuthUser(result.user),
    };
  }

  @Post('auth/switch-user')
  async switchUser(
    @Body() body: { username: string; passwordOrPin: string; locationId?: string },
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.identity.switchUser({
      previousSessionId: req.user!.sessionId,
      username: body.username || '',
      passwordOrPin: body.passwordOrPin || '',
      locationId: body.locationId || req.user!.activeLocationId,
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'] || '',
    });
    setSessionCookie(res, result.sessionToken);
    return {
      csrfToken: result.csrfToken,
      user: serializeAuthUser(result.user),
    };
  }

  @Post('auth/logout')
  async logout(@Req() req: AuthenticatedRequest, @Res({ passthrough: true }) res: Response) {
    await this.identity.logout(req.user!.sessionId, req.ip);
    res.clearCookie('hp_session', { path: '/' });
    return { ok: true };
  }

  @Get('auth/me')
  async me(@Req() req: AuthenticatedRequest) {
    return { user: serializeAuthUser(req.user) };
  }

  @Patch('auth/preferences')
  async updatePreferences(
    @Body() body: { textScale?: number; activeLocationId?: string },
    @Req() req: AuthenticatedRequest,
  ) {
    if (body.textScale !== undefined) {
      await this.identity.updateUserPreferences(req.user!.userId, body.textScale);
    }
    if (body.activeLocationId) {
      await this.identity.setActiveLocation(req.user!.sessionId, body.activeLocationId);
    }
    const cookieToken = req.cookies?.['hp_session'] as string | undefined;
    const authHeader = req.headers.authorization;
    const rawToken = cookieToken || (authHeader?.startsWith('Bearer ') ? authHeader.slice(7) : '');
    const refreshed = rawToken ? await this.identity.validateSessionToken(rawToken) : req.user;
    return { user: serializeAuthUser(refreshed ?? req.user) };
  }

  // --- Users ---
  @Get('users')
  @RequirePermission(PERMISSIONS.USERS_VIEW)
  async listUsers() {
    return { items: await this.identity.listUsers() };
  }

  @Post('users')
  @RequirePermission(PERMISSIONS.USERS_MANAGE)
  async createUser(
    @Body()
    body: {
      username: string;
      fullName: string;
      email?: string;
      phone?: string;
      password: string;
      pin?: string;
      defaultLocationId?: string | null;
      roles: Array<{ roleCode: string; locationId?: string | null }>;
    },
    @Req() req: AuthenticatedRequest,
  ) {
    const actor = req.user!;
    return this.identity.createUser({
      ...body,
      actor: { userId: actor.userId, username: actor.username, roles: actor.roles, ipAddress: req.ip },
    });
  }

  @Post('users/:id/roles')
  @RequirePermission(PERMISSIONS.USERS_MANAGE)
  async assignRole(
    @Param('id') id: string,
    @Body() body: { roleCode: string; locationId?: string | null },
    @Req() req: AuthenticatedRequest,
  ) {
    const actor = req.user!;
    return this.identity.assignRole({
      userId: id,
      roleCode: body.roleCode,
      locationId: body.locationId ?? null,
      actor: { userId: actor.userId, username: actor.username, roles: actor.roles, ipAddress: req.ip },
    });
  }

  // --- Roles & Permissions ---
  @Get('roles')
  @RequirePermission(PERMISSIONS.ROLES_VIEW)
  async listRoles() {
    return {
      roles: await this.identity.listRoles(),
      permissionCatalog: PERMISSION_CATALOG,
    };
  }

  @Put('roles/:code/permissions')
  @RequirePermission(PERMISSIONS.ROLES_MANAGE)
  async updateRolePermissions(
    @Param('code') code: string,
    @Body() body: { permissions: string[] },
    @Req() req: AuthenticatedRequest,
  ) {
    const actor = req.user!;
    return {
      roles: await this.identity.updateRolePermissions({
        roleCode: code,
        permissions: body.permissions || [],
        actor: { userId: actor.userId, username: actor.username, roles: actor.roles, ipAddress: req.ip },
      }),
    };
  }

  // --- Devices ---
  @Get('devices')
  @RequirePermission(PERMISSIONS.DEVICES_VIEW)
  async listDevices() {
    return { items: await this.identity.listDevices() };
  }

  @Post('devices')
  @RequirePermission(PERMISSIONS.DEVICES_REGISTER)
  async registerDevice(
    @Body() body: { name: string; locationId: string; publicFingerprint: string },
    @Req() req: AuthenticatedRequest,
  ) {
    const actor = req.user!;
    return this.identity.registerDevice({
      name: body.name,
      locationId: body.locationId,
      publicFingerprint: body.publicFingerprint,
      actor: { userId: actor.userId, username: actor.username, roles: actor.roles, ipAddress: req.ip },
    });
  }

  @Post('devices/:id/approve')
  @RequirePermission(PERMISSIONS.DEVICES_APPROVE)
  async approveDevice(@Param('id') id: string, @Req() req: AuthenticatedRequest) {
    const actor = req.user!;
    return this.identity.approveDevice({
      deviceId: id,
      actor: { userId: actor.userId, username: actor.username, roles: actor.roles, ipAddress: req.ip },
    });
  }

  @Post('devices/:id/revoke')
  @RequirePermission(PERMISSIONS.DEVICES_APPROVE)
  async revokeDevice(
    @Param('id') id: string,
    @Body() body: { reason?: string },
    @Req() req: AuthenticatedRequest,
  ) {
    const actor = req.user!;
    return this.identity.revokeDevice({
      deviceId: id,
      reason: body?.reason || 'Revoked by administrator',
      actor: { userId: actor.userId, username: actor.username, roles: actor.roles, ipAddress: req.ip },
    });
  }
}
