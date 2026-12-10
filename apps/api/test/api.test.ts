import { beforeAll, describe, expect, it } from 'vitest';
import { claims, newDispatch, randomUUID, setup } from './helpers';

let t: Awaited<ReturnType<typeof setup>>;
const ORG = claims('org-admin', ['org_admin']);
const OP_A = claims('op-a', ['operator']);
const OP_B = claims('op-b', ['operator']);
const ADMIN_A = claims('admin-a', ['warehouse_admin']);
const LEAD_A = claims('lead-a', ['shift_lead']);
const LEAD_B = claims('lead-b', ['shift_lead']);
const VIEWER = claims('viewer', ['viewer']);
let whA: string;
let whB: string;
let deviceA: string;

beforeAll(async () => {
  t = await setup();
  whA = (await t.call('POST', '/admin/warehouses', ORG, { code: 'FWH', name: 'Forward warehouse' })).body.id;
  whB = (await t.call('POST', '/admin/warehouses', ORG, { code: 'CHK', name: 'Chakan' })).body.id;
  for (const [who, wh] of [
    [OP_A, whA],
    [OP_B, whB],
    [ADMIN_A, whA],
    [LEAD_A, whA],
    [LEAD_B, whB],
  ] as const) {
    await t.call('PUT', '/admin/users', ORG, { cognitoSub: who.sub, name: String(who.sub), email: who.email, warehouseIds: [wh] });
  }
  deviceA = (await t.call('POST', '/devices/register', ADMIN_A, { warehouseId: whA, name: 'Bay 1 PC' })).body.id;
});

describe('auth', () => {
  it('rejects requests without a token', async () => {
    expect((await t.call('GET', '/me', null)).status).toBe(401);
  });

  it('rejects users with no role group', async () => {
    expect((await t.call('GET', '/me', claims('nobody', []))).status).toBe(403);
  });

  it('health is public', async () => {
    expect((await t.call('GET', '/health', null)).body.ok).toBe(true);
  });

  it('auto-provisions a new user with no warehouses', async () => {
    const r = await t.call('GET', '/me', claims('fresh', ['operator']));
    expect(r.status).toBe(200);
    expect(r.body.warehouses).toEqual([]);
  });

  it('operator only sees their own warehouse; viewer sees all', async () => {
    expect((await t.call('GET', '/me', OP_A)).body.warehouses.map((w: { code: string }) => w.code)).toEqual(['FWH']);
    expect((await t.call('GET', '/warehouses', VIEWER)).body.map((w: { code: string }) => w.code)).toEqual(['CHK', 'FWH']);
  });
});

