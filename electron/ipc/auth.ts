/**
 * Offline login, roles and first-run setup for the desktop app.
 *
 * Everything here runs in the Electron main process. The screens only ever see the
 * signed-in user's name and role; passwords, hashes and the session stay here, and
 * every IPC handler checks the role through requireRole() before doing anything.
 *
 * Passwords: scrypt (Node's built-in crypto), random 16-byte salt, 64-byte key,
 * compared with timingSafeEqual. Never stored or logged in plain text.
 */
import { randomBytes, randomUUID, scryptSync, timingSafeEqual } from 'crypto';
import { getDb, getMeta, setMeta, logAudit, setAuditContextProvider } from './database';

export type Role = 'operator' | 'shift_lead' | 'admin';
export const ROLES: Role[] = ['operator', 'shift_lead', 'admin'];
const RANK: Record<Role, number> = { operator: 1, shift_lead: 2, admin: 3 };

/** Built-in owner account, created on every installation during first-run setup. */
export const OWNER_USERNAME = 'aditya@stivate.com';

export const POLICY = {
  idleMinutes: 15,
  maxFailedAttempts: 5,
  lockoutMinutes: 5,
  minPasswordLength: 8,
};

/** 2–3 capital letters, e.g. FWH. Part of every DC number: DC-FWH-261208-001. */
export const AREA_CODE_RE = /^[A-Z]{2,3}$/;

export interface SessionUser {
  id: number;
  username: string;
  displayName: string;
  role: Role;
  isOwner: boolean;
  mustChangePassword: boolean;
}

interface UserRow {
  id: number;
  username: string;
  display_name: string;
  role: Role;
  password_hash: string;
  password_salt: string;
  active: number;
  failed_attempts: number;
  locked_until: string | null;
  must_change_password: number;
  is_owner: number;
  last_login_at: string | null;
  created_at: string | null;
}

/** Errors carry a stable code before the colon; the screen switches on it. */
export class AuthError extends Error {
  constructor(public code: string, message: string) {
    super(`${code}: ${message}`);
  }
}

let session: { user: SessionUser; locked: boolean; lastActivity: number } | null = null;

/* ------------------------------------------------------------------ */
/* Password hashing                                                    */
/* ------------------------------------------------------------------ */

const hashPassword = (password: string, saltHex?: string) => {
  const salt = saltHex ? Buffer.from(saltHex, 'hex') : randomBytes(16);
  const hash = scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1 });
  return { hash: hash.toString('hex'), salt: salt.toString('hex') };
};

const verifyPassword = (password: string, hashHex: string, saltHex: string) => {
  if (!hashHex || !saltHex) return false;
  const { hash } = hashPassword(password, saltHex);
  const a = Buffer.from(hash, 'hex');
  const b = Buffer.from(hashHex, 'hex');
  return a.length === b.length && timingSafeEqual(a, b);
};

const assertPasswordStrength = (password: string) => {
  if (typeof password !== 'string' || password.length < POLICY.minPasswordLength) {
    throw new AuthError('VALIDATION', `Password must be at least ${POLICY.minPasswordLength} characters.`);
  }
};

const nowIso = () => new Date().toISOString();

/* ------------------------------------------------------------------ */
/* Setup state                                                         */
/* ------------------------------------------------------------------ */

const ownerExists = () =>
  Boolean(getDb().prepare('SELECT 1 FROM users WHERE is_owner = 1 AND username IS NOT NULL').get());

export const isSetUp = () => Boolean(getMeta('area_code')) && ownerExists();

const toSessionUser = (r: UserRow): SessionUser => ({
  id: r.id,
  username: r.username,
  displayName: r.display_name,
  role: r.role,
  isOwner: r.is_owner === 1,
  mustChangePassword: r.must_change_password === 1,
});

export const getStatus = () => {
  const setupRequired = !isSetUp();
  return {
    setupRequired,
    areaCode: getMeta('area_code'),
    areaName: getMeta('area_name'),
    deviceId: getMeta('device_id'),
    ownerUsername: OWNER_USERNAME,
    user: session && !setupRequired ? session.user : null,
    locked: session ? session.locked : false,
    policy: POLICY,
  };
};

