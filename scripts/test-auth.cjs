/**
 * Integration test for offline login, roles, area codes and DC numbering.
 * Runs the compiled main-process code (dist-electron) inside Electron's Node so the
 * Electron build of better-sqlite3 loads, against a throwaway database.
 *
 *   npm run electron:build-main && npm run test:auth
 */
const path = require('path');
const fs = require('fs');
const os = require('os');

const repo = path.resolve(__dirname, '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dispatch-auth-test-'));
process.chdir(tmp); // the app keeps dev data in <cwd>/dev-data outside a packaged build

const dist = (m) => require(path.join(repo, 'dist-electron', 'ipc', m));
const db = dist('database.js');
const auth = dist('auth.js');
const { financialYear } = dist('printer.js');
const settingsMod = dist('settings.js');

let pass = 0, fail = 0;
const ok = (cond, msg, extra = '') => { cond ? pass++ : fail++; console.log(`  ${cond ? 'PASS' : 'FAIL'} ${msg}`, extra); };
const throwsCode = (fn, code) => { try { fn(); return `no error (expected ${code})`; } catch (e) { return String(e.message).startsWith(code + ':') ? true : String(e.message); } };
const today = () => { const d = new Date(); return `${String(d.getFullYear()).slice(2)}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`; };
// The app stores dispatch dates in local time (no Z), so the test does too.
const localIso = () => { const d = new Date(); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 19); };
const sample = (extra = {}) => ({ date: localIso(), vehicle_no: 'MH-12-QW-1234', supplier_name: 'MAHADEV', address: 'X', total_pallets: 4, total_parts: 10, status: 'loading', created_by: 'SPOOFED', ...extra });

