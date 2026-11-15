/**
 * Central DC numbering.
 *
 * Format DC-<WH>-<YYMMDD>-<NNN>. The day is the warehouse's local date.
 * Numbers come from one atomic upsert on dc_counters, so any number of PCs
 * (and Lambda instances) can create dispatches at once without duplicates.
 * Offline PCs use a block reserved in advance (dc_reservations).
 */
import { and, eq, gte, lte, sql } from 'drizzle-orm';
import { formatDcNo, parseDcNo } from '@dispatch/shared';
import { ApiError, type Db } from '../core';
import { dcCounters, dcReservations, devices, dispatches, warehouses } from '../db/schema';

/**
 * Serialise all writes for one warehouse inside the current transaction.
 * Keeps DC allocation and change_seq ordering simple and correct; at a few hundred
 * dispatches a day per warehouse this lock is never contended for long.
 */
export const lockWarehouse = async (tx: Db, warehouseId: string) => {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${warehouseId}::text, 0))`);
};

export interface WarehouseInfo {
  id: string;
  code: string;
  timezone: string;
}

export const getWarehouse = async (tx: Db, warehouseId: string): Promise<WarehouseInfo> => {
  const [w] = await tx
    .select({ id: warehouses.id, code: warehouses.code, timezone: warehouses.timezone, active: warehouses.active })
    .from(warehouses)
    .where(eq(warehouses.id, warehouseId))
    .limit(1);
  if (!w) throw new ApiError(404, 'NOT_FOUND', 'Warehouse not found');
  if (!w.active) throw new ApiError(409, 'WAREHOUSE_INACTIVE', 'This warehouse is no longer active');
  return w;
};

/** Local calendar day (YYYY-MM-DD) of an instant in the warehouse's timezone. */
export const localDay = async (tx: Db, timezone: string, at: Date): Promise<string> => {
  const r = await tx.execute<{ day: string }>(
    sql`select to_char((${at.toISOString()}::timestamptz at time zone ${timezone})::date, 'YYYY-MM-DD') as day`,
  );
  return (r as unknown as { rows: { day: string }[] }).rows[0].day;
};

/** Atomically take `count` numbers for a warehouse/day. Returns the first and last sequence. */
export const allocateSeq = async (tx: Db, warehouseId: string, day: string, count = 1) => {
  const [row] = await tx
    .insert(dcCounters)
    .values({ warehouseId, day, lastSeq: count })
    .onConflictDoUpdate({
      target: [dcCounters.warehouseId, dcCounters.day],
      set: { lastSeq: sql`${dcCounters.lastSeq} + ${count}` },
    })
    .returning({ lastSeq: dcCounters.lastSeq });
  return { from: row.lastSeq - count + 1, to: row.lastSeq };
};

/** Online path: next DC number for this warehouse on the dispatch's local day. */
export const allocateDcNo = async (tx: Db, w: WarehouseInfo, dispatchedAt: Date) => {
  const day = await localDay(tx, w.timezone, dispatchedAt);
  const { to } = await allocateSeq(tx, w.id, day, 1);
  return formatDcNo(w.code, day, to);
};

/**
 * Offline path: the PC created the dispatch with a number from its reserved block.
 * Accept it only if that exact device holds a reservation covering it.
 * The unique (warehouse_id, dc_no) index stops a number being used twice.
 */
export const validateReservedDcNo = async (tx: Db, w: WarehouseInfo, deviceId: string | null | undefined, dcNo: string) => {
  const parsed = parseDcNo(dcNo);
  if (!parsed || parsed.warehouseCode !== w.code) {
    throw new ApiError(422, 'INVALID_DC_NO', `${dcNo} is not a valid DC number for this warehouse`);
  }
  if (!deviceId) throw new ApiError(422, 'DEVICE_REQUIRED', 'A reserved DC number needs the device that reserved it');
  const [hit] = await tx
    .select({ id: dcReservations.id })
    .from(dcReservations)
    .where(
      and(
        eq(dcReservations.deviceId, deviceId),
        eq(dcReservations.warehouseId, w.id),
        eq(dcReservations.day, parsed.day),
        lte(dcReservations.fromSeq, parsed.seq),
        gte(dcReservations.toSeq, parsed.seq),
      ),
    )
    .limit(1);
  if (!hit) throw new ApiError(422, 'DC_NOT_RESERVED', `${dcNo} was not reserved by this device`);
  const [used] = await tx
    .select({ id: dispatches.id })
    .from(dispatches)
    .where(and(eq(dispatches.warehouseId, w.id), eq(dispatches.dcNo, dcNo)))
    .limit(1);
  if (used) throw new ApiError(409, 'DC_ALREADY_USED', `${dcNo} is already used by another dispatch`);
  return dcNo;
};

/** Hand a device a block of numbers for today, to use if the internet drops. */
export const reserveBlock = async (tx: Db, w: WarehouseInfo, deviceId: string, count: number, at = new Date()) => {
  const [dev] = await tx
    .select({ warehouseId: devices.warehouseId, revokedAt: devices.revokedAt })
    .from(devices)
    .where(eq(devices.id, deviceId))
    .limit(1);
  if (!dev || dev.warehouseId !== w.id) throw new ApiError(404, 'NOT_FOUND', 'Device not found');
  if (dev.revokedAt) throw new ApiError(403, 'DEVICE_REVOKED', 'This device has been revoked');

  const day = await localDay(tx, w.timezone, at);
  const { from, to } = await allocateSeq(tx, w.id, day, count);
  await tx.insert(dcReservations).values({ warehouseId: w.id, deviceId, day, fromSeq: from, toSeq: to });
  const numbers: string[] = [];
  for (let s = from; s <= to; s++) numbers.push(formatDcNo(w.code, day, s));
  return { day, numbers };
};
