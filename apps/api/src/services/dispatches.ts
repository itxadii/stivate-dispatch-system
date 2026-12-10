/**
 * Dispatch rules. Every mutating function expects to run inside a transaction
 * (callers use db.transaction) and starts by locking the warehouse.
 */
import { and, asc, desc, eq, inArray, isNotNull, isNull, or, sql, type SQL } from 'drizzle-orm';
import {
  STATUS_FLOW,
  planWorkcellPallets,
  type CreateDispatchInput,
  type DispatchItemInput,
  type DispatchStatus,
  type UpdateDispatchInput,
} from '@dispatch/shared';
import { assertCanRead, assertCanWrite, assertShiftLead, isAdmin, isShiftLead, readableWarehouses } from '../auth';
import { ApiError, forbidden, notFound, type AuthUser, type Db } from '../core';
import { auditLogs, dispatches, dispatchItems, dispatchWorkcellPallets, warehouses } from '../db/schema';
import { allocateDcNo, getWarehouse, lockWarehouse, validateReservedDcNo } from './dc';

/** Completed DCs stay editable for this many most-recent completions per warehouse (matches the desktop rule). */
export const EDITABLE_COMPLETED_WINDOW = 5;

type DispatchRow = typeof dispatches.$inferSelect;
type ItemRow = typeof dispatchItems.$inferSelect;
type PalletRow = { workcell: string; pallets: number };

export const serializeItem = (i: ItemRow) => ({
  id: i.id,
  pullListNo: i.pullListNo,
  idNumber: i.idNumber,
  kitType: i.kitType,
  workcell: i.workcell,
  parts: i.parts,
  verified: i.verified,
  verifiedAt: i.verifiedAt?.toISOString() ?? null,
});

export const serializeDispatch = (d: DispatchRow, items?: ItemRow[], warehouseCode?: string, pallets?: PalletRow[]) => ({
  id: d.id,
  warehouseId: d.warehouseId,
  ...(warehouseCode ? { warehouseCode } : {}),
  dcNo: d.dcNo,
  dispatchedAt: d.dispatchedAt.toISOString(),
  vehicleNo: d.vehicleNo,
  vehicleSize: d.vehicleSize,
  supervisor: d.supervisor,
  consigneeAddress: d.consigneeAddress,
  totalPallets: d.totalPallets,
  totalParts: d.totalParts,
  particular: d.particular,
  scanningBy: d.scanningBy,
  verifyBy: d.verifyBy,
  transactionType: d.transactionType,
  isEmptyPallets: d.isEmptyPallets,
  status: d.status as DispatchStatus,
  createdBy: d.createdBy,
  deviceId: d.deviceId,
  createdAt: d.createdAt.toISOString(),
  updatedAt: d.updatedAt.toISOString(),
  completedAt: d.completedAt?.toISOString() ?? null,
  deletedAt: d.deletedAt?.toISOString() ?? null,
  version: d.version,
  changeSeq: d.changeSeq,
  ...(items ? { items: items.map(serializeItem) } : {}),
  ...(pallets ? { workcellPallets: pallets.map((p) => ({ workcell: p.workcell, pallets: p.pallets })) } : {}),
});

const audit = (tx: Db, user: AuthUser, warehouseId: string, action: string, entityId: string, diff?: unknown, deviceId?: string | null) =>
  tx.insert(auditLogs).values({ warehouseId, userId: user.id, deviceId: deviceId ?? null, action, entity: 'dispatch', entityId, diff: diff ?? null });

const nextSeq = sql`nextval('change_seq')`;

const itemRows = (dispatchId: string, items: DispatchItemInput[], user: AuthUser, previous?: Map<string, ItemRow>) =>
  items.map((it, position) => {
    const before = previous?.get(it.id);
    const keepVerifiedAt = before?.verified && it.verified;
    return {
      id: it.id,
      dispatchId,
      position,
      pullListNo: it.pullListNo,
      idNumber: it.idNumber,
      kitType: it.kitType,
      workcell: it.workcell,
      parts: it.parts,
      verified: it.verified,
      verifiedAt: it.verified ? (keepVerifiedAt ? before!.verifiedAt : new Date()) : null,
      verifiedBy: it.verified ? (keepVerifiedAt ? before!.verifiedBy : user.id) : null,
    };
  });

