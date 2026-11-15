/** Masters, reports, devices, warehouses and user administration. */
import { and, eq, inArray, isNull, sql, type SQL } from 'drizzle-orm';
import { z, type importMastersInput, type upsertUserInput } from '@dispatch/shared';
import { assertCanRead, assertOrgAdmin, assertWarehouseAdmin, readableWarehouses } from '../auth';
import { ApiError, notFound, type AuthUser, type Db } from '../core';
import { auditLogs, devices, dispatches, pullListMaster, users, userWarehouses, warehouses } from '../db/schema';
import { getWarehouse } from './dc';

/* ------------------------------------------------------------------ */
/* Pull list master                                                    */
/* ------------------------------------------------------------------ */

export const importMasters = async (db: Db, user: AuthUser, input: z.output<typeof importMastersInput>) => {
  assertWarehouseAdmin(user, input.warehouseId);
  await getWarehouse(db, input.warehouseId);
  const now = new Date();
  // De-duplicate within the upload (last row wins) so one statement can upsert them all.
  const rows = [...new Map(input.rows.map((r) => [r.pullListNo, r])).values()].map((r) => ({
    ...r,
    warehouseId: input.warehouseId,
    importedAt: now,
  }));
  await db
    .insert(pullListMaster)
    .values(rows)
    .onConflictDoUpdate({
      target: [pullListMaster.warehouseId, pullListMaster.pullListNo],
      set: {
        idNumber: sql`excluded.id_number`,
        kitType: sql`excluded.kit_type`,
        workcell: sql`excluded.workcell`,
        parts: sql`excluded.parts`,
        barcode: sql`excluded.barcode`,
        importedAt: sql`excluded.imported_at`,
      },
    });
  await db.insert(auditLogs).values({ warehouseId: input.warehouseId, userId: user.id, action: 'masters.import', entity: 'pull_list_master', diff: { rows: rows.length } });
  return { imported: rows.length };
};

export const getMaster = async (db: Db, user: AuthUser, warehouseId: string, pullListNo: string) => {
  assertCanRead(user, warehouseId, 'Warehouse');
  const [row] = await db
    .select()
    .from(pullListMaster)
    .where(and(eq(pullListMaster.warehouseId, warehouseId), eq(pullListMaster.pullListNo, pullListNo)))
    .limit(1);
  if (!row) throw notFound('Pull list');
  return { ...row, importedAt: row.importedAt.toISOString() };
};

/* ------------------------------------------------------------------ */
/* Reports                                                             */
/* ------------------------------------------------------------------ */

const REPORT_KEYS = {
  daily: sql<string>`to_char((${dispatches.dispatchedAt} at time zone ${warehouses.timezone})::date, 'YYYY-MM-DD')`,
  monthly: sql<string>`to_char((${dispatches.dispatchedAt} at time zone ${warehouses.timezone})::date, 'YYYY-MM')`,
  vehicle: sql<string>`${dispatches.vehicleNo}`,
  supervisor: sql<string>`${dispatches.supervisor}`,
  warehouse: sql<string>`${warehouses.code}`,
} as const;

export type ReportType = keyof typeof REPORT_KEYS;

export const runReport = async (db: Db, user: AuthUser, type: ReportType, opts: { warehouseIds?: string[]; from?: string; to?: string }) => {
  const scope = readableWarehouses(user, opts.warehouseIds);
  if (scope && scope.length === 0) return [];
  const key = REPORT_KEYS[type];
  const localDate = sql`(${dispatches.dispatchedAt} at time zone ${warehouses.timezone})::date`;
  const where: SQL[] = [isNull(dispatches.deletedAt)];
  if (scope) where.push(inArray(dispatches.warehouseId, scope));
  if (opts.from) where.push(sql`${localDate} >= ${opts.from}::date`);
  if (opts.to) where.push(sql`${localDate} <= ${opts.to}::date`);

  return db
    .select({
      key,
      dispatchCount: sql<number>`count(*)::int`,
      totalPallets: sql<number>`coalesce(sum(${dispatches.totalPallets}), 0)::int`,
      totalParts: sql<number>`coalesce(sum(${dispatches.totalParts}), 0)::int`,
      warehouseCount: sql<number>`count(distinct ${dispatches.warehouseId})::int`,
    })
    .from(dispatches)
    .innerJoin(warehouses, eq(warehouses.id, dispatches.warehouseId))
    .where(and(...where))
    .groupBy(key)
    .orderBy(type === 'daily' || type === 'monthly' ? sql`1 desc` : sql`2 desc`);
};

