/**
 * Non-destructive Production smoke (Phase 3 observation / ongoing).
 * Never creates reservation, usage, assets, checkout, or return.
 * Never prints secrets / PII.
 */
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import PocketBase from 'pocketbase';
import { isProductionUrl, normalizeUrl } from './smoke-env-guard.mjs';

const DEFAULT_PROD = 'https://hk-property.vercel.app';
const TARGET = normalizeUrl(process.env.PRODUCTION_URL || process.env.SMOKE_URL || DEFAULT_PROD) || DEFAULT_PROD;
const EXPECTED_FP = '421e9ee0b22544a47ecf3ec0be3beeb7d0b73f97accf026e3f5e8c14af423132';
const results = [];

function readEnv(file) {
  const env = {};
  if (!fs.existsSync(file)) return env;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith('#') || !t.includes('=')) continue;
    const i = t.indexOf('=');
    env[t.slice(0, i).trim()] = t.slice(i + 1).trim();
  }
  return env;
}

const env = { ...readEnv('.env'), ...readEnv('.env.local'), ...readEnv('.env.service.local') };

function record(name, ok, detail = '') {
  results.push({ name, ok: !!ok, detail: String(detail || '') });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
}

function httpJson(method, urlPath, { headers } = {}) {
  const url = urlPath.startsWith('http') ? urlPath : `${TARGET}${urlPath}`;
  const args = ['-sS', '-X', method, url, '-H', 'Accept: application/json', '-w', '\n%{http_code}'];
  if (headers) {
    for (const [k, v] of Object.entries(headers)) args.push('-H', `${k}: ${v}`);
  }
  const run = spawnSync('curl.exe', args, { encoding: 'utf8', windowsHide: true });
  const raw = run.stdout || '';
  const lines = raw.trimEnd().split(/\r?\n/);
  const statusLine = lines.length ? lines[lines.length - 1] : '';
  const body = lines.slice(0, -1).join('\n');
  const status = Number(statusLine) || 0;
  let json = null;
  try { json = JSON.parse(body); } catch { json = null; }
  return { ok: run.status === 0, status, raw: body, json };
}

async function fingerprint(pb) {
  const ids = [];
  let page = 1;
  for (;;) {
    const list = await pb.collection('hkp_assets').getList(page, 200, {
      fields: 'property_id,deleted_at',
      sort: 'property_id'
    });
    for (const row of list.items) {
      const deleted = row.deleted_at != null && String(row.deleted_at).trim() !== '';
      if (!deleted) ids.push(String(row.property_id || ''));
    }
    if (page >= list.totalPages) break;
    page += 1;
  }
  const softPage = await pb.collection('hkp_assets').getList(1, 1, {
    filter: 'deleted_at != "" && deleted_at != null'
  }).catch(() => ({ totalItems: -1 }));
  // recount soft/physical via full list already gathered lengths
  return {
    activeIds: ids,
    fp: crypto.createHash('sha256').update(ids.join('\n'), 'utf8').digest('hex')
  };
}

