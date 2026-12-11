import Database from 'better-sqlite3';
import * as path from 'path';
import * as fs from 'fs';
import { loadSettings } from './settings';
import { planWorkcellPallets, splitForReport, unitsByWorkcell, workcellLabel, workcellsOf, type WorkcellPalletRow } from './workcellPallets';

let dbInstance: any | null = null;
let currentDbPath = '';

export const getDb = (): any => {
  const settings = loadSettings();
  const dbPath = settings.databaseLocation;

  if (dbInstance && currentDbPath === dbPath) {
    return dbInstance;
  }

  if (dbInstance) {
    closeDb();
  }

  const dbDir = path.dirname(dbPath);
  if (!fs.existsSync(dbDir)) {
    fs.mkdirSync(dbDir, { recursive: true });
  }

  dbInstance = new Database(dbPath);
  dbInstance.pragma('foreign_keys = ON');
  dbInstance.pragma('journal_mode = WAL');
  dbInstance.pragma('busy_timeout = 5000');
  currentDbPath = dbPath;

  initializeSchema(dbInstance);

  return dbInstance;
};

export const closeDb = (): void => {
  if (dbInstance) {
    try {
      dbInstance.close();
    } catch (e) {
      console.error('Error closing database:', e);
    }
    dbInstance = null;
    currentDbPath = '';
  }
};

const initializeSchema = (db: any) => {
  // Create tables
  db.exec(`
    CREATE TABLE IF NOT EXISTS dispatches (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      dc_no TEXT UNIQUE NOT NULL,
      date TEXT NOT NULL,
      vehicle_no TEXT NOT NULL,
      supplier_name TEXT NOT NULL,
      address TEXT NOT NULL,
      total_pallets INTEGER NOT NULL,
      total_parts INTEGER NOT NULL,
      particular TEXT DEFAULT 'AS PER LIST',
      scanning_by TEXT,
      verify_by TEXT,
      transaction_type TEXT,
      created_by TEXT NOT NULL,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      status TEXT DEFAULT 'loading',
      vehicle_size TEXT DEFAULT '32 ft',
      is_empty_pallets INTEGER DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS dispatch_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      dispatch_id INTEGER NOT NULL,
      pull_list_no TEXT NOT NULL,
      id_number TEXT NOT NULL,
      kit_type TEXT NOT NULL,
      workcell TEXT NOT NULL,
      parts INTEGER NOT NULL,
      FOREIGN KEY (dispatch_id) REFERENCES dispatches (id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS pull_list_master (
      pull_list_no TEXT PRIMARY KEY,
      id_number TEXT NOT NULL,
      kit_type TEXT NOT NULL,
      workcell TEXT NOT NULL,
      parts INTEGER NOT NULL,
      barcode TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      action TEXT NOT NULL,
      description TEXT NOT NULL,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS idx_dispatch_items_dispatch_id ON dispatch_items (dispatch_id);
    CREATE INDEX IF NOT EXISTS idx_dispatch_items_pull_list_no ON dispatch_items (pull_list_no);
    CREATE INDEX IF NOT EXISTS idx_dispatch_items_id_number ON dispatch_items (id_number);
    CREATE INDEX IF NOT EXISTS idx_dispatches_date ON dispatches (date DESC, id DESC);
    CREATE INDEX IF NOT EXISTS idx_dispatches_status ON dispatches (status);
    CREATE INDEX IF NOT EXISTS idx_dispatches_vehicle_no ON dispatches (vehicle_no);
    CREATE INDEX IF NOT EXISTS idx_dispatches_supplier_name ON dispatches (supplier_name);
  `);

  // Migrate columns for older databases
  try {
    const pragma = db.prepare("PRAGMA table_info(dispatches)").all() as any[];
    const hasCol = pragma.some((c: any) => c.name === 'vehicle_size');
    if (!hasCol) {
      db.exec("ALTER TABLE dispatches ADD COLUMN vehicle_size TEXT DEFAULT '32 ft'");
    }
  } catch (e) {
    console.error('Failed to add vehicle_size column migration:', e);
  }
  try {
    db.exec(`ALTER TABLE dispatches ADD COLUMN particular TEXT DEFAULT 'AS PER LIST';`);
  } catch (e) {}
  try {
    db.exec(`ALTER TABLE dispatches ADD COLUMN scanning_by TEXT;`);
  } catch (e) {}
  try {
    db.exec(`ALTER TABLE dispatches ADD COLUMN verify_by TEXT;`);
  } catch (e) {}
  try {
    db.exec(`ALTER TABLE dispatches ADD COLUMN transaction_type TEXT;`);
  } catch (e) {}
  try {
    db.exec(`ALTER TABLE dispatches ADD COLUMN status TEXT DEFAULT 'loading';`);
  } catch (e) {}
  try {
    db.exec(`UPDATE dispatches SET status = 'loading' WHERE status IS NULL OR status = '' OR status = 'draft';`);
  } catch (e) {}
  try {
    const pragma = db.prepare("PRAGMA table_info(dispatches)").all() as any[];
    const hasEmptyPallets = pragma.some((c: any) => c.name === 'is_empty_pallets');
    if (!hasEmptyPallets) {
      db.exec("ALTER TABLE dispatches ADD COLUMN is_empty_pallets INTEGER DEFAULT 0");
    }
  } catch (e) {
    console.error('Failed to add is_empty_pallets column migration:', e);
  }

  // --- Area code, device ID and login (added 2026-12) ---
  // Idempotent: safe on new and existing databases.
  try {
    db.exec(`CREATE TABLE IF NOT EXISTS app_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)`);
    const addColumn = (table: string, column: string, definition: string) => {
      const cols = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
      if (!cols.some((c) => c.name === column)) {
        db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
      }
    };
    addColumn('dispatches', 'area_code', 'TEXT');
    addColumn('dispatches', 'completed_by', 'TEXT');
    addColumn('dispatches', 'last_edited_by', 'TEXT');
    addColumn('audit_logs', 'user_name', 'TEXT');
    addColumn('audit_logs', 'area_code', 'TEXT');
    addColumn('audit_logs', 'device_id', 'TEXT');
    addColumn('users', 'username', 'TEXT');
    addColumn('users', 'display_name', 'TEXT');
    addColumn('users', 'role', 'TEXT');
    addColumn('users', 'password_hash', 'TEXT');
    addColumn('users', 'password_salt', 'TEXT');
    addColumn('users', 'active', 'INTEGER NOT NULL DEFAULT 1');
    addColumn('users', 'failed_attempts', 'INTEGER NOT NULL DEFAULT 0');
    addColumn('users', 'locked_until', 'TEXT');
    addColumn('users', 'created_at', 'TEXT');
    addColumn('users', 'last_login_at', 'TEXT');
    addColumn('users', 'password_changed_at', 'TEXT');
    addColumn('users', 'must_change_password', 'INTEGER NOT NULL DEFAULT 0');
    addColumn('users', 'is_owner', 'INTEGER NOT NULL DEFAULT 0');
    db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_users_username ON users (username) WHERE username IS NOT NULL`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_dispatches_area_code ON dispatches (area_code)`);
    // Pallets per workcell area (docs/WORKCELL_PALLETS_PLAN.md). workcell '' = pull lists without one.
    db.exec(`
      CREATE TABLE IF NOT EXISTS dispatch_workcell_pallets (
        dispatch_id INTEGER NOT NULL,
        workcell TEXT NOT NULL,
        pallets INTEGER NOT NULL CHECK (pallets >= 0),
        PRIMARY KEY (dispatch_id, workcell),
        FOREIGN KEY (dispatch_id) REFERENCES dispatches (id) ON DELETE CASCADE
      )
    `);
    // The old placeholder "Operator" row has no login; keep it (old dispatches name it) but inactive.
    db.exec(`UPDATE users SET active = 0 WHERE username IS NULL`);
  } catch (e) {
    console.error('Failed to apply area/login schema migration:', e);
  }

  // Ensure default operator user
  try {
    const userCount = db.prepare('SELECT COUNT(*) as count FROM users').get() as { count: number };
    if (userCount && userCount.count === 0) {
      db.prepare('INSERT INTO users (name) VALUES (?)').run('Operator');
    }
  } catch (err) {
    console.error('Failed to initialize default user:', err);
  }
};

