# Area codes and login for the desktop app: implementation plan

**Goal:**
- **Area codes:** every installation knows which dispatch area it belongs to, so DC numbers never clash between areas.
- **Login:** each person signs in with their own account and role, fully offline.
- **Accountability:** every dispatch, print and admin action records who did it and where.

**Status:** built on `dev` (not released) · **Date:** 2026-12-11 · **Related:** [central system plan](MULTI_WAREHOUSE_ONLINE_PLAN.md), [API](API.md), [implementation log](IMPLEMENTATION_LOG.md)

> **Decided (2026-12-11):**
> - The area code goes in the DC number: `DC-<AREA>-<YYMMDD>-<NNN>`. It's 2–3 letters, chosen at first-run setup, and fixed after that. The area name can be renamed.
> - The roles are Operator, **Shift lead** and Admin. "Supervisor" stays the name of the dispatch field.
> - The owner account is `aditya@stivate.com`, an admin on every PC. The owner creates other admins, shift leads and operators. It can't be demoted or deactivated, and it can be recovered with the recovery key shown at setup.
> - A sign-in lasts until the person signs out or closes the app; there is no idle time-out (changed 2026-12-12). 5 wrong passwords lock the account for 5 minutes.
> - Each supervisor has their own login. The supervisor on a new DC is the person signed in (changed 2026-12-12).
> - Built on `dev` only. The prod line is untouched (this replaces recommendation 3 below).

---

## 1. What the code does today (checked)

| Area | Today | Where |
|---|---|---|
| Area name | `warehouseLocation` setting (e.g. "F Warehouse"). Used for the **challan header** ("F W H TO …"), the backup folder name, email report titles and the utilization PDF. Anyone with `i3pl@123` can change it. | `settings.ts`, `printer.ts:346`, `printer.ts:980`, `backup.ts:18`, `email.ts` |
| DC numbers | `DC-YYMMDD-NNN`, counted per PC, so two areas both print `DC-261208-001` on the same day. A second fallback in `printer.ts` makes `DC-<timestamp>` if no number exists. | `database.ts:173`, `printer.ts:219-222` |
| Dispatch → area | No area column. Once data is merged or backed up, nobody can tell where a DC came from. | `dispatches` table |
| Users | A `users` table with only `id, name`, seeded with "Operator". | `database.ts:92, 155` |
| Who did it | `created_by` comes **from the screen** (`dispatch.created_by \|\| 'Operator'`), so it's effectively always "Operator". Audit log rows have no user. | `database.ts:295, 325`; `audit_logs` |
| Protection | `i3pl@123` is checked in screen code (`UnlockModal`, `ReportsUnlockGate`). It hides screens but protects nothing. | `src/components/...` |
| Challan year | `Challan No: EL/<DC>/2026-27`, with the financial year **hard-coded**. It will be wrong from 1 April 2027. | `printer.ts:300` |
| Electron security | `contextIsolation: true`, `nodeIntegration: false`. Screens can only reach the database through the 30 IPC handlers, so checks in the main process **can't be bypassed** from the UI. | `main.ts:44-45` |

**A longer DC number fits on the challan.** `Challan No: EL/DC-FWH-261208-001/2026-27` measures 252pt in the challan font, against ~342pt of space (x=460 to the 802pt margin), so no layout change is needed.

---

## 2. How this fits the central system plan

Both features are the **offline, per-PC half** of what Phase 1 of the central system needs. Build them so they carry over unchanged:

| This plan | Central system (Phase 1) | Rule that keeps them compatible |
|---|---|---|
| Area code `FWH` | `warehouses.code` | Same format: 2–8 capital letters or digits |
| `DC-FWH-261208-001` | `formatDcNo()` in `packages/shared` | **Identical format.** No renumbering when the PC starts syncing. |
| Device ID (random UUID) | `devices.id` | The API's device registration will accept the PC's existing ID (a small API change) |
| Local roles | Cognito groups | Use the same names where possible (see §6, decision 2) |
| Local users + passwords | Cognito users | Phase 1b: sign in to Cognito when online, keep working offline with the local copy (see §5.6) |

---

## 3. Before starting