describe('central DC numbering', () => {
  it('issues DC-<WH>-<YYMMDD>-<NNN> in sequence per warehouse and day', async () => {
    const a1 = await t.call('POST', '/dispatches', OP_A, newDispatch(whA));
    const a2 = await t.call('POST', '/dispatches', OP_A, newDispatch(whA));
    const b1 = await t.call('POST', '/dispatches', OP_B, newDispatch(whB));
    expect(a1.status).toBe(201);
    expect(a1.body.dcNo).toBe('DC-FWH-261109-001');
    expect(a2.body.dcNo).toBe('DC-FWH-261109-002');
    expect(b1.body.dcNo).toBe('DC-CHK-261109-001');
  });

  it('uses the warehouse local date, not UTC', async () => {
    // 2026-11-09 20:00 UTC is already 2026-11-10 01:30 in India.
    const r = await t.call('POST', '/dispatches', OP_A, newDispatch(whA, { dispatchedAt: '2026-11-09T20:00:00Z' }));
    expect(r.body.dcNo).toBe('DC-FWH-261110-001');
  });

  it('never duplicates numbers under concurrent creates', async () => {
    const results = await Promise.all(Array.from({ length: 8 }, () => t.call('POST', '/dispatches', OP_B, newDispatch(whB, { dispatchedAt: '2026-11-11T06:00:00Z' }))));
    const nos = results.map((r) => r.body.dcNo).sort();
    expect(new Set(nos).size).toBe(8);
    expect(nos[0]).toBe('DC-CHK-261111-001');
    expect(nos[7]).toBe('DC-CHK-261111-008');
  });

  it('computes totals on the server and uppercases the vehicle', async () => {
    const r = await t.call('POST', '/dispatches', OP_A, newDispatch(whA));
    expect(r.body.totalParts).toBe(50);
    expect(r.body.vehicleNo).toBe('MH12QW1234');
    expect(r.body.items).toHaveLength(2);
  });

  it('create is idempotent on the client-generated id', async () => {
    const body = newDispatch(whA, { dispatchedAt: '2026-11-12T06:00:00Z' });
    const first = await t.call('POST', '/dispatches', OP_A, body);
    const again = await t.call('POST', '/dispatches', OP_A, body);
    expect(again.body.dcNo).toBe(first.body.dcNo);
    expect(again.body.id).toBe(first.body.id);
  });

  it('reserved blocks work offline and cannot be reused or stolen', async () => {
    const res = await t.call('POST', '/dc/reserve', OP_A, { warehouseId: whA, deviceId: deviceA, count: 3 });
    expect(res.status).toBe(201);
    expect(res.body.numbers).toHaveLength(3);
    const [n1] = res.body.numbers;

    // Online creates continue after the block.
    const online = await t.call('POST', '/dispatches', OP_A, newDispatch(whA, { dispatchedAt: new Date().toISOString() }));
    expect(res.body.numbers).not.toContain(online.body.dcNo);

    const offline = await t.call('POST', '/dispatches', OP_A, newDispatch(whA, { deviceId: deviceA, reservedDcNo: n1 }));
    expect(offline.status).toBe(201);
    expect(offline.body.dcNo).toBe(n1);

    const reuse = await t.call('POST', '/dispatches', OP_A, newDispatch(whA, { deviceId: deviceA, reservedDcNo: n1 }));
    expect(reuse.status).toBe(409);
    expect(reuse.body.error.code).toBe('DC_ALREADY_USED');

    const forged = await t.call('POST', '/dispatches', OP_A, newDispatch(whA, { deviceId: deviceA, reservedDcNo: 'DC-FWH-261109-999' }));
    expect(forged.body.error.code).toBe('DC_NOT_RESERVED');
  });
});

describe('warehouse isolation', () => {
  it('operator A cannot read, list or write warehouse B', async () => {
    const b = await t.call('POST', '/dispatches', OP_B, newDispatch(whB));
    expect((await t.call('GET', `/dispatches/${b.body.id}`, OP_A)).status).toBe(404);
    expect((await t.call('POST', '/dispatches', OP_A, newDispatch(whB))).status).toBe(403);
    const list = await t.call('GET', `/dispatches?warehouseId=${whB}`, OP_A);
    expect(list.body.items).toEqual([]);
    expect((await t.call('GET', `/sync/pull?warehouseId=${whB}`, OP_A)).status).toBe(404);
  });

  it('viewer can read everything but write nothing', async () => {
    const list = await t.call('GET', '/dispatches?limit=200', VIEWER);
    expect(new Set(list.body.items.map((d: { warehouseCode: string }) => d.warehouseCode))).toEqual(new Set(['FWH', 'CHK']));
    expect((await t.call('POST', '/dispatches', VIEWER, newDispatch(whA))).status).toBe(403);
  });
});

