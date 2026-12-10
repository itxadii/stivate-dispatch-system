/**
 * Apply pending migrations to a Neon database over the DIRECT (non-pooled) endpoint.
 * Migrations need session state, which the pooled (PgBouncer) endpoint doesn't keep.
 *
 *   npm run db:migrate              → Neon dev branch        (apps/api/.env.dev.local)
 *   npm run db:migrate:production   → Neon production branch (apps/api/.env.local)
 *   CI: DATABASE_URL=<direct url from SSM /dispatch/<stage>/neon-url-direct> npm run db:migrate
 *
 * The env files come from `neon env pull` and are git-ignored.
 */
import { Pool } from '@neondatabase/serverless';
import { drizzle } from 'drizzle-orm/neon-serverless';
import { migrate } from 'drizzle-orm/neon-serverless/migrator';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const url = process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL;
if (!url) {
  console.error('No database URL. Run `neon env pull` in apps/api, or set DATABASE_URL to the direct connection string.');
  process.exit(1);
}

const host = new URL(url).hostname;
if (host.includes('-pooler')) {
  console.error(`Refusing to migrate through the pooled endpoint (${host}). Use the direct URL (DATABASE_URL_UNPOOLED).`);
  process.exit(1);
}

const pool = new Pool({ connectionString: url });
const here = path.dirname(fileURLToPath(import.meta.url));
try {
  console.log(`Migrating ${process.env.NEON_BRANCH ? `branch "${process.env.NEON_BRANCH}" ` : ''}at ${host} …`);
  await migrate(drizzle({ client: pool }), { migrationsFolder: path.join(here, '..', 'migrations') });
  console.log('Migrations applied.');
} finally {
  await pool.end();
}
