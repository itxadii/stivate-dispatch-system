/**
 * Apply pending migrations to a Neon database.
 *   DATABASE_URL=<direct (non-pooled) connection string> npm run db:migrate
 * CI reads the URL from SSM: /dispatch/<stage>/neon-url-direct
 * Use the *direct* endpoint for migrations; the pooled endpoint is for the app.
 */
import { Pool } from '@neondatabase/serverless';
import { drizzle } from 'drizzle-orm/neon-serverless';
import { migrate } from 'drizzle-orm/neon-serverless/migrator';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const url = process.env.DATABASE_URL;
if (!url) {
  console.error('Set DATABASE_URL to the Neon direct connection string.');
  process.exit(1);
}

const pool = new Pool({ connectionString: url });
const here = path.dirname(fileURLToPath(import.meta.url));
try {
  await migrate(drizzle({ client: pool }), { migrationsFolder: path.join(here, '..', 'migrations') });
  console.log('Migrations applied.');
} finally {
  await pool.end();
}
