import 'reflect-metadata';
import 'dotenv/config';
import { DatabaseService } from './database.service';
import { AuditService } from '../audit/audit.service';
import { ConfigService } from '../config/config.service';
import { IdentityService } from '../identity/identity.service';
import { OrganisationService } from '../organisation/organisation.service';
import { SeedService } from '../organisation/seed.service';

async function main() {
  const db = new DatabaseService();
  try {
    await db.init();
    const audit = new AuditService(db);
    const config = new ConfigService(db, audit);
    const identity = new IdentityService(db, audit, config);
    const org = new OrganisationService(db, audit, config);
    const seed = new SeedService(db, identity, config, org);
    const res = await seed.seedBaseline();
    // eslint-disable-next-line no-console
    console.log('Seed completed:', res);
  } finally {
    await db.close();
  }
}

main().catch((err) => {
  // eslint-disable-next-line no-console
  console.error(err);
  process.exit(1);
});
