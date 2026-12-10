/**
 * Local API for development, no AWS needed.
 *   npm run dev          → Neon dev branch from apps/api/.env.dev.local (`neon env pull --branch dev --file .env.dev.local`)
 *   npm run dev:memory   → in-memory Postgres (PGlite), data lost on restart
 *
 * Auth: there is no API Gateway locally, so pass the claims you want to act as:
 *   curl -H 'x-dev-claims: {"sub":"me","email":"me@x.com","cognito:groups":"[org_admin]"}' localhost:8787/me
 */
import { serve } from '@hono/node-server';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../src/app';
import type { Claims, Db } from '../src/core';
import { openNeon } from '../src/db/neon';
import * as schema from '../src/db/schema';

const here = path.dirname(fileURLToPath(import.meta.url));
const port = Number(process.env.PORT ?? 8787);

let openDb;
if (process.env.DATABASE_URL) {
  openDb = openNeon(process.env.DATABASE_URL);
  const host = new URL(process.env.DATABASE_URL).hostname;
  console.log(`Using Neon${process.env.NEON_BRANCH ? ` branch "${process.env.NEON_BRANCH}"` : ''} at ${host}`);
} else {
  const db = drizzle({ client: new PGlite(), schema }) as unknown as Db;
  await migrate(db as never, { migrationsFolder: path.join(here, '..', 'migrations') });
  openDb = async () => ({ db, close: async () => {} });
  console.log('Using in-memory PGlite (data is lost on restart)');
}

const app = createApp({
  version: 'dev',
  openDb,
  getClaims: (c) => {
    const raw = c.req.header('x-dev-claims');
    return raw ? (JSON.parse(raw) as Claims) : null;
  },
});

serve({ fetch: app.fetch, port });
console.log(`API listening on http://localhost:${port}`);