describe('editing rules', () => {
  it('rejects stale versions and bumps version on success', async () => {
    const d = (await t.call('POST', '/dispatches', OP_A, newDispatch(whA))).body;
    const edit = { ...newDispatch(whA), baseVersion: 1, totalPallets: 3 };
    const ok = await t.call('PATCH', `/dispatches/${d.id}`, OP_A, edit);
    expect(ok.status).toBe(200);
    expect(ok.body.version).toBe(2);
    const stale = await t.call('PATCH', `/dispatches/${d.id}`, OP_A, edit);
    expect(stale.status).toBe(409);
    expect(stale.body.error.code).toBe('VERSION_CONFLICT');
  });

  it('status only moves forward; operators mark ready, shift leads complete', async () => {
    const d = (await t.call('POST', '/dispatches', OP_A, newDispatch(whA))).body;
    const skip = await t.call('POST', `/dispatches/${d.id}/status`, OP_A, { baseVersion: 1, status: 'completed' });
    expect(skip.body.error.code).toBe('INVALID_STATUS_CHANGE');
    const ready = await t.call('POST', `/dispatches/${d.id}/status`, OP_A, { baseVersion: 1, status: 'ready' });
    expect(ready.status).toBe(200);
    const opDone = await t.call('POST', `/dispatches/${d.id}/status`, OP_A, { baseVersion: 2, status: 'completed' });
    expect(opDone.status).toBe(403);
    expect(opDone.body.error.code).toBe('FORBIDDEN');
    const done = await t.call('POST', `/dispatches/${d.id}/status`, LEAD_A, { baseVersion: 2, status: 'completed' });
    expect(done.body.status).toBe('completed');
    expect(done.body.completedAt).toBeTruthy();
  });

  it('shift leads and admins delete, operators cannot, and deletes are soft', async () => {
    const d1 = (await t.call('POST', '/dispatches', OP_A, newDispatch(whA))).body;
    const d2 = (await t.call('POST', '/dispatches', OP_A, newDispatch(whA))).body;
    expect((await t.call('DELETE', `/dispatches/${d1.id}?baseVersion=1`, OP_A)).status).toBe(403);
    expect((await t.call('DELETE', `/dispatches/${d1.id}?baseVersion=1`, LEAD_A)).status).toBe(200);
    expect((await t.call('DELETE', `/dispatches/${d2.id}?baseVersion=1`, ADMIN_A)).status).toBe(200);
    expect((await t.call('GET', `/dispatches/${d1.id}`, ADMIN_A)).status).toBe(404);
    // A shift lead in another warehouse can't delete here.
    const d3 = (await t.call('POST', '/dispatches', OP_A, newDispatch(whA))).body;
    expect((await t.call('DELETE', `/dispatches/${d3.id}?baseVersion=1`, LEAD_B)).status).toBe(403);
  });

  it('completed dispatches: operators locked out, shift leads only the last 5', async () => {
    const done: { id: string }[] = [];
    for (let i = 0; i < 6; i++) {
      const d = (await t.call('POST', '/dispatches', OP_B, newDispatch(whB))).body;
      await t.call('POST', `/dispatches/${d.id}/status`, OP_B, { baseVersion: 1, status: 'ready' });
      await t.call('POST', `/dispatches/${d.id}/status`, LEAD_B, { baseVersion: 2, status: 'completed' });
      done.push(d);
    }
    const oldest = done[0];
    const newest = done[5];
    const op = await t.call('PATCH', `/dispatches/${newest.id}`, OP_B, { ...newDispatch(whB), baseVersion: 3 });
    expect(op.status).toBe(403);
    const r = await t.call('PATCH', `/dispatches/${oldest.id}`, LEAD_B, { ...newDispatch(whB), baseVersion: 3 });
    expect(r.body.error.code).toBe('DISPATCH_LOCKED');
    expect((await t.call('PATCH', `/dispatches/${newest.id}`, LEAD_B, { ...newDispatch(whB), baseVersion: 3 })).status).toBe(200);
  });
});

