/**
 * Offline-first sync for desktop PCs.
 *
 * push: apply queued ops. Each op runs in its own transaction together with its
 *       sync_ops record, so a retried op is never applied twice.
 * pull: return dispatch + lookup rows changed after a cursor (change_seq).
 */
import { and, asc, eq, gt, inArray } from 'drizzle-orm';
import type { SyncOp } from '@dispatch/shared';
import { assertCanRead } from '../auth';
import { ApiError, log, type AuthUser, type Db } from '../core';
import { devices, dispatches, dispatchItems, dispatchWorkcellPallets, lookupValues, syncOps } from '../db/schema';
import { changeStatus, createDispatch, deleteDispatch, serializeDispatch, updateDispatch } from './dispatches';
import { serializeLookup } from './lookups';

export type OpResult =
  | { opId: string; status: 'applied'; dispatch: { id: string; dcNo: string; version: number; changeSeq: number } }
  | { opId: string; status: 'rejected'; code: string; message: string; details?: unknown };

export const assertDevice = async (db: Db, user: AuthUser, deviceId: string) => {
  const [dev] = await db.select().from(devices).where(eq(devices.id, deviceId)).limit(1);
  if (!dev) throw new ApiError(404, 'NOT_FOUND', 'Device not found');
  assertCanRead(user, dev.warehouseId, 'Device');
  if (dev.revokedAt) throw new ApiError(403, 'DEVICE_REVOKED', 'This device has been revoked. Ask an admin to register it again.');
  return dev;
};

const applyOp = async (tx: Db, user: AuthUser, op: SyncOp) => {
  switch (op.type) {
    case 'dispatch.create':
      return createDispatch(tx, user, op.payload);
    case 'dispatch.update':
      return updateDispatch(tx, user, op.dispatchId, op.payload);
    case 'dispatch.status':
      return changeStatus(tx, user, op.dispatchId, op.payload.baseVersion, op.payload.status);
    case 'dispatch.delete':
      return deleteDispatch(tx, user, op.dispatchId, op.payload.baseVersion);
  }
};

export const push = async (db: Db, user: AuthUser, deviceId: string, ops: SyncOp[]): Promise<OpResult[]> => {
  const dev = await assertDevice(db, user, deviceId);
  await db.update(devices).set({ lastSeenAt: new Date() }).where(eq(devices.id, dev.id));

  const results: OpResult[] = [];
  for (const op of ops) {
    const [seen] = await db.select().from(syncOps).where(eq(syncOps.opId, op.opId)).limit(1);
    if (seen) {
      results.push(seen.result as OpResult);
      continue;
    }
    try {
      const result = await db.transaction(async (tx) => {
        const d = await applyOp(tx, user, op);
        const r: OpResult = { opId: op.opId, status: 'applied', dispatch: { id: d.id, dcNo: d.dcNo, version: d.version, changeSeq: d.changeSeq } };
        await tx.insert(syncOps).values({ opId: op.opId, deviceId: dev.id, result: r });
        return r;
      });
      results.push(result);
    } catch (e) {
      if (!(e instanceof ApiError)) throw e;
      const r: OpResult = { opId: op.opId, status: 'rejected', code: e.code, message: e.message, details: e.details };
      // Record the rejection so a blind retry gets the same answer instead of re-trying forever.
      await db.insert(syncOps).values({ opId: op.opId, deviceId: dev.id, result: r }).onConflictDoNothing();
      log('warn', 'sync op rejected', { opId: op.opId, type: op.type, code: e.code, deviceId });
      results.push(r);
    }
  }
  return results;
};

export const pull = async (db: Db, user: AuthUser, warehouseId: string, since: number, limit: number) => {
  assertCanRead(user, warehouseId, 'Warehouse');

  const ds = await db
    .select()
    .from(dispatches)
    .where(and(eq(dispatches.warehouseId, warehouseId), gt(dispatches.changeSeq, since)))
    .orderBy(asc(dispatches.changeSeq))
    .limit(limit);
  const ls = await db
    .select()
    .from(lookupValues)
    .where(and(eq(lookupValues.warehouseId, warehouseId), gt(lookupValues.changeSeq, since)))
    .orderBy(asc(lookupValues.changeSeq))
    .limit(limit);

  // Merge both streams by change_seq and cut at `limit`, so nothing between the
  // two lists is skipped when one of them is longer.
  type Change = { seq: number; kind: 'dispatch' | 'lookup'; idx: number };
  const merged: Change[] = [
    ...ds.map((d, idx) => ({ seq: d.changeSeq, kind: 'dispatch' as const, idx })),
    ...ls.map((l, idx) => ({ seq: l.changeSeq, kind: 'lookup' as const, idx })),
  ]
    .sort((a, b) => a.seq - b.seq)
    .slice(0, limit);

  const dispatchRows = merged.filter((m) => m.kind === 'dispatch').map((m) => ds[m.idx]);
  const lookupRows = merged.filter((m) => m.kind === 'lookup').map((m) => ls[m.idx]);

  const ids = dispatchRows.filter((d) => !d.deletedAt).map((d) => d.id);
  const items = ids.length
    ? await db.select().from(dispatchItems).where(inArray(dispatchItems.dispatchId, ids)).orderBy(asc(dispatchItems.position))
    : [];
  const byDispatch = new Map<string, typeof items>();
  for (const it of items) byDispatch.set(it.dispatchId, [...(byDispatch.get(it.dispatchId) ?? []), it]);
  const pallets = ids.length
    ? await db.select().from(dispatchWorkcellPallets).where(inArray(dispatchWorkcellPallets.dispatchId, ids)).orderBy(asc(dispatchWorkcellPallets.workcell))
    : [];
  const palletsByDispatch = new Map<string, typeof pallets>();
  for (const p of pallets) palletsByDispatch.set(p.dispatchId, [...(palletsByDispatch.get(p.dispatchId) ?? []), p]);

  const nextCursor = merged.length ? merged[merged.length - 1].seq : since;
  return {
    dispatches: dispatchRows.map((d) =>
      serializeDispatch(d, d.deletedAt ? [] : byDispatch.get(d.id) ?? [], undefined, d.deletedAt ? [] : palletsByDispatch.get(d.id) ?? []),
    ),
    lookups: lookupRows.map(serializeLookup),
    nextCursor,
    hasMore: ds.length === limit || ls.length === limit,
  };
};
