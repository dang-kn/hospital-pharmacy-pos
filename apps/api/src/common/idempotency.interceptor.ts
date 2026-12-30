import {
  CallHandler,
  ConflictException,
  ExecutionContext,
  Injectable,
  NestInterceptor,
} from '@nestjs/common';
import { Observable, of } from 'rxjs';
import { mergeMap } from 'rxjs/operators';
import { DatabaseService } from '../database/database.service';
import { sha256 } from './crypto';
import { AuthenticatedRequest } from '../identity/auth.guard';

const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

@Injectable()
export class IdempotencyInterceptor implements NestInterceptor {
  constructor(private readonly db: DatabaseService) {}

  async intercept(context: ExecutionContext, next: CallHandler): Promise<Observable<unknown>> {
    const req = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const method = req.method.toUpperCase();
    if (!WRITE_METHODS.has(method)) {
      return next.handle();
    }

    const rawKey = req.headers['idempotency-key'];
    const idempotencyKey = typeof rawKey === 'string' ? rawKey.trim() : '';
    if (!idempotencyKey) {
      return next.handle();
    }

    const requestHash = sha256(
      JSON.stringify({ method, path: req.path, body: req.body ?? null }),
    );

    const existingRes = await this.db.query<{
      request_hash: string;
      status_code: number;
      response_body: unknown;
    }>(
      'SELECT request_hash, status_code, response_body FROM idempotency_records WHERE idempotency_key = $1',
      [idempotencyKey],
    );

    const existing = existingRes.rows[0];
    if (existing) {
      if (existing.request_hash !== requestHash) {
        throw new ConflictException(
          'Idempotency-Key was already used with a different request payload.',
        );
      }
      const res = context.switchToHttp().getResponse();
      res.setHeader('X-Idempotent-Replay', 'true');
      res.status(existing.status_code);
      return of(existing.response_body);
    }

    return next.handle().pipe(
      mergeMap(async (body) => {
        const res = context.switchToHttp().getResponse();
        const statusCode = res.statusCode || 200;
        await this.db.query(
          `INSERT INTO idempotency_records (idempotency_key, method, path, user_id, request_hash, status_code, response_body)
           VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)
           ON CONFLICT (idempotency_key) DO NOTHING`,
          [
            idempotencyKey,
            method,
            req.path,
            req.user?.userId ?? null,
            requestHash,
            statusCode,
            JSON.stringify(body ?? null),
          ],
        );
        return body;
      }),
    );
  }
}
