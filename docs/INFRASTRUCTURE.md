# Infrastructure

How the central DC system's cloud infrastructure is organised, how to set up a new
AWS account, and how changes reach staging and production.

Everything lives in [`infra/`](../infra) and is written in **Terraform** (AWS and Neon providers).
The plan behind these choices is in [MULTI_WAREHOUSE_ONLINE_PLAN.md](MULTI_WAREHOUSE_ONLINE_PLAN.md).

---

## 1. Layout

```
infra/
  bootstrap/              once per AWS account, applied by hand
  modules/
    platform/             composes everything below for one environment
    neon/                 Neon project → connection strings in SSM
    stateful/             Cognito (pool, groups, desktop client, login page) + S3 data bucket
    api/                  api Lambda + HTTP API + JWT authorizer + alarms
    jobs/                 jobs Lambda + EventBridge Scheduler + dead-letter queue + alarms
    lambda-function/      reusable: Node 22 Lambda, its IAM role, its log group
    monitoring/           SNS alarm topic + email subscriptions
  envs/
    dev/ staging/ prod/   each a separate Terraform root and state file
    backend.hcl.example   state bucket settings (copy to backend.hcl locally)
```

### How the modules fit together

```
envs/<stage>/main.tf
   └── module "platform"
          ├── monitoring  ──────────────► alarm topic ─┐
          ├── neon        ──► SSM /dispatch/<stage>/neon-url (pooled), neon-url-direct
          ├── stateful    ──► Cognito pool, groups, desktop client, S3 bucket
          ├── api ── lambda-function      reads neon-url, Cognito issuer/client → JWT authorizer ─┤
          └── jobs ── lambda-function     reads neon-url, writes s3://…/backups/              ─┘ alarms
```

Each environment folder holds only settings (`terraform.tfvars`, sizes in `main.tf`). All
logic is in the modules, so dev, staging and prod are built from identical code.

### What each module creates

| Module | Resources | Notes |
|---|---|---|
| `neon` | `neon_project` (branch `main`, database `dispatch`, role `dispatch_app`), two `SecureString` SSM parameters | `prevent_destroy`. Autoscaling 0.25–1 CU, suspends when idle. |
| `stateful` | Cognito user pool (Essentials tier, email sign-in, admin-only sign-up, optional TOTP), 4 groups, managed-login domain, `desktop` app client (public, PKCE, `http://localhost:47100/callback`, refresh-token rotation), S3 bucket (versioned, encrypted, TLS-only, lifecycle) | `prevent_destroy` on the pool. Deletion protection on in prod. **Never rename resources here** (rename = replace = all users deleted). |
| `api` | `api` Lambda, HTTP API, JWT authorizer, `GET /health` (public) + `$default` (JWT) routes, stage throttling, access logs, 5 alarms, client-error metric filter | Lambda reads only `/dispatch/<stage>/*` parameters. |
| `jobs` | `jobs` Lambda, one Scheduler schedule per job (nightly `backup` at 03:00 IST), SQS dead-letter queue, 2 alarms | Lambda can write only `backups/*` in the data bucket. |
| `lambda-function` | Lambda (Node 22, arm64), IAM role + inline least-privilege policy, log group (30-day retention), zip of the bundled code | Code is zipped from `apps/api/dist/<name>`; Lambda only updates when the bundle changes. |
| `monitoring` | SNS topic (encrypted) + email subscriptions | Each recipient must confirm the AWS email once. |

### Per-environment sizing

| | dev | staging | prod |
|---|---|---|---|
| Neon compute | 0.25–0.5 CU | 0.25–0.5 CU | 0.25–1 CU |
| Neon restore window | 6 h | 1 day | 7 days (check your Neon plan allows it) |
| API Lambda max concurrency | 5 | 10 | 20 |
| API throttle (req/s, burst) | 20 / 40 | 20 / 40 | 50 / 100 |
| Cognito deletion protection | off | off | **on** |
| S3 `force_destroy` | on | on | off |

---

## 2. Secrets

