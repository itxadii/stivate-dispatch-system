/**
 * HTTP routes. The same app runs on Lambda (src/lambda.ts), on a local dev
 * server (scripts/dev-server.ts) and in tests (PGlite).
 */
import { Hono } from 'hono';
import {
  clientErrorInput,
  createDispatchInput,
  createWarehouseInput,
  importMastersInput,
  listDispatchesQuery,
  putLookupsInput,
  registerDeviceInput,
  REPORT_TYPES,
  reportQuery,
  reserveDcInput,
  statusChangeInput,
  syncPullQuery,
  syncPushInput,
  updateDispatchInput,
  upsertUserInput,
  z,
} from '@dispatch/shared';
import { assertCanWrite, resolveUser } from './auth';
import { ApiError, log, parse, readJson, type AppEnv, type Claims, type Ctx, type Db } from './core';
import { getWarehouse, lockWarehouse, reserveBlock } from './services/dc';
import { changeStatus, createDispatch, deleteDispatch, getDispatch, listDispatches, updateDispatch } from './services/dispatches';
import { getLookups, putLookups } from './services/lookups';
import {
  createWarehouse,
  getMaster,
  importMasters,
  listWarehouses,
  registerDevice,
  revokeDevice,
  runReport,
  upsertUser,
  type ReportType,
} from './services/misc';
import { pull, push } from './services/sync';

export interface AppDeps {
  /** Open a database handle for one request. `close` runs after the response is built. */
  openDb: () => Promise<{ db: Db; close: () => Promise<void> }>;
  /** Claims verified by the API Gateway JWT authorizer (or a test stub). */
  getClaims: (c: Ctx) => Claims | null;
  version?: string;
}

const uuidParam = z.string().uuid();

