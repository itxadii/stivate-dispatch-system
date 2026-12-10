# Central DC system API

The HTTP API that every warehouse PC (and, in Phase 2, the management web app) uses.
Code: [`apps/api`](../apps/api). Shared request schemas: [`packages/shared`](../packages/shared).

---

## 1. Overview

- **Runtime:** one Lambda (Node 22) behind API Gateway HTTP API. The same app runs locally (`npm run dev`) and in tests.
- **Framework:** Hono. Validation with zod schemas shared with the desktop app.
- **Database:** Neon Postgres through Drizzle ORM. Schema in `src/db/schema.ts`, migrations in `migrations/`.
- **Auth:** Cognito access token in `Authorization: Bearer <token>`. API Gateway verifies it before Lambda runs. The API maps the token's Cognito group to a role and the user to warehouses.

### Code map

| Path | What it is |
|---|---|
| `src/app.ts` | All routes. Builds the app from injectable `openDb` and `getClaims`. |
| `src/auth.ts` | Claims → role, user auto-provisioning, permission checks |
| `src/services/dc.ts` | Central DC numbering and offline reservations |
| `src/services/dispatches.ts` | Dispatch rules: create, edit, status, delete, list |
| `src/services/sync.ts` | Offline sync: push (idempotent ops) and pull (changes since cursor) |
| `src/services/lookups.ts` | Dropdown lists |
| `src/services/misc.ts` | Masters, reports, devices, warehouses, users |
| `src/lambda.ts`, `src/lambda-claims.ts` | Lambda entry; reads claims from the API Gateway event |
| `src/jobs.ts` | Scheduled jobs Lambda (nightly backup to S3) |
| `scripts/` | `dev-server.ts`, `migrate.ts`, `admin.ts` |
| `test/` | Tests against real Postgres (PGlite) |

---

## 2. Roles and access

| Role (Cognito group) | Warehouses | Can |
|---|---|---|
| `operator` | assigned only | read; create/edit dispatches that aren't completed; mark ready; reserve DC numbers; sync |
| `shift_lead` | assigned only | everything an operator can, plus complete and delete dispatches, and edit the last 5 completed ones |
| `warehouse_admin` | assigned only | everything a shift lead can, plus edit any completed dispatch, move a status backwards, edit lookups, import masters, register/revoke PCs |
| `viewer` | all | read only |
| `org_admin` | all | everything, plus create warehouses and assign users |

- **First sign-in auto-creates the user** with no warehouses. Until an admin assigns warehouses they can sign in but see nothing.
- **Other warehouses' data returns 404, not 403**, so its existence isn't revealed.
- **The highest-ranked group wins** if a user is in several.

---

## 3. Endpoints

All bodies are JSON. Times are ISO-8601 with offset. Ids are UUIDs.

| Method & path | Who | Purpose |
|---|---|---|
| `GET /health` | public | Liveness: `{ ok, version }` |
| `GET /me` | any | User, role, accessible warehouses |
| `GET /warehouses` | any | Accessible warehouses |
| `GET /dispatches?warehouseId&status&q&from&to&limit&offset` | any | List (scoped). `status` comma-separated; `q` searches DC, vehicle, supervisor, address, pull list; `from`/`to` are warehouse-local dates. Each item includes `itemCount`, `verifiedCount`. |
| `GET /dispatches/:id` | any | One dispatch with items and `workcellPallets` |
| `POST /dispatches` | write | Create; the server assigns the DC number (see §4). Optional `workcellPallets: [{ workcell, pallets }]`; when every workcell on the truck is counted, `totalPallets` is their sum. |
| `PATCH /dispatches/:id` | write | Replace fields + items. Needs `baseVersion`. Leaving out `workcellPallets` keeps the saved counts. |
| `POST /dispatches/:id/status` | write | `{ baseVersion, status }`. Ready and completed need 1 or more pallets for every workcell (`WORKCELL_PALLETS_MISSING`, `details.missing`). |
| `DELETE /dispatches/:id?baseVersion=` | shift lead | Soft delete |
| `POST /dc/reserve` | write | `{ warehouseId, deviceId, count }` → numbers for offline use |
| `POST /sync/push` | write | `{ deviceId, ops[] }` → per-op results |
| `GET /sync/pull?warehouseId&since&limit` | any | Changes after a cursor |
| `GET /lookups?warehouseId` | any | Active dropdown values grouped by kind |
| `PUT /lookups` | admin | `{ warehouseId, kind, values[] }` replaces one list |
| `POST /masters/import` | admin | `{ warehouseId, rows[] }` upsert pull-list master (≤ 5000 rows per call) |
| `GET /masters/:pullListNo?warehouseId` | any | One master row |
| `GET /reports/:type?warehouseId&from&to` | any | `type` = `daily`, `monthly`, `vehicle`, `supervisor`, `warehouse`. `warehouseId` comma-separated; omit for all permitted. |
| `POST /devices/register` | admin | `{ warehouseId, name, appVersion? }` → device id |
| `POST /devices/:id/revoke` | admin | Stop a PC from syncing |
| `POST /admin/warehouses` | org_admin | Create a warehouse |
| `PUT /admin/users` | org_admin | Link a Cognito user to warehouses |
| `POST /client-errors` | any | Desktop error report → CloudWatch (alarm on spikes) |

### Errors
Every error has the same shape:
```json
{ "error": { "code": "VERSION_CONFLICT", "message": "This dispatch was changed on another PC. Reload it and try again.", "details": { "currentVersion": 3 } } }
```

