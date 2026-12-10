/**
 * Authentication & authorization.
 * The API Gateway JWT authorizer has already verified the Cognito token
 * (signature, issuer, audience, expiry) before Lambda runs. Here we:
 *   1. map Cognito groups → a role,
 *   2. find (or auto-provision) the user row by Cognito `sub`,
 *   3. load which warehouses the user may touch.
 */
import { eq } from 'drizzle-orm';
import { GLOBAL_ROLES, ROLE_RANK, ROLES, type Role } from '@dispatch/shared';
import { ApiError, forbidden, type AuthUser, type Claims, type Db } from './core';
import { users, userWarehouses } from './db/schema';

/** API Gateway HTTP API stringifies array claims, e.g. "[operator warehouse_admin]". */
export const parseGroups = (raw: unknown): string[] => {
  if (Array.isArray(raw)) return raw.map(String);
  if (typeof raw !== 'string' || !raw.trim()) return [];
  return raw
    .replace(/^\[|\]$/g, '')
    .split(/[\s,]+/)
    .map((g) => g.trim())
    .filter(Boolean);
};

export const roleFromGroups = (groups: string[]): Role | null => {
  let best: Role | null = null;
  for (const g of groups) {
    if ((ROLES as readonly string[]).includes(g)) {
      const r = g as Role;
      if (!best || ROLE_RANK[r] > ROLE_RANK[best]) best = r;
    }
  }
  return best;
};

export const resolveUser = async (db: Db, claims: Claims | null): Promise<AuthUser> => {
  const sub = typeof claims?.sub === 'string' ? claims.sub : null;
  if (!sub) throw new ApiError(401, 'UNAUTHENTICATED', 'Sign in to continue');

  const role = roleFromGroups(parseGroups(claims?.['cognito:groups']));
  if (!role) throw forbidden('Your account has no role yet. Ask an administrator to add you to a group.');

  const email = typeof claims?.email === 'string' ? claims.email : '';
  const name =
    (typeof claims?.name === 'string' && claims.name) ||
    (typeof claims?.['cognito:username'] === 'string' && (claims['cognito:username'] as string)) ||
    email ||
    'User';

  // Auto-provision on first sign-in. A new user has no warehouses until an admin assigns them,
  // so they can sign in but cannot see or change anything warehouse-scoped.
  let [row] = await db.select().from(users).where(eq(users.cognitoSub, sub)).limit(1);
  if (!row) {
    [row] = await db
      .insert(users)
      .values({ cognitoSub: sub, email, name })
      .onConflictDoUpdate({ target: users.cognitoSub, set: { email } })
      .returning();
  }
  if (!row.active) throw forbidden('Your account has been deactivated');

  let warehouseIds: string[] | null = null;
  if (!GLOBAL_ROLES.includes(role)) {
    const links = await db
      .select({ id: userWarehouses.warehouseId })
      .from(userWarehouses)
      .where(eq(userWarehouses.userId, row.id));
    warehouseIds = links.map((l) => l.id);
  }

  return { id: row.id, sub, email: row.email, name: row.name, role, warehouseIds };
};

/* ------------------------------------------------------------------ */
/* Permission checks                                                   */
/* ------------------------------------------------------------------ */

export const canAccessWarehouse = (user: AuthUser, warehouseId: string) =>
  user.warehouseIds === null || user.warehouseIds.includes(warehouseId);

/** Read access. Hides other warehouses' existence (404, not 403). */
export const assertCanRead = (user: AuthUser, warehouseId: string, what = 'Resource') => {
  if (!canAccessWarehouse(user, warehouseId)) throw new ApiError(404, 'NOT_FOUND', `${what} not found`);
};

const WRITE_ROLES: Role[] = ['operator', 'shift_lead', 'warehouse_admin', 'org_admin'];
const SHIFT_LEAD_ROLES: Role[] = ['shift_lead', 'warehouse_admin', 'org_admin'];
const ADMIN_ROLES: Role[] = ['warehouse_admin', 'org_admin'];

/** Create/edit dispatches, reserve DC numbers, sync. */
export const assertCanWrite = (user: AuthUser, warehouseId: string) => {
  if (!WRITE_ROLES.includes(user.role)) throw forbidden('Your role is read-only');
  if (!canAccessWarehouse(user, warehouseId)) throw forbidden('You are not assigned to this warehouse');
};

/** Complete and delete dispatches, edit recent completed ones (same rule as the desktop app). */
export const assertShiftLead = (user: AuthUser, warehouseId: string) => {
  if (!SHIFT_LEAD_ROLES.includes(user.role)) throw forbidden('Only a shift lead or admin can do this');
  if (!canAccessWarehouse(user, warehouseId)) throw forbidden('You are not assigned to this warehouse');
};

export const isShiftLead = (user: AuthUser) => SHIFT_LEAD_ROLES.includes(user.role);

/** Edit lookups/masters, register devices, move a status backwards. */
export const assertWarehouseAdmin = (user: AuthUser, warehouseId: string) => {
  if (!ADMIN_ROLES.includes(user.role)) throw forbidden('Only a warehouse admin can do this');
  if (!canAccessWarehouse(user, warehouseId)) throw forbidden('You are not assigned to this warehouse');
};

export const isAdmin = (user: AuthUser) => ADMIN_ROLES.includes(user.role);

export const assertOrgAdmin = (user: AuthUser) => {
  if (user.role !== 'org_admin') throw forbidden('Only an organisation admin can do this');
};

/** Warehouses a query should be limited to (null = no limit). */
export const readableWarehouses = (user: AuthUser, requested?: string[]): string[] | null => {
  if (requested && requested.length) {
    return user.warehouseIds === null ? requested : requested.filter((id) => user.warehouseIds!.includes(id));
  }
  return user.warehouseIds;
};
