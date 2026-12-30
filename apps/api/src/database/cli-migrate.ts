import 'dotenv/config';
import { DatabaseService } from './database.service';

async function main() {
  const db = new DatabaseService();
  try {
    const applied = await db.runMigrations();
    // eslint-disable-next-line no-console
    console.log(
      applied.length > 0
        ? `Applied migrations: ${applied.join(', ')}`
        : 'Database schema is already up to date.',
    );
  } finally {
    await db.close();
  }
}

main().catch((err) => {
  // eslint-disable-next-line no-console
  console.error(err);
  process.exit(1);
});
