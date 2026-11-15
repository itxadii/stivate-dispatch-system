/** Dropdown lists (consignees, supervisors, operators, vehicles, sizes) per warehouse. */
import { and, asc, eq, sql } from 'drizzle-orm';
import type { LookupKind } from '@dispatch/shared';
import { assertCanRead, assertWarehouseAdmin } from '../auth';
import type { AuthUser, Db } from '../core';
import { auditLogs, lookupValues } from '../db/schema';
import { getWarehouse, lockWarehouse } from './dc';

type LookupRow = typeof lookupValues.$inferSelect;

export const serializeLookup = (l: LookupRow) => ({
  id: l.id,
  warehouseId: l.warehouseId,
  kind: l.kind as LookupKind,
  value: l.value,
  isDefault: l.isDefault,
  sort: l.sort,
  active: l.active,
  changeSeq: l.changeSeq,
});

export const getLookups = async (db: Db, user: AuthUser, warehouseId: string) => {
  assertCanRead(user, warehouseId, 'Warehouse');
  const rows = await db
    .select()
    .from(lookupValues)
    .where(and(eq(lookupValues.warehouseId, warehouseId), eq(lookupValues.active, true)))
    .orderBy(asc(lookupValues.kind), asc(lookupValues.sort));
  const out: Record<string, ReturnType<typeof serializeLookup>[]> = {};
  for (const r of rows) (out[r.kind] ??= []).push(serializeLookup(r));
  return out;
};

/**
 * Replace one list. Old values are deactivated (not deleted) so PCs pull the
 * change and drop them from their dropdowns.
 */
export const putLookups = async (
  tx: Db,
  user: AuthUser,
  warehouseId: string,
  kind: LookupKind,
  values: { value: string; isDefault: boolean }[],
) => {
  assertWarehouseAdmin(user, warehouseId);
  await lockWarehouse(tx, warehouseId);
  await getWarehouse(tx, warehouseId);

  await tx
    .update(lookupValues)
    .set({ active: false, changeSeq: sql`nextval('change_seq')` })
    .where(and(eq(lookupValues.warehouseId, warehouseId), eq(lookupValues.kind, kind), eq(lookupValues.active, true)));

  // De-duplicate and allow at most one default.
  const seen = new Set<string>();
  let defaultTaken = false;
  const rows = values
    .filter((v) => (seen.has(v.value) ? false : (seen.add(v.value), true)))
    .map((v, sort) => {
      const isDefault = v.isDefault && !defaultTaken;
      if (isDefault) defaultTaken = true;
      return { warehouseId, kind, value: v.value, isDefault, sort };
    });
  const inserted = rows.length ? await tx.insert(lookupValues).values(rows).returning() : [];
  await tx.insert(auditLogs).values({ warehouseId, userId: user.id, action: 'lookups.replace', entity: 'lookup', entityId: kind, diff: { count: rows.length } });
  return inserted.map(serializeLookup);
};