1. **Merge the unmerged prod bug-fix branch** (`claude/critical-high-priority-bugs-miygvh`) into the line this is built on. It changes the same files (`database.ts`, `printer.ts`, `settings.ts`, `main.ts`, `SettingsPage.tsx`, `NewDispatchPage.tsx`) and fixes real data bugs, including the vehicle size reset on edit and "today" counted in UTC. Merging later means painful conflicts. Keep the SMTP password decision you already made.
2. **Work on a feature branch** off `hotfix/prod-fix`, e.g. `feature/area-and-login`. Nothing is released until you say so.

---

## 4. Part A: area code and device ID

### A1. Data
- **Settings:** add `areaCode` (e.g. `FWH`), `areaName` (e.g. "F Warehouse"; replaces `warehouseLocation`, with a fallback that reads the old value) and `deviceId` (UUID generated once, never changed).
- **`dispatches.area_code`:** a new column, added with the existing `ALTER TABLE` migration pattern.
- **`audit_logs`:** add `user_id`, `area_code` and `device_id`.

### A2. First-run setup screen
Shown when no `areaCode` exists: a fresh install, or the first launch after this update.
- **Fields:** area code (validated `^[A-Z0-9]{2,8}$`), area name, and the first **admin account** (name, username, password typed twice). This links to Part B.
- **On an existing install:**
  - Backfill `area_code` on all existing dispatches, which were made on this PC.
  - Keep old DC numbers exactly as they are.
- **Shows a one-time recovery key** to write down. It's the only way back in if every admin forgets their password (§5.5).

### A3. DC numbers
- **One generator:** `generateDCNumber(date)` becomes `DC-<AREA>-<YYMMDD>-<NNN>`. The per-day counter looks only at numbers with the current prefix, so a new area starts at `001`.
- **No second generator:** remove the `DC-<timestamp>` fallback in `printer.ts`. A missing DC number should be an error, not a made-up number.
- **Changing the area code later:** admin only, with a warning that new numbers will use the new prefix and old ones won't change.

### A4. Show the area everywhere
- **Header bar:** next to the company name.
- **Challan:** in the header (replacing the free-text prefix) and in the DC number.
- **Barcode sheets:** in the `DC NO:` line.
- **Email reports:** subject and body.
- **Backups:** folder name.
- **Exports:** PDF and Excel utilization reports.
- **Challan financial year:** computed from the dispatch date (April–March), instead of the hard-coded "2026-27".

---

## 5. Part B: login and roles (offline)

### B1. Users table
Extend the existing `users` table rather than creating a new one:

| Column | Notes |
|---|---|
| `username` | unique, lowercase |
| `display_name` | shown on screens and in "created by" |
| `role` | see §6, decision 2 |
| `password_hash`, `password_salt` | `scrypt` from Node's built-in `crypto` (random 16-byte salt, 64-byte key), compared with `timingSafeEqual`. Never stored in plain text, never sent to the screen. |
| `active` | admins deactivate users instead of deleting them, so history keeps the name |
| `failed_attempts`, `locked_until` | survive restarts |
| `created_at`, `last_login_at`, `password_changed_at` | |

The old seeded "Operator" row becomes inactive. Its name stays on historical dispatches.

### B2. Session in the main process
- **Session:** `auth:login`, `auth:logout`, `auth:status` and `auth:setup` IPC handlers. The logged-in user lives **only in the main process**; the screen gets name and role for display.
- **One `requireRole(...)` wrapper on every IPC handler:**

