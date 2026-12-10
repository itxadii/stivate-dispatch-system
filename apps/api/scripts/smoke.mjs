/**
 * End-to-end smoke test of a DEPLOYED non-prod environment (STAGE=dev | staging):
 *   API Gateway → Cognito JWT authorizer → api Lambda → SSM → Neon dev branch, and the jobs Lambda → S3.
 *
 * Run from apps/api after `terraform apply` in infra/envs/<stage>:
 *   npm run smoke:dev       (STAGE=dev,     Neon dev branch from .env.dev.local)
 *   npm run smoke:staging   (STAGE=staging, Neon staging branch from .env.staging.local)
 *
 * Needs: AWS CLI credentials for the dev account, the Neon dev branch URL in .env.dev.local
 * (for direct verification and clean-up), and the dev-only smoke-test Cognito client
 * (enable_smoke_test_client = true in envs/<stage>; never created in prod). Everything it creates is removed again.
 */
import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { neon } from '@neondatabase/serverless';

const here = path.dirname(fileURLToPath(import.meta.url));
// The stage comes from the Neon env file that was loaded (NEON_BRANCH=dev|staging), or STAGE.
const STAGE = process.env.STAGE || process.env.NEON_BRANCH;
if (!['dev', 'staging'].includes(STAGE)) throw new Error('STAGE must be dev or staging (no smoke-test client exists in prod)');
const tfDir = path.join(here, '..', '..', '..', 'infra', 'envs', STAGE);
const REGION = process.env.AWS_REGION || 'ap-south-1';

const aws = (...args) => execFileSync('aws', [...args, '--region', REGION, '--output', 'json'], { encoding: 'utf8' });
const tf = JSON.parse(execFileSync('terraform', ['output', '-json'], { cwd: tfDir, encoding: 'utf8' }));
const out = (k) => tf[k]?.value;

const API = out('api_url');
const POOL = out('cognito_user_pool_id');
const CLIENT = out('cognito_smoke_test_client_id');
const BUCKET = out('data_bucket');
if (!API || !POOL || !CLIENT) throw new Error(`Missing terraform outputs (is enable_smoke_test_client on in ${STAGE}?)`);
if (process.env.NEON_BRANCH !== STAGE) throw new Error(`DATABASE_URL is for Neon branch "${process.env.NEON_BRANCH}", expected "${STAGE}"`);