const sumParts = (items: DispatchItemInput[]) => items.reduce((n, i) => n + (i.parts || 0), 0);

const loadItems = (tx: Db, dispatchId: string) =>
  tx.select().from(dispatchItems).where(eq(dispatchItems.dispatchId, dispatchId)).orderBy(asc(dispatchItems.position));

const loadPallets = (tx: Db, dispatchId: string): Promise<PalletRow[]> =>
  tx
    .select({ workcell: dispatchWorkcellPallets.workcell, pallets: dispatchWorkcellPallets.pallets })
    .from(dispatchWorkcellPallets)
    .where(eq(dispatchWorkcellPallets.dispatchId, dispatchId))
    .orderBy(asc(dispatchWorkcellPallets.workcell));

/** The dispatch with its items and pallets per workcell. */
const full = async (tx: Db, d: DispatchRow, warehouseCode?: string) =>
  serializeDispatch(d, await loadItems(tx, d.id), warehouseCode, await loadPallets(tx, d.id));

const savePallets = async (tx: Db, dispatchId: string, rows: PalletRow[]) => {
  await tx.delete(dispatchWorkcellPallets).where(eq(dispatchWorkcellPallets.dispatchId, dispatchId));
  if (rows.length) await tx.insert(dispatchWorkcellPallets).values(rows.map((r) => ({ dispatchId, ...r })));
};

const loadForWrite = async (tx: Db, id: string) => {
  const [d] = await tx.select().from(dispatches).where(eq(dispatches.id, id)).limit(1);
  if (!d || d.deletedAt) throw notFound('Dispatch');
  return d;
};

const palletsMissing = (missing: string[]) =>
  new ApiError(409, 'WORKCELL_PALLETS_MISSING', `Enter the pallets for each workcell first: ${missing.join(', ')}`, { missing });

const assertVersion = (d: DispatchRow, baseVersion: number) => {
  if (d.version !== baseVersion) {
    throw new ApiError(409, 'VERSION_CONFLICT', 'This dispatch was changed on another PC. Reload it and try again.', {
      currentVersion: d.version,
    });
  }
};

/** Completed dispatches: operators can't change them; shift leads only the most recent few; admins any. */
const assertEditableCompleted = async (tx: Db, user: AuthUser, d: DispatchRow) => {
  if (d.status !== 'completed' || isAdmin(user)) return;
  if (!isShiftLead(user)) throw forbidden('Only a shift lead or admin can change a completed dispatch');
  const recent = await tx
    .select({ id: dispatches.id })
    .from(dispatches)
    .where(and(eq(dispatches.warehouseId, d.warehouseId), eq(dispatches.status, 'completed'), isNull(dispatches.deletedAt), isNotNull(dispatches.completedAt)))
    .orderBy(desc(dispatches.completedAt))
    .limit(EDITABLE_COMPLETED_WINDOW);
  if (!recent.some((r) => r.id === d.id)) {
    throw new ApiError(409, 'DISPATCH_LOCKED', `Only the last ${EDITABLE_COMPLETED_WINDOW} completed dispatches can be changed`);
  }
};

/* ------------------------------------------------------------------ */
/* Mutations                                                           */
/* ------------------------------------------------------------------ */

export const createDispatch = async (tx: Db, user: AuthUser, input: CreateDispatchInput) => {
  assertCanWrite(user, input.warehouseId);
  await lockWarehouse(tx, input.warehouseId);

  // Idempotent: the PC generated the id, so a retried create returns the existing row.
  const [existing] = await tx.select().from(dispatches).where(eq(dispatches.id, input.id)).limit(1);
  if (existing) {
    if (existing.warehouseId !== input.warehouseId) throw new ApiError(409, 'ID_CONFLICT', 'Dispatch id already used');
    return full(tx, existing);
  }
  const pallets = planWorkcellPallets({
    items: input.items,
    provided: input.workcellPallets,
    saved: [],
    totalPallets: input.totalPallets,
    isEmptyReturn: input.isEmptyPallets,
  });

  const w = await getWarehouse(tx, input.warehouseId);
  const dispatchedAt = new Date(input.dispatchedAt);
  const dcNo = input.reservedDcNo
    ? await validateReservedDcNo(tx, w, input.deviceId, input.reservedDcNo)
    : await allocateDcNo(tx, w, dispatchedAt);

  const [row] = await tx
    .insert(dispatches)
    .values({
      id: input.id,
      warehouseId: w.id,
      dcNo,
      dispatchedAt,
      vehicleNo: input.vehicleNo,
      vehicleSize: input.vehicleSize,
      supervisor: input.supervisor,
      consigneeAddress: input.consigneeAddress,
      totalPallets: pallets.total,
      totalParts: sumParts(input.items),
      particular: input.particular,
      scanningBy: input.scanningBy ?? null,
      verifyBy: input.verifyBy ?? null,
      transactionType: input.transactionType ?? null,
      isEmptyPallets: input.isEmptyPallets,
      createdBy: user.id,
      deviceId: input.deviceId ?? null,
    })
    .returning();

  if (input.items.length) await tx.insert(dispatchItems).values(itemRows(row.id, input.items, user));
  await savePallets(tx, row.id, pallets.rows);
  await audit(tx, user, w.id, 'dispatch.create', row.id, { dcNo }, input.deviceId);
  return full(tx, row);
};