describe('pallets per workcell', () => {
  const twoCells = () => newDispatch(whA, { workcellPallets: undefined, totalPallets: 9 });

  it('the total is the sum of the counts; workcells not on the truck are dropped', async () => {
    const body = newDispatch(whA, {
      totalPallets: 1,
      workcellPallets: [
        { workcell: 'wc-01', pallets: 3 },
        { workcell: 'WC-02', pallets: 4 },
        { workcell: 'WC-99', pallets: 9 },
      ],
    });
    const r = await t.call('POST', '/dispatches', OP_A, body);
    expect(r.status).toBe(201);
    expect(r.body.totalPallets).toBe(7);
    expect(r.body.workcellPallets).toEqual([
      { workcell: 'WC-01', pallets: 3 },
      { workcell: 'WC-02', pallets: 4 },
    ]);
    expect((await t.call('GET', `/dispatches/${r.body.id}`, OP_A)).body.workcellPallets).toHaveLength(2);
  });

  it('a truck with one workcell gets all its pallets', async () => {
    const one = newDispatch(whA, { workcellPallets: undefined, totalPallets: 6 });
    one.items = [one.items[0]];
    const r = await t.call('POST', '/dispatches', OP_A, one);
    expect(r.body.workcellPallets).toEqual([{ workcell: 'WC-01', pallets: 6 }]);
    expect(r.body.totalPallets).toBe(6);
  });

  it('mark ready needs a count for every workcell', async () => {
    const d = (await t.call('POST', '/dispatches', OP_A, twoCells())).body;
    expect(d.workcellPallets).toEqual([]);
    expect(d.totalPallets).toBe(9);
    const blocked = await t.call('POST', `/dispatches/${d.id}/status`, OP_A, { baseVersion: 1, status: 'ready' });
    expect(blocked.status).toBe(409);
    expect(blocked.body.error.code).toBe('WORKCELL_PALLETS_MISSING');
    expect(blocked.body.error.details.missing).toEqual(['WC-01', 'WC-02']);
    const zero = { ...twoCells(), baseVersion: 1, workcellPallets: [{ workcell: 'WC-01', pallets: 2 }, { workcell: 'WC-02', pallets: 0 }] };
    expect((await t.call('PATCH', `/dispatches/${d.id}`, OP_A, zero)).status).toBe(200);
    const stillBlocked = await t.call('POST', `/dispatches/${d.id}/status`, OP_A, { baseVersion: 2, status: 'ready' });
    expect(stillBlocked.body.error.details.missing).toEqual(['WC-02']);
    const counted = { ...twoCells(), baseVersion: 2, workcellPallets: [{ workcell: 'WC-01', pallets: 2 }, { workcell: 'WC-02', pallets: 1 }] };
    expect((await t.call('PATCH', `/dispatches/${d.id}`, OP_A, counted)).body.totalPallets).toBe(3);
    expect((await t.call('POST', `/dispatches/${d.id}/status`, OP_A, { baseVersion: 3, status: 'ready' })).body.status).toBe('ready');
  });

  it('an update without counts (older clients) keeps the saved ones', async () => {
    const d = (await t.call('POST', '/dispatches', OP_A, newDispatch(whA))).body;
    const r = await t.call('PATCH', `/dispatches/${d.id}`, OP_A, { ...newDispatch(whA), workcellPallets: undefined, totalPallets: 2, baseVersion: 1 });
    expect(r.body.workcellPallets).toEqual([
      { workcell: 'WC-01', pallets: 7 },
      { workcell: 'WC-02', pallets: 5 },
    ]);
    expect(r.body.totalPallets).toBe(12);
  });

  it('empty pallet returns keep no counts; bad counts are refused', async () => {
    const ret = (await t.call('POST', '/dispatches', OP_A, newDispatch(whA, { isEmptyPallets: true, items: [], totalPallets: 4 }))).body;
    expect(ret.workcellPallets).toEqual([]);
    expect(ret.totalPallets).toBe(4);
    const bad = await t.call('POST', '/dispatches', OP_A, newDispatch(whA, { workcellPallets: [{ workcell: 'WC-01', pallets: 2.5 }] }));
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe('VALIDATION_FAILED');
  });

  it('sync pull carries the counts', async () => {
    const cursor = (await t.call('GET', `/sync/pull?warehouseId=${whA}&since=0&limit=500`, OP_A)).body.nextCursor;
    const d = (await t.call('POST', '/dispatches', OP_A, newDispatch(whA))).body;
    const next = await t.call('GET', `/sync/pull?warehouseId=${whA}&since=${cursor}`, OP_A);
    expect(next.body.dispatches.find((x: { id: string }) => x.id === d.id).workcellPallets).toHaveLength(2);
  });
});