| Who | IPC handlers |
|---|---|
| No login needed | `auth:*`, `updater:getVersion` |
| Operator | read dispatches/pipeline/dashboard, `db:searchPullList`, create and edit **non-completed** dispatches, mark ready, print challan/barcodes/set, `clipboard:write`, `settings:load` (**with the SMTP password removed** for non-admins) |
| Supervisor | + mark completed, edit/delete the last 5 completed (today's rule), `db:getReports`, PDF/Excel utilization exports, send report emails |
| Admin | + `settings:save`, all `backup:*` including restore, `db:importMasterData`, `email:testSmtpConnection`, `updater:check/download/install`, user management, area code |

- **Status changes go through `db:saveDispatch`**, so its check looks at the requested change (e.g. → `completed`), not just the call.
- **Background jobs** (auto-backup, scheduled emails) run as **"system"** and are audited as such.

### B3. Who did what
- **`created_by`, `completed_by` and `last_edited_by`** are set in the main process from the session. Values sent by the screen are ignored.
- **Every `logAudit` call** records user, area and device.
- **Dispatch detail and history** show "Created by … · Completed by …".

### B4. Screens
- **Login screen:** username and password, with the area name shown so people know which PC they're on.
- **Lock screen:** only when the person chooses "Lock screen" in the user menu (no idle time-out since 2026-12-12). It keeps the open dispatch and asks for the password again. Closing the app signs out.
- **Users page (admin):** add a user, change role, deactivate, reset password (sets a temporary password that must be changed at next login).
- **Change my password,** for everyone.
- **Remove `UnlockModal`, `ReportsUnlockGate` and every `i3pl@123` reference,** including the in-app user guide. Screens and buttons show or hide by role.
- **New screens use the existing design system** (`btn`, `input`, `card`, `ui.tsx`).

### B5. Protection against guessing and lock-out
- **5 wrong passwords lock that username for 5 minutes,** and the lock survives restarts.
- **Minimum password length 8;** admins can't reuse the temporary password.
- **Recovery:** the one-time recovery key from setup (stored as a hash) lets someone reset an admin password on that PC. Without it, Stivate support resets it from a backup. Write the key down at install time.

### B6. Phase 1b: moving to central accounts
When the PC is online, the same login screen signs in to Cognito. The desktop Cognito client already allows the SRP password protocol, so no browser window is needed, and on success the app refreshes its local copy of the user. Offline, it checks the local copy as now. So the local login built here is kept, not thrown away.

### B7. An honest limitation
Login protects **the app**, not the database file. Anyone with Windows access to the PC can copy `warehouse.db` and open it with another tool. If that matters, the follow-ups are restricted Windows accounts on warehouse PCs, or an encrypted database (SQLCipher), which is a bigger change. With the central system, Neon becomes the source of truth and the local file only a cache.

---

## 6. Decisions needed

| # | Question | Recommendation |
|---|---|---|
| 1 | Include the area code in the DC number (`DC-FWH-261208-001`)? It changes what's printed on challans. | **Yes.** It's the only way numbers stay unique across areas, and it's the same format the central system uses. Tell the consignees about the new format. |
| 2 | Roles: Operator, Supervisor, Admin? | Keep three levels, but **don't call the middle one "Supervisor"**: the dispatch form already has a "Supervisor" field (a person's name), so the same word would mean two things. Use **"Shift lead"**, and map the roles to the central system as operator → `operator`, shift lead → a new `shift_lead` group, admin → `warehouse_admin`. |
| 3 | Build into the prod line (next release) or only `dev`? | ~~Prod line, on a feature branch.~~ **Decided: `dev` only for now; prod untouched.** |
| 4 | Area code for each PC | e.g. `FWH` = F Warehouse, `BWH` = B Warehouse. Need the full list. |
| 5 | Idle lock time and wrong-password limit | ~~15 minutes~~ **No idle lock** (2026-12-12): signed in until Sign out or the app closes. 5 attempts → 5-minute lock. |

---

## 7. Steps and effort

Rough estimates for one developer.

| Step | Work | Done when | Effort |
|---|---|---|---|
| 0 | Merge the bug-fix branch; create `feature/area-and-login` | App builds; existing flows unchanged | ½ day |
| A | Area code, device ID, setup screen, new DC format, backfill, show area everywhere, financial-year fix | New install and upgraded install both reach setup; two PCs with different codes never print the same DC number | 2–3 days |
| B | Users table, scrypt, session, `requireRole` on all handlers, login/lock/users screens, `created_by`/`completed_by`/audit from session, remove `i3pl@123` | Each role can do exactly its row in §5.2, verified handler by handler; history shows real names | 4–6 days |
| C | Tests | Unit tests for hashing, lockout, DC generator and the role matrix (a small test setup for `electron/ipc`). A manual run-through script covering install → setup → login → dispatch → print → lock → admin reset. | 1–2 days |
| D | Rollout per PC | Install update → setup screen (area code, admin) → write down recovery key → create users. Codes recorded centrally for the later import. | ½ day per PC |
| | **Total** | | **≈ 8–12 working days** |

---

## 8. Risks

| Risk | Mitigation |
|---|---|
| An upgrade locks people out | The setup screen runs on the first launch after update. Existing data is untouched apart from the backfilled area code. |
| Two PCs given the same area code | Admin confirms the code at setup. Once synced centrally, the server rejects duplicates. |
| A forgotten admin password | Recovery key at setup; support reset from backup. |
| Consignees confused by the new DC format | Short notice before rollout; old numbers keep working for reprints. |
| Conflicts with the bug-fix branch | Merge it first (step 0). |
