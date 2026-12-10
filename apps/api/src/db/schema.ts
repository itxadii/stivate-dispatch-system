/**
 * Neon Postgres schema — single source of truth for all warehouses.
 * Every business row carries warehouse_id; the API scopes every query by it.
 * Changes: edit this file, then `npm run db:generate` to create a migration.
 */
import { sql } from 'drizzle-orm';
import {
  bigint,
  bigserial,
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  pgSequence,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });
const now = () => sql`now()`;

/**
 * Global change counter. Every write stamps the row with nextval(change_seq) so
 * desktop PCs can pull "everything after N". Writes are serialised per warehouse
 * (advisory lock), so within a warehouse commit order == sequence order.
 */
export const changeSeq = pgSequence('change_seq');
const changeSeqCol = () =>
  bigint('change_seq', { mode: 'number' }).notNull().default(sql`nextval('change_seq')`);

/* ------------------------------------------------------------------ */
/* Tenancy & people                                                    */
/* ------------------------------------------------------------------ */

export const warehouses = pgTable('warehouses', {
  id: uuid('id').primaryKey().defaultRandom(),
  code: text('code').notNull().unique(),
  name: text('name').notNull(),
  address: text('address').notNull().default(''),
  timezone: text('timezone').notNull().default('Asia/Kolkata'),
  active: boolean('active').notNull().default(true),
  createdAt: ts('created_at').notNull().default(now()),
});

export const users = pgTable('users', {
  id: uuid('id').primaryKey().defaultRandom(),
  cognitoSub: text('cognito_sub').notNull().unique(),
  name: text('name').notNull(),
  email: text('email').notNull(),
  active: boolean('active').notNull().default(true),
  createdAt: ts('created_at').notNull().default(now()),
});

export const userWarehouses = pgTable(
  'user_warehouses',
  {
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    warehouseId: uuid('warehouse_id').notNull().references(() => warehouses.id, { onDelete: 'cascade' }),
  },
  (t) => [primaryKey({ columns: [t.userId, t.warehouseId] })],
);

export const devices = pgTable('devices', {
  id: uuid('id').primaryKey().defaultRandom(),
  warehouseId: uuid('warehouse_id').notNull().references(() => warehouses.id),
  name: text('name').notNull(),
  appVersion: text('app_version'),
  registeredBy: uuid('registered_by').references(() => users.id),
  lastSeenAt: ts('last_seen_at'),
  revokedAt: ts('revoked_at'),
  createdAt: ts('created_at').notNull().default(now()),
});

/* ------------------------------------------------------------------ */
/* Dispatches                                                          */
/* ------------------------------------------------------------------ */

export const dispatches = pgTable(
  'dispatches',
  {
    id: uuid('id').primaryKey(), // UUID generated on the PC (idempotent offline creates)
    warehouseId: uuid('warehouse_id').notNull().references(() => warehouses.id),
    dcNo: text('dc_no').notNull(),
    dispatchedAt: ts('dispatched_at').notNull(),
    vehicleNo: text('vehicle_no').notNull(),
    vehicleSize: text('vehicle_size').notNull().default('32 ft'),
    supervisor: text('supervisor').notNull(),
    consigneeAddress: text('consignee_address').notNull(),
    totalPallets: integer('total_pallets').notNull().default(1),
    totalParts: integer('total_parts').notNull().default(0),
    particular: text('particular').notNull().default('AS PER LIST'),
    scanningBy: text('scanning_by'),
    verifyBy: text('verify_by'),
    transactionType: text('transaction_type'),
    isEmptyPallets: boolean('is_empty_pallets').notNull().default(false),
    status: text('status').notNull().default('loading'),
    createdBy: uuid('created_by').references(() => users.id),
    deviceId: uuid('device_id').references(() => devices.id),
    createdAt: ts('created_at').notNull().default(now()),
    updatedAt: ts('updated_at').notNull().default(now()),
    completedAt: ts('completed_at'),
    version: integer('version').notNull().default(1),
    deletedAt: ts('deleted_at'),
    changeSeq: changeSeqCol(),
  },
  (t) => [
    uniqueIndex('dispatches_warehouse_dc_uq').on(t.warehouseId, t.dcNo),
    index('dispatches_warehouse_date_idx').on(t.warehouseId, t.dispatchedAt.desc()),
    index('dispatches_warehouse_status_idx').on(t.warehouseId, t.status),
    index('dispatches_warehouse_change_idx').on(t.warehouseId, t.changeSeq),
    index('dispatches_vehicle_idx').on(t.vehicleNo),
    index('dispatches_supervisor_idx').on(t.supervisor),
    check('dispatches_status_ck', sql`${t.status} in ('loading','ready','completed')`),
  ],
);

