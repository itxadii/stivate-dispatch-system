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
| 1b. Desktop on the central DC system | Not started. The API contract it needs is ready ([API.md §5](API.md#5-sync-protocol-for-the-desktop-app-phase-1b)). |
| 1c. Migration & pilot | Not started |
| 2. Next.js management web | Not started |
| 3. Hardening | Not started |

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
