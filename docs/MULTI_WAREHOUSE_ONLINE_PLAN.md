# Multi-warehouse online platform: plan

**Goal:** every warehouse creates dispatches from the desktop app against **one central DC system** (Neon Postgres behind an AWS Lambda API, with Amazon Cognito logins). Later, management gets consolidated dashboards and reports in a **Next.js** web app.

**Status:** Phase 0 + 1a built and tested locally; see [IMPLEMENTATION_LOG.md](IMPLEMENTATION_LOG.md) · **Last updated:** 2026-11-09

**Related docs:** [INFRASTRUCTURE.md](INFRASTRUCTURE.md) (how infra is built and deployed) · [API.md](API.md) (endpoints, DC numbering, sync protocol)

**Changes from revision 1:**
- API hosting is now **AWS Lambda + API Gateway**.
- Auth is now **Amazon Cognito**.
- The web dashboard is **Next.js** and moves to **Phase 2**.
- Phase 1 is now entirely the **centralized DC system**.

---

## 1. Summary

| | Today | After Phase 1 (central DC system) | After Phase 2 (management web) |
|---|---|---|---|
| Data | One SQLite file per PC | One Neon Postgres for all warehouses; SQLite becomes a local cache | Same |
| DC numbers | Generated per PC (`DC-YYMMDD-001`), can collide across PCs | Issued centrally, unique per warehouse (`DC-FWH-261109-001`) | Same |
| Login | Shared hard-coded password `i3pl@123` | Named Cognito accounts, roles per warehouse | Management accounts with MFA |
| Who sees what | Only the PC that created it | Each warehouse sees its own DCs on every PC | Management sees all warehouses |
| Reports | Per PC | Per warehouse (desktop), from central data | Consolidated across warehouses, in the browser |
| Report emails | Sent from the PC with SMTP creds in the installer | Unchanged until Phase 2 | Sent by a scheduled Lambda; creds only in AWS |
| Secrets in installer | AWS keys, SMTP password | **None** | None |

The desktop app stays at the warehouses, because it handles local printers, barcode scanners and internet drops. What changes is **where the data lives and who issues DC numbers**.

> **Why not connect the desktop app straight to Neon?** A database connection string inside the installer gives anyone who unpacks it full access to every warehouse's data. It can't be revoked per user and can't enforce "own warehouse only". All database access goes through the Lambda API.

---

## 2. Step zero: security fixes (before any new work)

1. **Rotate the AWS access key** hard-coded in `electron/ipc/backup.ts`. It is in git history and inside every installer, and `app.asar` is trivially unpacked. Create a replacement limited to `s3:PutObject`/`s3:GetObject` on the backup bucket, then delete the old key. The desktop S3 code is removed entirely in Phase 1.
2. **Change the SMTP password** hard-coded in `electron/ipc/email.ts`.
3. **Check whether the GitHub repo `itxadii/stivate-invoice-system-i3pl` is public.** It is the auto-update source. If it's public, treat both secrets as leaked.
4. **`i3pl@123`** is checked in browser code and printed in the in-app user guide. It hides UI but protects nothing. Cognito roles replace it in Phase 1.

---

## 3. Architecture

```
  Warehouse PCs (Electron)                          AWS (ap-south-1, Mumbai)
 ┌─────────────────────────┐   HTTPS + JWT   ┌──────────────────────────────────────┐
 │ React UI (existing)     │────────────────►│ API Gateway HTTP API                 │
 │ Local SQLite cache      │                 │  └─ JWT authorizer (Cognito)         │
 │  + outbox queue         │                 │        │                             │
 │ Printers / scanners     │                 │        ▼                             │
 │ Refresh token in OS     │                 │ Lambda "api" (Node 22, TypeScript)   │
 │ keychain (safeStorage)  │                 │  - Hono router, zod validation       │
 └───────────┬─────────────┘                 │  - DC numbering, dispatch rules      │
             │ login (system browser,        │  - sync push/pull, reports           │
             │ auth code + PKCE)             │        │                             │
             ▼                               │ Lambda "jobs" ◄─ EventBridge         │
 ┌─────────────────────────┐                 │  (emails, rollups,    Scheduler      │
 │ Cognito user pool       │                 │   nightly backup)                    │
 │  managed login, groups  │                 │        │                             │
 └─────────────────────────┘                 │ SSM Parameter Store: Neon URL, SMTP  │
                                             │ S3: PDFs, exports, nightly pg_dump   │
                                             └────────┼─────────────────────────────┘
                                                      │ TLS, Neon serverless driver
                                             ┌────────▼─────────┐
                                             │ Neon Postgres    │  ◄── Phase 2: Next.js
                                             │ (source of truth)│      dashboard calls the
                                             └──────────────────┘      same API
```