/** Install the audit-log context so every logAudit row records user, area and device. */
export const initAuth = () => {
  setAuditContextProvider(() => ({
    userName: session ? session.user.displayName : 'system',
    areaCode: getMeta('area_code'),
    deviceId: getMeta('device_id'),
  }));
};

/* ------------------------------------------------------------------ */
/* First-run setup                                                     */
/* ------------------------------------------------------------------ */

const newRecoveryKey = () => {
  // 20 characters from an alphabet without look-alikes, in groups of 5.
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = randomBytes(20);
  const chars = Array.from(bytes, (b) => alphabet[b % alphabet.length]).join('');
  return chars.match(/.{5}/g)!.join('-');
};

const normaliseRecoveryKey = (key: string) => String(key || '').toUpperCase().replace(/[^A-Z0-9]/g, '');

export const setup = (input: { areaCode: string; areaName: string; ownerDisplayName: string; ownerPassword: string }) => {
  if (isSetUp()) throw new AuthError('ALREADY_SET_UP', 'This PC is already set up.');

  const areaCode = String(input.areaCode || '').trim().toUpperCase();
  const areaName = String(input.areaName || '').trim();
  const displayName = String(input.ownerDisplayName || '').trim() || 'Aditya';
  if (!AREA_CODE_RE.test(areaCode)) throw new AuthError('VALIDATION', 'Area code must be 2 or 3 letters, for example FWH.');
  if (!areaName) throw new AuthError('VALIDATION', 'Enter the area name, for example F Warehouse.');
  assertPasswordStrength(input.ownerPassword);

  const db = getDb();
  const recoveryKey = newRecoveryKey();
  const recovery = hashPassword(normaliseRecoveryKey(recoveryKey));
  const pw = hashPassword(input.ownerPassword);
  let backfilled = 0;

  db.transaction(() => {
    setMeta('area_code', areaCode);
    setMeta('area_name', areaName);
    if (!getMeta('device_id')) setMeta('device_id', randomUUID());
    setMeta('recovery_key_hash', recovery.hash);
    setMeta('recovery_key_salt', recovery.salt);
    setMeta('setup_completed_at', nowIso());

    db.prepare(
      `INSERT INTO users (name, username, display_name, role, password_hash, password_salt, active, is_owner, created_at, password_changed_at, last_login_at)
       VALUES (?, ?, ?, 'admin', ?, ?, 1, 1, ?, ?, ?)`
    ).run(displayName, OWNER_USERNAME, displayName, pw.hash, pw.salt, nowIso(), nowIso(), nowIso()); // setup signs the owner in

    // Every existing dispatch on this PC was made in this area.
    backfilled = db.prepare('UPDATE dispatches SET area_code = ? WHERE area_code IS NULL').run(areaCode).changes;
  })();

  const owner = db.prepare('SELECT * FROM users WHERE username = ?').get(OWNER_USERNAME) as UserRow;
  session = { user: toSessionUser(owner), locked: false, lastActivity: Date.now() };
  logAudit('SETUP', `Set up area ${areaCode} (${areaName}); owner account ${OWNER_USERNAME}; ${backfilled} existing dispatches tagged with the area.`);
  return { recoveryKey, backfilled, status: getStatus() };
};

/* ------------------------------------------------------------------ */
/* Sign in / out, lock                                                 */
/* ------------------------------------------------------------------ */

const findUser = (username: string) =>
  getDb().prepare('SELECT * FROM users WHERE username = ?').get(String(username || '').trim().toLowerCase()) as UserRow | undefined;