export const createApp = (deps: AppDeps) => {
  const app = new Hono<AppEnv>();

  app.onError((err, c) => {
    if (err instanceof ApiError) {
      return c.json({ error: { code: err.code, message: err.message, details: err.details } }, err.status);
    }
    // Postgres unique violation (23505) that slipped past a pre-check: a conflict, not a crash.
    const pgCode = (err as { cause?: { code?: string }; code?: string }).cause?.code ?? (err as { code?: string }).code;
    if (pgCode === '23505') {
      return c.json({ error: { code: 'CONFLICT', message: 'This record already exists. Reload and try again.' } }, 409);
    }
    log('error', 'unhandled error', { requestId: c.get('requestId'), path: c.req.path, err: String(err), stack: (err as Error).stack });
    return c.json({ error: { code: 'INTERNAL', message: 'Something went wrong on the server. Try again.' } }, 500);
  });
  app.notFound((c) => c.json({ error: { code: 'NOT_FOUND', message: 'Route not found' } }, 404));

  // Public: no database, no auth (the API Gateway route has no authorizer).
  app.get('/health', (c) => c.json({ ok: true, version: deps.version ?? 'dev' }));

  // Everything else: open the DB, resolve the user, close the DB afterwards.
  app.use('*', async (c, next) => {
    c.set('requestId', c.req.header('x-request-id') ?? crypto.randomUUID());
    const { db, close } = await deps.openDb();
    c.set('db', db);
    try {
      c.set('user', await resolveUser(db, deps.getClaims(c)));
      await next();
    } finally {
      await close();
    }
  });

  /* ---------------- me & warehouses ---------------- */

  app.get('/me', async (c) => {
    const u = c.get('user');
    return c.json({ id: u.id, name: u.name, email: u.email, role: u.role, warehouses: await listWarehouses(c.get('db'), u) });
  });

  app.get('/warehouses', async (c) => c.json(await listWarehouses(c.get('db'), c.get('user'))));

  /* ---------------- dispatches ---------------- */

  app.get('/dispatches', async (c) => {
    const q = parse(listDispatchesQuery, c.req.query());
    return c.json(await listDispatches(c.get('db'), c.get('user'), q));
  });

  app.get('/dispatches/:id', async (c) => {
    const id = parse(uuidParam, c.req.param('id'));
    return c.json(await getDispatch(c.get('db'), c.get('user'), id));
  });

  app.post('/dispatches', async (c) => {
    const input = parse(createDispatchInput, await readJson(c));
    const d = await c.get('db').transaction((tx) => createDispatch(tx, c.get('user'), input));
    return c.json(d, 201);
  });

  app.patch('/dispatches/:id', async (c) => {
    const id = parse(uuidParam, c.req.param('id'));
    const input = parse(updateDispatchInput, await readJson(c));
    return c.json(await c.get('db').transaction((tx) => updateDispatch(tx, c.get('user'), id, input)));
  });

  app.post('/dispatches/:id/status', async (c) => {
    const id = parse(uuidParam, c.req.param('id'));
    const input = parse(statusChangeInput, await readJson(c));
    return c.json(await c.get('db').transaction((tx) => changeStatus(tx, c.get('user'), id, input.baseVersion, input.status)));
  });

  app.delete('/dispatches/:id', async (c) => {
    const id = parse(uuidParam, c.req.param('id'));
    const { baseVersion } = parse(z.object({ baseVersion: z.coerce.number().int().min(1) }), c.req.query());
    return c.json(await c.get('db').transaction((tx) => deleteDispatch(tx, c.get('user'), id, baseVersion)));
  });

  /* ---------------- DC numbers ---------------- */

  app.post('/dc/reserve', async (c) => {
    const input = parse(reserveDcInput, await readJson(c));
    const user = c.get('user');
    assertCanWrite(user, input.warehouseId);
    const r = await c.get('db').transaction(async (tx) => {
      await lockWarehouse(tx, input.warehouseId);
      return reserveBlock(tx, await getWarehouse(tx, input.warehouseId), input.deviceId, input.count);
    });
    return c.json(r, 201);
  });

  /* ---------------- sync ---------------- */

  app.post('/sync/push', async (c) => {
    const input = parse(syncPushInput, await readJson(c));
    return c.json({ results: await push(c.get('db'), c.get('user'), input.deviceId, input.ops) });
  });

  app.get('/sync/pull', async (c) => {
    const q = parse(syncPullQuery, c.req.query());
    return c.json(await pull(c.get('db'), c.get('user'), q.warehouseId, q.since, q.limit));
  });

  /* ---------------- lookups & masters ---------------- */

  app.get('/lookups', async (c) => {
    const { warehouseId } = parse(z.object({ warehouseId: z.string().uuid() }), c.req.query());
    return c.json(await getLookups(c.get('db'), c.get('user'), warehouseId));
  });

  app.put('/lookups', async (c) => {
    const input = parse(putLookupsInput, await readJson(c));
    return c.json(await c.get('db').transaction((tx) => putLookups(tx, c.get('user'), input.warehouseId, input.kind, input.values)));
  });

  app.post('/masters/import', async (c) => {
    const input = parse(importMastersInput, await readJson(c));
    return c.json(await importMasters(c.get('db'), c.get('user'), input));
  });

  app.get('/masters/:pullListNo', async (c) => {
    const { warehouseId } = parse(z.object({ warehouseId: z.string().uuid() }), c.req.query());
    return c.json(await getMaster(c.get('db'), c.get('user'), warehouseId, c.req.param('pullListNo')));
  });

  /* ---------------- reports ---------------- */

  app.get('/reports/:type', async (c) => {
    const type = parse(z.enum(REPORT_TYPES), c.req.param('type')) as ReportType;
    const q = parse(reportQuery, c.req.query());
    const ids = q.warehouseId?.split(',').map((s) => s.trim()).filter(Boolean);
    if (ids?.some((id) => !uuidParam.safeParse(id).success)) throw new ApiError(400, 'VALIDATION_FAILED', 'warehouseId must be UUIDs');
    return c.json({ type, rows: await runReport(c.get('db'), c.get('user'), type, { warehouseIds: ids, from: q.from, to: q.to }) });
  });

  /* ---------------- devices ---------------- */

  app.post('/devices/register', async (c) => {
    const input = parse(registerDeviceInput, await readJson(c));
    return c.json(await registerDevice(c.get('db'), c.get('user'), input), 201);
  });

  app.post('/devices/:id/revoke', async (c) => {
    const id = parse(uuidParam, c.req.param('id'));
    return c.json(await revokeDevice(c.get('db'), c.get('user'), id));
  });

  /* ---------------- admin (org_admin) ---------------- */

  app.post('/admin/warehouses', async (c) => {
    const input = parse(createWarehouseInput, await readJson(c));
    return c.json(await createWarehouse(c.get('db'), c.get('user'), input), 201);
  });

  app.put('/admin/users', async (c) => {
    const input = parse(upsertUserInput, await readJson(c));
    return c.json(await c.get('db').transaction((tx) => upsertUser(tx, c.get('user'), input)));
  });

  /* ---------------- client error reports ---------------- */

  app.post('/client-errors', async (c) => {
    const input = parse(clientErrorInput, await readJson(c));
    const u = c.get('user');
    // Written to CloudWatch Logs; a metric filter on `"msg":"client error"` drives the alarm.
    log('error', 'client error', { ...input, userId: u.id, role: u.role, requestId: c.get('requestId') });
    return c.body(null, 204);
  });

  return app;
};