export const updateDispatch = async (tx: Db, user: AuthUser, id: string, input: UpdateDispatchInput) => {
  const peek = await loadForWrite(tx, id);
  assertCanWrite(user, peek.warehouseId);
  await lockWarehouse(tx, peek.warehouseId);
  const d = await loadForWrite(tx, id); // re-read under the lock
  assertVersion(d, input.baseVersion);
  await assertEditableCompleted(tx, user, d);

  const before = new Map((await loadItems(tx, id)).map((i) => [i.id, i]));
  const pallets = planWorkcellPallets({
    items: input.items,
    provided: input.workcellPallets,
    saved: await loadPallets(tx, id),
    totalPallets: input.totalPallets,
    isEmptyReturn: input.isEmptyPallets,
  });
  const [row] = await tx
    .update(dispatches)
    .set({
      dispatchedAt: new Date(input.dispatchedAt),
      vehicleNo: input.vehicleNo,
      vehicleSize: input.vehicleSize,
      supervisor: input.supervisor,
      consigneeAddress: input.consigneeAddress,
      totalPallets: pallets.total,
      totalParts: sumParts(input.items),
      particular: input.particular,
      scanningBy: input.scanningBy ?? null,
      verifyBy: input.verifyBy ?? null,
      transactionType: input.transactionType ?? null,
      isEmptyPallets: input.isEmptyPallets,
      version: d.version + 1,
      updatedAt: new Date(),
      changeSeq: nextSeq,
    })
    .where(eq(dispatches.id, id))
    .returning();

  await tx.delete(dispatchItems).where(eq(dispatchItems.dispatchId, id));
  if (input.items.length) await tx.insert(dispatchItems).values(itemRows(id, input.items, user, before));
  await savePallets(tx, id, pallets.rows);
  await audit(tx, user, d.warehouseId, 'dispatch.update', id, { fromVersion: d.version });
  return full(tx, row);
};

export const changeStatus = async (tx: Db, user: AuthUser, id: string, baseVersion: number, status: DispatchStatus) => {
  const peek = await loadForWrite(tx, id);
  assertCanWrite(user, peek.warehouseId);
  await lockWarehouse(tx, peek.warehouseId);
  const d = await loadForWrite(tx, id);
  assertVersion(d, baseVersion);

  if (d.status === status) return full(tx, d);
  const forward = STATUS_FLOW[d.status as DispatchStatus] === status;
  if (!forward && !isAdmin(user)) {
    throw new ApiError(409, 'INVALID_STATUS_CHANGE', `A dispatch can't go from ${d.status} to ${status}`);
  }
  if (status === 'completed' && !isShiftLead(user)) throw forbidden('Only a shift lead or admin can complete a dispatch');
  if (status !== 'loading') {
    const items = await loadItems(tx, id);
    const pallets = planWorkcellPallets({ items, saved: await loadPallets(tx, id), totalPallets: d.totalPallets, isEmptyReturn: d.isEmptyPallets });
    if (!pallets.complete) throw palletsMissing(pallets.missing);
  }

  const [row] = await tx
    .update(dispatches)
    .set({
      status,
      completedAt: status === 'completed' ? new Date() : null,
      version: d.version + 1,
      updatedAt: new Date(),
      changeSeq: nextSeq,
    })
    .where(eq(dispatches.id, id))
    .returning();
  await audit(tx, user, d.warehouseId, 'dispatch.status', id, { from: d.status, to: status });
  return full(tx, row);
};

