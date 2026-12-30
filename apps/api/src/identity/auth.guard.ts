import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Request } from 'express';
import { IdentityService } from './identity.service';
import { AuditService } from '../audit/audit.service';
import {
  AuthenticatedUser,
  IS_PUBLIC_KEY,
  LOCATION_PARAM_KEY,
  REQUIRED_PERMISSION_KEY,
} from './auth.types';

export interface AuthenticatedRequest extends Request {
  user?: AuthenticatedUser;
}

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

@Injectable()
export class AuthRbacGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly identity: IdentityService,
    private readonly audit: AuditService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;

    const req = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const cookieToken = req.cookies?.['hp_session'] as string | undefined;
    const authHeader = req.headers.authorization;
    const bearerToken = authHeader?.startsWith('Bearer ') ? authHeader.slice(7).trim() : undefined;
    const rawToken = cookieToken || bearerToken;

    if (!rawToken) {
      throw new UnauthorizedException('Authentication required.');
    }

    const user = await this.identity.validateSessionToken(rawToken);
    if (!user) {
      throw new UnauthorizedException('Session expired or invalid. Please sign in again.');
    }

    // Enforce CSRF token for cookie-authenticated state-changing requests
    if (cookieToken && !bearerToken && !SAFE_METHODS.has(req.method.toUpperCase())) {
      const providedCsrf = req.headers['x-csrf-token'];
      if (typeof providedCsrf !== 'string' || providedCsrf !== user.csrfToken) {
        await this.audit.record({
          actorUserId: user.userId,
          actorUsername: user.username,
          actorRoles: user.roles,
          action: 'CSRF_TOKEN_INVALID',
          entityType: 'http_request',
          entityId: req.path,
          outcome: 'DENIED',
          ipAddress: req.ip,
        });
        throw new ForbiddenException('Invalid or missing CSRF token.');
      }
    }

    req.user = user;

    const requiredPermission = this.reflector.getAllAndOverride<string | undefined>(
      REQUIRED_PERMISSION_KEY,
      [context.getHandler(), context.getClass()],
    );

    if (requiredPermission) {
      const locField = this.reflector.getAllAndOverride<string | undefined>(LOCATION_PARAM_KEY, [
        context.getHandler(),
        context.getClass(),
      ]);
      const targetLocationId = locField
        ? ((req.body?.[locField] ?? req.query?.[locField] ?? req.params?.[locField]) as
            | string
            | undefined)
        : user.activeLocationId;

      if (!user.hasPermission(requiredPermission, targetLocationId ?? null)) {
        await this.audit.record({
          actorUserId: user.userId,
          actorUsername: user.username,
          actorRoles: user.roles,
          locationId: targetLocationId ?? null,
          action: 'PERMISSION_DENIED',
          entityType: 'http_endpoint',
          entityId: `${req.method} ${req.path}`,
          outcome: 'DENIED',
          ipAddress: req.ip,
          metadata: { requiredPermission, targetLocationId: targetLocationId ?? null },
        });
        throw new ForbiddenException(
          `Access denied: permission '${requiredPermission}' is required for this location.`,
        );
      }
    }

    return true;
  }
}
