import { CanActivate, ExecutionContext, HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { Request } from 'express';

interface Bucket {
  count: number;
  resetAt: number;
}

@Injectable()
export class RateLimitGuard implements CanActivate {
  private buckets = new Map<string, Bucket>();

  canActivate(context: ExecutionContext): boolean {
    if (process.env.NODE_ENV === 'test' && process.env.ENABLE_RATE_LIMIT_IN_TEST !== 'true') {
      return true;
    }

    const req = context.switchToHttp().getRequest<Request>();
    const isAuthLogin = req.path.endsWith('/auth/login') || req.path.endsWith('/auth/switch-user');
    const max = isAuthLogin
      ? Number(process.env.RATE_LIMIT_LOGIN_MAX || 20)
      : Number(process.env.RATE_LIMIT_API_MAX || 300);
    const windowMs = isAuthLogin
      ? Number(process.env.RATE_LIMIT_LOGIN_WINDOW_MS || 900000)
      : Number(process.env.RATE_LIMIT_API_WINDOW_MS || 60000);

    const key = `${req.ip || 'unknown'}:${isAuthLogin ? 'login' : 'api'}`;
    const now = Date.now();
    const bucket = this.buckets.get(key);

    if (!bucket || bucket.resetAt <= now) {
      this.buckets.set(key, { count: 1, resetAt: now + windowMs });
      return true;
    }

    bucket.count += 1;
    if (bucket.count > max) {
      throw new HttpException(
        'Too many requests. Please wait a moment and try again.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    return true;
  }
}