try {
  auth.initAuth();
  const sql = db.getDb();

  console.log('1. Before setup');
  ok(auth.getStatus().setupRequired === true, 'fresh install needs setup');
  ok(throwsCode(() => auth.requireRole('operator'), 'AUTH_SETUP_REQUIRED') === true, 'nothing works before setup');
  ok(/AREA_NOT_SET/.test(throwsCode(() => db.generateDCNumber('2026-12-08'), 'AREA_NOT_SET') === true ? 'AREA_NOT_SET' : 'x'), 'no DC numbers before an area code exists');
  // an existing install already has dispatches with old-style numbers
  sql.prepare("INSERT INTO dispatches (dc_no, date, vehicle_no, supplier_name, address, total_pallets, total_parts, created_by) VALUES ('DC-261201-001','2026-12-01T10:00:00','MH01','OLD','A',1,1,'Operator')").run();

  console.log('2. Setup');
  ok(throwsCode(() => auth.setup({ areaCode: 'FWHX', areaName: 'F', ownerPassword: 'longenough1' }), 'VALIDATION') === true, 'area code longer than 3 letters rejected');
  ok(throwsCode(() => auth.setup({ areaCode: 'F1', areaName: 'F', ownerPassword: 'longenough1' }), 'VALIDATION') === true, 'digits in area code rejected');
  ok(throwsCode(() => auth.setup({ areaCode: 'FWH', areaName: 'F', ownerPassword: 'short' }), 'VALIDATION') === true, 'short owner password rejected');
  const res = auth.setup({ areaCode: 'fwh', areaName: 'F Warehouse', ownerDisplayName: 'Aditya', ownerPassword: 'owner-pass-1' });
  ok(/^[A-Z2-9]{5}(-[A-Z2-9]{5}){3}$/.test(res.recoveryKey), 'recovery key shown once', res.recoveryKey.replace(/[A-Z2-9]/g, '•'));
  const st = auth.getStatus();
  ok(st.areaCode === 'FWH' && st.areaName === 'F Warehouse' && /^[0-9a-f-]{36}$/.test(st.deviceId), 'area FWH saved (lower-case input normalised), device ID generated');
  ok(st.user && st.user.username === 'aditya@stivate.com' && st.user.role === 'admin' && st.user.isOwner, 'owner aditya@stivate.com signed in as admin');
  ok(res.backfilled === 1 && sql.prepare("SELECT area_code FROM dispatches WHERE dc_no='DC-261201-001'").get().area_code === 'FWH', 'existing dispatch tagged with the area, old DC number unchanged');
  ok(throwsCode(() => auth.setup({ areaCode: 'BWH', areaName: 'B', ownerPassword: 'longenough1' }), 'ALREADY_SET_UP') === true, 'setup cannot run twice (area code fixed)');

  console.log('3. DC numbers and who-did-what');
  const d1 = db.saveDispatch(sample(), [{ pull_list_no: 'PL1', parts: 5 }], 'Aditya');
  const d2 = db.saveDispatch(sample(), [], 'Aditya');
  ok(d1.dc_no === `DC-FWH-${today()}-001` && d2.dc_no === `DC-FWH-${today()}-002`, 'new format, sequential', `${d1.dc_no}, ${d2.dc_no}`);
  let row = sql.prepare('SELECT * FROM dispatches WHERE id = ?').get(d1.id);
  ok(row.created_by === 'Aditya' && row.area_code === 'FWH', 'created_by from the session (screen value "SPOOFED" ignored), area stored');
  db.saveDispatch({ ...sample(), id: d1.id, dc_no: d1.dc_no, status: 'completed' }, [], 'Shift Lead Sam');
  row = sql.prepare('SELECT * FROM dispatches WHERE id = ?').get(d1.id);
  ok(row.created_by === 'Aditya' && row.completed_by === 'Shift Lead Sam' && row.last_edited_by === 'Shift Lead Sam', 'creator kept; completer and editor recorded');
  ok(db.getDispatchStatus(d1.id) === 'completed' && db.getDispatchStatus(null, d2.dc_no) === 'loading', 'status lookup by id and by DC number (used by the role check)');

  console.log('4. Users and roles');
  const op = auth.createUser({ username: 'Op1', displayName: 'Operator One', role: 'operator', temporaryPassword: 'temp-pass-1' });
  auth.createUser({ username: 'lead1', displayName: 'Lead One', role: 'shift_lead', temporaryPassword: 'temp-pass-2' });
  ok(op.username === 'op1' && op.mustChangePassword, 'admin creates users (username lower-cased, must change password)');
  ok(throwsCode(() => auth.createUser({ username: 'aditya@stivate.com', displayName: 'X', role: 'admin', temporaryPassword: 'longenough1' }), 'VALIDATION') === true, 'owner username reserved');
  const owner = auth.listUsers().find((u) => u.isOwner);
  ok(throwsCode(() => auth.updateUser(owner.id, { role: 'operator' }), 'VALIDATION') === true, 'owner cannot be demoted');
  ok(throwsCode(() => auth.updateUser(owner.id, { active: false }), 'VALIDATION') === true, 'owner cannot be deactivated');
  auth.logout();
  ok(throwsCode(() => auth.requireRole('operator'), 'AUTH_REQUIRED') === true, 'signed out → nothing works');

  console.log('5. Wrong passwords and lockout');
  for (let i = 1; i <= 4; i++) ok(throwsCode(() => auth.login('op1', 'nope'), 'INVALID_CREDENTIALS') === true, `wrong password ${i}/5`);
  ok(throwsCode(() => auth.login('op1', 'nope'), 'ACCOUNT_LOCKED') === true, '5th wrong password locks the account');
  ok(throwsCode(() => auth.login('op1', 'temp-pass-1'), 'ACCOUNT_LOCKED') === true, 'even the right password is refused while locked');
  ok(sql.prepare("SELECT locked_until FROM users WHERE username='op1'").get().locked_until !== null, 'lock is stored in the database (survives restart)');
  sql.prepare("UPDATE users SET locked_until = ? WHERE username='op1'").run(new Date(Date.now() - 1000).toISOString()); // 5 minutes later
  ok(throwsCode(() => auth.login('ghost', 'x'), 'INVALID_CREDENTIALS') === true, 'unknown user gets the same message as a wrong password');

  console.log('6. Forced password change, role levels');
  auth.login('op1', 'temp-pass-1');
  ok(throwsCode(() => auth.requireRole('operator'), 'PASSWORD_CHANGE_REQUIRED') === true, 'temporary password must be changed before anything else');
  auth.changeOwnPassword('temp-pass-1', 'my-own-pass-1');
  ok(auth.requireRole('operator').username === 'op1', 'operator can do operator things');
  ok(throwsCode(() => auth.requireRole('shift_lead'), 'FORBIDDEN') === true, 'operator cannot complete/delete (shift lead needed)');
  ok(throwsCode(() => auth.requireRole('admin'), 'FORBIDDEN') === true, 'operator cannot reach admin actions');
  ok(throwsCode(() => auth.createUser({ username: 'x1x', displayName: 'X', role: 'admin', temporaryPassword: 'longenough1' }), 'FORBIDDEN') === true, 'operator cannot create users');

  console.log('7. No idle time-out; sign-out when the app closes; manual lock');
  const status1 = auth.getStatus();
  const realNow = Date.now;
  Date.now = () => realNow() + 24 * 60 * 60000; // a whole day without any input
  ok(!auth.getStatus().locked && auth.requireRole('operator').username === 'op1', 'still signed in and unlocked after a day without input');
  Date.now = realNow;
  // A new app start is a new process: the session is never saved, so it starts signed out.
  const { execFileSync } = require('child_process');
  const authJs = path.join(repo, 'dist-electron', 'ipc', 'auth.js');
  const fresh = execFileSync(process.execPath, ['-e', `process.chdir(${JSON.stringify(tmp)}); const a = require(${JSON.stringify(authJs)}); a.initAuth(); const s = a.getStatus(); console.log(JSON.stringify({ user: s.user, setupRequired: s.setupRequired }));`], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } }).toString().trim().split('\n').pop();
  ok(JSON.parse(fresh).user === null && JSON.parse(fresh).setupRequired === false, 'closing and reopening the app needs a new sign-in', fresh);
  auth.lock();
  ok(throwsCode(() => auth.requireRole('operator'), 'AUTH_LOCKED') === true, 'Lock screen (from the menu): nothing works while locked');
  ok(throwsCode(() => auth.unlock('wrong'), 'INVALID_CREDENTIALS') === true, 'unlock needs the right password');
  auth.unlock('my-own-pass-1');
  ok(!auth.getStatus().locked && auth.requireRole('operator'), 'unlocks with the password, same user stays signed in');
  ok(status1.policy.idleMinutes === undefined && status1.policy.maxFailedAttempts === 5 && status1.policy.lockoutMinutes === 5, 'policy: no idle time-out, 5 attempts, 5-minute lock');
  auth.logout();

  console.log('8. Recovery key');
  ok(throwsCode(() => auth.recoverOwner('AAAAA-BBBBB-CCCCC-DDDDD', 'new-owner-1'), 'INVALID_CREDENTIALS') === true, 'wrong recovery key refused');
  auth.recoverOwner(res.recoveryKey.toLowerCase().replace(/-/g, ' '), 'new-owner-1');
  ok(auth.login('aditya@stivate.com', 'new-owner-1').user.isOwner, 'recovery key (any case/spacing) resets the owner password');
  auth.logout();

  console.log('9. Audit trail and restart');
  const audit = sql.prepare("SELECT action, user_name, area_code, device_id FROM audit_logs WHERE action IN ('CREATE_DISPATCH','LOGIN','ACCOUNT_LOCKED','USER_CREATED') ORDER BY id").all();
  ok(audit.length >= 4 && audit.every((a) => a.area_code === 'FWH' && a.device_id === st.deviceId && a.user_name), 'audit rows carry user, area and device', `(${audit.length} rows)`);
  db.closeDb();
  db.getDb(); // reopening runs the migrations again
  ok(auth.getStatus().setupRequired === false && auth.getStatus().areaCode === 'FWH', 'reopening the database keeps setup (migrations are idempotent)');

  console.log('10. Vehicle numbers come only from the list');
  const listBefore = settingsMod.loadSettings().vehiclesList.slice();
  ok(listBefore.includes('MH-12-QW-1234'), 'default vehicle list is in place', `(${listBefore.length} vehicles)`);
  ok(throwsCode(() => db.saveDispatch(sample({ vehicle_no: 'MH-99-ZZ-0001' }), [], 'Aditya'), 'VEHICLE_NOT_LISTED') === true, 'a typed vehicle that is not on the list is refused');
  ok(throwsCode(() => db.saveDispatch(sample({ vehicle_no: '  ' }), [], 'Aditya'), 'VEHICLE_REQUIRED') === true, 'a blank vehicle is refused');
  const dv = db.saveDispatch(sample({ vehicle_no: 'mh-14-er-5678' }), [], 'Aditya');
  ok(!!dv.id, 'a listed vehicle is accepted (any case)');
  ok(JSON.stringify(settingsMod.loadSettings().vehiclesList) === JSON.stringify(listBefore), 'saving a dispatch never adds to the vehicle list');
  const legacy = db.getDb().prepare("SELECT id, dc_no FROM dispatches WHERE vehicle_no = 'MH01'").get(); // section 9 reopened the database
  ok(!!db.saveDispatch({ ...sample({ vehicle_no: 'MH01' }), id: legacy.id, dc_no: legacy.dc_no }, [], 'Aditya').id, 'an old dispatch keeps a vehicle that is no longer on the list');
  ok(throwsCode(() => db.saveDispatch({ ...sample({ vehicle_no: 'MH02' }), id: legacy.id, dc_no: legacy.dc_no }, [], 'Aditya'), 'VEHICLE_NOT_LISTED') === true, '…but cannot switch to another unlisted vehicle');

  console.log('11. Kit types and workcells come only from the lists');
  const item = (extra = {}) => ({ pull_list_no: 'M546_pending', id_number: '369528', kit_type: 'KanBan', workcell: 'B26-MELLANOX', parts: 3, ...extra });
  const dk = db.saveDispatch(sample(), [item({ kit_type: 'kanban', workcell: 'b26-mellanox' })], 'Aditya');
  ok(!!dk.id, 'listed kit type and workcell accepted (any case)');
  ok(throwsCode(() => db.saveDispatch(sample(), [item({ pull_list_no: 'X1', kit_type: 'jkkbkjbk' })], 'Aditya'), 'KIT_TYPE_NOT_LISTED') === true, 'unknown kit type refused');
  ok(throwsCode(() => db.saveDispatch(sample(), [item({ pull_list_no: 'X2', workcell: 'kjb' })], 'Aditya'), 'WORKCELL_NOT_LISTED') === true, 'unknown workcell refused');
  ok(!!db.saveDispatch(sample(), [item({ pull_list_no: 'EMPTY CRATES', id_number: '', kit_type: '', workcell: '' })], 'Aditya').id, 'a description-only line without kit type or workcell is allowed');
  const s2 = db.getDb();
  const master = s2.prepare("SELECT * FROM pull_list_master WHERE pull_list_no = 'M546'").get();
  ok(master && master.workcell === 'b26-mellanox' && master.id_number === '369528', 'a saved pull list is added to the master (without _pending), for any role');
  ok(!s2.prepare("SELECT 1 FROM pull_list_master WHERE pull_list_no = 'EMPTY CRATES'").get(), 'description-only lines are not added to the master');
  // an older dispatch that already holds an unlisted value can still be saved unchanged
  const old = db.saveDispatch(sample(), [], 'Aditya');
  s2.prepare("INSERT INTO dispatch_items (dispatch_id, pull_list_no, id_number, kit_type, workcell, parts) VALUES (?, 'OLD1', '1', 'jkkbkjbk', 'kjb', 1)").run(old.id);
  ok(!!db.saveDispatch({ ...sample(), id: old.id, dc_no: old.dc_no }, [item({ pull_list_no: 'OLD1', id_number: '1', kit_type: 'jkkbkjbk', workcell: 'kjb' })], 'Aditya').id, 'an older item keeps values that are not on the lists');
  ok(throwsCode(() => db.saveDispatch({ ...sample(), id: old.id, dc_no: old.dc_no }, [item({ pull_list_no: 'OLD2', id_number: '1', kit_type: 'jkkbkjbk', workcell: 'kjb' })], 'Aditya'), 'KIT_TYPE_NOT_LISTED') === true, '…but a new item with them is refused');

  console.log('12. Pallets per workcell');
  const B26 = 'B26-MELLANOX', B18 = 'B1800-MELLANOX';
  const pl = (no, workcell, parts) => item({ pull_list_no: no, id_number: no, workcell, parts });
  const palletRows = (id) => db.getDb().prepare('SELECT workcell, pallets FROM dispatch_workcell_pallets WHERE dispatch_id = ? ORDER BY UPPER(workcell)').all(id);
  const totalOf = (id) => db.getDb().prepare('SELECT total_pallets FROM dispatches WHERE id = ?').get(id).total_pallets;

  const w1 = db.saveDispatch(sample({ total_pallets: 3 }), [pl('WA1', B26, 3)], 'Aditya');
  ok(JSON.stringify(palletRows(w1.id)) === JSON.stringify([{ workcell: B26, pallets: 3 }]), 'one workcell on the truck: all its pallets go there', JSON.stringify(palletRows(w1.id)));
  const w2items = [pl('WB1', B26, 4), pl('WB2', 'b1800-mellanox', 6)];
  const w2 = db.saveDispatch(sample({ total_pallets: 1, workcell_pallets: [{ workcell: 'b26-mellanox', pallets: 2 }, { workcell: B18, pallets: 5 }, { workcell: 'SMT-LINE', pallets: 9 }] }), w2items, 'Aditya');
  ok(totalOf(w2.id) === 7, 'two workcells counted: total pallets is their sum (typed total ignored)', `(total ${totalOf(w2.id)})`);
  ok(JSON.stringify(palletRows(w2.id)) === JSON.stringify([{ workcell: 'b1800-mellanox', pallets: 5 }, { workcell: B26, pallets: 2 }]), 'counts stored under the pull list spelling; a workcell not on the truck is dropped', JSON.stringify(palletRows(w2.id)));
  ok(JSON.stringify(db.getDispatch(w2.id).workcell_pallets.map((r) => r.pallets).sort()) === '[2,5]', 'opening the dispatch returns the counts');
  db.saveDispatch({ ...sample({ total_pallets: 7 }), id: w2.id, dc_no: w2.dc_no }, w2items, 'Aditya');
  ok(palletRows(w2.id).length === 2 && totalOf(w2.id) === 7, 'saving without the counts (older screens) keeps them');
  ok(/WORKCELL_PALLETS_MISSING: .*B1800/i.test(throwsCode(() => db.saveDispatch(sample({ status: 'ready', workcell_pallets: [{ workcell: B26, pallets: 2 }] }), w2items, 'Aditya'), 'x')), 'mark ready refused until every workcell has a count');
  ok(throwsCode(() => db.saveDispatch(sample({ status: 'ready', workcell_pallets: [{ workcell: B26, pallets: 2 }, { workcell: B18, pallets: 0 }] }), w2items, 'Aditya'), 'WORKCELL_PALLETS_MISSING') === true, '…and a count of 0 does not count');
  for (const bad of [2.5, -1, 'abc', 1000]) {
    ok(throwsCode(() => db.saveDispatch(sample({ workcell_pallets: [{ workcell: B26, pallets: bad }] }), w2items, 'Aditya'), 'VALIDATION') === true, `pallet count ${JSON.stringify(bad)} refused`);
  }
  const ready = db.saveDispatch({ ...sample({ status: 'ready', workcell_pallets: [{ workcell: B26, pallets: 1 }, { workcell: B18, pallets: 1 }] }), id: w2.id, dc_no: w2.dc_no }, w2items, 'Aditya');
  ok(db.getDispatchStatus(ready.id) === 'ready' && totalOf(w2.id) === 2, 'with every workcell counted it can be marked ready');
  db.saveDispatch({ ...sample({ is_empty_pallets: 1, total_pallets: 2 }), id: w1.id, dc_no: w1.dc_no }, [], 'Aditya');
  ok(palletRows(w1.id).length === 0, 'an empty pallet return keeps no workcell counts');

  // Reports on their own day: one single-workcell truck, one counted truck, one from before tracking, one return.
  const D = '2030-01-15T10:00:00', DAY = '2030-01-15';
  db.saveDispatch(sample({ date: D, total_pallets: 3 }), [pl('RA1', B26, 3)], 'Aditya');
  db.saveDispatch(sample({ date: D, status: 'completed', workcell_pallets: [{ workcell: B26, pallets: 2 }, { workcell: B18, pallets: 5 }] }), [pl('RB1', B26, 4), pl('RB2', B18, 6)], 'Aditya');
  const oldId = Number(db.getDb().prepare("INSERT INTO dispatches (dc_no, date, vehicle_no, supplier_name, address, total_pallets, total_parts, status, created_by) VALUES ('DC-OLD-1', ?, 'MH-12-QW-1234', 'MAHADEV', 'X', 4, 20, 'completed', 'Operator')").run(D).lastInsertRowid);
  const oldItems = [pl('RC1', B26, 10), pl('RC2', B18, 10)];
  for (const it of oldItems) db.getDb().prepare('INSERT INTO dispatch_items (dispatch_id, pull_list_no, id_number, kit_type, workcell, parts) VALUES (?, ?, ?, ?, ?, ?)').run(oldId, it.pull_list_no, it.id_number, it.kit_type, it.workcell, it.parts);
  ok(!!db.saveDispatch({ ...sample({ date: D, status: 'completed', total_pallets: 4 }), id: oldId, dc_no: 'DC-OLD-1' }, oldItems, 'Aditya').id, 'a completed dispatch from before tracking can still be saved without counts');
  db.saveDispatch(sample({ date: D, is_empty_pallets: 1, total_pallets: 2 }), [], 'Aditya');

  const rep = db.getReportsData('workcell', DAY, DAY);
  const find = (kind, w) => rep.find((r) => r.kind === kind && (w === undefined || r.workcell.toUpperCase() === w));
  const r26 = find('workcell', B26), r18 = find('workcell', B18), rNs = find('not_split'), rEr = find('empty_return');
  ok(r26 && r26.pallets === 5 && r26.units === 17 && r26.trucks === 3 && r26.units_per_pallet === 1.4, `${B26}: 5 pallets, 17 units, 1.4 units per pallet (counted pallets only)`, JSON.stringify(r26));
  ok(r18 && r18.pallets === 5 && r18.units === 16 && r18.units_per_pallet === 1.2, `${B18}: 5 pallets, 16 units, 1.2 units per pallet`, JSON.stringify(r18));
  ok(rNs && rNs.pallets === 4 && rNs.trucks === 1 && rEr && rEr.pallets === 2, 'older truck shown as "not split" (4 pallets), return as its own row (2)');
  ok(rep.reduce((a, r) => a + r.pallets, 0) === 3 + 7 + 4 + 2, 'report pallets add up to the trucks\' total pallets');
  ok(JSON.stringify(db.getWorkcellPalletSummary(DAY, DAY)) === JSON.stringify(rep), 'dashboard summary matches the report');
  const ls = db.getReportsData('loading-summary', DAY, DAY);
  ok(JSON.stringify(ls.map((r) => [r.workcell, r.pallets, r.round])) === JSON.stringify([[B26, 3, 1], [B26, 2, 1], [B18, 5, 0], [`${B26} + ${B18}`, 4, 1], ['GENERAL', 2, 1]]), 'loading summary: one row per workcell with real pallets', JSON.stringify(ls.map((r) => [r.workcell, r.pallets])));
  ok(/before tracking/.test(ls[3].remark) && ls[4].remark === 'Empty pallet return', 'remarks explain the not-split and return rows');

  console.log('13. Supervisor comes from the login');
  const sv = db.saveDispatch(sample({ supplier_name: 'SOMEONE ELSE' }), [], 'Prasad Patil');
  const svName = () => db.getDb().prepare('SELECT supplier_name, created_by FROM dispatches WHERE id = ?').get(sv.id);
  ok(svName().supplier_name === 'PRASAD PATIL' && svName().created_by === 'Prasad Patil', 'new DC: supervisor is the signed-in person (in capitals); the screen value is ignored', JSON.stringify(svName()));
  db.saveDispatch({ ...sample({ supplier_name: 'MAHADEV' }), id: sv.id, dc_no: sv.dc_no }, [], 'Lead One');
  ok(svName().supplier_name === 'PRASAD PATIL', 'editing by someone else never changes the supervisor');

  console.log('14. Challan financial year');
  ok(financialYear('2026-12-08T10:00:00') === '2026-27' && financialYear('2027-03-31T23:00:00') === '2026-27' && financialYear('2027-04-01T00:05:00') === '2027-28', 'April–March financial year', '(2026-12-08 → 2026-27, 2027-04-01 → 2027-28)');
} catch (e) {
  fail++;
  console.log('  ERROR', e && e.stack || e);
} finally {
  try { db.closeDb(); } catch {}
  process.chdir(repo);
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
  process.exitCode = fail ? 1 : 0;
}
