/**
 * Neon connection for Lambda.
 * A Pool over WebSocket supports interactive transactions (needed for DC
 * allocation). One pool per request, closed afterwards: Lambda freezes between
 * invocations, and a socket left open across a freeze is often dead on thaw.
 * Use Neon's *pooled* connection string so many Lambdas share few Postgres connections.
 */
import { Pool } from '@neondatabase/serverless';
import { drizzle } from 'drizzle-orm/neon-serverless';
import type { Db } from '../core';
import * as schema from './schema';

export const openNeon = (connectionString: string) => async () => {
  const pool = new Pool({ connectionString, max: 2 });
  const db = drizzle({ client: pool, schema }) as unknown as Db;
  return { db, close: () => pool.end() };
};
