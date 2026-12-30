import { Inject, Injectable, OnModuleDestroy, OnModuleInit, Optional, Logger } from '@nestjs/common';
import { Pool, PoolClient } from 'pg';
import { PGlite } from '@electric-sql/pglite';
import * as fs from 'fs';
import * as path from 'path';
import { DbClient, DbConfig, QueryResult, QueryResultRow } from './db.interface';
import { MIGRATIONS, MigrationSpec } from './migrations';

@Injectable()
export class DatabaseService implements DbClient, OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(DatabaseService.name);
  private pool: Pool | null = null;
  private pglite: PGlite | null = null;
  private initialized = false;
  private pgliteTxQueue: Promise<unknown> = Promise.resolve();
  public driver: 'postgres' | 'pglite' = 'pglite';

  private readonly config: DbConfig;

  constructor(@Optional() @Inject('DB_CONFIG') config?: DbConfig) {
    this.config = config ?? {
      databaseUrl: process.env.DATABASE_URL?.trim() || undefined,
      pgSslMode: process.env.PGSSLMODE?.trim() || 'prefer',
      pgliteDataDir: process.env.PGLITE_DATA_DIR?.trim() || './data/pgdata',
    };
  }

  async onModuleInit(): Promise<void> {
    await this.init();
  }

  async init(): Promise<void> {
    if (this.initialized) return;

    if (this.config.databaseUrl) {
      this.driver = 'postgres';
      const sslDisabled =
        this.config.pgSslMode === 'disable' ||
        this.config.databaseUrl.includes('sslmode=disable');
      const sslRequired =
        this.config.pgSslMode === 'require' ||
        this.config.databaseUrl.includes('sslmode=require');

      this.pool = new Pool({
        connectionString: this.config.databaseUrl,
        ssl: sslDisabled ? false : sslRequired ? { rejectUnauthorized: false } : undefined,
        max: 20,
      });
      await this.pool.query('SELECT 1');
      this.logger.log('Connected to PostgreSQL via DATABASE_URL');
    } else {
      this.driver = 'pglite';
      const dataDir = this.config.pgliteDataDir || 'memory://';
      if (dataDir !== 'memory://') {
        const resolved = path.resolve(dataDir);
        fs.mkdirSync(resolved, { recursive: true });
        this.pglite = new PGlite(resolved);
        this.logger.log(`Using embedded PostgreSQL (PGlite) at ${resolved}`);
      } else {
        this.pglite = new PGlite();
        this.logger.log('Using in-memory embedded PostgreSQL (PGlite)');
      }
      await this.pglite.waitReady;
    }

    this.initialized = true;
    await this.runMigrations();
  }

  async runMigrations(extraMigrations: readonly MigrationSpec[] = []): Promise<string[]> {
    await this.init();
    const allMigrations = [...MIGRATIONS, ...extraMigrations];
    const appliedNow: string[] = [];

    await this.exec(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    const existing = await this.query<{ version: string }>('SELECT version FROM schema_migrations');
    const appliedSet = new Set(existing.rows.map((r) => r.version));

    for (const mig of allMigrations) {
      if (appliedSet.has(mig.version)) continue;
      await this.exec(mig.sql);
      await this.query('INSERT INTO schema_migrations (version, name) VALUES ($1, $2) ON CONFLICT DO NOTHING', [
        mig.version,
        mig.name,
      ]);
      appliedNow.push(mig.version);
      this.logger.log(`Applied migration ${mig.version}_${mig.name}`);
    }

    return appliedNow;
  }

  async exec(sql: string): Promise<void> {
    if (this.pool) {
      await this.pool.query(sql);
      return;
    }
    if (!this.pglite) throw new Error('Database not initialized');
    await this.pglite.exec(sql);
  }

  async query<T extends QueryResultRow = QueryResultRow>(
    sql: string,
    params: unknown[] = [],
  ): Promise<QueryResult<T>> {
    if (this.pool) {
      const res = await this.pool.query<T>(sql, params);
      return { rows: res.rows, rowCount: res.rowCount ?? res.rows.length };
    }
    if (!this.pglite) throw new Error('Database not initialized');
    const res = await this.pglite.query<T>(sql, params);
    return { rows: res.rows, rowCount: res.affectedRows ?? res.rows.length };
  }

  async transaction<T>(fn: (tx: DbClient) => Promise<T>): Promise<T> {
    if (this.pool) {
      const client: PoolClient = await this.pool.connect();
      try {
        await client.query('BEGIN');
        const txClient: DbClient = {
          query: async <R extends QueryResultRow = QueryResultRow>(sql: string, params: unknown[] = []) => {
            const res = await client.query<R>(sql, params);
            return { rows: res.rows, rowCount: res.rowCount ?? res.rows.length };
          },
        };
        const result = await fn(txClient);
        await client.query('COMMIT');
        return result;
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      } finally {
        client.release();
      }
    }

    if (!this.pglite) throw new Error('Database not initialized');
    // Serialize transactions cleanly on single-connection PGlite
    const run = async (): Promise<T> => {
      const pg = this.pglite!;
      return pg.transaction(async (tx) => {
        const txClient: DbClient = {
          query: async <R extends QueryResultRow = QueryResultRow>(sql: string, params: unknown[] = []) => {
            const res = await tx.query<R>(sql, params);
            return { rows: res.rows, rowCount: res.affectedRows ?? res.rows.length };
          },
        };
        return fn(txClient);
      });
    };

    const next = this.pgliteTxQueue.then(run, run);
    this.pgliteTxQueue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  async onModuleDestroy(): Promise<void> {
    await this.close();
  }

  async close(): Promise<void> {
    if (this.pool) {
      await this.pool.end();
      this.pool = null;
    }
    if (this.pglite) {
      await this.pglite.close();
      this.pglite = null;
    }
    this.initialized = false;
  }
}
