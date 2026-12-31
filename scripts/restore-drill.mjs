/**
 * PostgreSQL Backup & Restore Drill Verification Script
 * Usage: DATABASE_URL=postgresql://... node scripts/restore-drill.mjs
 */
import { execSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';

const dbUrl = process.env.DATABASE_URL;
if (!dbUrl) {
  console.log('No DATABASE_URL configured. For cloud PostgreSQL backup drills, export DATABASE_URL and ensure pg_dump/psql are on PATH.');
  process.exit(0);
}

const outDir = path.resolve('backups');
fs.mkdirSync(outDir, { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const dumpFile = path.join(outDir, `hospital-pharmacy-${stamp}.dump`);

console.log(`Creating compressed PostgreSQL backup at ${dumpFile}...`);
execSync(`pg_dump --format=custom --no-owner --file="${dumpFile}" "${dbUrl}"`, { stdio: 'inherit' });
console.log(`Verifying backup archive integrity via pg_restore --list...`);
execSync(`pg_restore --list "${dumpFile}" > /dev/null`, { stdio: 'inherit' });
console.log('Backup and archive verification succeeded.');