export const deleteDispatch = async (tx: Db, user: AuthUser, id: string, baseVersion: number) => {
  const peek = await loadForWrite(tx, id);
  assertShiftLead(user, peek.warehouseId);
  await lockWarehouse(tx, peek.warehouseId);
  const d = await loadForWrite(tx, id);
  assertVersion(d, baseVersion);
  await assertEditableCompleted(tx, user, d);

  const [row] = await tx
    .update(dispatches)
    .set({ deletedAt: new Date(), version: d.version + 1, updatedAt: new Date(), changeSeq: nextSeq })
    .where(eq(dispatches.id, id))
    .returning();
  await audit(tx, user, d.warehouseId, 'dispatch.delete', id, { dcNo: d.dcNo });
  return serializeDispatch(row);
};

/* ------------------------------------------------------------------ */
/* Reads                                                               */
/* ------------------------------------------------------------------ */

export const getDispatch = async (db: Db, user: AuthUser, id: string) => {
  const [d] = await db
    .select({ d: dispatches, code: warehouses.code })
    .from(dispatches)
    .innerJoin(warehouses, eq(warehouses.id, dispatches.warehouseId))
    .where(and(eq(dispatches.id, id), isNull(dispatches.deletedAt)))
    .limit(1);
  if (!d) throw notFound('Dispatch');
  assertCanRead(user, d.d.warehouseId, 'Dispatch');
  return full(db, d.d, d.code);
};

export interface ListFilters {
  warehouseId?: string;
  status?: string;
  q?: string;
  from?: string;
  to?: string;
  limit: number;
  offset: number;
}

export const listDispatches = async (db: Db, user: AuthUser, f: ListFilters) => {
  const scope = readableWarehouses(user, f.warehouseId ? [f.warehouseId] : undefined);
  if (scope && scope.length === 0) return { items: [], total: 0 };

  const where: SQL[] = [isNull(dispatches.deletedAt)];
  if (scope) where.push(inArray(dispatches.warehouseId, scope));
  const statuses = f.status?.split(',').map((s) => s.trim()).filter(Boolean);
  if (statuses?.length) where.push(inArray(dispatches.status, statuses));
  if (f.q) {
    const like = `%${f.q.replace(/[%_\\]/g, (m) => '\\' + m)}%`;
    where.push(
      or(
        sql`${dispatches.dcNo} ilike ${like}`,
        sql`${dispatches.vehicleNo} ilike ${like}`,
        sql`${dispatches.supervisor} ilike ${like}`,
        sql`${dispatches.consigneeAddress} ilike ${like}`,
        sql`exists (select 1 from dispatch_items di where di.dispatch_id = ${dispatches.id} and di.pull_list_no ilike ${like})`,
      )!,
    );
  }
  const localDate = sql`(${dispatches.dispatchedAt} at time zone ${warehouses.timezone})::date`;
  if (f.from) where.push(sql`${localDate} >= ${f.from}::date`);
  if (f.to) where.push(sql`${localDate} <= ${f.to}::date`);

  const cond = and(...where);
  const rows = await db
    .select({
      d: dispatches,
      code: warehouses.code,
      itemCount: sql<number>`(select count(*)::int from dispatch_items di where di.dispatch_id = ${dispatches.id})`,
      verifiedCount: sql<number>`(select count(*)::int from dispatch_items di where di.dispatch_id = ${dispatches.id} and di.verified)`,
    })
    .from(dispatches)
    .innerJoin(warehouses, eq(warehouses.id, dispatches.warehouseId))
    .where(cond)
    .orderBy(desc(dispatches.dispatchedAt), desc(dispatches.createdAt))
    .limit(f.limit)
    .offset(f.offset);

  const [{ total }] = await db
    .select({ total: sql<number>`count(*)::int` })
    .from(dispatches)
    .innerJoin(warehouses, eq(warehouses.id, dispatches.warehouseId))
    .where(cond);

  return {
    items: rows.map((r) => ({ ...serializeDispatch(r.d, undefined, r.code), itemCount: r.itemCount, verifiedCount: r.verifiedCount })),
    total,
  };
};