| Status | Codes |
|---|---|
| 400 | `VALIDATION_FAILED` (with `details.fieldErrors`), `INVALID_JSON` |
| 401 | `UNAUTHENTICATED` |
| 403 | `FORBIDDEN`, `DEVICE_REVOKED` |
| 404 | `NOT_FOUND` |
| 409 | `VERSION_CONFLICT`, `DISPATCH_LOCKED`, `INVALID_STATUS_CHANGE`, `WORKCELL_PALLETS_MISSING`, `DC_ALREADY_USED`, `CODE_TAKEN`, `ID_CONFLICT`, `CONFLICT` |
| 422 | `INVALID_DC_NO`, `DC_NOT_RESERVED`, `DEVICE_REQUIRED` |
| 500 | `INTERNAL` (details only in the logs, never in the response) |

---

## 4. DC numbers

Format **`DC-<WH>-<YYMMDD>-<NNN>`**, e.g. `DC-FWH-261109-001`.
- `<WH>` is the warehouse code.
- The date is the dispatch's date **in the warehouse's timezone**.
- `<NNN>` restarts at 001 each day per warehouse and grows past 999 if needed.

**Online:** `POST /dispatches` without `reservedDcNo`. The server takes the next number with one
atomic upsert on `dc_counters`, inside a per-warehouse advisory lock. Tests prove 8 parallel
creates get 8 distinct, consecutive numbers.

**Offline:**
1. While online, the PC calls `POST /dc/reserve` (e.g. 10 numbers) and stores them.
2. Offline, it prints challans with those numbers and queues `dispatch.create` ops with `deviceId` + `reservedDcNo`.
3. On sync, the server accepts a number only if **that device** reserved it and it isn't used yet (`DC_NOT_RESERVED`, `DC_ALREADY_USED` otherwise).

Reserved numbers that are never used leave gaps in the sequence. Whether the client accepts
gaps is an open decision (plan §11).

---

## 5. Sync protocol (for the desktop app, Phase 1b)

The desktop keeps SQLite as a local cache and an **outbox** of operations.

### Push
```
POST /sync/push
{ "deviceId": "…", "ops": [
  { "opId": "<uuid>", "type": "dispatch.create", "payload": { …createDispatchInput } },
  { "opId": "<uuid>", "type": "dispatch.update", "dispatchId": "…", "payload": { "baseVersion": 2, … } },
  { "opId": "<uuid>", "type": "dispatch.status", "dispatchId": "…", "payload": { "baseVersion": 3, "status": "ready" } },
  { "opId": "<uuid>", "type": "dispatch.delete", "dispatchId": "…", "payload": { "baseVersion": 4 } }
]}
→ { "results": [ { "opId": "…", "status": "applied", "dispatch": { "id", "dcNo", "version", "changeSeq" } },
                 { "opId": "…", "status": "rejected", "code": "VERSION_CONFLICT", "message": "…" } ] }
```
- **At most 100 ops per call, applied in order.** Each op runs in its own transaction.
- **Idempotent on `opId`.** Re-sending an op returns its original result, so retry freely after a timeout.
- **A rejected op doesn't block later ones.** On `VERSION_CONFLICT`, pull, show the user the current version, and queue a new op with a new `opId`.
- **Generate the dispatch `id` and item `id`s on the PC** (UUID) when the dispatch is created, so creates are idempotent too.

### Pull
```
GET /sync/pull?warehouseId=…&since=<cursor>&limit=200
→ { "dispatches": [ … with items; deleted ones have deletedAt and no items ],
    "lookups":    [ … inactive ones mean "remove from dropdown" ],
    "nextCursor": 1234, "hasMore": false }
```
- **Start with `since=0`.** Store `nextCursor` and call again while `hasMore` is true.
- **Upsert rows by `id`.** Keep the higher `version` when both copies exist.
- **Ordering is reliable.** The cursor is a database sequence, and writes are serialised per warehouse, so a change is never skipped.

---

## 6. Developing

```bash
cd packages/shared && npm install
cd ../../apps/api && npm install

npm run dev          # API on http://localhost:8787 against the Neon dev branch (.env.dev.local)
npm run dev:memory   # same API with in-memory Postgres (no Neon needed)
npm run db:migrate   # migrate the Neon dev branch (direct endpoint)
npm run db:migrate:production   # migrate the Neon production branch (direct endpoint)
npm run smoke:dev    # end-to-end check of the deployed AWS dev environment
npm run smoke:staging   # same for staging (Neon staging branch)
npm run db:migrate:staging   # migrate the Neon staging branch
npm test             # 26 tests against real Postgres (PGlite)
npm run typecheck
npm run build        # dist/api/index.mjs, dist/jobs/index.mjs
```

There's no API Gateway locally, so pass the claims to act as in a header:
```bash
C='{"sub":"me","email":"me@x.com","cognito:groups":"[org_admin]"}'
curl -X POST localhost:8787/admin/warehouses -H "x-dev-claims: $C" -H 'content-type: application/json' -d '{"code":"FWH","name":"Forward"}'
curl localhost:8787/me -H "x-dev-claims: $C"
```
The `x-dev-claims` header exists **only** in the local dev server and tests. In AWS, claims come
exclusively from the API Gateway JWT authorizer.

To run against a real Neon dev database: `DATABASE_URL=<pooled url> npm run dev`.

### Changing the database
1. Edit `src/db/schema.ts`.
2. `npm run db:generate -- --name <what-changed>` writes a new SQL file in `migrations/`. Review it.
3. `npm test` applies all migrations to a fresh database.
4. Keep it backward compatible (see INFRASTRUCTURE.md §4).