describe('sync', () => {
  it('applies each op once, even when retried', async () => {
    const opId = randomUUID();
    const payload = newDispatch(whA, { deviceId: deviceA });
    const body = { deviceId: deviceA, ops: [{ opId, type: 'dispatch.create', payload }] };
    const first = await t.call('POST', '/sync/push', OP_A, body);
    const retry = await t.call('POST', '/sync/push', OP_A, body);
    expect(first.body.results[0].status).toBe('applied');
    expect(retry.body.results[0]).toEqual(first.body.results[0]);
  });

  it('reports rejected ops without failing the batch', async () => {
    const good = newDispatch(whA, { deviceId: deviceA });
    const r = await t.call('POST', '/sync/push', OP_A, {
      deviceId: deviceA,
      ops: [
        { opId: randomUUID(), type: 'dispatch.status', dispatchId: randomUUID(), payload: { baseVersion: 1, status: 'ready' } },
        { opId: randomUUID(), type: 'dispatch.create', payload: good },
      ],
    });
    expect(r.body.results.map((x: { status: string }) => x.status)).toEqual(['rejected', 'applied']);
  });

  it('pull returns changes after the cursor, in order, including lookups', async () => {
    await t.call('PUT', '/lookups', ADMIN_A, { warehouseId: whA, kind: 'supervisor', values: [{ value: 'MAHADEV', isDefault: true }, { value: 'I3PL' }] });
    const all = await t.call('GET', `/sync/pull?warehouseId=${whA}&since=0&limit=500`, OP_A);
    expect(all.body.lookups.map((l: { value: string }) => l.value)).toEqual(['MAHADEV', 'I3PL']);
    const cursor = all.body.nextCursor;

    const d = (await t.call('POST', '/dispatches', OP_A, newDispatch(whA))).body;
    const next = await t.call('GET', `/sync/pull?warehouseId=${whA}&since=${cursor}`, OP_A);
    expect(next.body.dispatches.map((x: { id: string }) => x.id)).toEqual([d.id]);
    expect(next.body.dispatches[0].items).toHaveLength(2);
  });

  it('revoked devices cannot sync', async () => {
    const dev = (await t.call('POST', '/devices/register', ADMIN_A, { warehouseId: whA, name: 'Old PC' })).body.id;
    await t.call('POST', `/devices/${dev}/revoke`, ADMIN_A);
    const r = await t.call('POST', '/sync/push', OP_A, { deviceId: dev, ops: [{ opId: randomUUID(), type: 'dispatch.create', payload: newDispatch(whA) }] });
    expect(r.body.error.code).toBe('DEVICE_REVOKED');
  });
});

describe('lookups, masters, reports', () => {
  it('replacing a lookup list deactivates old values', async () => {
    await t.call('PUT', '/lookups', ADMIN_A, { warehouseId: whA, kind: 'vehicle', values: [{ value: 'MH12AA0001' }] });
    await t.call('PUT', '/lookups', ADMIN_A, { warehouseId: whA, kind: 'vehicle', values: [{ value: 'MH12BB0002' }] });
    const r = await t.call('GET', `/lookups?warehouseId=${whA}`, OP_A);
    expect(r.body.vehicle.map((v: { value: string }) => v.value)).toEqual(['MH12BB0002']);
    expect((await t.call('PUT', '/lookups', OP_A, { warehouseId: whA, kind: 'vehicle', values: [] })).status).toBe(403);
  });

  it('imports and looks up pull list masters', async () => {
    const rows = [
      { pullListNo: 'PL9', idNumber: 'ID-9', kitType: 'K', workcell: 'W', parts: 5 },
      { pullListNo: 'PL9', idNumber: 'ID-9b', kitType: 'K', workcell: 'W', parts: 6 },
    ];
    expect((await t.call('POST', '/masters/import', ADMIN_A, { warehouseId: whA, rows })).body.imported).toBe(1);
    const m = await t.call('GET', `/masters/PL9?warehouseId=${whA}`, OP_A);
    expect(m.body.idNumber).toBe('ID-9b');
  });

  it('consolidated report groups across warehouses for viewers only within scope for operators', async () => {
    const all = await t.call('GET', '/reports/warehouse', VIEWER);
    expect(all.body.rows.map((r: { key: string }) => r.key).sort()).toEqual(['CHK', 'FWH']);
    const mine = await t.call('GET', '/reports/warehouse', OP_A);
    expect(mine.body.rows.map((r: { key: string }) => r.key)).toEqual(['FWH']);
    const daily = await t.call('GET', '/reports/daily?from=2026-11-09&to=2026-11-09', VIEWER);
    expect(daily.body.rows[0].key).toBe('2026-11-09');
    expect(daily.body.rows[0].warehouseCount).toBe(2);
  });

  it('validates input with field details', async () => {
    const r = await t.call('POST', '/dispatches', OP_A, { warehouseId: whA });
    expect(r.status).toBe(400);
    expect(r.body.error.code).toBe('VALIDATION_FAILED');
    expect(r.body.error.details.fieldErrors.vehicleNo).toBeTruthy();
  });
});
