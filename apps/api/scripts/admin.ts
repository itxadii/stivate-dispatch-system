/**
 * Admin CLI for setting up an environment before the Phase 2 admin UI exists.
 * Talks to the database directly (direct connection string from SSM).
 *
 *   export DATABASE_URL="$(aws ssm get-parameter --name /dispatch/dev/neon-url-direct --with-decryption --query Parameter.Value --output text)"
 *
 *   npx tsx scripts/admin.ts warehouse:create FWH "Forward warehouse" "Asia/Kolkata"
 *   npx tsx scripts/admin.ts warehouse:list
 *   npx tsx scripts/admin.ts user:assign <cognito-sub> <email> "<name>" FWH [CHK ...]
 *   npx tsx scripts/admin.ts user:list
 *
 * The user's ROLE comes from their Cognito group (operator / shift_lead /
 * warehouse_admin / viewer / org_admin); this tool only links users to warehouses.
 */
import { Pool } from '@neondatabase/serverless';
import { drizzle } from 'drizzle-orm/neon-serverless';
import { createWarehouseInput, upsertUserInput } from '@dispatch/shared';
import { eq, inArray } from 'drizzle-orm';
import type { AuthUser, Db } from '../src/core';
import { parse } from '../src/core';
import * as schema from '../src/db/schema';
import { createWarehouse, upsertUser } from '../src/services/misc';

// Defaults to the Neon dev branch (.env.dev.local). Uses the direct endpoint when available.
const url = process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL;
if (!url) {
  console.error('No database URL. Run `neon env pull --branch dev --file .env.dev.local` in apps/api, or set DATABASE_URL.');
  process.exit(1);
}

// The CLI acts as a system org admin; actions are audited under this pseudo-user.
const SYSTEM: AuthUser = { id: '00000000-0000-0000-0000-000000000000', sub: 'cli', email: 'cli@local', name: 'Admin CLI', role: 'org_admin', warehouseIds: null };

const pool = new Pool({ connectionString: url });
const db = drizzle({ client: pool, schema }) as unknown as Db;

const [cmd, ...args] = process.argv.slice(2);

const usage = () => {
  console.log(`Commands:
  warehouse:create <CODE> <name> [timezone]
  warehouse:list
  user:assign <cognito-sub> <email> <name> <CODE> [CODE ...]
  user:list`);
};

try {
  switch (cmd) {
    case 'warehouse:create': {
      const [code, name, timezone] = args;
      const input = parse(createWarehouseInput, { code, name, timezone: timezone ?? 'Asia/Kolkata' });
      const w = await createWarehouse(db, { ...SYSTEM, id: await systemUserId() }, input);
      console.log(`Created ${w.code} (${w.id})`);
      break;
    }
    case 'warehouse:list': {
      console.table(await db.select({ id: schema.warehouses.id, code: schema.warehouses.code, name: schema.warehouses.name, timezone: schema.warehouses.timezone, active: schema.warehouses.active }).from(schema.warehouses));
      break;
    }
    case 'user:assign': {
      const [sub, email, name, ...codes] = args;
      const whs = codes.length ? await db.select().from(schema.warehouses).where(inArray(schema.warehouses.code, codes)) : [];
      const missing = codes.filter((c) => !whs.some((w) => w.code === c));
      if (missing.length) throw new Error(`Unknown warehouse code(s): ${missing.join(', ')}`);
      const input = parse(upsertUserInput, { cognitoSub: sub, email, name, warehouseIds: whs.map((w) => w.id) });
      const actor = { ...SYSTEM, id: await systemUserId() };
      const u = await db.transaction((tx) => upsertUser(tx, actor, input));
      console.log(`User ${u.email} → ${codes.join(', ') || '(no warehouses)'}`);
      break;
    }
    case 'user:list': {
      const rows = await db
        .select({ email: schema.users.email, name: schema.users.name, sub: schema.users.cognitoSub, active: schema.users.active, warehouse: schema.warehouses.code })
        .from(schema.users)
        .leftJoin(schema.userWarehouses, eq(schema.userWarehouses.userId, schema.users.id))
        .leftJoin(schema.warehouses, eq(schema.warehouses.id, schema.userWarehouses.warehouseId));
      console.table(rows);
      break;
    }
    default:
      usage();
      process.exitCode = 1;
  }
} catch (e) {
  console.error((e as Error).message, (e as { details?: unknown }).details ?? '');
  process.exitCode = 1;
} finally {
  await pool.end();
}

/** A real users row for the CLI so audit_logs.user_id points somewhere meaningful. */
async function systemUserId(): Promise<string> {
  const [u] = await db
    .insert(schema.users)
    .values({ cognitoSub: 'system:admin-cli', name: 'Admin CLI', email: 'cli@local', active: false })
    .onConflictDoUpdate({ target: schema.users.cognitoSub, set: { name: 'Admin CLI' } })
    .returning({ id: schema.users.id });
  return u.id;
}
