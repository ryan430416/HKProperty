/**
 * Non-destructive daily health check for Phase 3 observation.
 * - No reservation create
 * - No checkout / return
 * - No usage_count changes
 * - No PII in output
 */
import fs from 'node:fs';
import crypto from 'node:crypto';
import PocketBase from 'pocketbase';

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

const EXPECTED = '421e9ee0b22544a47ecf3ec0be3beeb7d0b73f97accf026e3f5e8c14af423132';
const PROD = process.env.PRODUCTION_URL || 'https://hk-property.vercel.app';
const env = { ...readEnv('.env'), ...readEnv('.env.local'), ...readEnv('.env.service.local') };

async function http(path) {
  const res = await fetch(`${PROD}${path}`, { headers: { Accept: 'application/json' } });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* html */ }
  return { status: res.status, json, bytes: text.length };
}

const out = {
  checked_at: new Date().toISOString(),
  production_url: PROD,
  destructive: false,
  checks: {}
};

const home = await http('/');
out.checks.home_ok = home.status === 200 && home.bytes > 1000;

const assets = await http('/api/public/assets?perPage=1');
out.checks.public_assets_status = assets.status;
out.checks.public_totalItems = assets.json?.totalItems ?? null;
out.checks.public_390 = assets.json?.totalItems === 390;

const staffUnauth = await http('/api/staff/reservations');
out.checks.unauth_staff = staffUnauth.status === 401 || staffUnauth.json?.error;

const adminUnauth = await http('/api/admin/operation-logs');
out.checks.unauth_admin = adminUnauth.status === 401 || adminUnauth.json?.error;

const pb = new PocketBase(env.POCKETBASE_URL || env.VITE_POCKETBASE_URL);
pb.autoCancellation(false);
try {
  const staff = await pb.collection('hkp_staff_users').authWithPassword(
    env.HKP_FORMAL_STAFF_EMAIL,
    env.HKP_FORMAL_PASSWORD
  );
  out.checks.staff_login = staff.record?.role === 'staff';
  pb.authStore.clear();
} catch (e) {
  out.checks.staff_login = false;
  out.checks.staff_login_error = e?.status || 'auth_failed';
}
try {
  const admin = await pb.collection('hkp_staff_users').authWithPassword(
    env.HKP_FORMAL_ADMIN_EMAIL,
    env.HKP_FORMAL_PASSWORD
  );
  out.checks.admin_login = admin.record?.role === 'admin';

  const all = [];
  let page = 1;
  for (;;) {
    const list = await pb.collection('hkp_assets').getList(page, 200, {
      fields: 'property_id,deleted_at',
      sort: 'property_id'
    });
    all.push(...list.items);
    if (page >= list.totalPages) break;
    page += 1;
  }
  const soft = all.filter((r) => r.deleted_at != null && String(r.deleted_at).trim() !== '');
  const active = all.filter((r) => !(r.deleted_at != null && String(r.deleted_at).trim() !== ''));
  const ids = active.map((r) => String(r.property_id || '')).sort();
  const fp = crypto.createHash('sha256').update(ids.join('\n'), 'utf8').digest('hex');
  out.checks.physical = all.length;
  out.checks.active = active.length;
  out.checks.soft_deleted = soft.length;
  out.checks.fingerprint = fp;
  out.checks.fingerprint_match = fp === EXPECTED;

  // Watch contaminated formal asset (read-only)
  const watch = await pb.collection('hkp_assets').getFirstListItem('property_id = "1000344000"', {
    fields: 'id,property_id,usage_count,availability_status,enabled,deleted_at'
  }).catch(() => null);
  out.checks.watch_1000344000 = watch
    ? {
      usage_count: Number(watch.usage_count || 0),
      availability_status: watch.availability_status,
      enabled: watch.enabled,
      soft_deleted: watch.deleted_at != null && String(watch.deleted_at).trim() !== ''
    }
    : null;

  pb.authStore.clear();
} catch (e) {
  out.checks.admin_login = false;
  out.checks.admin_login_error = e?.status || 'auth_failed';
}

fs.mkdirSync('docs/exports/phase3_observation', { recursive: true });
const day = out.checked_at.slice(0, 10);
fs.writeFileSync(`docs/exports/phase3_observation/health-${day}.json`, JSON.stringify(out, null, 2));
console.log(JSON.stringify(out, null, 2));
