/** Shared types, errors and helpers used by every route and service. */
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core';
import type { Context } from 'hono';
import type { z } from '@dispatch/shared';
import type { Role } from '@dispatch/shared';
import type * as schema from './db/schema';

/** Works for both the Neon driver (prod) and PGlite (tests). Transactions are also Db. */
export type Db = PgDatabase<PgQueryResultHKT, typeof schema>;

export interface AuthUser {
  id: string;
  sub: string;
  email: string;
  name: string;
  role: Role;
  /** null = every warehouse (viewer, org_admin) */
  warehouseIds: string[] | null;
}

/** Raw JWT claims as forwarded by the API Gateway JWT authorizer. */
export type Claims = Record<string, unknown>;

export interface AppEnv {
  Variables: {
    db: Db;
    user: AuthUser;
    requestId: string;
  };
}

export type Ctx = Context<AppEnv>;

export class ApiError extends Error {
  constructor(
    public status: 400 | 401 | 403 | 404 | 409 | 422 | 500,
    public code: string,
    message: string,
    public details?: unknown,
  ) {
    super(message);
  }
}

export const notFound = (what = 'Resource') => new ApiError(404, 'NOT_FOUND', `${what} not found`);
export const forbidden = (message = 'You do not have access to this') => new ApiError(403, 'FORBIDDEN', message);

/** Validate input with a shared zod schema; turns failures into a 400 with field details. */
export const parse = <S extends z.ZodTypeAny>(schema: S, data: unknown): z.output<S> => {
  const r = schema.safeParse(data);
  if (!r.success) {
    throw new ApiError(400, 'VALIDATION_FAILED', 'Some fields are missing or invalid', r.error.flatten());
  }
  return r.data;
};

export const readJson = async (c: Ctx): Promise<unknown> => {
  try {
    return await c.req.json();
  } catch {
    throw new ApiError(400, 'INVALID_JSON', 'Request body must be valid JSON');
  }
};

/** Structured log line — CloudWatch Logs Insights can query these fields. */
export const log = (level: 'info' | 'warn' | 'error', msg: string, fields: Record<string, unknown> = {}) => {
  const line = JSON.stringify({ level, msg, time: new Date().toISOString(), ...fields });
  if (level === 'error') console.error(line);
  else if (level === 'warn') console.warn(line);
  else console.log(line);
};
