/** Test harness: real Postgres (PGlite, in-process) + the real migrations + the real app. */
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { createApp } from '../src/app';
import type { Claims, Db } from '../src/core';
import * as schema from '../src/db/schema';

export const setup = async () => {
  const client = new PGlite();
  const db = drizzle({ client, schema }) as unknown as Db;
  await migrate(db as never, { migrationsFolder: path.join(__dirname, '..', 'migrations') });

  const app = createApp({
    openDb: async () => ({ db, close: async () => {} }),
    getClaims: (c) => {
      const raw = c.req.header('x-test-claims');
      return raw ? (JSON.parse(raw) as Claims) : null;
    },
  });

  const call = async (method: string, url: string, who: Claims | null, body?: unknown) => {
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (who) headers['x-test-claims'] = JSON.stringify(who);
    const res = await app.request(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  };

  return { client, db, app, call };
};

export const claims = (sub: string, groups: string[], email = `${sub}@example.com`): Claims => ({
  sub,
  email,
  'cognito:groups': `[${groups.join(' ')}]`, // as API Gateway forwards array claims
});

export const newDispatch = (warehouseId: string, overrides: Record<string, unknown> = {}) => ({
  id: randomUUID(),
  warehouseId,
  dispatchedAt: '2026-11-09T06:30:00.000Z', // 12:00 IST
  vehicleNo: 'mh12qw1234',
  vehicleSize: '32 ft',
  supervisor: 'MAHADEV',
  consigneeAddress: 'TATA MOTORS PLANT 2\nChakan',
  totalPallets: 12,
  items: [
    { id: randomUUID(), pullListNo: 'PL1001', idNumber: 'ID-1', kitType: 'KIT-A', workcell: 'WC-01', parts: 20, verified: true },
    { id: randomUUID(), pullListNo: 'PL1002', idNumber: 'ID-2', kitType: 'KIT-B', workcell: 'WC-02', parts: 30, verified: false },
  ],
  workcellPallets: [
    { workcell: 'WC-01', pallets: 7 },
    { workcell: 'WC-02', pallets: 5 },
  ],
  ...overrides,
});

export { randomUUID };