// Small key/value store for values the settings screen must not overwrite
// (area code, device ID, recovery key hash).
export const getMeta = (key: string): string | null => {
  const row = getDb().prepare('SELECT value FROM app_meta WHERE key = ?').get(key) as { value: string } | undefined;
  return row ? row.value : null;
};

export const setMeta = (key: string, value: string) => {
  getDb()
    .prepare('INSERT INTO app_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .run(key, value);
};

// Who/where an audit row is attributed to. auth.ts installs the real provider at
// startup; until then (and for background jobs) actions are recorded as "system".
type AuditContext = { userName?: string | null; areaCode?: string | null; deviceId?: string | null };
let auditContextProvider: () => AuditContext = () => ({ userName: 'system' });
export const setAuditContextProvider = (fn: () => AuditContext) => {
  auditContextProvider = fn;
};

// Log helper
export const logAudit = (action: string, description: string) => {
  try {
    const db = getDb();
    const ctx = auditContextProvider();
    db.prepare('INSERT INTO audit_logs (action, description, user_name, area_code, device_id) VALUES (?, ?, ?, ?, ?)').run(
      action,
      description,
      ctx.userName ?? 'system',
      ctx.areaCode ?? null,
      ctx.deviceId ?? null
    );
  } catch (e) {
    console.error('Audit log failed:', e);
  }
};

/** Current status of a dispatch (by id, or by DC number when the screen has no id yet). */
export const getDispatchStatus = (id?: number | null, dcNo?: string | null): string | null => {
  const db = getDb();
  const row = id
    ? (db.prepare('SELECT status FROM dispatches WHERE id = ?').get(id) as { status?: string } | undefined)
    : dcNo
      ? (db.prepare('SELECT status FROM dispatches WHERE dc_no = ?').get(dcNo) as { status?: string } | undefined)
      : undefined;
  return row ? row.status || 'loading' : null;
};

// DC number generator. Format: DC-<AREA>-<YYMMDD>-<NNN>, e.g. DC-FWH-261208-001.
// The area code makes numbers unique across dispatch areas (and matches the central
// system's format). Old numbers (DC-YYMMDD-NNN) are never changed.
export const generateDCNumber = (dateStr: string): string => {
  const db = getDb();
  const area = getMeta('area_code');
  if (!area) {
    throw new Error('AREA_NOT_SET: finish first-run setup (area code) before creating dispatches.');
  }

  let cleanDate = (dateStr || '').replace(/[^0-9]/g, '');
  if (cleanDate.length >= 8) {
    cleanDate = `${cleanDate.substring(2, 4)}${cleanDate.substring(4, 6)}${cleanDate.substring(6, 8)}`;
  } else if (cleanDate.length === 6) {
    // already YYMMDD
  } else {
    const d = new Date();
    cleanDate = `${String(d.getFullYear()).slice(-2)}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
  }

  const prefix = `DC-${area}-${cleanDate}-`;
  const rows = db.prepare('SELECT dc_no FROM dispatches WHERE dc_no LIKE ?').all(`${prefix}%`) as { dc_no: string }[];
  let maxSeq = 0;
  for (const r of rows) {
    const seq = parseInt(r.dc_no.substring(prefix.length), 10);
    if (!isNaN(seq) && seq > maxSeq) maxSeq = seq;
  }

  const existsStmt = db.prepare('SELECT COUNT(*) as count FROM dispatches WHERE dc_no = ?');
  for (let next = maxSeq + 1; ; next++) {
    const candidate = `${prefix}${next < 1000 ? String(next).padStart(3, '0') : String(next)}`;
    const row = existsStmt.get(candidate) as { count: number };
    if (row && row.count === 0) return candidate;
  }
};

// CRUD operations
/**
 * Create or update a dispatch.
 * `actor` is the signed-in user's display name, set by the main process from the
 * session. Values the screen sends for created_by and supplier_name are ignored:
 * the supervisor on a DC is the person signed in when it was created (in capitals,
 * like the older names), and editing never changes it.
 */
const normName = (v: unknown) => String(v ?? '').trim().toUpperCase();

/**
 * Vehicle numbers come only from the admin-managed list (Settings > Vehicle numbers).
 * An existing dispatch may keep the vehicle it already has, even if it was later removed from the list.
 */
const assertListedVehicle = (vehicleNo: unknown, savedVehicleNo?: string) => {
  const v = normName(vehicleNo);
  if (!v) throw new Error('VEHICLE_REQUIRED: Select a vehicle number.');
  if (savedVehicleNo && normName(savedVehicleNo) === v) return;
  const listed = (loadSettings().vehiclesList || []).some((x: string) => normName(x) === v);
  if (!listed) {
    throw new Error(`VEHICLE_NOT_LISTED: ${v} is not in the vehicle list. Ask an admin to add it in Settings.`);
  }
};

const baseNo = (pullListNo: unknown) => String(pullListNo ?? '').replace(/_pending$/, '').trim().toUpperCase();

/**
 * Kit type and workcell must come from the admin-managed lists (Settings). An item that is
 * already saved on this dispatch with the same values may stay as it is (older data).
 * A blank value is allowed (manual description lines); an empty list turns the check off.
 */
const assertListedItems = (items: any[], savedItems: any[]) => {
  const s = loadSettings();
  const kits = (s.kitTypesList || []).map(normName);
  const cells = (s.workcellsList || []).map(normName);
  const saved = new Set(savedItems.map((i) => `${baseNo(i.pull_list_no)}|${normName(i.kit_type)}|${normName(i.workcell)}`));
  for (const it of items) {
    const kit = normName(it.kit_type);
    const cell = normName(it.workcell);
    if (saved.has(`${baseNo(it.pull_list_no)}|${kit}|${cell}`)) continue;
    if (kit && kits.length && !kits.includes(kit)) {
      throw new Error(`KIT_TYPE_NOT_LISTED: Pull list ${baseNo(it.pull_list_no)} has kit type ${it.kit_type}, which is not in the kit type list.`);
    }
    if (cell && cells.length && !cells.includes(cell)) {
      throw new Error(`WORKCELL_NOT_LISTED: Pull list ${baseNo(it.pull_list_no)} has workcell ${it.workcell}, which is not in the workcell list.`);
    }
  }
};

export const saveDispatch = (dispatch: any, items: any[], actor = 'system') => {
  const db = getDb();
  const runTransaction = db.transaction(() => {
    let dispatchId = dispatch.id;
    let dcNo = dispatch.dc_no;

    // Auto-resolve dispatch ID from dc_no if ID is missing to prevent duplicate inserts and unique constraint failures
    if (!dispatchId && dcNo) {
      const existing = db.prepare('SELECT id FROM dispatches WHERE dc_no = ?').get(dcNo) as { id: number } | undefined;
      if (existing) {
        dispatchId = existing.id;
      }
    }

    const savedVehicle = dispatchId
      ? (db.prepare('SELECT vehicle_no FROM dispatches WHERE id = ?').get(dispatchId) as { vehicle_no?: string } | undefined)?.vehicle_no
      : undefined;
    assertListedVehicle(dispatch.vehicle_no, savedVehicle);
    const savedItems = dispatchId
      ? db.prepare('SELECT pull_list_no, kit_type, workcell FROM dispatch_items WHERE dispatch_id = ?').all(dispatchId)
      : [];
    assertListedItems(items || [], savedItems as any[]);

    // Pallets per workcell. The truck's total becomes the sum once every workcell is counted.
    const savedState = dispatchId
      ? (db.prepare('SELECT status FROM dispatches WHERE id = ?').get(dispatchId) as { status?: string } | undefined)
      : undefined;
    const savedPallets = dispatchId
      ? (db.prepare('SELECT workcell, pallets FROM dispatch_workcell_pallets WHERE dispatch_id = ?').all(dispatchId) as WorkcellPalletRow[])
      : [];
    const palletPlan = planWorkcellPallets({
      items: items || [],
      provided: Array.isArray(dispatch.workcell_pallets) ? dispatch.workcell_pallets : undefined,
      saved: savedPallets,
      totalPallets: Number(dispatch.total_pallets) || 0,
      isEmptyReturn: Boolean(dispatch.is_empty_pallets),
    });
    // Moving to ready or completed needs a count for every workcell on the truck.
    const enteringFinalStatus =
      (dispatch.status === 'ready' || dispatch.status === 'completed') && savedState?.status !== dispatch.status;
    if (enteringFinalStatus && !palletPlan.complete) {
      throw new Error(`WORKCELL_PALLETS_MISSING: Enter the pallets for each workcell first: ${palletPlan.missing.join(', ')}.`);
    }
    dispatch = { ...dispatch, total_pallets: palletPlan.total || dispatch.total_pallets || 1 };

    if (dispatchId) {
      const existing = db.prepare('SELECT status, date, dc_no FROM dispatches WHERE id = ?').get(dispatchId) as { status?: string; date?: string; dc_no?: string } | undefined;
      
      // If dispatch is already completed, ensure it is one of the last 5 completed DCs before allowing edits
      if (existing && existing.status === 'completed') {
        const recentCompleted = db.prepare("SELECT id FROM dispatches WHERE status = 'completed' ORDER BY date DESC, id DESC LIMIT 5").all() as { id: number }[];
        const isAllowed = recentCompleted.some(r => r.id === dispatchId);
        if (!isAllowed) {
          console.warn(`[Security] Blocked attempt to edit older completed dispatch ${existing.dc_no} (ID: ${dispatchId})`);
          logAudit('EDIT_DISPATCH_BLOCKED', `Blocked attempt to edit older completed dispatch ${existing.dc_no} (ID: ${dispatchId})`);
          throw new Error(`Archived dispatch ${existing.dc_no} is permanently locked for compliance and cannot be modified.`);
        }
      }

      let dispatchDate = dispatch.date;
      if (dispatch.status === 'completed' && existing && existing.status !== 'completed') {
        const now = new Date();
        const year = now.getFullYear();
        const month = String(now.getMonth() + 1).padStart(2, '0');
        const day = String(now.getDate()).padStart(2, '0');
        const hours = String(now.getHours()).padStart(2, '0');
        const minutes = String(now.getMinutes()).padStart(2, '0');
        const seconds = String(now.getSeconds()).padStart(2, '0');
        dispatchDate = dispatch.date || `${year}-${month}-${day}T${hours}:${minutes}:${seconds}`;
      }

      // Update dispatch. created_by is never overwritten; the editor and (on the
      // transition to completed) the completer are recorded separately.
      const becomesCompleted = dispatch.status === 'completed' && existing && existing.status !== 'completed';
      db.prepare(`
        UPDATE dispatches
        SET date = ?, vehicle_no = ?, address = ?, total_pallets = ?, total_parts = ?,
            last_edited_by = ?, completed_by = CASE WHEN ? THEN ? ELSE completed_by END,
            particular = ?, scanning_by = ?, verify_by = ?, transaction_type = ?, status = ?, vehicle_size = ?, is_empty_pallets = ?
        WHERE id = ?
      `).run(
        dispatchDate,
        dispatch.vehicle_no,
        dispatch.address || '',
        dispatch.total_pallets || 1,
        dispatch.total_parts || 0,
        actor,
        becomesCompleted ? 1 : 0,
        actor,
        dispatch.particular || 'AS PER LIST',
        dispatch.scanning_by || '',
        dispatch.verify_by || '',
        dispatch.transaction_type || '',
        dispatch.status || 'loading',
        dispatch.vehicle_size || '32 ft',
        dispatch.is_empty_pallets ? 1 : 0,
        dispatchId
      );

      // Clear existing items
      db.prepare('DELETE FROM dispatch_items WHERE dispatch_id = ?').run(dispatchId);
    } else {
      // Create dispatch
      if (!dcNo) {
        dcNo = generateDCNumber(dispatch.date);
      }
      const result = db.prepare(`
        INSERT INTO dispatches (dc_no, date, vehicle_no, supplier_name, address, total_pallets, total_parts, created_by,
                               particular, scanning_by, verify_by, transaction_type, status, vehicle_size, is_empty_pallets,
                               area_code, completed_by)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        dcNo,
        dispatch.date,
        dispatch.vehicle_no,
        normName(actor),
        dispatch.address || '',
        dispatch.total_pallets || 1,
        dispatch.total_parts || 0,
        actor,
        dispatch.particular || 'AS PER LIST',
        dispatch.scanning_by || '',
        dispatch.verify_by || '',
        dispatch.transaction_type || '',
        dispatch.status || 'loading',
        dispatch.vehicle_size || '32 ft',
        dispatch.is_empty_pallets ? 1 : 0,
        getMeta('area_code'),
        dispatch.status === 'completed' ? actor : null
      );
      dispatchId = result.lastInsertRowid;
    }

    // Insert items
    const insertItem = db.prepare(`
      INSERT INTO dispatch_items (dispatch_id, pull_list_no, id_number, kit_type, workcell, parts)
      VALUES (?, ?, ?, ?, ?, ?)
    `);

    for (const item of items) {
      insertItem.run(
        dispatchId,
        item.pull_list_no,
        item.id_number || '',
        item.kit_type || '',
        item.workcell || '',
        Number(item.parts) || 0
      );
    }

    db.prepare('DELETE FROM dispatch_workcell_pallets WHERE dispatch_id = ?').run(dispatchId);
    const insertPallets = db.prepare('INSERT INTO dispatch_workcell_pallets (dispatch_id, workcell, pallets) VALUES (?, ?, ?)');
    for (const r of palletPlan.rows) insertPallets.run(dispatchId, r.workcell, r.pallets);

    // Remember real pull lists (with an ID number) so a later scan of the number alone finds them.
    // Only checked values get here, and this runs for any role (bulk master import stays admin-only).
    const cacheMaster = db.prepare(`
      INSERT OR REPLACE INTO pull_list_master (pull_list_no, id_number, kit_type, workcell, parts, barcode)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    for (const item of items) {
      const no = baseNo(item.pull_list_no);
      if (!no || !String(item.id_number || '').trim()) continue;
      cacheMaster.run(no, String(item.id_number).trim(), item.kit_type || '', item.workcell || '', Number(item.parts) || 0, no);
    }

    logAudit(
      dispatch.id ? 'UPDATE_DISPATCH' : 'CREATE_DISPATCH',
      `Saved dispatch ${dcNo} with ${items.length} items.`
    );

    return { id: dispatchId, dc_no: dcNo };
  });

  return runTransaction();
};

export const deleteDispatch = (id: number) => {
  const db = getDb();
  const dispatch = db.prepare('SELECT dc_no, status FROM dispatches WHERE id = ?').get(id) as { dc_no: string; status?: string } | undefined;
  
  if (dispatch) {
    if (dispatch.status === 'completed') {
      // Allow deletion only if this dispatch is among the 5 most recent completed DCs
      const recentCompleted = db.prepare("SELECT id FROM dispatches WHERE status = 'completed' ORDER BY date DESC, id DESC LIMIT 5").all() as { id: number }[];
      const isAllowed = recentCompleted.some(r => r.id === id);
      if (!isAllowed) {
        console.warn(`[Security] Blocked attempt to delete older completed dispatch ${dispatch.dc_no} (ID: ${id})`);
        logAudit('DELETE_DISPATCH_BLOCKED', `Blocked attempt to delete older completed dispatch ${dispatch.dc_no} (ID: ${id})`);
        return false;
      }
    }
    const runDelete = db.transaction(() => {
      db.prepare('DELETE FROM dispatch_items WHERE dispatch_id = ?').run(id);
      db.prepare('DELETE FROM dispatch_workcell_pallets WHERE dispatch_id = ?').run(id);
      db.prepare('DELETE FROM dispatches WHERE id = ?').run(id);
    });
    runDelete();
    logAudit('DELETE_DISPATCH', `Deleted dispatch ${dispatch.dc_no} (ID: ${id})`);
    return true;
  }
  return false;
};

export const getDispatch = (id: number) => {
  const db = getDb();
  const dispatch = db.prepare(`
    SELECT d.*, 
           (SELECT COUNT(*) FROM dispatch_items di WHERE di.dispatch_id = d.id) AS total_pull_lists
    FROM dispatches d 
    WHERE d.id = ?
  `).get(id);
  if (!dispatch) return null;

  const items = db.prepare('SELECT * FROM dispatch_items WHERE dispatch_id = ?').all(id);
  const workcell_pallets = db.prepare('SELECT workcell, pallets FROM dispatch_workcell_pallets WHERE dispatch_id = ?').all(id);
  return { ...dispatch, items, workcell_pallets };
};

export const getAllDispatches = (status?: string | string[], limit?: number, offset?: number) => {
  const db = getDb();
  let query = `
    SELECT d.*, 
           (SELECT COUNT(*) FROM dispatch_items di WHERE di.dispatch_id = d.id) AS total_pull_lists
    FROM dispatches d
  `;
  const params: any[] = [];

  if (status) {
    if (Array.isArray(status)) {
      query += ` WHERE d.status IN (${status.map(() => '?').join(',')})`;
      params.push(...status);
    } else {
      query += ' WHERE d.status = ?';
      params.push(status);
    }
  }

  query += ' ORDER BY d.date DESC, d.id DESC';

  if (limit !== undefined && offset !== undefined) {
    query += ' LIMIT ? OFFSET ?';
    params.push(limit, offset);
  }

  return db.prepare(query).all(...params);
};

export const searchDispatches = (query: string, status?: string | string[], limit?: number, offset?: number) => {
  const db = getDb();
  if (!query || query.trim() === '') {
    return getAllDispatches(status, limit, offset);
  }

  const wild = `%${query}%`;
  let sql = `
    SELECT DISTINCT d.*,
           (SELECT COUNT(*) FROM dispatch_items di WHERE di.dispatch_id = d.id) AS total_pull_lists
    FROM dispatches d
    LEFT JOIN dispatch_items di ON d.id = di.dispatch_id
    WHERE (d.dc_no LIKE ? 
       OR d.vehicle_no LIKE ? 
       OR d.supplier_name LIKE ? 
       OR d.address LIKE ? 
       OR di.pull_list_no LIKE ?
       OR di.id_number LIKE ?
    )
  `;
  const params: any[] = [wild, wild, wild, wild, wild, wild];

  if (status) {
    if (Array.isArray(status)) {
      sql += ` AND d.status IN (${status.map(() => '?').join(',')})`;
      params.push(...status);
    } else {
      sql += ' AND d.status = ?';
      params.push(status);
    }
  }

  sql += ' ORDER BY d.date DESC, d.id DESC';

  if (limit !== undefined && offset !== undefined) {
    sql += ' LIMIT ? OFFSET ?';
    params.push(limit, offset);
  }

  return db.prepare(sql).all(...params);
};

export const searchPullList = (pullListNo: string) => {
  const db = getDb();
  return db.prepare('SELECT * FROM pull_list_master WHERE pull_list_no = ? COLLATE NOCASE').get(pullListNo.trim());
};

export const getPullListMasterCount = () => {
  const db = getDb();
  const row = db.prepare('SELECT COUNT(*) as count FROM pull_list_master').get() as { count: number };
  return row?.count || 0;
};

export const importMasterData = (rows: any[]) => {
  const db = getDb();
  const runTransaction = db.transaction(() => {
    const insertStmt = db.prepare(`
      INSERT OR REPLACE INTO pull_list_master (pull_list_no, id_number, kit_type, workcell, parts, barcode)
      VALUES (?, ?, ?, ?, ?, ?)
    `);

    let importedCount = 0;
    for (const r of rows) {
      if (r.pull_list_no) {
        insertStmt.run(
          r.pull_list_no.toString().trim(),
          (r.id_number || '').toString().trim(),
          (r.kit_type || '').toString().trim(),
          (r.workcell || '').toString().trim(),
          parseInt(r.parts) || 0,
          (r.barcode || r.pull_list_no || '').toString().trim()
        );
        importedCount++;
      }
    }

    logAudit('IMPORT_MASTER_DATA', `Imported ${importedCount} pull list records into master database.`);
    return importedCount;
  });

  return runTransaction();
};

export const getDashboardStats = () => {
  const db = getDb();
  const todayStr = new Date().toISOString().split('T')[0];

  const todayDispatches = db.prepare('SELECT COUNT(*) as count FROM dispatches WHERE date LIKE ?').get(`${todayStr}%`) as { count: number };
  const totalDispatches = db.prepare('SELECT COUNT(*) as count FROM dispatches').get() as { count: number };
  const totalPullLists = db.prepare('SELECT COUNT(*) as count FROM pull_list_master').get() as { count: number };
  
  const recentDispatches = db.prepare('SELECT * FROM dispatches ORDER BY date DESC, id DESC LIMIT 10').all();
  const allDispatches = db.prepare('SELECT * FROM dispatches ORDER BY date DESC, id DESC').all();

  // Daily dispatches trend (last 7 days of activity)
  const trendData = db.prepare(`
    SELECT SUBSTR(date, 1, 10) as date, COUNT(*) as count 
    FROM dispatches 
    GROUP BY SUBSTR(date, 1, 10) 
    ORDER BY date DESC 
    LIMIT 7
  `).all() as { date: string; count: number }[];

  // Supervisor share (Top 5)
  const supervisorShare = db.prepare(`
    SELECT 
      CASE 
        WHEN supplier_name IS NULL OR TRIM(supplier_name) = '' THEN 'UNASSIGNED'
        ELSE UPPER(TRIM(supplier_name))
      END as name,
      COUNT(*) as count,
      SUM(COALESCE(total_pallets, 1)) as pallets
    FROM dispatches 
    GROUP BY name
    ORDER BY count DESC 
    LIMIT 5
  `).all() as { name: string; count: number; pallets?: number }[];

  return {
    todayDispatches: todayDispatches?.count || 0,
    totalDispatches: totalDispatches?.count || 0,
    totalPullLists: totalPullLists?.count || 0,
    recentDispatches: recentDispatches || [],
    allDispatches: allDispatches || [],
    trendData: trendData.reverse() || [],
    supervisorShare: supervisorShare || []
  };
};

export interface WorkcellSummaryRow {
  /** Workcell name; '' = Other. Special rows use kind instead. */
  workcell: string;
  kind: 'workcell' | 'not_split' | 'empty_return';
  trucks: number;
  pull_lists: number;
  units: number;
  pallets: number;
  /** Units per pallet, only where pallets are known for that workcell. */
  units_per_pallet: number | null;
}

/**
 * Pallets and units by workcell for the dispatches matching the filter. Pallets come from the
 * loader's counts, or from single-workcell trucks (exact). Trucks with several workcells from
 * before tracking are one "not split" row, so the pallet total still matches the dispatches.
 */
const workcellPalletSummary = (whereClause: string, params: unknown[]): WorkcellSummaryRow[] => {
  const db = getDb();
  const dispatches = db.prepare(`SELECT id, total_pallets, is_empty_pallets FROM dispatches ${whereClause}`).all(...params) as { id: number; total_pallets: number; is_empty_pallets: number }[];
  const itemsStmt = db.prepare('SELECT workcell, parts FROM dispatch_items WHERE dispatch_id = ?');
  const palletsStmt = db.prepare('SELECT workcell, pallets FROM dispatch_workcell_pallets WHERE dispatch_id = ?');

  const byCell = new Map<string, WorkcellSummaryRow>();
  const cellRow = (w: string) => {
    const k = w.trim().toUpperCase();
    if (!byCell.has(k)) byCell.set(k, { workcell: w, kind: 'workcell', trucks: 0, pull_lists: 0, units: 0, pallets: 0, units_per_pallet: null });
    return byCell.get(k)!;
  };
  const notSplit: WorkcellSummaryRow = { workcell: '', kind: 'not_split', trucks: 0, pull_lists: 0, units: 0, pallets: 0, units_per_pallet: null };
  const emptyReturns: WorkcellSummaryRow = { workcell: '', kind: 'empty_return', trucks: 0, pull_lists: 0, units: 0, pallets: 0, units_per_pallet: null };
  // Units on pallets that are known per workcell (for units per pallet).
  const knownUnits = new Map<string, number>();

  for (const d of dispatches) {
    const items = itemsStmt.all(d.id) as { workcell: string; parts: number }[];
    const split = splitForReport(d, items, palletsStmt.all(d.id) as WorkcellPalletRow[]);
    const units = unitsByWorkcell(items);
    if (split.kind === 'empty_return') {
      emptyReturns.trucks++;
      emptyReturns.pallets += split.total;
      continue;
    }
    if (split.kind === 'not_split') {
      notSplit.trucks++;
      notSplit.pallets += split.total;
      notSplit.pull_lists += items.length;
      notSplit.units += [...units.values()].reduce((a, b) => a + b, 0);
      // Their units and pull lists still count towards each workcell; only the pallets are unknown.
      for (const w of workcellsOf(items)) {
        const r = cellRow(w);
        r.trucks++;
        r.units += units.get(w.trim().toUpperCase()) || 0;
        r.pull_lists += items.filter((i) => (i.workcell || '').trim().toUpperCase() === w.trim().toUpperCase()).length;
      }
      continue;
    }
    for (const e of split.entries) {
      const k = e.workcell.trim().toUpperCase();
      const r = cellRow(e.workcell);
      r.trucks++;
      r.pallets += e.pallets;
      r.units += units.get(k) || 0;
      r.pull_lists += items.filter((i) => (i.workcell || '').trim().toUpperCase() === k).length;
      knownUnits.set(k, (knownUnits.get(k) || 0) + (units.get(k) || 0));
    }
  }

  const rows = [...byCell.values()]
    .map((r) => {
      const k = r.workcell.trim().toUpperCase();
      return { ...r, units_per_pallet: r.pallets > 0 ? Math.round(((knownUnits.get(k) || 0) / r.pallets) * 10) / 10 : null };
    })
    .sort((a, b) => b.pallets - a.pallets || b.units - a.units);
  if (notSplit.trucks) rows.push(notSplit);
  if (emptyReturns.trucks) rows.push(emptyReturns);
  return rows;
};

/** Dashboard card: pallets by workcell between two dates (YYYY-MM-DD, inclusive). */
export const getWorkcellPalletSummary = (startDate: string, endDate: string) =>
  workcellPalletSummary('WHERE SUBSTR(date, 1, 10) BETWEEN ? AND ?', [startDate, endDate]);

export const getReportsData = (reportType: string, startDate?: string, endDate?: string, destination?: string) => {
  const db = getDb();
  
  const conditions: string[] = [];
  const params: any[] = [];
  
  if (startDate && endDate) {
    conditions.push('SUBSTR(date, 1, 10) BETWEEN ? AND ?');
    params.push(startDate, endDate);
  } else if (startDate) {
    conditions.push('SUBSTR(date, 1, 10) >= ?');
    params.push(startDate);
  } else if (endDate) {
    conditions.push('SUBSTR(date, 1, 10) <= ?');
    params.push(endDate);
  }

  if (destination && destination !== 'ALL') {
    conditions.push('(address LIKE ? OR supplier_name LIKE ?)');
    params.push(`%${destination}%`, `%${destination}%`);
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

  if (reportType === 'daily') {
    return db.prepare(`
      SELECT SUBSTR(date, 1, 10) as date, COUNT(*) as dispatch_count, SUM(total_pallets) as total_pallets, SUM(total_parts) as total_parts
      FROM dispatches
      ${whereClause}
      GROUP BY SUBSTR(date, 1, 10)
      ORDER BY date DESC
    `).all(...params);
  } else if (reportType === 'monthly') {
    return db.prepare(`
      SELECT strftime('%Y-%m', date) as month, COUNT(*) as dispatch_count, SUM(total_pallets) as total_pallets, SUM(total_parts) as total_parts
      FROM dispatches
      ${whereClause}
      GROUP BY month
      ORDER BY month DESC
    `).all(...params);
  } else if (reportType === 'vehicle') {
    return db.prepare(`
      SELECT vehicle_no, COUNT(*) as dispatch_count, SUM(total_pallets) as total_pallets, SUM(total_parts) as total_parts
      FROM dispatches
      ${whereClause}
      GROUP BY vehicle_no
      ORDER BY dispatch_count DESC
    `).all(...params);
  } else if (reportType === 'supplier') {
    return db.prepare(`
      SELECT supplier_name, COUNT(*) as dispatch_count, SUM(total_pallets) as total_pallets, SUM(total_parts) as total_parts
      FROM dispatches
      ${whereClause}
      GROUP BY supplier_name
      ORDER BY dispatch_count DESC
    `).all(...params);
  } else if (reportType === 'workcell') {
    return workcellPalletSummary(whereClause, params);
  } else if (reportType === 'loading-summary') {
    const dispatches = db.prepare(`
      SELECT * FROM dispatches
      ${whereClause}
      ORDER BY date ASC, id ASC
    `).all(...params);

    const getItemsStmt = db.prepare(`
      SELECT * FROM dispatch_items WHERE dispatch_id = ? ORDER BY id ASC
    `);
    const getPalletsStmt = db.prepare('SELECT workcell, pallets FROM dispatch_workcell_pallets WHERE dispatch_id = ?');

    const resultRows: any[] = [];
    let srNo = 1;
    const monthsUpper = ['JANUARY', 'FEBRUARY', 'MARCH', 'APRIL', 'MAY', 'JUNE', 'JULY', 'AUGUST', 'SEPTEMBER', 'OCTOBER', 'NOVEMBER', 'DECEMBER'];

    for (const d of dispatches) {
      const items = getItemsStmt.all(d.id);
      
      const normDate = d.date.includes('T') ? d.date : d.date.replace(' ', 'T');
      const dateObj = new Date(normDate);

      let formattedDate = d.date.substring(0, 10);
      let outTime = '00:00';
      let monthName = 'JULY';

      if (!isNaN(dateObj.getTime())) {
        const year = dateObj.getFullYear();
        const month = String(dateObj.getMonth() + 1).padStart(2, '0');
        const day = String(dateObj.getDate()).padStart(2, '0');
        formattedDate = `${day}-${month}-${year}`;

        const hours = String(dateObj.getHours()).padStart(2, '0');
        const mins = String(dateObj.getMinutes()).padStart(2, '0');
        outTime = `${hours}:${mins}`;

        monthName = monthsUpper[dateObj.getMonth()];
      }

      let vehicleType = d.particular || '32FT';
      if (vehicleType === 'AS PER LIST' || !vehicleType) {
        vehicleType = '32FT';
      }

      let department = d.supplier_name || 'PM';

      // One row per workcell with the pallets that went there (counted by the loader, or the
      // whole truck when it carried one workcell). Before this was tracked, a truck with several
      // workcells keeps one row with its total so the pallets still add up.
      const split = splitForReport(d, items, getPalletsStmt.all(d.id) as WorkcellPalletRow[]);
      const base = { date: formattedDate, vehicle_no: d.vehicle_no, vehicle_type: vehicleType, department, out_time: outTime, month: monthName };
      if (split.kind === 'counted' || split.kind === 'single') {
        split.entries.forEach((e, i) => {
          resultRows.push({ sr_no: srNo++, ...base, workcell: e.workcell || 'OTHER', pallets: e.pallets, round: i === 0 ? 1 : 0, remark: '' });
        });
      } else if (split.kind === 'not_split') {
        resultRows.push({
          sr_no: srNo++, ...base, workcell: split.workcells.map(workcellLabel).join(' + '), pallets: split.total, round: 1,
          remark: 'Pallets not split by workcell (before tracking)',
        });
      } else {
        resultRows.push({
          sr_no: srNo++, ...base, workcell: 'GENERAL', pallets: split.total || 1, round: 1,
          remark: split.kind === 'empty_return' ? 'Empty pallet return' : '',
        });
      }
    }

    return resultRows;
  }

  return [];
};

export const getTrendData = (range: string) => {
  const db = getDb();
  
  if (range === 'thisMonth') {
    const currentMonthPrefix = new Date().toISOString().substring(0, 7) + '%';
    return db.prepare(`
      SELECT SUBSTR(date, 1, 10) as date, COUNT(*) as count 
      FROM dispatches 
      WHERE date LIKE ? 
      GROUP BY SUBSTR(date, 1, 10) 
      ORDER BY date ASC
    `).all(currentMonthPrefix) as { date: string; count: number }[];
  }
  
  if (range === '6months') {
    const data = db.prepare(`
      SELECT strftime('%Y-%m', date) as date, COUNT(*) as count 
      FROM dispatches 
      GROUP BY strftime('%Y-%m', date) 
      ORDER BY date DESC 
      LIMIT 6
    `).all() as { date: string; count: number }[];
    return data.reverse();
  }
  
  if (range === 'years') {
    return db.prepare(`
      SELECT strftime('%Y', date) as date, COUNT(*) as count 
      FROM dispatches 
      GROUP BY strftime('%Y', date) 
      ORDER BY date ASC
    `).all() as { date: string; count: number }[];
  }
  
  // Default to 7days
  const data = db.prepare(`
    SELECT SUBSTR(date, 1, 10) as date, COUNT(*) as count 
    FROM dispatches 
    GROUP BY SUBSTR(date, 1, 10) 
    ORDER BY date DESC 
    LIMIT 7
  `).all() as { date: string; count: number }[];
  return data.reverse();
};

export const getPipelineStats = () => {
  const db = getDb();
  const todayStr = new Date().toISOString().split('T')[0];

  const loadingRow = db.prepare("SELECT COUNT(*) as count FROM dispatches WHERE status = 'loading'").get() as { count: number };
  const readyRow = db.prepare("SELECT COUNT(*) as count FROM dispatches WHERE status = 'ready'").get() as { count: number };
  const completedTodayRow = db.prepare("SELECT COUNT(*) as count FROM dispatches WHERE status = 'completed' AND date LIKE ?").get(`${todayStr}%`) as { count: number };

  const activeDispatches = db.prepare("SELECT id, total_pallets, is_empty_pallets FROM dispatches WHERE status IN ('loading', 'ready')").all() as { id: number; total_pallets: number; is_empty_pallets?: number }[];
  let expected = 0;
  let loaded = 0;
  for (const d of activeDispatches) {
    if (d.is_empty_pallets) continue;
    expected += d.total_pallets;
    const itemCount = db.prepare('SELECT COUNT(*) as count FROM dispatch_items WHERE dispatch_id = ?').get(d.id) as { count: number };
    loaded += itemCount?.count || 0;
  }
  const pendingPullLists = Math.max(0, expected - loaded);

  const totalTodayRow = db.prepare('SELECT SUM(total_pallets) as sum FROM dispatches WHERE date LIKE ? AND (is_empty_pallets IS NULL OR is_empty_pallets = 0)').get(`${todayStr}%`) as { sum: number | null };
  const totalPullListsToday = totalTodayRow?.sum || 0;

  return {
    loadingCount: loadingRow?.count || 0,
    readyCount: readyRow?.count || 0,
    completedTodayCount: completedTodayRow?.count || 0,
    pendingPullLists,
    totalPullListsToday
  };
};