| Secret | Where it lives | Who creates it |
|---|---|---|
| Neon connection strings | SSM `/dispatch/<stage>/neon-url` (pooled, app) and `/neon-url-direct` (migrations) | Terraform (`neon` module) |
| SMTP password (Phase 2 emails) | SSM `/dispatch/<stage>/smtp-password` | **You, by hand** (kept out of Terraform state) |
| Neon API key | GitHub environment secret `NEON_API_KEY` | You |
| AWS credentials for CI | none: GitHub OIDC assumes a role | `bootstrap` |

```bash
aws ssm put-parameter --name /dispatch/prod/smtp-password --type SecureString --value '<password>'
```

**Terraform state contains the Neon connection strings.** The state bucket is KMS-encrypted,
versioned and private. Only the deploy/plan roles and admins should be able to read it.

---

## 3. First-time setup

Do this once per AWS account (non-prod account for dev + staging, prod account for prod).

### 3.1 Prerequisites
- Terraform ≥ 1.10 (developed with 1.16), Node 22, AWS CLI v2.
- Admin access to the AWS account (for the bootstrap only).
- A Neon account and an **API key** (Neon console → Account → API keys).
- Before going further, rotate the old hard-coded AWS key and SMTP password (plan §2).

### 3.2 Bootstrap the account
```bash
cd infra/bootstrap
terraform init
terraform apply -var 'environments=["dev","staging"]'   # non-prod account
# or, in the prod account:
terraform apply -var 'environments=["prod"]'
```
Note the outputs: `state_bucket`, `deploy_role_arns`, `plan_role_arn`.
Keep `infra/bootstrap/terraform.tfstate` somewhere safe (it is git-ignored).

### 3.3 Configure GitHub
Repository → Settings → Environments. Create these environments:

| Environment | Protection | Variables | Secrets |
|---|---|---|---|
| `staging-plan` | none | `AWS_PLAN_ROLE_ARN`, `TF_STATE_BUCKET`, `NEON_STAGING_PROJECT_ID` | `NEON_API_KEY` |
| `staging` | none | `AWS_DEPLOY_ROLE_ARN`, `TF_STATE_BUCKET` | `NEON_API_KEY` |
| `prod-plan` | none | `AWS_PLAN_ROLE_ARN`, `TF_STATE_BUCKET` (prod account) | `NEON_API_KEY` |
| `prod` | **Required reviewers**, deployment branches: tags `v*` | `AWS_DEPLOY_ROLE_ARN`, `TF_STATE_BUCKET` (prod account) | `NEON_API_KEY` |

### 3.4 Settings to fill in
In each `infra/envs/<stage>/terraform.tfvars`:
- `cognito_domain_prefix`: must be globally unique across AWS.
- `alarm_emails`: who gets paged.
- `neon_region_id`: the closest Neon region. The default is `aws-ap-southeast-1` (Singapore); confirm against Neon's current list and the client's data-residency answer.

### 3.5 First deploy (dev, from your machine)
```bash
# 1. build the Lambdas
cd apps/api && npm ci && (cd ../../packages/shared && npm ci) && npm run build && cd ../..

# 2. state backend
cp infra/envs/backend.hcl.example infra/envs/backend.hcl   # fill in bucket name

# 3. apply
cd infra/envs/dev
export NEON_API_KEY=...            # never commit this
terraform init -backend-config=../backend.hcl
terraform apply

# 4. migrate the new database
export DATABASE_URL="$(aws ssm get-parameter --name /dispatch/dev/neon-url-direct --with-decryption --query Parameter.Value --output text)"
npm run db:migrate --prefix ../../../apps/api
```
Staging and prod are then deployed by GitHub Actions (§4), not by hand.

### 3.6 Create the first users
Users are invited by an admin; there is no self sign-up.
```bash
POOL=$(terraform output -raw cognito_user_pool_id)
aws cognito-idp admin-create-user --user-pool-id $POOL --username boss@i3pl.com \
  --user-attributes Name=email,Value=boss@i3pl.com Name=email_verified,Value=true
aws cognito-idp admin-add-user-to-group --user-pool-id $POOL --username boss@i3pl.com --group-name org_admin
```
Cognito emails a temporary password. The **role** comes from the Cognito group
(`operator`, `warehouse_admin`, `viewer`, `org_admin`).