/* ------------------------------------------------------------------ */
/* Devices                                                             */
/* ------------------------------------------------------------------ */

export const registerDevice = async (db: Db, user: AuthUser, input: { warehouseId: string; name: string; appVersion?: string }) => {
  assertWarehouseAdmin(user, input.warehouseId);
  await getWarehouse(db, input.warehouseId);
  const [d] = await db
    .insert(devices)
    .values({ warehouseId: input.warehouseId, name: input.name, appVersion: input.appVersion ?? null, registeredBy: user.id, lastSeenAt: new Date() })
    .returning();
  await db.insert(auditLogs).values({ warehouseId: input.warehouseId, userId: user.id, deviceId: d.id, action: 'device.register', entity: 'device', entityId: d.id });
  return { id: d.id, warehouseId: d.warehouseId, name: d.name };
};

export const revokeDevice = async (db: Db, user: AuthUser, id: string) => {
  const [d] = await db.select().from(devices).where(eq(devices.id, id)).limit(1);
  if (!d) throw notFound('Device');
  assertWarehouseAdmin(user, d.warehouseId);
  await db.update(devices).set({ revokedAt: new Date() }).where(eq(devices.id, id));
  await db.insert(auditLogs).values({ warehouseId: d.warehouseId, userId: user.id, deviceId: id, action: 'device.revoke', entity: 'device', entityId: id });
  return { id, revoked: true };
};

/* ------------------------------------------------------------------ */
/* Warehouses & users                                                  */
/* ------------------------------------------------------------------ */

export const listWarehouses = async (db: Db, user: AuthUser) => {
  const scope = user.warehouseIds;
  if (scope && scope.length === 0) return [];
  const rows = await db
    .select({ id: warehouses.id, code: warehouses.code, name: warehouses.name, address: warehouses.address, timezone: warehouses.timezone, active: warehouses.active })
    .from(warehouses)
    .where(scope ? inArray(warehouses.id, scope) : undefined)
    .orderBy(warehouses.code);
  return rows;
};

export const createWarehouse = async (db: Db, user: AuthUser, input: { code: string; name: string; address: string; timezone: string }) => {
  assertOrgAdmin(user);
  const [exists] = await db.select({ id: warehouses.id }).from(warehouses).where(eq(warehouses.code, input.code)).limit(1);
  if (exists) throw new ApiError(409, 'CODE_TAKEN', `Warehouse code ${input.code} is already used`);
  const [w] = await db.insert(warehouses).values(input).returning();
  await db.insert(auditLogs).values({ warehouseId: w.id, userId: user.id, action: 'warehouse.create', entity: 'warehouse', entityId: w.id });
  return w;
};

/** Create or update a user by Cognito sub and set their warehouses (org_admin). */
export const upsertUser = async (tx: Db, user: AuthUser, input: z.output<typeof upsertUserInput>) => {
  assertOrgAdmin(user);
  const [u] = await tx
    .insert(users)
    .values({ cognitoSub: input.cognitoSub, name: input.name, email: input.email, active: input.active })
    .onConflictDoUpdate({ target: users.cognitoSub, set: { name: input.name, email: input.email, active: input.active } })
    .returning();
  await tx.delete(userWarehouses).where(eq(userWarehouses.userId, u.id));
  if (input.warehouseIds.length) {
    await tx.insert(userWarehouses).values(input.warehouseIds.map((warehouseId) => ({ userId: u.id, warehouseId })));
  }
  await tx.insert(auditLogs).values({ userId: user.id, action: 'user.upsert', entity: 'user', entityId: u.id, diff: { warehouseIds: input.warehouseIds, active: input.active } });
  return { id: u.id, cognitoSub: u.cognitoSub, name: u.name, email: u.email, active: u.active, warehouseIds: input.warehouseIds };
};