export const dispatchItems = pgTable(
  'dispatch_items',
  {
    id: uuid('id').primaryKey(),
    dispatchId: uuid('dispatch_id').notNull().references(() => dispatches.id, { onDelete: 'cascade' }),
    position: integer('position').notNull().default(0),
    pullListNo: text('pull_list_no').notNull(),
    idNumber: text('id_number').notNull().default(''),
    kitType: text('kit_type').notNull().default(''),
    workcell: text('workcell').notNull().default(''),
    parts: integer('parts').notNull().default(0),
    verified: boolean('verified').notNull().default(false),
    verifiedAt: ts('verified_at'),
    verifiedBy: uuid('verified_by').references(() => users.id),
  },
  (t) => [index('dispatch_items_dispatch_idx').on(t.dispatchId), index('dispatch_items_pull_list_idx').on(t.pullListNo)],
);

/** Pallets per workcell area on a dispatch, entered by the loader. Their sum is the dispatch's total_pallets. */
export const dispatchWorkcellPallets = pgTable(
  'dispatch_workcell_pallets',
  {
    dispatchId: uuid('dispatch_id').notNull().references(() => dispatches.id, { onDelete: 'cascade' }),
    workcell: text('workcell').notNull(),
    pallets: integer('pallets').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.dispatchId, t.workcell] }),
    check('dispatch_workcell_pallets_ck', sql`${t.pallets} >= 0`),
  ],
);

/* ------------------------------------------------------------------ */
/* Central DC numbering                                                */
/* ------------------------------------------------------------------ */

export const dcCounters = pgTable(
  'dc_counters',
  {
    warehouseId: uuid('warehouse_id').notNull().references(() => warehouses.id),
    day: date('day', { mode: 'string' }).notNull(),
    lastSeq: integer('last_seq').notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.warehouseId, t.day] })],
);

/** Blocks of DC numbers handed to a PC for use while offline. */
export const dcReservations = pgTable(
  'dc_reservations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    warehouseId: uuid('warehouse_id').notNull().references(() => warehouses.id),
    deviceId: uuid('device_id').notNull().references(() => devices.id),
    day: date('day', { mode: 'string' }).notNull(),
    fromSeq: integer('from_seq').notNull(),
    toSeq: integer('to_seq').notNull(),
    createdAt: ts('created_at').notNull().default(now()),
  },
  (t) => [index('dc_reservations_device_day_idx').on(t.deviceId, t.day)],
);

/* ------------------------------------------------------------------ */
/* Masters & lookups                                                   */
/* ------------------------------------------------------------------ */

export const pullListMaster = pgTable(
  'pull_list_master',
  {
    warehouseId: uuid('warehouse_id').notNull().references(() => warehouses.id),
    pullListNo: text('pull_list_no').notNull(),
    idNumber: text('id_number').notNull().default(''),
    kitType: text('kit_type').notNull().default(''),
    workcell: text('workcell').notNull().default(''),
    parts: integer('parts').notNull().default(0),
    barcode: text('barcode').notNull().default(''),
    importedAt: ts('imported_at').notNull().default(now()),
  },
  (t) => [primaryKey({ columns: [t.warehouseId, t.pullListNo] })],
);

export const lookupValues = pgTable(
  'lookup_values',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    warehouseId: uuid('warehouse_id').notNull().references(() => warehouses.id),
    kind: text('kind').notNull(),
    value: text('value').notNull(),
    isDefault: boolean('is_default').notNull().default(false),
    sort: integer('sort').notNull().default(0),
    active: boolean('active').notNull().default(true),
    changeSeq: changeSeqCol(),
  },
  (t) => [
    index('lookup_values_warehouse_kind_idx').on(t.warehouseId, t.kind),
    index('lookup_values_warehouse_change_idx').on(t.warehouseId, t.changeSeq),
    check(
      'lookup_values_kind_ck',
      sql`${t.kind} in ('consignee','supervisor','scanner','verifier','vehicle','vehicle_size')`,
    ),
  ],
);

/* ------------------------------------------------------------------ */
/* Sync & audit                                                        */
/* ------------------------------------------------------------------ */

/** Idempotency record for /sync/push — an op is applied at most once. */
export const syncOps = pgTable('sync_ops', {
  opId: uuid('op_id').primaryKey(),
  deviceId: uuid('device_id').references(() => devices.id),
  result: jsonb('result').notNull(),
  appliedAt: ts('applied_at').notNull().default(now()),
});

export const auditLogs = pgTable(
  'audit_logs',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    warehouseId: uuid('warehouse_id'),
    userId: uuid('user_id'),
    deviceId: uuid('device_id'),
    action: text('action').notNull(),
    entity: text('entity').notNull(),
    entityId: text('entity_id'),
    diff: jsonb('diff'),
    createdAt: ts('created_at').notNull().default(now()),
  },
  (t) => [index('audit_logs_warehouse_created_idx').on(t.warehouseId, t.createdAt.desc())],
);
