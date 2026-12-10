/**
 * Shared contracts between the desktop app, the API and (Phase 2) the web dashboard.
 * Everything that crosses the network is described here once, with zod.
 */
import { z } from 'zod';

export { z };

/* ------------------------------------------------------------------ */
/* Roles                                                               */
/* ------------------------------------------------------------------ */

export const ROLES = ['operator', 'shift_lead', 'warehouse_admin', 'viewer', 'org_admin'] as const;
export type Role = (typeof ROLES)[number];

/** Higher number wins when a user is in several Cognito groups. */
export const ROLE_RANK: Record<Role, number> = {
  operator: 1,
  viewer: 2,
  shift_lead: 3,
  warehouse_admin: 4,
  org_admin: 5,
};

/** Roles that can see every warehouse. */
export const GLOBAL_ROLES: readonly Role[] = ['viewer', 'org_admin'];

/* ------------------------------------------------------------------ */
/* Dispatches                                                          */
/* ------------------------------------------------------------------ */

export const DISPATCH_STATUSES = ['loading', 'ready', 'completed'] as const;
export type DispatchStatus = (typeof DISPATCH_STATUSES)[number];

/** Allowed forward transitions for non-admins. */
export const STATUS_FLOW: Record<DispatchStatus, DispatchStatus | null> = {
  loading: 'ready',
  ready: 'completed',
  completed: null,
};

export const dispatchItemInput = z.object({
  id: z.string().uuid(),
  pullListNo: z.string().trim().min(1).max(64),
  idNumber: z.string().trim().max(64).default(''),
  kitType: z.string().trim().max(64).default(''),
  workcell: z.string().trim().max(64).default(''),
  parts: z.number().int().min(0).max(1_000_000).default(0),
  verified: z.boolean().default(false),
});
export type DispatchItemInput = z.infer<typeof dispatchItemInput>;

/** Pallets the loader sent to one workcell area on the truck. */
export const workcellPalletInput = z.object({
  workcell: z.string().trim().max(64),
  pallets: z.number().int().min(0).max(999),
});
export type WorkcellPalletInput = z.infer<typeof workcellPalletInput>;

/**
 * Pallets per workcell (same rules as the desktop app, electron/ipc/workcellPallets.ts):
 * - provided undefined keeps the saved counts (clients that don't send them);
 * - only workcells on the truck are kept ('' = items without a workcell, shown as "Other");
 * - one workcell and no count yet: the whole truck goes there;
 * - complete when every workcell has 1 or more pallets; then the total is their sum.
 */
export const planWorkcellPallets = (opts: {
  items: { workcell?: string | null }[];
  provided?: { workcell: string; pallets: number }[];
  saved: { workcell: string; pallets: number }[];
  totalPallets: number;
  isEmptyReturn: boolean;
}) => {
  const key = (w: string | null | undefined) => String(w ?? '').trim().toUpperCase();
  const cells: string[] = [];
  for (const it of opts.items) {
    const w = String(it.workcell ?? '').trim();
    if (!cells.some((c) => key(c) === key(w))) cells.push(w);
  }
  if (opts.isEmptyReturn || cells.length === 0) return { rows: [] as WorkcellPalletInput[], total: opts.totalPallets, complete: true, missing: [] as string[] };
  const counts = new Map((opts.provided ?? opts.saved).map((r) => [key(r.workcell), r.pallets]));
  const rows: WorkcellPalletInput[] = cells.filter((c) => counts.has(key(c))).map((c) => ({ workcell: c, pallets: counts.get(key(c))! }));
  if (cells.length === 1 && rows.length === 0 && opts.totalPallets >= 1) rows.push({ workcell: cells[0], pallets: opts.totalPallets });
  const complete = rows.length === cells.length && rows.every((r) => r.pallets >= 1);
  const missing = cells.filter((c) => !rows.some((r) => key(r.workcell) === key(c) && r.pallets >= 1)).map((c) => c || 'Other');
  return { rows, total: complete ? rows.reduce((a, r) => a + r.pallets, 0) : opts.totalPallets, complete, missing };
};

const dispatchFields = {
  dispatchedAt: z.string().datetime({ offset: true }),
  vehicleNo: z.string().trim().min(1).max(32).transform((v) => v.toUpperCase()),
  vehicleSize: z.string().trim().max(16).default('32 ft'),
  supervisor: z.string().trim().min(1).max(120),
  consigneeAddress: z.string().trim().min(1).max(1000),
  totalPallets: z.number().int().min(1).max(1000).default(1),
  particular: z.string().trim().max(200).default('AS PER LIST'),
  scanningBy: z.string().trim().max(120).nullish(),
  verifyBy: z.string().trim().max(120).nullish(),
  transactionType: z.string().trim().max(120).nullish(),
  isEmptyPallets: z.boolean().default(false),
  items: z.array(dispatchItemInput).max(2000).default([]),
  /** Leave out to keep the saved counts (older clients). */
  workcellPallets: z.array(workcellPalletInput).max(200).optional(),
};

/** Create: the client generates the UUID so offline creates are idempotent. */
export const createDispatchInput = z.object({
  id: z.string().uuid(),
  warehouseId: z.string().uuid(),
  deviceId: z.string().uuid().nullish(),
  /** Only when the PC is offline and uses a number from its reserved block. */
  reservedDcNo: z.string().max(40).nullish(),
  ...dispatchFields,
});
export type CreateDispatchInput = z.infer<typeof createDispatchInput>;

/** Update: full replacement of editable fields + items, guarded by version. */
export const updateDispatchInput = z.object({
  baseVersion: z.number().int().min(1),
  ...dispatchFields,
});
export type UpdateDispatchInput = z.infer<typeof updateDispatchInput>;