/** Applies the wrong-password counter and lockout. Returns true if the password matched. */
const checkPasswordWithLockout = (row: UserRow, password: string): boolean => {
  const db = getDb();
  if (row.locked_until && new Date(row.locked_until).getTime() > Date.now()) {
    const mins = Math.ceil((new Date(row.locked_until).getTime() - Date.now()) / 60000);
    throw new AuthError('ACCOUNT_LOCKED', `Too many wrong passwords. Try again in ${mins} minute${mins === 1 ? '' : 's'}.`);
  }
  if (verifyPassword(password, row.password_hash, row.password_salt)) {
    db.prepare('UPDATE users SET failed_attempts = 0, locked_until = NULL WHERE id = ?').run(row.id);
    return true;
  }
  const attempts = (row.failed_attempts || 0) + 1;
  if (attempts >= POLICY.maxFailedAttempts) {
    const until = new Date(Date.now() + POLICY.lockoutMinutes * 60000).toISOString();
    db.prepare('UPDATE users SET failed_attempts = 0, locked_until = ? WHERE id = ?').run(until, row.id);
    logAudit('ACCOUNT_LOCKED', `${row.username} locked for ${POLICY.lockoutMinutes} minutes after ${POLICY.maxFailedAttempts} wrong passwords.`);
    throw new AuthError('ACCOUNT_LOCKED', `Too many wrong passwords. Try again in ${POLICY.lockoutMinutes} minutes.`);
  }
  db.prepare('UPDATE users SET failed_attempts = ? WHERE id = ?').run(attempts, row.id);
  return false;
};

export const login = (username: string, password: string) => {
  if (!isSetUp()) throw new AuthError('AUTH_SETUP_REQUIRED', 'Finish setting up this PC first.');
  const row = findUser(username);
  if (!row || row.active !== 1 || !row.password_hash) {
    logAudit('LOGIN_FAILED', `Failed sign-in for "${String(username || '').slice(0, 80)}" (unknown or inactive user).`);
    throw new AuthError('INVALID_CREDENTIALS', 'Wrong username or password.');
  }
  if (!checkPasswordWithLockout(row, password)) {
    logAudit('LOGIN_FAILED', `Wrong password for ${row.username}.`);
    throw new AuthError('INVALID_CREDENTIALS', 'Wrong username or password.');
  }
  getDb().prepare('UPDATE users SET last_login_at = ? WHERE id = ?').run(nowIso(), row.id);
  session = { user: toSessionUser(row), locked: false, lastActivity: Date.now() };
  logAudit('LOGIN', `${row.username} signed in.`);
  return getStatus();
};

export const logout = () => {
  if (session) logAudit('LOGOUT', `${session.user.username} signed out.`);
  session = null;
  return getStatus();
};

export const lock = () => {
  if (session) session.locked = true;
  return getStatus();
};

export const unlock = (password: string) => {
  if (!session) throw new AuthError('AUTH_REQUIRED', 'Sign in to continue.');
  const row = findUser(session.user.username);
  if (!row || row.active !== 1) {
    session = null;
    throw new AuthError('AUTH_REQUIRED', 'Your account is no longer active.');
  }
  if (!checkPasswordWithLockout(row, password)) throw new AuthError('INVALID_CREDENTIALS', 'Wrong password.');
  session.locked = false;
  session.lastActivity = Date.now();
  return getStatus();
};

/** Called on real user input from the screen (not on background polling). */
export const touch = () => {
  if (session && !session.locked) session.lastActivity = Date.now();
};

/** Locks the session after the idle limit. Returns true if it just locked. */
export const checkIdle = () => {
  if (session && !session.locked && Date.now() - session.lastActivity > POLICY.idleMinutes * 60000) {
    session.locked = true;
    return true;
  }
  return false;
};

/* ------------------------------------------------------------------ */
/* Permission checks (used by every IPC handler)                       */
/* ------------------------------------------------------------------ */

export const requireRole = (min: Role): SessionUser => {
  if (!isSetUp()) throw new AuthError('AUTH_SETUP_REQUIRED', 'Finish setting up this PC first.');
  if (!session) throw new AuthError('AUTH_REQUIRED', 'Sign in to continue.');
  checkIdle();
  if (session.locked) throw new AuthError('AUTH_LOCKED', 'Locked after inactivity. Enter your password.');
  if (session.user.mustChangePassword) throw new AuthError('PASSWORD_CHANGE_REQUIRED', 'Choose a new password first.');
  if (RANK[session.user.role] < RANK[min]) {
    throw new AuthError('FORBIDDEN', `This needs the ${min.replace('_', ' ')} role or higher.`);
  }
  return session.user;
};