const sql = neon(process.env.DATABASE_URL);
const run = `smoke${Date.now().toString(36)}`;
const email = `${run}@dispatch-${STAGE}.invalid`;
const code = 'SMK';
let pass = 0, fail = 0;
const ok = (c, msg, extra = '') => { c ? pass++ : fail++; console.log(`  ${c ? 'PASS' : 'FAIL'} ${msg}`, extra); };
const call = async (method, p, token, body) => {
  const r = await fetch(API + p, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const t = await r.text();
  let b; try { b = t ? JSON.parse(t) : null; } catch { b = t; }
  return { status: r.status, body: b };
};

let userCreated = false;
let cognitoSub = null; // access tokens carry no email, so the API's user row is found by sub
try {
  console.log(`Target (${STAGE}): ${API}`);
  console.log('1. Public route & authorizer');
  const h = await call('GET', '/health');
  ok(h.status === 200 && h.body.ok === true, 'GET /health (public)', `version=${h.body?.version}`);
  ok((await call('GET', '/me')).status === 401, 'no token → 401 from API Gateway');
  ok((await call('GET', '/me', 'not-a-jwt')).status === 401, 'garbage token → 401');

  console.log('2. Cognito sign-in (throwaway org_admin user, no email sent)');
  const pw = `Sm0ke-${randomBytes(12).toString('base64url')}a1A`;
  aws('cognito-idp', 'admin-create-user', '--user-pool-id', POOL, '--username', email, '--message-action', 'SUPPRESS',
    '--user-attributes', `Name=email,Value=${email}`, 'Name=email_verified,Value=true');
  userCreated = true;
  aws('cognito-idp', 'admin-set-user-password', '--user-pool-id', POOL, '--username', email, '--password', pw, '--permanent');
  cognitoSub = JSON.parse(aws('cognito-idp', 'admin-get-user', '--user-pool-id', POOL, '--username', email))
    .UserAttributes.find((a) => a.Name === 'sub').Value;
  aws('cognito-idp', 'admin-add-user-to-group', '--user-pool-id', POOL, '--username', email, '--group-name', 'org_admin');
  const auth = JSON.parse(aws('cognito-idp', 'admin-initiate-auth', '--user-pool-id', POOL, '--client-id', CLIENT,
    '--auth-flow', 'ADMIN_USER_PASSWORD_AUTH', '--auth-parameters', `USERNAME=${email},PASSWORD=${pw}`));
  const token = auth.AuthenticationResult?.AccessToken;
  ok(Boolean(token), 'got a Cognito access token');

  console.log('3. Deployed API with a real token (API Gateway → Lambda → SSM → Neon)');
  const me = await call('GET', '/me', token);
  ok(me.status === 200 && me.body.role === 'org_admin', 'GET /me → org_admin (user auto-provisioned in Neon)');
  const wh = await call('POST', '/admin/warehouses', token, { code, name: 'Smoke test' });
  ok(wh.status === 201, 'create warehouse SMK');
  const d = await call('POST', '/dispatches', token, {
    id: randomUUID(), warehouseId: wh.body.id, dispatchedAt: new Date().toISOString(), vehicleNo: 'mh12sm0001',
    supervisor: 'SMOKE', consigneeAddress: 'Smoke test consignee', totalPallets: 1,
    items: [
      { id: randomUUID(), pullListNo: 'PLSMOKE1', workcell: 'WC-A', parts: 5, verified: true },
      { id: randomUUID(), pullListNo: 'PLSMOKE2', workcell: 'WC-B', parts: 2, verified: true },
    ],
    workcellPallets: [{ workcell: 'WC-A', pallets: 3 }, { workcell: 'WC-B', pallets: 1 }],
  });
  ok(d.status === 201 && /^DC-SMK-\d{6}-001$/.test(d.body.dcNo), 'create dispatch → central DC number', d.body?.dcNo);
  const g = await call('GET', `/dispatches/${d.body.id}`, token);
  ok(g.status === 200 && g.body.items.length === 2, 'read it back with items');
  ok(g.body.totalPallets === 4 && g.body.workcellPallets?.length === 2, 'pallets per workcell saved; total is their sum', JSON.stringify(g.body.workcellPallets));
  const rep = await call('GET', `/reports/warehouse?warehouseId=${wh.body.id}`, token);
  ok(rep.status === 200 && rep.body.rows[0]?.dispatchCount === 1, 'report endpoint');
  ok((await call('POST', '/client-errors', token, { message: 'smoke test (ignore)', appVersion: run })).status === 204, 'client error report');

  console.log(`4. Verified directly in the Neon ${STAGE} branch`);
  const [row] = await sql`select d.dc_no, d.total_parts, w.code from dispatches d join warehouses w on w.id = d.warehouse_id where d.id = ${d.body.id}`;
  ok(row?.dc_no === d.body.dcNo && row.total_parts === 7 && row.code === code, 'row is in Neon', JSON.stringify(row));
} catch (e) {
  fail++; console.log('  ERROR', e.message);
} finally {
  console.log('5. Clean-up');
  const ws = await sql`select id from warehouses where code = ${code}`;
  const ids = ws.map((w) => w.id);
  if (ids.length) {
    await sql`delete from dispatch_items where dispatch_id in (select id from dispatches where warehouse_id = any(${ids}))`;
    await sql`delete from dispatches where warehouse_id = any(${ids})`;
    await sql`delete from dc_counters where warehouse_id = any(${ids})`;
    await sql`delete from audit_logs where warehouse_id = any(${ids})`;
    await sql`delete from user_warehouses where warehouse_id = any(${ids})`;
    await sql`delete from warehouses where id = any(${ids})`;
  }
  const users = cognitoSub ? await sql`delete from users where cognito_sub = ${cognitoSub} returning id` : [];
  if (users.length) await sql`delete from audit_logs where user_id = any(${users.map((u) => u.id)})`;
  if (userCreated) aws('cognito-idp', 'admin-delete-user', '--user-pool-id', POOL, '--username', email);
  const [left] = await sql`select (select count(*)::int from warehouses where code = ${code}) w, (select count(*)::int from users where cognito_sub = ${cognitoSub ?? ''}) u`;
  ok(left.w === 0 && left.u === 0 && users.length === 1, 'clean-up left nothing behind', `(removed ${ids.length} warehouse, ${users.length} DB user, Cognito user)`);
}

try {
  console.log('6. Jobs Lambda → S3 backup');
  const fn = `dispatch-${STAGE}-jobs`;
  const res = JSON.parse(execFileSync('aws', ['lambda', 'invoke', '--function-name', fn, '--region', REGION,
    '--cli-binary-format', 'raw-in-base64-out', '--payload', '{"job":"backup"}', '--log-type', 'None', path.join(here, '.backup-result.tmp.json')], { encoding: 'utf8' }));
  const result = JSON.parse(execFileSync(process.execPath, ['-e', `process.stdout.write(require('fs').readFileSync(${JSON.stringify(path.join(here, '.backup-result.tmp.json'))},'utf8'))`], { encoding: 'utf8' }));
  execFileSync(process.execPath, ['-e', `require('fs').unlinkSync(${JSON.stringify(path.join(here, '.backup-result.tmp.json'))})`]);
  ok(res.StatusCode === 200 && !res.FunctionError, 'backup job ran', `tables=${Object.keys(result.summary || {}).length}`);
  const objs = JSON.parse(aws('s3api', 'list-objects-v2', '--bucket', BUCKET, '--prefix', `backups/${result.stamp}/`));
  ok((objs.Contents || []).length === Object.keys(result.summary || {}).length, `backup files in s3://${BUCKET}/backups/${result.stamp}/`, `(${(objs.Contents || []).length} files)`);
} catch (e) {
  fail++; console.log('  ERROR', e.message);
}

console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
process.exitCode = fail ? 1 : 0;
