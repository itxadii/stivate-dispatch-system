# Implementation log

A running record of what has been built for the multi-warehouse plan, what was decided
along the way, and what's next. Newest entries first.

Related: [plan](MULTI_WAREHOUSE_ONLINE_PLAN.md) · [infrastructure](INFRASTRUCTURE.md) · [API](API.md)

---

## Status by phase

| Phase | Status |
|---|---|
| 0. Security & groundwork | **Dev done**: AWS bootstrap, Neon linked. Secret rotation and GitHub environments still to do. |
| 1a. Auth + schema + API | **Deployed to AWS dev and staging and verified end to end** (2026-12-11). Prod not deployed. |
| 1b. Desktop on the central DC system | **Area codes + offline login built on `dev`** (2026-12-11, not released). Sync to the API not started; the contract is ready ([API.md §5](API.md#5-sync-protocol-for-the-desktop-app-phase-1b)). |
| 1c. Migration & pilot | Not started |
| 2. Next.js management web | Not started |
| 3. Hardening | Not started |

---

## 2026-12-12: secrets removed from the code; no idle lock (dev only)

### Done
- **AWS key pair removed** from `electron/ipc/backup.ts`.
  - Cloud backup now uses the PC's own AWS credentials when there are any (environment variables or `~/.aws/credentials`).
  - Without them, cloud backup reports "not set up" and local backups carry on.
  - The planned replacement is short-lived upload links from the central API.
- **Built-in SMTP password removed** from `email.ts`, `settings.ts` and `SettingsPage.tsx`. An admin enters it in Settings → Email; without it, sending reports says so.
- **`dev-data/` is no longer tracked:** 61 files, including the dev database, settings with the SMTP password, and PDFs. Local copies are kept, and it's now in `.gitignore`.
- **Both secrets are still in git history and in installers already given out.** The owner is revoking the AWS key and changing the SMTP password, and only that makes them harmless.
- **Login:** no idle time-out any more. A sign-in lasts until Sign out or the app closes. Closing the app always signs out, because the session is never saved. "Lock screen" in the user menu still works.

### Verified
- `npm run test:auth`: 82/82.
  - New checks: still signed in after a simulated day without input, and a fresh app process starts signed out.
  - The manual lock still needs the password.
- No AWS key pattern and no copy of the SMTP password remain in tracked files.

---

## 2026-12-12: supervisor comes from the login (dev only)

### Done
- Each supervisor signs in with their own login, usually with the operator role; an admin adds them in Settings → Users.
- **Creating a DC no longer asks for a supervisor.** The main process sets it to the signed-in person's name in capitals, ignoring what the screen sends. Editing never changes it, so a shift lead completing the DC doesn't become its supervisor.
- The dispatch page shows the supervisor read-only.
- Settings no longer has "Supervisor names" or "Default supervisor". The stored list is kept so older names still appear in the History filter, together with the names found on DCs.

### Verified
- `npm run test:auth`: 81/81. The 2 new checks confirm the screen value is ignored and edits keep the supervisor.
- In the real app: an admin added "Mahadev" as an operator. Signed in as him, the New dispatch dialog showed MAHADEV with no dropdown, and the saved DC has supervisor MAHADEV.

---

## 2026-12-11 (night): pallets per workcell (dev only)

### Done
- **Dispatch page:** a "Pallets by workcell" box lists each workcell on the truck with its units. The loader types the pallets per workcell.
  - Total pallets is now their sum and read-only.
  - A truck with one workcell gets the total automatically.
  - Mark ready and Complete are blocked until every workcell has 1 or more pallets (`WORKCELL_PALLETS_MISSING`).
- **Reports:** a new "By workcell" report shows trucks, pull lists, units, pallets and units per pallet, with a CSV export.
  - The Loading summary now shows the real pallets per workcell instead of one row per pull list.
  - Past trucks with several workcells show as "not split (before tracking)". Nothing is estimated.
- **Dashboard:** a "Pallets by workcell" card for the last 7 days.
- **Central API:** a `dispatch_workcell_pallets` table (migration `0001_workcell_pallets`) and an optional `workcellPallets` field on create and update.
  - Status changes are checked the same way, and sync pull returns the counts.
  - **Deployed to AWS dev** (`dev-fb47de8`), with the migration applied to the Neon `dev` branch first. Staging and prod are not deployed.
- Details: [plan](WORKCELL_PALLETS_PLAN.md).

### Verified
- `npm run test:auth`: 79/79. The 21 new checks cover pallets per workcell, the reports and the loading summary.
- API `vitest`: 32/32 (6 new). The migration runs in the tests against PGlite.
- Typecheck clean for the app, the main process, the API and shared. No new lint findings except one existing effect pattern.
- Dev smoke test against the deployed API: 15/15. It now also saves pallets for two workcells and checks that the total is their sum.
- In the real app: a dispatch with two workcells was blocked from Mark ready until both were counted. The total became 5 (read-only), and the report and dashboard card showed 3 + 2 pallets.

---

## 2026-12-11 (late): pick-lists for vehicles, kit types and workcells (dev only)

### Done
- **Vehicle number** is now a dropdown in both dispatch forms; nobody can type a new one. Admins manage the list in Settings.
  - The main process refuses a vehicle that isn't on the list (`VEHICLE_NOT_LISTED`).
  - Saving a dispatch no longer adds typed numbers to the list.
  - An older dispatch keeps its vehicle even if it was removed from the list.
- **Kit types and workcells:** two new lists in Settings, seeded with the values in real use (KanBan, BoxBuild, SMT; B26-MELLANOX, B1800-MELLANOX, MELLANOX-B1600).
  - A pasted pull list line, or a pull list found in the master, is refused if either value isn't on the lists. The line stays in the box to fix.
  - Values are stored in the list's spelling, so a pasted "kanban" is saved as "KanBan".
  - The manual-entry dialog uses dropdowns. Blank is allowed for description-only lines.
  - The main process checks the same rules on save (`KIT_TYPE_NOT_LISTED`, `WORKCELL_NOT_LISTED`). Older items keep their values.
  - An empty list turns that check off.
- **Fixed:** since the role checks, pasting as an operator silently failed to add the pull list to the master, because that went through the admin-only bulk import. The main process now adds saved pull lists to the master itself, for any role.
- **Plan:** [pallets per workcell](WORKCELL_PALLETS_PLAN.md): the loader enters pallets per workcell; no units-per-pallet master needed.

### Verified
- `npm run test:auth`: 58/58, including the new vehicle, kit type, workcell and master rules.
- In the real app:
  - The operator's vehicle field is a dropdown.
  - A pasted "kanban" line was added as KanBan.
  - A "Kanbn" line was refused with the list shown.

---

## 2026-12-11 (evening): desktop area codes and offline login (dev only)

Built from [AREA_CODE_AND_LOGIN_PLAN.md](AREA_CODE_AND_LOGIN_PLAN.md). Nothing was released and the prod line is unchanged.

### Done
- **First-run setup:** pick the area code (2–3 letters, fixed afterwards) and area name, then set the owner password for `aditya@stivate.com`. The setup screen shows a one-time recovery key. Existing dispatches are tagged with the area, and their DC numbers don't change.
- **DC numbers:** `DC-<AREA>-<YYMMDD>-<NNN>`, e.g. `DC-FWH-261211-001`. The app won't create a dispatch until setup is done. The challan prints `EL/<dc>/<financial year>`.
- **Sign-in:**
  - Each person has their own account. Passwords are hashed with scrypt and checked in the main process.
  - Admins set temporary passwords, which must be changed at first sign-in.
  - The screen locks after 15 min idle and open work stays under the lock.
  - 5 wrong passwords lock the account for 5 min.
- **Roles, checked in the main process on every IPC call (the UI only hides what a role can't use):**
  - Operator: create and print dispatches, and mark them ready.
  - Shift lead: also complete and delete dispatches, edit the last 5 completed ones, and use Reports and the fleet PDF export.
  - Admin: also Settings, users, backups, master import and updates. The SMTP password is hidden from non-admins.
- **The shared `i3pl@123` password is gone.** Settings and Reports now use roles instead.
- **Audit:** every row records the user, area and device. Dispatches record `created_by`, `completed_by` and `last_edited_by`, and the detail views show them.
- **Settings:** Area card (code, editable name, device ID), and a Users table for adding users, changing roles, resetting passwords and deactivating.
- **API/Cognito aligned:**
  - New `shift_lead` role and Cognito group.
  - Completing needs shift lead or higher; so does deleting (it used to need warehouse admin).
  - Operators can't edit completed dispatches.

### Verified
- `npm run test:auth`: 43/43, covering the main-process login, roles, lockout, recovery, audit and DC format.
- API: 26/26 vitest, including the new shift-lead rules.
- The real Electron app, driven with Playwright against a throwaway data folder: setup → owner → add operator → operator sign-in with forced password change → role-limited UI → lock/unlock.
  - The operator's save produced `DC-FWH-…-001`.
  - Main-process checks refused the operator's complete and delete with `FORBIDDEN`.

### Still to do
- Apply the `shift_lead` Cognito group to dev and staging (`terraform apply`).
- The challan header still uses the "Warehouse location / header prefix" setting, not the area name.
- Merge the prod bug-fix branch before this goes to prod.

---

## 2026-12-11 (later): staging deployed

- **Neon:** a `staging` branch was created from `production`. It has the same 12-table schema and no data.
- **AWS staging (same Stivate account):** 45 resources, configured like dev (`manage_neon = false`, smoke-test client on). The URLs went into `/dispatch/staging/*` in SSM.
- **Smoke test:** renamed `scripts/smoke.mjs`, run with `npm run smoke:dev` or `npm run smoke:staging`. It refuses to run against production. **Both stages: 14/14.**

## 2026-12-11: Neon connected, dev deployed to AWS

### Done
- **Neon:** linked `apps/api` to project `winter-morning-70236319` (org "I3pl India") with `neon init` and `neon deploy` (Postgres only).
  - Created a long-lived **`dev` branch** from `production`.
  - Ran the migration on `dev` first, then on `production`.
  - **Both branches have the 12-table schema and no data.**
- **Wiring (`apps/api`):**
  - Connection strings live in git-ignored `.env.local` (production) and `.env.dev.local` (dev), pulled with `neon env pull`.
  - `db:migrate` now refuses the pooled endpoint and uses `DATABASE_URL_UNPOOLED`.
  - `dev`, `db:migrate` and `admin` default to the **dev branch**. Production needs the explicit `db:migrate:production`.
  - Added `dev:memory` (PGlite) and `smoke:dev`.
- **Neon agent tooling:** project-level Neon MCP server (`.mcp.json`, OAuth, no stored key) and the `neon` + `neon-postgres` skills.
- **AWS dev (Stivate account 412611737486, ap-south-1):**
  - Bootstrap applied: state bucket `dispatch-tfstate-412611737486`, GitHub OIDC, deploy and plan roles.
  - `envs/dev` applied: **45 resources** (Lambdas, HTTP API, Cognito, S3, scheduler, alarms).
- **Terraform changes:**
  - Every module split into `main.tf` / `variables.tf` / `outputs.tf`.
  - New `manage_neon` switch (dev uses the existing Neon `dev` branch; its URLs were put into SSM with the AWS CLI).
  - New dev-only `enable_smoke_test_client`.
  - Desktop Cognito client fixed: `ALLOW_REFRESH_TOKEN_AUTH` replaced with `ALLOW_USER_SRP_AUTH`, because Cognito rejects that flow alongside refresh-token rotation.

### Verified
- **API build and the 26 unit tests pass.**
- **Local API against the Neon `dev` branch: 32/32 end-to-end checks.**
  - Central DC numbering, including 6 parallel creates with no duplicates.
  - Idempotent creates, version conflicts, status flow, permissions.
  - Offline reserved numbers, sync push/pull, warehouse isolation, consolidated reports.
  - Rows confirmed directly in Neon by SQL; test data removed afterwards.
- **Deployed AWS dev (`npm run smoke:dev`): 14/14 checks.**
  - The public health route works, and unauthenticated and garbage-token calls get 401 from API Gateway.
  - Sign-in with a real Cognito token, then `/me`, create warehouse, create dispatch (`DC-SMK-…-001`), read back, report, client error.
  - The row was confirmed in the Neon `dev` branch.
  - The backup Lambda wrote 11 table files to S3.
  - Clean-up left no test user or data behind.
- **Terraform:** after the file split, `terraform plan` reports **"No changes"** for the live dev environment and the bootstrap.

### Still to do
- **Reset the Neon `neondb_owner` password.** It was pasted into chat. Then re-run `neon env pull` for both branches and update the two `/dispatch/dev/*` SSM parameters.
- **Rotate the hard-coded AWS key and SMTP password** in the desktop app (plan §2).
- **Decide how prod gets its database**: most likely the existing `production` branch, configured like dev and staging.
- **Set up GitHub environments and variables** (INFRASTRUCTURE.md §3.3) before CI can deploy.
- **Import B warehouse data** (Phase 1c): send the `.db` file and choose its warehouse code.

---

## 2026-11-09: Phase 0 + 1a: infrastructure, API, CI/CD

### Built

**`packages/shared`**: request/response contracts shared by API, desktop and (later) web:
- zod schemas for dispatches, items, status changes, sync ops, lookups, masters, reports, devices, admin, client errors.
- Role list and ranking, status flow, `formatDcNo` / `parseDcNo`.

**`apps/api`**: the central DC system:
- **Schema** (Drizzle, 12 tables + `change_seq` sequence) and the first migration `0000_init.sql`.
- **Auth:** Cognito claims → role (highest group wins), user auto-provisioned by `sub`, warehouse scoping on every query. Other warehouses' data returns 404.
- **Central DC numbering:** `DC-<WH>-<YYMMDD>-<NNN>` from an atomic upsert under a per-warehouse advisory lock, using the warehouse's local date. Offline blocks via `/dc/reserve`, accepted only from the device that reserved them.
- **Dispatch rules:**
  - Version checks on every change.
  - Status only moves forward, unless the user is an admin.
  - Completed DCs are locked except the last 5 (same rule as the desktop today).
  - Deletes are soft and admin-only.
  - Totals are computed on the server.
  - Creates are idempotent on the client-generated id.
- **Offline sync:**
  - `push`: idempotent per `opId`, one transaction per op, rejections don't block the batch.
  - `pull`: changes after a sequence cursor, dispatches and lookups merged in order.
- **Lookups, masters import, reports** (daily, monthly, vehicle, supervisor, per warehouse), **devices** (register/revoke), **admin** (warehouses, user ↔ warehouse), **client error reports**.
- **Jobs Lambda:** nightly export of every table to S3 as gzipped NDJSON.
- **Tooling:** `npm run dev` (local API, in-memory Postgres), `db:migrate`, `admin` CLI, esbuild bundling for Lambda.

**`infra/`**: Terraform:
- `bootstrap`: state bucket (KMS, versioned), GitHub OIDC, deploy roles per GitHub environment, read-only plan role.
- Seven modules: `platform`, `neon`, `stateful`, `api`, `jobs`, `lambda-function`, `monitoring`.
- `envs/dev|staging|prod`: thin roots calling `platform` with per-environment sizes.

**`.github/workflows/`**: `backend-ci` (PR checks + staging plan + migration dry-run), `backend-deploy` (main → staging; tag → prod with approval of a saved plan), `backend-drift` (weekly).

**Docs:** this log, [INFRASTRUCTURE.md](INFRASTRUCTURE.md), [API.md](API.md).

### Verified
- **API:** `tsc` clean. **26 tests pass** against real Postgres (PGlite), covering:
  - DC sequence per warehouse, local date vs UTC, 8 concurrent creates with no duplicates, idempotent create.
  - Reserved blocks: use, reuse rejected, forged number rejected.
  - Cross-warehouse isolation (read, list, write, sync pull); viewer read-only.
  - Version conflicts, status flow, soft delete permissions, the "last 5 completed" lock.
  - Sync idempotency, mixed applied/rejected batches, ordered pull with lookups, revoked devices.
  - Lookup replacement, master import de-duplication, consolidated reports, validation errors.
  - A real API Gateway v2 event through the Lambda adapter (claims read from the JWT authorizer context).
- **Builds:** Lambda bundles build and load (`dist/api` ≈ 350 KB, `dist/jobs` ≈ 240 KB).
- **Local server:** responds over HTTP (`/health`, create warehouse, `/me`).
- **Terraform:** `terraform validate` passes for bootstrap, dev, staging and prod against the real providers (AWS 6.x, Neon 0.18, archive 2.8).
- **Workflows:** all three parse as valid YAML.
- **Desktop app unaffected:** desktop `tsc` clean. Root ESLint now ignores `apps/`, `packages/`, `infra/`, and no lint errors come from them.

### Not verified (needs real accounts)
- `terraform plan/apply` against AWS and Neon.
- Cognito managed login end to end.
- GitHub Actions runs.
- `neonctl` steps in CI.
- The migration against a real Neon database.

These are the first things to check when you run §3 of INFRASTRUCTURE.md.

### Decisions that differ from the plan
1. **Backend packages are not npm workspaces of the root.** `apps/api` and `packages/shared` each have their own `package.json` and lockfile. electron-builder ships everything in the root `node_modules` into the installer, so making them root workspaces would bloat every warehouse install with server libraries. The desktop will use `packages/shared` through a Vite alias in Phase 1b.
2. **Writes are serialised per warehouse** with a Postgres advisory lock. This makes DC allocation trivially correct and keeps the sync cursor gap-free, and at a few hundred dispatches a day per warehouse it costs nothing noticeable.
3. **One Lambda route (`$default`)** behind the JWT authorizer instead of one route per endpoint. Routing happens in Hono, and `GET /health` is the only public route.
4. **Users are auto-provisioned on first sign-in** with no warehouses. Roles still come only from Cognito groups, which only AWS admins can set.
5. **Admin CLI** (`npm run admin`) for warehouses and user assignment until the Phase 2 admin pages exist.
6. **Nightly backup is a JSON export, not `pg_dump`**, because the `pg_dump` binary isn't available in Lambda. Neon point-in-time restore remains the primary recovery path.
7. **Cognito desktop callback is `http://localhost:47100/callback`**, because Cognito only allows plain HTTP for `localhost`. The desktop login must listen on that exact port.

### You need to do
1. **Rotate** the hard-coded AWS key (`electron/ipc/backup.ts`) and SMTP password (`electron/ipc/email.ts`). Check whether the GitHub repo is public.
2. **Create a Neon account and API key.** Run the bootstrap in your AWS account(s).
3. **Set up GitHub environments and variables** (INFRASTRUCTURE.md §3.3).
4. **Fill in each `terraform.tfvars`:** Cognito domain prefix, alarm emails, Neon region.
5. **Get the client's answers** to plan §11, especially DC gaps when offline and the warehouse codes.

### Next (Phase 1b: desktop)
1. Desktop sign-in: system browser + PKCE + `localhost:47100` loopback, tokens in Electron `safeStorage`.
2. Device registration on first run (warehouse admin) and stored device id.
3. Outbox table in SQLite and a sync loop (push, then pull) with status in the header chip.
4. Replace `generateDCNumber` with `POST /dispatches` online and reserved blocks offline.
5. Lookups from `/sync/pull` instead of `settings.json`. Remove the S3 backup code and the `i3pl@123` gates.
6. One-off import of each warehouse's existing SQLite data (historical DC numbers kept).