async function main() {
  console.log(`Non-destructive Production smoke target: ${TARGET}`);
  if (!isProductionUrl(TARGET) && !process.env.ALLOW_NONPROD_NONDESTRUCTIVE) {
    console.warn('NOTE: target is not the canonical Production host; continuing as read-only checks only.');
  }

  const home = httpJson('GET', '/');
  record('public.home', home.status === 200 && (home.raw.includes('財產') || home.raw.length > 1000), `status=${home.status} bytes=${home.raw.length}`);

  const assets = httpJson('GET', '/api/public/assets?perPage=1');
  record('public.assets_390', assets.json?.totalItems === 390, `status=${assets.status} totalItems=${assets.json?.totalItems}`);
  const sample = assets.json?.items?.[0];
  record('public.whitelist', sample && !('phone' in sample) && !('verification_hash' in sample), sample ? Object.keys(sample).join(',') : 'none');

  const q = httpJson('GET', `/api/public/assets?q=${encodeURIComponent(sample?.propertyId || '1000')}&perPage=5`);
  record('public.search', q.status === 200 && Array.isArray(q.json?.items), `status=${q.status} items=${q.json?.items?.length ?? 'n/a'}`);

  const staffUnauth = httpJson('GET', '/api/staff/reservations');
  record('security.unauth_staff_401', staffUnauth.status === 401 || staffUnauth.json?.error === 'unauthorized', `status=${staffUnauth.status} error=${staffUnauth.json?.error || 'none'}`);

  const adminUnauth = httpJson('GET', '/api/admin/operation-logs');
  record('security.unauth_admin_401', adminUnauth.status === 401 || adminUnauth.json?.error === 'unauthorized', `status=${adminUnauth.status} error=${adminUnauth.json?.error || 'none'}`);

  const pbUrl = env.POCKETBASE_URL || env.VITE_POCKETBASE_URL;
  const authPb = new PocketBase(pbUrl);
  authPb.autoCancellation(false);
  let staffToken = '';
  let adminToken = '';

  async function loginWithRetry(email, password, label) {
    let last = null;
    for (let i = 0; i < 3; i += 1) {
      try {
        authPb.authStore.clear();
        const auth = await authPb.collection('hkp_staff_users').authWithPassword(email, password);
        return auth;
      } catch (e) {
        last = e;
        await new Promise((r) => setTimeout(r, 1500 * (i + 1)));
      }
    }
    throw last || new Error(`${label}_login_failed`);
  }

  try {
    const staff = await loginWithRetry(env.HKP_FORMAL_STAFF_EMAIL, env.HKP_FORMAL_PASSWORD, 'staff');
    staffToken = authPb.authStore.token;
    record('staff.login', staff.record?.role === 'staff', `role=${staff.record?.role}`);
  } catch (e) {
    record('staff.login', false, `status=${e?.status || 'fail'}`);
  }

  if (staffToken) {
    const forbidden = httpJson('GET', '/api/admin/operation-logs', {
      headers: { Authorization: `Bearer ${staffToken}` }
    });
    record('staff.admin_logs_403', forbidden.status === 403 || forbidden.json?.error === 'forbidden', `status=${forbidden.status} error=${forbidden.json?.error || 'none'}`);
  }

  try {
    const admin = await loginWithRetry(env.HKP_FORMAL_ADMIN_EMAIL, env.HKP_FORMAL_PASSWORD, 'admin');
    adminToken = authPb.authStore.token;
    record('admin.login', admin.record?.role === 'admin', `role=${admin.record?.role}`);
  } catch (e) {
    record('admin.login', false, `status=${e?.status || 'fail'}`);
  }

  if (adminToken) {
    const logs = httpJson('GET', '/api/admin/operation-logs?perPage=5', {
      headers: { Authorization: `Bearer ${adminToken}` }
    });
    record('admin.operation_logs_read', logs.status === 200 && Array.isArray(logs.json?.items), `status=${logs.status} items=${logs.json?.items?.length ?? 'n/a'}`);

    const all = [];
    let page = 1;
    for (;;) {
      const list = await authPb.collection('hkp_assets').getList(page, 200, {
        fields: 'id,property_id,deleted_at',
        sort: 'property_id'
      });
      all.push(...list.items);
      if (page >= list.totalPages) break;
      page += 1;
    }
    const soft = all.filter((r) => r.deleted_at != null && String(r.deleted_at).trim() !== '');
    const active = all.filter((r) => !(r.deleted_at != null && String(r.deleted_at).trim() !== ''));
    const ids = active.map((r) => String(r.property_id || ''));
    const fp = crypto.createHash('sha256').update(ids.join('\n'), 'utf8').digest('hex');
    record('catalog.active_390', active.length === 390, `active=${active.length}`);
    record('catalog.soft_deleted_3', soft.length === 3, `soft=${soft.length}`);
    record('catalog.physical_393', all.length === 393, `physical=${all.length}`);
    record('catalog.fingerprint', fp === EXPECTED_FP, `fp=${fp}`);
  }

  // Explicit non-goals (document as skipped, not executed)
  record('skip.no_reservation_create', true, 'policy');
  record('skip.no_usage_create', true, 'policy');
  record('skip.no_checkout_return', true, 'policy');
  record('skip.no_asset_mutate', true, 'policy');

  const failed = results.filter((r) => !r.ok);
  const out = {
    mode: 'non_destructive',
    target: TARGET,
    passed: results.length - failed.length,
    failed: failed.length,
    failedItems: failed.map((f) => f.name),
    results,
    recommendPhase3B: false
  };
  fs.mkdirSync('docs/exports/phase3_observation', { recursive: true });
  fs.writeFileSync('docs/exports/phase3_observation/prod-nondestructive-smoke.json', JSON.stringify(out, null, 2));
  console.log(JSON.stringify({ passed: out.passed, failed: out.failed, failedItems: out.failedItems, recommendPhase3B: false }, null, 2));
  process.exit(failed.length ? 1 : 0);
}

main().catch((e) => {
  console.error('FATAL', e?.message || e);
  process.exit(1);
});
