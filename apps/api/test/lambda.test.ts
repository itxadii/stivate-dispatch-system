/** Proves the API works when invoked the way API Gateway invokes it in AWS. */
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { handle } from 'hono/aws-lambda';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import type { Db } from '../src/core';
import * as schema from '../src/db/schema';
import { claimsFromLambda } from '../src/lambda-claims';

const event = (method: string, rawPath: string, claims?: Record<string, string>) => ({
  version: '2.0',
  routeKey: `${method} ${rawPath}`,
  rawPath,
  rawQueryString: '',
  headers: { 'content-type': 'application/json', host: 'api.example.com' },
  isBase64Encoded: false,
  requestContext: {
    accountId: '123456789012',
    apiId: 'abc',
    domainName: 'api.example.com',
    domainPrefix: 'api',
    http: { method, path: rawPath, protocol: 'HTTP/1.1', sourceIp: '1.2.3.4', userAgent: 'test' },
    requestId: 'req-1',
    routeKey: `${method} ${rawPath}`,
    stage: '$default',
    time: '09/Nov/2026:06:30:00 +0000',
    timeEpoch: 0,
    ...(claims ? { authorizer: { jwt: { claims, scopes: null } } } : {}),
  },
});

describe('Lambda adapter', () => {
  it('reads Cognito claims from the JWT authorizer context', async () => {
    const db = drizzle({ client: new PGlite(), schema }) as unknown as Db;
    await migrate(db as never, { migrationsFolder: path.join(__dirname, '..', 'migrations') });
    const handler = handle(createApp({ openDb: async () => ({ db, close: async () => {} }), getClaims: claimsFromLambda }));

    // Exactly how API Gateway HTTP API forwards Cognito claims (arrays become strings).
    const ok = (await handler(
      event('GET', '/me', { sub: 'abc-123', email: 'boss@example.com', 'cognito:groups': '[org_admin]' }) as never,
      {} as never,
    )) as { statusCode: number; body: string };
    expect(ok.statusCode).toBe(200);
    expect(JSON.parse(ok.body)).toMatchObject({ email: 'boss@example.com', role: 'org_admin' });

    const anon = (await handler(event('GET', '/me') as never, {} as never)) as { statusCode: number };
    expect(anon.statusCode).toBe(401);

    const health = (await handler(event('GET', '/health') as never, {} as never)) as { statusCode: number };
    expect(health.statusCode).toBe(200);
  });
});