export const hasRole = (min: Role) => Boolean(session && !session.locked && RANK[session.user.role] >= RANK[min]);

export const currentActor = () => (session ? session.user.displayName : 'system');

/* ------------------------------------------------------------------ */
/* Passwords                                                           */
/* ------------------------------------------------------------------ */

export const changeOwnPassword = (currentPassword: string, newPassword: string) => {
  if (!session || session.locked) throw new AuthError('AUTH_REQUIRED', 'Sign in to continue.');
  const row = findUser(session.user.username)!;
  if (!checkPasswordWithLockout(row, currentPassword)) throw new AuthError('INVALID_CREDENTIALS', 'Current password is wrong.');
  assertPasswordStrength(newPassword);
  if (newPassword === currentPassword) throw new AuthError('VALIDATION', 'Choose a password different from the current one.');
  const pw = hashPassword(newPassword);
  getDb()
    .prepare('UPDATE users SET password_hash = ?, password_salt = ?, must_change_password = 0, password_changed_at = ? WHERE id = ?')
    .run(pw.hash, pw.salt, nowIso(), row.id);
  session.user = { ...session.user, mustChangePassword: false };
  logAudit('PASSWORD_CHANGED', `${row.username} changed their password.`);
  return getStatus();
};

/** Owner password reset with the recovery key shown once at setup. Does not sign in. */
export const recoverOwner = (recoveryKey: string, newPassword: string) => {
  const hash = getMeta('recovery_key_hash');
  const salt = getMeta('recovery_key_salt');
  if (!hash || !salt || !verifyPassword(normaliseRecoveryKey(recoveryKey), hash, salt)) {
    logAudit('RECOVERY_FAILED', 'Wrong recovery key entered.');
    throw new AuthError('INVALID_CREDENTIALS', 'That recovery key is not correct.');
  }
  assertPasswordStrength(newPassword);
  const pw = hashPassword(newPassword);
  getDb()
    .prepare(
      `UPDATE users SET password_hash = ?, password_salt = ?, must_change_password = 0, failed_attempts = 0, locked_until = NULL,
              active = 1, password_changed_at = ? WHERE is_owner = 1`
    )
    .run(pw.hash, pw.salt, nowIso());
  logAudit('RECOVERY_USED', `Owner password reset with the recovery key.`);
  return { ok: true };
};

/* ------------------------------------------------------------------ */
/* User management (admin)                                             */
/* ------------------------------------------------------------------ */

const USERNAME_RE = /^[a-z0-9._@-]{3,60}$/;

const publicUser = (r: UserRow) => ({
  id: r.id,
  username: r.username,
  displayName: r.display_name,
  role: r.role,
  active: r.active === 1,
  isOwner: r.is_owner === 1,
  mustChangePassword: r.must_change_password === 1,
  lockedUntil: r.locked_until && new Date(r.locked_until).getTime() > Date.now() ? r.locked_until : null,
  lastLoginAt: r.last_login_at,
  createdAt: r.created_at,
});

export const listUsers = () =>
  (getDb().prepare('SELECT * FROM users WHERE username IS NOT NULL ORDER BY is_owner DESC, active DESC, display_name').all() as UserRow[]).map(publicUser);

const activeAdminCount = () =>
  (getDb().prepare("SELECT COUNT(*) AS n FROM users WHERE username IS NOT NULL AND active = 1 AND role = 'admin'").get() as { n: number }).n;