### Decisions

| Piece | Decision | Reason |
|---|---|---|
| **API compute** | **Lambda functions (On-Demand) behind API Gateway HTTP API** | Traffic follows warehouse shifts and is near zero at night, so pay-per-request On-Demand fits. HTTP API has a built-in Cognito **JWT authorizer**, costs less per request than REST API, and has lower latency. (Lambda Web Functions would remove API Gateway, but then the API must verify every token itself.) |
| **API shape** | **One `api` Lambda with an internal router** (Hono + its AWS Lambda adapter), plus a separate `jobs` Lambda | One function keeps cold starts and deploys simple for ~20 routes. Jobs are split out because they have longer timeouts and different permissions. |
| **Runtime** | Node.js 22, TypeScript, bundled with esbuild, arm64 | Same language as the app. Small zip, fast cold start. |
| **Neon connection** | `@neondatabase/serverless`: HTTP queries for single statements, `Pool` over WebSocket for transactions. Use the **pooled** connection string. | Lambda opens many short-lived connections. The serverless driver and pooler stop Neon from running out of connections. |
| **Lambda networking** | **No VPC** | Neon is reached over the public internet with TLS. Staying out of a VPC avoids NAT Gateway cost and cold-start penalties. |
| **Secrets** | **SSM Parameter Store** `SecureString` parameters (Neon URL, SMTP), encrypted with the AWS-managed KMS key, read once per cold start and cached | Free for standard parameters and enough for a handful of manually rotated secrets. Secrets Manager's main extra, automatic rotation, has no built-in Neon support, so it isn't worth $0.40/secret/month here. Nothing secret lives in the desktop app or in plain-text Lambda environment variables. |
| **Scheduled work** | **EventBridge Scheduler** → `jobs` Lambda | Built-in retries and a dead-letter queue; no always-on worker. |
| **Auth** | **Amazon Cognito user pool** | See §5. |
| **ORM / migrations** | Drizzle ORM + `drizzle-kit` | Typed SQL, plain SQL migration files, works with the Neon serverless driver. |
| **Infrastructure as code** | **Terraform** (AWS + Neon providers), deployed by GitHub Actions | One tool for both AWS and Neon, with a reviewable plan before every change. Full layout and deployment flow in §3.1. |
| **Region** | AWS `ap-south-1` (Mumbai) for Lambda, API Gateway and Cognito. Neon in the closest region Neon offers (check its current list; Singapore if Mumbai isn't available). | Low latency for Indian warehouses. Confirm data residency with the client (§11). |
| **Monitoring** | CloudWatch alarms (5xx, Lambda errors/throttles, p95 latency) and structured logs for the API. The **desktop app reports its errors to `POST /client-errors`**, which writes them to CloudWatch Logs with app version, warehouse and device, with an alarm on spikes. **No third-party error tracker (e.g. Sentry) for now.** | CloudWatch only sees the AWS side. Without the client-error endpoint, crashes and sync failures on warehouse PCs would be invisible until someone phones. |
| **Repo layout** | `apps/api` (API + jobs Lambdas), `packages/shared` (zod contracts), `infra/` (Terraform); `apps/web` added in Phase 2. The desktop app stays at the repo root. Backend packages have **their own `package.json` and lockfile**, not root workspaces. | electron-builder ships the root `node_modules` into the installer; keeping backend dependencies separate keeps the warehouse installer small. The desktop will use `packages/shared` through a Vite alias. |

### 3.1 Infrastructure as code and deployment (Terraform)

All infrastructure is defined with **Terraform**: the AWS resources **and the Neon databases**. Nothing is created by hand in a console, except the one-time bootstrap and the SMTP password.

**Folder layout**

```
infra/
  bootstrap/                 applied once per AWS account, by hand: state bucket + GitHub OIDC role
  modules/
    neon/                    Neon project, database, role, pooled connection string → SSM
    stateful/                Cognito user pool + groups + desktop app client, S3 buckets
    api/                     api Lambda, HTTP API, JWT authorizer, routes, throttling, access logs, alarms
    jobs/                    jobs Lambda, EventBridge Scheduler schedules, SQS dead-letter queue, alarms
    monitoring/              SNS alarm topic (email), shared alarm helpers
  envs/
    dev/      main.tf  backend.tf  terraform.tfvars
    staging/  main.tf  backend.tf  terraform.tfvars
    prod/     main.tf  backend.tf  terraform.tfvars
  .terraform.lock.hcl         committed in each env (pins provider versions)
```

Each `envs/<stage>` folder is its own Terraform root with its own state. It calls the same modules with different sizes and settings. Separate folders are clearer and safer than Terraform workspaces, because you can't apply prod by forgetting to switch workspace.

**Providers** (pin major versions):
- `hashicorp/aws` for all AWS resources, region `ap-south-1`.
- `kislerdm/neon`, the community Neon provider listed in Neon's docs. Check the current release before starting.

**What each module creates**

| Module | Resources | Protection |
|---|---|---|
| **neon** | One **Neon project per environment** (`dispatch-dev`, `dispatch-staging`, `dispatch-prod`), database, app role. Writes the **pooled** connection string to SSM as a `SecureString` at `/dispatch/<stage>/neon-url`. | `prevent_destroy` on the prod project |
| **stateful** | `aws_cognito_user_pool` (email sign-in, admin-only sign-up, MFA settings), groups `operator` / `warehouse_admin` / `viewer` / `org_admin`, `desktop` app client (public, no secret, auth code + PKCE, loopback callback, refresh-token rotation and revocation), S3 buckets for exports and nightly `pg_dump` (versioned, encrypted, public access blocked, lifecycle rules) | `deletion_protection = "ACTIVE"` on the user pool, `prevent_destroy` on the pool and buckets |
| **api** | `aws_lambda_function` (Node 22, arm64), IAM role, `aws_apigatewayv2_api` (HTTP), `aws_apigatewayv2_authorizer` (JWT: Cognito issuer + client ids), routes and integration, stage with throttling and access logs, alarms (5xx, errors, throttles, p95) | Redeployed every release |
| **jobs** | `jobs` Lambda, `aws_scheduler_schedule` (nightly backup and rollups; report emails in Phase 2) with retries and an SQS dead-letter queue, DLQ alarm | Redeployed every release |
| **monitoring** | SNS topic + email subscription that all alarms publish to | |

Each Lambda gets its own IAM role, allowing only `ssm:GetParameter` on `/dispatch/<stage>/*`, its S3 prefix, CloudWatch Logs, and (jobs, Phase 2) SES send.

**Lambda code packaging.** Terraform doesn't build code. CI runs `esbuild` to bundle `apps/api` into `dist/api.zip` and `dist/jobs.zip`. Terraform uploads them with `filename` and `source_code_hash`, so a Lambda is only updated when its code actually changes.

**Secrets and state**

- **Neon connection string:** created by Terraform (neon module) and written straight into SSM `SecureString`. Nobody copies it by hand.
- **SMTP password:** set once per environment with the CLI, and Terraform only references the parameter name, so the password never enters Terraform state:
  ```bash
  aws ssm put-parameter --name /dispatch/prod/smtp-password --type SecureString --value '<password>'
  ```
- **Terraform state contains secrets** (the Neon connection string), so the state bucket must be protected:
  - **S3 backend** with **native S3 locking** (`use_lockfile = true`, Terraform 1.10+; no DynamoDB table needed).
  - Bucket versioned, encrypted with KMS, public access blocked.
  - Readable only by the GitHub Actions deploy roles and the admins.
  - One state file per environment (`dispatch/<stage>/terraform.tfstate`).

**One-time bootstrap (per AWS account)**

`infra/bootstrap` is applied once by an admin from their own machine. It creates:
- The state bucket.
- The GitHub **OIDC identity provider**.
- Two IAM roles that GitHub Actions can assume **only from this repository**: `deploy-nonprod` (dev/staging) and `deploy-prod` (prod, `main` branch and tags only).

After this step nobody needs long-lived AWS keys, and the old hard-coded keys from §2 stay deleted.

**Environments and accounts**

- **Recommended:** two AWS accounts in one AWS Organization: **non-prod** (`dev` + `staging`) and **prod**.
- **Minimum:** one account with every resource name prefixed by stage.
- Each environment has its **own Neon project**, so a bad migration in staging can't touch production data.

**Deployment flow (GitHub Actions)**

| Trigger | Steps |
|---|---|
| **Pull request** | typecheck, lint, tests → bundle Lambdas → `terraform fmt -check` + `terraform validate` → **Checkov** (or Trivy) infrastructure security scan → `terraform plan` for **staging**, posted as a PR comment → migration dry-run on a temporary Neon branch of the staging project (`neonctl branches create`, migrate, delete) |
| **Merge to `main`** | run DB migrations on staging → `terraform apply` **staging** → smoke test (`/health`, sign-in, create a test DC) |
| **Git tag `v*`** | `terraform plan` **prod** → **manual approval** (GitHub environment protection) on that exact plan → run DB migrations on prod → `terraform apply` the saved plan → smoke test |

**Rules for safe releases**

- **Apply only reviewed plans.** Prod applies the saved plan file that was approved, never a fresh one.
- **Watch for replacements.** Any plan line with `-/+` (destroy and recreate) on the user pool, buckets or Neon project blocks the release. `prevent_destroy` makes Terraform refuse anyway, but read the plan.
- **Migrations run before the Lambda update** and must be backward compatible (add columns first, remove later). The old Lambda and older desktop installs keep working during a release.
- **Drift check:** a weekly CI job runs `terraform plan -detailed-exitcode` per environment and alerts if anything was changed by hand.
- **Rollback:** re-apply the previous tag (code and config). For data, use Neon point-in-time restore into a branch, then copy the needed rows back.

**Desktop releases** stay as they are: `electron-builder` → GitHub Releases. Each build embeds the non-secret API URL and Cognito client id for its environment, read from Terraform outputs.

---

## 4. Data model (Neon Postgres)

Every business row carries `warehouse_id`. That is what makes Phase 2's consolidated reporting a simple `GROUP BY`, and what lets the API keep each warehouse to its own data.

```sql
warehouses        (id uuid pk, code text unique,          -- 'FWH', 'CHK' … appears in DC numbers
                   name text, address text, timezone text default 'Asia/Kolkata', active bool)

users             (id uuid pk, cognito_sub text unique,   -- Cognito 'sub' claim
                   name text, email text, active bool, created_at timestamptz)
user_warehouses   (user_id uuid, warehouse_id uuid, primary key (user_id, warehouse_id))
                   -- which warehouse(s) an operator / warehouse admin belongs to.
                   -- org_admin and viewer roles see all warehouses.

devices           (id uuid pk, warehouse_id uuid, name text, app_version text,
                   last_seen_at timestamptz, revoked_at timestamptz)

dispatches        (id uuid pk,                    -- UUIDv7, generated on the PC
                   warehouse_id uuid not null references warehouses,
                   dc_no text not null,
                   dispatched_at timestamptz not null,   -- replaces free-text `date`
                   vehicle_no text, vehicle_size text, supervisor text,
                   consignee_address text, total_pallets int, total_parts int,
                   particular text, scanning_by text, verify_by text, transaction_type text,
                   is_empty_pallets bool default false,
                   status text check (status in ('loading','ready','completed')),
                   created_by uuid references users, device_id uuid references devices,
                   created_at timestamptz, updated_at timestamptz,
                   version int not null default 1, deleted_at timestamptz,
                   unique (warehouse_id, dc_no))

dispatch_items    (id uuid pk, dispatch_id uuid references dispatches on delete cascade,
                   pull_list_no text, id_number text, kit_type text, workcell text, parts int,
                   verified bool default false,         -- replaces the '_pending' suffix
                   verified_at timestamptz, verified_by uuid)

dc_counters       (warehouse_id uuid, day date, last_seq int, primary key (warehouse_id, day))
dc_reservations   (id uuid pk, warehouse_id uuid, device_id uuid, day date,
                   from_seq int, to_seq int, used_upto int, created_at timestamptz)

pull_list_master  (warehouse_id uuid, pull_list_no text, id_number text, kit_type text,
                   workcell text, parts int, barcode text, imported_at timestamptz,
                   primary key (warehouse_id, pull_list_no))

lookup_values     (id uuid pk, warehouse_id uuid, kind text check (kind in
                   ('consignee','supervisor','scanner','verifier','vehicle','vehicle_size')),
                   value text, is_default bool, sort int, active bool)
                   -- replaces the newline-separated lists in settings.json

audit_logs        (id bigserial, warehouse_id uuid, user_id uuid, device_id uuid,
                   action text, entity text, entity_id uuid, diff jsonb, created_at timestamptz)
```

**Indexes:** `dispatches (warehouse_id, dispatched_at desc)`, `(warehouse_id, status)`, `(vehicle_no)`, `(supervisor)`; `dispatch_items (pull_list_no)`, `(dispatch_id)`.

**Changes from the SQLite schema:**
- `date` text becomes `dispatched_at timestamptz`.
- The `_pending` suffix becomes `verified`.
- Dropdown lists in `settings.json` become `lookup_values` rows.
- Integer ids become UUIDs, so PCs can create rows offline without collisions.
- Deletes are soft (`deleted_at`).
- A `version` column is added for safe sync.

---

## 5. Authentication and authorization (Cognito)

### User pool setup

- **One user pool** per environment. Users sign in with **email + password**. Self sign-up is **off**: admins invite users.
- **Groups map to roles:** `operator`, `warehouse_admin`, `viewer`, `org_admin`. The `cognito:groups` claim arrives in every token.
- **Warehouse membership lives in Postgres** (`user_warehouses`, keyed by the Cognito `sub`), not in token claims. That avoids needing Cognito's paid feature plan for access-token customization. It also means moving an operator to another warehouse takes effect immediately without re-login.
- **MFA:** optional for operators (shared floor PCs make TOTP awkward), **required** for `warehouse_admin`, `viewer` and `org_admin`.
- **Password policy** of at least 12 characters, plus Cognito threat protection (compromised-credential blocking) if the chosen feature plan includes it.

### App clients

| Client | Type | Flow |
|---|---|---|
| `desktop` | **Public** (no client secret) | **Authorization code + PKCE** through Cognito managed login. The app opens the system browser and receives the code on a loopback redirect `http://127.0.0.1:<port>/callback`. |
| `web` (Phase 2) | Confidential (server-side Next.js) | Authorization code + PKCE; tokens kept in httpOnly cookies on the server. |

Both clients have **refresh-token rotation and token revocation enabled**, with short access-token lifetimes (e.g. 30–60 min).

**Desktop token storage:** keep the refresh token encrypted with Electron `safeStorage` (Windows DPAPI) and the access token in memory only. Never store tokens in renderer `localStorage`.

**Shared floor PCs:** add a quick "Switch operator" action that signs out (revokes the refresh token) and returns to the login screen. Every dispatch records `created_by` from the token, so you get real accountability instead of "Operator".

### Enforcement on every request

1. **API Gateway JWT authorizer** checks signature, `iss` (`https://cognito-idp.ap-south-1.amazonaws.com/<poolId>`), audience (the `desktop` and `web` client ids) and expiry. Invalid tokens never reach Lambda.
2. **The `api` Lambda** maps `sub` → `users` row and `cognito:groups` → role, loads the user's warehouse ids, and **adds `warehouse_id = ANY($allowed)` to every query**. Writes are rejected unless the target warehouse is in that list.
3. **Role rules:**
   - `operator`: create and edit dispatches in their warehouse.
   - `warehouse_admin`: everything an operator can do, plus lookups, masters, deleting dispatches, and users of their warehouse.
   - `viewer`: read-only across all warehouses.
   - `org_admin`: everything, everywhere.
4. Automated tests prove an operator of warehouse A gets a 403/404 for any warehouse B id.

---

## 6. The centralized DC system (Phase 1 core)

### DC number format

`DC-<WH>-<YYMMDD>-<NNN>`, e.g. `DC-FWH-261109-001`. The warehouse code makes it unique across warehouses, and the challan shows where it came from. Postgres enforces `unique (warehouse_id, dc_no)` as the final guard.

### Issuing numbers

**Online (normal path).** Creating a dispatch calls `POST /dispatches`. The Lambda allocates the next number atomically:

```sql
INSERT INTO dc_counters (warehouse_id, day, last_seq) VALUES ($1, $2, 1)
ON CONFLICT (warehouse_id, day) DO UPDATE SET last_seq = dc_counters.last_seq + 1
RETURNING last_seq;
```

This needs no locks in application code and is correct with any number of PCs.

**Offline (fallback).** While online, each PC keeps a small **reserved block** for today (e.g. 10 numbers, topped up when fewer than 3 remain), recorded in `dc_reservations`. When the internet is down, the PC uses its reserved numbers, so challans can still be printed with a final DC number. Unused reserved numbers become **visible gaps** in the sequence, listed in an audit report. The client must accept this (§11). If gaps are not acceptable, the alternative is to block DC creation while offline.

### Sync (offline-first)

1. The local SQLite stays as this warehouse's working cache: open dispatches, recent history, lookups, masters.
2. Every local write also appends to an **outbox** (`op_id`, entity, id, payload, `base_version`).
3. A background loop **pushes** the outbox (`POST /sync/push`). The server applies each op in a transaction and is **idempotent on `op_id`**, so retries are harmless. It then **pulls** changes since a cursor (`GET /sync/pull?since=`): other PCs' dispatches in the same warehouse, lookup and master changes.
4. **Conflicts:** if `base_version` ≠ server `version`, the op is rejected and the UI shows "Changed on another PC — reload". Real conflicts are rare because each dispatch is worked by one loading bay.
5. **Server-side rules** (not just UI):
   - Completed DCs are editable only within the existing "last 5 completed" window.
   - Deletes require `warehouse_admin`.
   - Status can only move loading → ready → completed, unless an admin reverts it.
6. The header shows sync state next to the existing database chip: *Synced*, *3 changes waiting*, or *Offline since 10:42*.

### What changes in the desktop app (Phase 1)

| Area | Change |
|---|---|
| `electron/ipc/database.ts` | Keep SQLite as the cache. Add the outbox and sync loop. Replace `generateDCNumber` with the API allocation and reserved-block fallback. |
| New `electron/auth.ts` | Cognito login (system browser + PKCE + loopback), token refresh, `safeStorage`. Adds an `Authorization` header to API calls from the main process. |
| `electron/ipc/backup.ts` | **Delete S3 upload/restore** (Neon is now the backup). Keep a local "export SQLite file" button as a safety net. |
| `electron/ipc/settings.ts` | Dropdown lists come from `lookup_values` (synced). Only printer names and local paths stay in `settings.json`. |
| `UnlockModal`, `ReportsUnlockGate` | Removed. Screens are shown or hidden by Cognito role. |
| Printing (`ipc/printer.ts`) | Unchanged, apart from the new DC format on challans and barcodes. |
| Email (`ipc/email.ts`) | Unchanged in Phase 1 (SMTP password rotated). Moves to the server in Phase 2. |

### API surface (Phase 1)

```
POST   /devices/register            bind this PC to a warehouse (warehouse_admin)
GET    /me                          user, role, warehouses
POST   /dispatches                  create + allocate DC number
PATCH  /dispatches/:id              edit (version-checked)
POST   /dispatches/:id/status       loading → ready → completed
DELETE /dispatches/:id              soft delete (warehouse_admin)
GET    /dispatches                  list/search (warehouse-scoped, paginated)
GET    /dispatches/:id              with items
POST   /dc/reserve                  top up offline DC block
POST   /sync/push   GET /sync/pull  outbox / changes
GET    /lookups     PUT /lookups    dropdown lists (PUT: warehouse_admin)
POST   /masters/import              pull-list master CSV rows (warehouse_admin)
GET    /masters/:pullListNo
GET    /reports/:type               day/month/vehicle/supervisor, own warehouse(s)
POST   /client-errors               desktop error reports → CloudWatch Logs
```

### Migrating existing data

For each warehouse:

1. Create the `warehouses` row and code.
2. Run a one-off import script against that warehouse's `warehouse.db`. It maps integer ids to UUIDs, converts `date` to `dispatched_at` using the warehouse timezone, turns `_pending` into `verified = false`, and loads `settings.json` lists into `lookup_values`.
3. **Keep historical DC numbers unchanged** (`DC-260901-002`); only new DCs use the warehouse-coded format. If two warehouses' old numbers collide, the `(warehouse_id, dc_no)` uniqueness already separates them.
4. Seed `dc_counters` so today's sequence continues after the highest imported number.
5. **Reconcile:** compare per-day counts and totals (dispatches, items, parts, pallets) between SQLite and Neon, and get sign-off from the warehouse.

---

## 7. Phase 2: Next.js management dashboard

Built after Phase 1 is live and stable. The central data already exists by then, so this phase is mostly UI and reporting.

- **App:** Next.js (App Router, TypeScript) in `apps/web`. It reuses the design-system CSS and `components/ui.tsx` from `packages/shared`, so it looks like the desktop app.
- **Hosting:** AWS Amplify Hosting (supports Next.js server rendering, custom domain, preview branches). OpenNext on Lambda is the alternative if more control is needed.
- **Auth:** the Cognito `web` client (confidential, PKCE, httpOnly cookies), with MFA required. Next.js server components call the same API Gateway API with the user's access token. There is **no direct database access from Next.js**, so all permission rules stay in one place.
- **Pages:**
  1. Overview with stat cards summed across warehouses, a warehouse filter and a date range.
  2. Warehouse comparison: dispatches, pallets, parts, utilization %, per warehouse.
  3. Trends: per day/week/month, combined or per warehouse.
  4. Fleet utilization across warehouses.
  5. Dispatch search across all warehouses (read-only detail, challan PDF download).
  6. Consolidated reports with Excel/PDF export generated by a Lambda into S3, downloaded via a short-lived pre-signed URL.
  7. Admin: warehouses, users, roles (via Cognito admin APIs), devices, report recipients.
- **Report emails move to the server:** EventBridge Scheduler → `jobs` Lambda builds the daily and weekly utilization emails per warehouse and consolidated, then sends them via Amazon SES (or the existing SMTP provider, with credentials in SSM Parameter Store). **SMTP code is removed from the desktop.**
- **Performance:** start with indexed queries. Add a `daily_warehouse_stats` rollup table (refreshed on each sync and nightly by `jobs`) when the dashboards need it.

---

## 8. Phases

Effort figures are rough estimates for one developer; re-estimate after Phase 0.

| Phase | Scope | Exit criteria | Rough effort |
|---|---|---|---|
| **0. Security & groundwork** | §2 fixes. Monorepo restructure. `packages/shared`. Terraform bootstrap (state bucket, GitHub OIDC roles). Modules (§3.1) applied to `dev`, including its Neon project. SMTP parameter set. GitHub Actions with OIDC running plan/apply for `staging`. | Old keys revoked. Hello-world API returns `/me` for a Cognito user. | ~1–1.5 weeks |
| **1a. Auth + schema + API** | Drizzle schema (§4), Cognito groups and roles (§5), `api` Lambda with the dispatch, lookup and master endpoints, warehouse scoping + tests. | API passes integration tests on `staging`, including cross-warehouse denial. | ~2–3 weeks |
| **1b. Desktop on the central DC system** | Desktop login, central DC allocation + reserved blocks, outbox sync, lookups from server, S3 and unlock passwords removed. | A dispatch created on PC 1 appears on PC 2 in the same warehouse. DC numbers never collide. Works through an internet outage. | ~3 weeks |
| **1c. Migration & pilot** | Import scripts, reconciliation, pilot in one warehouse (2 weeks), then roll out warehouse by warehouse. | All warehouses live, histories reconciled. | ~1 week + pilot |
| **2. Management web (Next.js)** | §7: dashboard, consolidated reports and exports, admin pages, server-side scheduled emails, rollups. | Management logs in with MFA and sees consolidated numbers matching each warehouse. No SMTP code left in the desktop. | ~4–5 weeks |
| **3. Hardening** | Load test, restore drill, alarms tuned, runbooks, minimum app version enforcement. | §9 checklist green. | ~1–2 weeks |

---

## 9. Production-readiness checklist

**Security**
- [ ] No secrets in the installer or the repo. Server secrets in SSM Parameter Store (`SecureString`).
- [ ] Every route behind the Cognito JWT authorizer (only health is public). Warehouse scoping enforced in the API, with tests.
- [ ] Cognito: no client secret on the desktop client, PKCE, refresh-token rotation and revocation on, MFA for admin and management roles.
- [ ] Least-privilege IAM role per Lambda (`api`: `ssm:GetParameter` on its own parameter path + S3 exports prefix; `jobs`: plus SES send).
- [ ] API Gateway throttling (per-route and default). Request bodies validated with shared zod schemas. Consider AWS WAF on the API for Phase 2.
- [ ] Audit log for create, edit, delete, status change and sign-in.

**Data safety**
- [ ] Neon point-in-time restore on a paid plan (check the retention window).
- [ ] Nightly `pg_dump` by the `jobs` Lambda to a versioned S3 bucket with a lifecycle rule.
- [ ] **A tested restore**: once a month, restore into a Neon branch and verify counts.
- [ ] Soft deletes for dispatches; hard deletes admin-only and audited.
- [ ] Migrations run in CI against the Neon staging project (and a temporary branch of it on every PR) before production.

**Reliability**
- [ ] Desktop fully usable offline. Outbox survives restarts. Sync is idempotent with exponential backoff.
- [ ] Reserved DC blocks topped up automatically; gap report available.
- [ ] Lambda timeouts and memory right-sized. Alarms on errors, throttles and p95 latency.
- [ ] Alert if a registered device hasn't synced in more than 30 minutes during shift hours.
- [ ] EventBridge Scheduler jobs have retries and a dead-letter queue, with an alarm on the DLQ.

**Operations**
- [ ] `dev` → `staging` → `prod`: a separate Terraform root and state file, Cognito pool and Neon project for each.
- [ ] CI: typecheck, lint, tests, `terraform plan` + Checkov scan, migration dry-run on every PR. Prod applies only the approved plan, on tag.
- [ ] Terraform state bucket versioned, KMS-encrypted, access limited to deploy roles and admins.
- [ ] Desktop errors reported to `POST /client-errors` → CloudWatch Logs, with an alarm on error spikes. Structured JSON logs with request id, warehouse id and app version.
- [ ] Minimum supported desktop version enforced by the API.
- [ ] Runbooks: warehouse not syncing, restore a deleted dispatch, revoke a device/user, onboard a new warehouse, rotate secrets.

**Policy**
- [ ] Update `docs/PRIVACY_POLICY.md` and `docs/SECURITY_POLICY.md`, which describe an offline-only system today.

---

## 10. Running costs to budget for

Check current pricing before committing. The scale here (a handful of warehouses, hundreds of dispatches a day) is small:

- **Neon:** a paid plan for production (PITR retention, no auto-suspend delay during shifts).
- **Lambda + API Gateway HTTP API:** pay per request. Likely low at this volume.
- **Cognito:** priced per monthly active user, with a free allowance. Threat protection and access-token customization may need a higher feature plan.
- **SSM Parameter Store:** free (standard parameters). **CloudWatch, S3, EventBridge Scheduler:** small.
- **Phase 2:** Amplify Hosting for Next.js, plus SES for email.

---

## 11. Decisions needed from the client

1. **Offline DC numbers:** are occasional gaps in the DC sequence acceptable (reserved blocks), or must DC creation require internet?
2. **DC format:** is `DC-FWH-261109-001` acceptable on printed challans? What code should each warehouse use?
3. **Operator logins:** a personal account per operator (recommended, for accountability) or one shared account per warehouse PC?
4. **Data residency:** must data stay in India? This decides the Neon region.
5. **Management users (Phase 2):** who are they, and do they see all warehouses or a region?
6. **History:** migrate all existing data per warehouse, or from a cut-off date?