Warehouses and warehouse membership live in the database. Until the Phase 2 admin
pages exist, use the admin CLI (direct database connection):
```bash
cd apps/api
export DATABASE_URL="$(aws ssm get-parameter --name /dispatch/dev/neon-url-direct --with-decryption --query Parameter.Value --output text)"
npm run admin -- warehouse:create FWH "Forward warehouse"
npm run admin -- user:assign <cognito-sub> op1@i3pl.com "Operator One" FWH
npm run admin -- user:list
```
Find a user's `sub` with `aws cognito-idp admin-get-user --user-pool-id $POOL --username op1@i3pl.com`.

---

## 4. How changes are deployed

Workflows live in [`.github/workflows/`](../.github/workflows).

| Workflow | Trigger | What it does |
|---|---|---|
| `backend-ci.yml` | Pull request touching `apps/api`, `packages/shared`, `infra` | typecheck, tests, build → `terraform fmt -check` + `validate` on every root → Checkov scan (report-only for now) → `terraform plan` for staging in the job summary → migration dry-run on a throwaway Neon branch of staging |
| `backend-deploy.yml` | Push to `main` | build → migrate staging → `terraform apply` staging → `GET /health` |
| `backend-deploy.yml` | Tag `v*` | build → **plan prod** (shown in the job summary; fails if a user pool, bucket or Neon project would be deleted) → **wait for a reviewer** → migrate prod → apply **that exact plan** → `GET /health` |
| `backend-drift.yml` | Mondays 09:00 IST, or manual | `terraform plan -refresh-only -detailed-exitcode` for staging and prod; fails if something was changed by hand |

### Release rules
1. **Migrations before code, always backward compatible.** Add columns/tables first and remove old ones in a later release. The running Lambda and older desktop installs must keep working mid-deploy.
2. **Read the plan.** Any `-/+` (replace) on Cognito, S3 or Neon stops the release.
3. **Rollback:** re-run the deploy for the previous tag. For data, restore Neon to a point in time into a new branch and copy rows back.

---

## 5. Day-2 operations

| Task | How |
|---|---|
| See API errors | CloudWatch Logs `/aws/lambda/dispatch-<stage>-api`. Every line is JSON with `msg`, `requestId`, `path`. |
| See desktop errors | Same log group, filter `{ $.msg = "client error" }` |
| A nightly backup failed | Alarm `dispatch-<stage>-jobs-failed`. Inspect the message in the `-jobs-dlq` queue, fix, then re-run: `aws lambda invoke --function-name dispatch-<stage>-jobs --payload '{"job":"backup"}' --cli-binary-format raw-in-base64-out out.json` |
| Restore from the S3 backup | `s3://dispatch-<stage>-data-<account>/backups/<date>/<table>.ndjson.gz`, one JSON row per line |
| Revoke a stolen/retired PC | `POST /devices/<id>/revoke` as a warehouse admin |
| Disable a user | Cognito `admin-disable-user`, and `npm run admin -- user:assign <sub> <email> <name>` with no warehouses |
| Add a warehouse | `npm run admin -- warehouse:create <CODE> "<name>"`, then assign users and register its PCs |
| Rotate the Neon password | Reset the role password in Neon, then `terraform apply` (rewrites the SSM parameters) |

---

## 6. Known limits and follow-ups
- **Deploy role permissions are broad** (`AdministratorAccess`, restricted by GitHub environment trust). Replace with a custom policy once the resource set settles.
- **Checkov runs report-only.** Triage the baseline, then set `soft_fail: false`.
- **`prevent_destroy` is on in every environment.** To tear down dev, remove those blocks deliberately first.
- **Cognito callback uses `http://localhost:47100`.** Cognito only allows plain HTTP for `localhost`, and the port must match the desktop app exactly.
- **The Neon Terraform provider is community-maintained** (`kislerdm/neon`). If it ever lacks something, create that piece with `neonctl` and keep the rest in Terraform.