export const createUser = (input: { username: string; displayName: string; role: Role; temporaryPassword: string }) => {
  const actor = requireRole('admin');
  const username = String(input.username || '').trim().toLowerCase();
  const displayName = String(input.displayName || '').trim();
  if (!USERNAME_RE.test(username)) throw new AuthError('VALIDATION', 'Username: 3–60 characters, letters, numbers and . _ @ - only.');
  if (!displayName) throw new AuthError('VALIDATION', 'Enter the person\'s name.');
  if (!ROLES.includes(input.role)) throw new AuthError('VALIDATION', 'Choose a role.');
  if (username === OWNER_USERNAME) throw new AuthError('VALIDATION', 'That username is reserved for the owner account.');
  if (findUser(username)) throw new AuthError('VALIDATION', 'That username is already taken.');
  assertPasswordStrength(input.temporaryPassword);
  const pw = hashPassword(input.temporaryPassword);
  const r = getDb()
    .prepare(
      `INSERT INTO users (name, username, display_name, role, password_hash, password_salt, active, must_change_password, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 1, 1, ?)`
    )
    .run(displayName, username, displayName, input.role, pw.hash, pw.salt, nowIso());
  logAudit('USER_CREATED', `${actor.username} created ${username} (${input.role}).`);
  return publicUser(getDb().prepare('SELECT * FROM users WHERE id = ?').get(r.lastInsertRowid) as UserRow);
};

export const updateUser = (id: number, changes: { displayName?: string; role?: Role; active?: boolean }) => {
  const actor = requireRole('admin');
  const row = getDb().prepare('SELECT * FROM users WHERE id = ? AND username IS NOT NULL').get(id) as UserRow | undefined;
  if (!row) throw new AuthError('NOT_FOUND', 'User not found.');
  const role = changes.role ?? row.role;
  const active = changes.active ?? row.active === 1;
  if (!ROLES.includes(role)) throw new AuthError('VALIDATION', 'Choose a role.');
  if (row.is_owner === 1 && (role !== 'admin' || !active)) {
    throw new AuthError('VALIDATION', 'The owner account always stays an active admin.');
  }
  if (row.id === actor.id && !active) throw new AuthError('VALIDATION', "You can't deactivate your own account.");
  const losingAdmin = row.role === 'admin' && row.active === 1 && (role !== 'admin' || !active);
  if (losingAdmin && activeAdminCount() <= 1) throw new AuthError('VALIDATION', 'There must always be at least one active admin.');
  const displayName = changes.displayName !== undefined ? String(changes.displayName).trim() || row.display_name : row.display_name;

  getDb()
    .prepare('UPDATE users SET display_name = ?, name = ?, role = ?, active = ? WHERE id = ?')
    .run(displayName, displayName, role, active ? 1 : 0, id);
  logAudit('USER_UPDATED', `${actor.username} updated ${row.username}: role ${row.role}→${role}, active ${row.active === 1}→${active}.`);
  // A demoted or deactivated user who is signed in elsewhere is re-checked on their next action.
  if (session && session.user.id === id) session.user = { ...session.user, role, displayName };
  return publicUser(getDb().prepare('SELECT * FROM users WHERE id = ?').get(id) as UserRow);
};

export const resetPassword = (id: number, temporaryPassword: string) => {
  const actor = requireRole('admin');
  const row = getDb().prepare('SELECT * FROM users WHERE id = ? AND username IS NOT NULL').get(id) as UserRow | undefined;
  if (!row) throw new AuthError('NOT_FOUND', 'User not found.');
  if (row.is_owner === 1 && !actor.isOwner) throw new AuthError('FORBIDDEN', 'Only the owner can reset the owner password.');
  assertPasswordStrength(temporaryPassword);
  const pw = hashPassword(temporaryPassword);
  getDb()
    .prepare(
      'UPDATE users SET password_hash = ?, password_salt = ?, must_change_password = 1, failed_attempts = 0, locked_until = NULL WHERE id = ?'
    )
    .run(pw.hash, pw.salt, id);
  logAudit('PASSWORD_RESET', `${actor.username} reset the password for ${row.username}.`);
  return publicUser(getDb().prepare('SELECT * FROM users WHERE id = ?').get(id) as UserRow);
};

/** Admin can rename the area; the code itself is fixed after setup. */
export const updateAreaName = (areaName: string) => {
  const actor = requireRole('admin');
  const name = String(areaName || '').trim();
  if (!name) throw new AuthError('VALIDATION', 'Enter the area name.');
  setMeta('area_name', name);
  logAudit('AREA_RENAMED', `${actor.username} renamed the area to "${name}".`);
  return getStatus();
};