export const statusChangeInput = z.object({
  baseVersion: z.number().int().min(1),
  status: z.enum(DISPATCH_STATUSES),
});

export const listDispatchesQuery = z.object({
  warehouseId: z.string().uuid().optional(),
  status: z.string().optional(), // comma separated
  q: z.string().trim().max(100).optional(),
  from: z.string().date().optional(),
  to: z.string().date().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

/* ------------------------------------------------------------------ */
/* DC numbers                                                          */
/* ------------------------------------------------------------------ */

/** DC-<WH>-<YYMMDD>-<NNN>, e.g. DC-FWH-261109-001 */
export const formatDcNo = (warehouseCode: string, day: string, seq: number): string => {
  const [y, m, d] = day.split('-');
  return `DC-${warehouseCode}-${y.slice(2)}${m}${d}-${String(seq).padStart(3, '0')}`;
};

const DC_RE = /^DC-([A-Z0-9]{2,8})-(\d{2})(\d{2})(\d{2})-(\d{3,})$/;

export const parseDcNo = (dcNo: string): { warehouseCode: string; day: string; seq: number } | null => {
  const m = DC_RE.exec(dcNo);
  if (!m) return null;
  return { warehouseCode: m[1], day: `20${m[2]}-${m[3]}-${m[4]}`, seq: Number(m[5]) };
};

export const reserveDcInput = z.object({
  warehouseId: z.string().uuid(),
  deviceId: z.string().uuid(),
  count: z.number().int().min(1).max(50).default(10),
});

/* ------------------------------------------------------------------ */
/* Sync                                                                */
/* ------------------------------------------------------------------ */

export const syncOp = z.discriminatedUnion('type', [
  z.object({ opId: z.string().uuid(), type: z.literal('dispatch.create'), payload: createDispatchInput }),
  z.object({
    opId: z.string().uuid(),
    type: z.literal('dispatch.update'),
    dispatchId: z.string().uuid(),
    payload: updateDispatchInput,
  }),
  z.object({
    opId: z.string().uuid(),
    type: z.literal('dispatch.status'),
    dispatchId: z.string().uuid(),
    payload: statusChangeInput,
  }),
  z.object({
    opId: z.string().uuid(),
    type: z.literal('dispatch.delete'),
    dispatchId: z.string().uuid(),
    payload: z.object({ baseVersion: z.number().int().min(1) }),
  }),
]);
export type SyncOp = z.infer<typeof syncOp>;

export const syncPushInput = z.object({
  deviceId: z.string().uuid(),
  ops: z.array(syncOp).min(1).max(100),
});

export const syncPullQuery = z.object({
  warehouseId: z.string().uuid(),
  since: z.coerce.number().int().min(0).default(0),
  limit: z.coerce.number().int().min(1).max(500).default(200),
});

/* ------------------------------------------------------------------ */
/* Lookups & masters                                                   */
/* ------------------------------------------------------------------ */

export const LOOKUP_KINDS = ['consignee', 'supervisor', 'scanner', 'verifier', 'vehicle', 'vehicle_size'] as const;
export type LookupKind = (typeof LOOKUP_KINDS)[number];

export const putLookupsInput = z.object({
  warehouseId: z.string().uuid(),
  kind: z.enum(LOOKUP_KINDS),
  values: z
    .array(z.object({ value: z.string().trim().min(1).max(1000), isDefault: z.boolean().default(false) }))
    .max(1000),
});

export const masterRow = z.object({
  pullListNo: z.string().trim().min(1).max(64),
  idNumber: z.string().trim().max(64).default(''),
  kitType: z.string().trim().max(64).default(''),
  workcell: z.string().trim().max(64).default(''),
  parts: z.number().int().min(0).default(0),
  barcode: z.string().trim().max(128).default(''),
});

export const importMastersInput = z.object({
  warehouseId: z.string().uuid(),
  rows: z.array(masterRow).min(1).max(5000),
});

/* ------------------------------------------------------------------ */
/* Reports                                                             */
/* ------------------------------------------------------------------ */

export const REPORT_TYPES = ['daily', 'monthly', 'vehicle', 'supervisor', 'warehouse'] as const;

export const reportQuery = z.object({
  warehouseId: z.string().optional(), // comma separated; empty = all permitted
  from: z.string().date().optional(),
  to: z.string().date().optional(),
});

/* ------------------------------------------------------------------ */
/* Devices, admin, client errors                                       */
/* ------------------------------------------------------------------ */

export const registerDeviceInput = z.object({
  warehouseId: z.string().uuid(),
  name: z.string().trim().min(1).max(80),
  appVersion: z.string().trim().max(32).optional(),
});

export const createWarehouseInput = z.object({
  code: z.string().trim().regex(/^[A-Z0-9]{2,8}$/, 'Use 2–8 capital letters or digits'),
  name: z.string().trim().min(1).max(120),
  address: z.string().trim().max(1000).default(''),
  timezone: z.string().trim().default('Asia/Kolkata'),
});

export const upsertUserInput = z.object({
  cognitoSub: z.string().trim().min(1),
  name: z.string().trim().min(1).max(120),
  email: z.string().email(),
  warehouseIds: z.array(z.string().uuid()).default([]),
  active: z.boolean().default(true),
});

export const clientErrorInput = z.object({
  message: z.string().max(2000),
  stack: z.string().max(10_000).optional(),
  appVersion: z.string().max(32).optional(),
  deviceId: z.string().uuid().optional(),
  warehouseId: z.string().uuid().optional(),
  context: z.record(z.unknown()).optional(),
});
