/**
 * Isolated DB acceptance for reservation checkout → usage_count.
 * Creates TMP-* asset only; never uses formal catalog property_ids.
 *
 * Requires:
 *   - POCKETBASE_URL pointing at isolated test DB (refuses keson.pro unless --allow-prod)
 *   - Admin + staff credentials in .env.local / .env / .env.service.local
 *   - Migration applied (reservation + source on hkp_usage_records)
 *
 * Usage: node scripts/test-reservation-checkout-usage.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import PocketBase from 'pocketbase';
import { createRequestNo, createVerificationCode, hashToken } from '../server/security.js';
import { RESERVATION_STATUS } from '../shared/reservationStatus.js';
import staffCheckout from '../server/handlers/staffCheckout.js';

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

function mockRes() {
  return {
    statusCode: 0,
    body: null,
    setHeader() {},
    end(raw) {
      this.body = raw ? JSON.parse(raw) : null;
    }
  };
}

async function callCheckout(token, payload) {
  const req = {
    method: 'POST',
    headers: { authorization: `Bearer ${token}` },
    on(event, cb) {
      if (event === 'data') cb(Buffer.from(JSON.stringify(payload)));
      if (event === 'end') cb();
    }
  };
  const res = mockRes();
  await staffCheckout(req, res);
  return { status: res.statusCode, body: res.body };
}

const allowProd = process.argv.includes('--allow-prod');
const env = {
  ...readEnv('.env'),
  ...readEnv('.env.service.local'),
  ...readEnv('.env.local')
};
const url = String(process.env.POCKETBASE_URL || env.POCKETBASE_URL || '').replace(/\/$/, '');
if (!url) {
  console.error(JSON.stringify({ error: 'POCKETBASE_URL_missing' }));
  process.exit(1);
}
if (/keson\.pro/i.test(url) && !allowProd) {
  console.error(JSON.stringify({ error: 'refusing_production_url', url }));
  process.exit(1);
}

process.env.POCKETBASE_URL = url;

const results = [];
function record(name, pass, detail = '') {
  results.push({ name, pass: !!pass, detail });
  console.log(pass ? 'PASS' : 'FAIL', name, detail);
}

const root = new PocketBase(url);
await root.collection('_superusers').authWithPassword(
  env.POCKETBASE_ADMIN_EMAIL,
  env.POCKETBASE_ADMIN_PASSWORD
);

const usageCol = await root.collections.getOne('hkp_usage_records');
const hasReservation = (usageCol.fields || []).some((f) => f.name === 'reservation');
const hasUnique = (usageCol.indexes || []).some((i) => String(i).includes('idx_hkp_usage_records_reservation'));
record('schema_reservation_field', hasReservation);
record('schema_reservation_unique', hasUnique);
if (!hasReservation || !hasUnique) {
  console.error('Run: node scripts/migrate-usage-reservation-link.mjs --apply');
  process.exit(1);
}

try {
  await root.collections.getOne('hkp_staff_users');
  await root.collections.getOne('hkp_assets');
  await root.collections.getOne('hkp_reservations');
} catch (error) {
  console.error(JSON.stringify({
    error: 'hkp_schema_missing',
    detail: String(error?.message || error),
    hint: 'This script needs an isolated PocketBase with hkp_* collections (not the legacy unprefixed local pb_data, not production).'
  }, null, 2));
  process.exit(1);
}

const staff = new PocketBase(url);
const stamp = Date.now().toString(36).toUpperCase();
let staffEmail = env.POCKETBASE_STAFF_EMAIL || env.TEST_STAFF_EMAIL || '';
let staffPassword = env.POCKETBASE_STAFF_PASSWORD || env.TEST_STAFF_PASSWORD || '';
let tempStaffId = '';
if (!staffEmail || !staffPassword) {
  staffEmail = `tmp-checkout-${stamp.toLowerCase()}@example.local`;
  staffPassword = `TmpCheckout-${stamp}!9`;
  const createdStaff = await root.collection('hkp_staff_users').create({
    email: staffEmail,
    password: staffPassword,
    passwordConfirm: staffPassword,
    role: 'staff',
    is_active: true,
    active: true,
    name: `TMP checkout ${stamp}`
  });
  tempStaffId = createdStaff.id;
  record('create_temp_staff', true, staffEmail);
}
await staff.collection('hkp_staff_users').authWithPassword(staffEmail, staffPassword);
record('staff_login', ['staff', 'admin'].includes(staff.authStore.record?.role), staff.authStore.record?.role);
const token = staff.authStore.token;

const propertyId = `TMP-CHK-${stamp}`;
let assetId = '';
let reservationId = '';
let usageIds = [];
const created = { asset: false };

try {
  const asset = await root.collection('hkp_assets').create({
    property_id: propertyId,
    name: `測試借出 ${stamp}`,
    location: 'TEST',
    availability_status: 'available',
    is_active: true,
    is_borrowable: true,
    enabled: true,
    usage_count: 0,
    unit: '式'
  });
  assetId = asset.id;
  created.asset = true;
  record('create_tmp_asset', true, propertyId);

  const requestNo = createRequestNo();
  const code = createVerificationCode();
  const row = await root.collection('hkp_reservations').create({
    request_no: requestNo,
    request_group_no: requestNo,
    verification_hash: hashToken(code),
    borrower_unit: '測試單位',
    borrower_name: '測試人員',
    borrower_phone: '0912345678',
    asset: assetId,
    purpose: 'checkout usage acceptance',
    borrow_date: new Date().toISOString(),
    expected_return_date: new Date(Date.now() + 86400000).toISOString(),
    status: RESERVATION_STATUS.PENDING
  });
  reservationId = row.id;
  record('create_reservation', true, requestNo);

  await root.collection('hkp_reservations').update(reservationId, {
    status: RESERVATION_STATUS.APPROVED,
    approved_at: new Date().toISOString()
  });
  const usagesAfterApprove = await root.collection('hkp_usage_records').getList(1, 5, {
    filter: `reservation = "${reservationId}"`
  });
  const assetAfterApprove = await root.collection('hkp_assets').getOne(assetId, { fields: 'usage_count' });
  record('approve_no_usage', usagesAfterApprove.totalItems === 0, `usage=${usagesAfterApprove.totalItems}`);
  record('approve_count_unchanged', Number(assetAfterApprove.usage_count || 0) === 0, `count=${assetAfterApprove.usage_count}`);

  const first = await callCheckout(token, {
    id: reservationId,
    condition: '現場核對正常',
    idempotencyKey: reservationId
  });
  record('checkout_http_ok', first.status === 200 && first.body?.ok, JSON.stringify(first.body));

  const usagesAfterCheckout = await root.collection('hkp_usage_records').getFullList({
    filter: `reservation = "${reservationId}"`
  });
  usageIds = usagesAfterCheckout.map((u) => u.id);
  const assetAfterCheckout = await root.collection('hkp_assets').getOne(assetId, {
    fields: 'usage_count,availability_status,property_id,name'
  });
  const usage = usagesAfterCheckout[0];
  record('checkout_one_usage', usagesAfterCheckout.length === 1, `n=${usagesAfterCheckout.length}`);
  record('checkout_count_plus_one', Number(assetAfterCheckout.usage_count || 0) === 1, `count=${assetAfterCheckout.usage_count}`);
  record('checkout_asset_status', assetAfterCheckout.availability_status === 'checked_out');
  record('usage_property_fields', !!(usage?.property_id && usage?.property_name), `${usage?.property_id}/${usage?.property_name}`);
  record('usage_source', usage?.source === '預借借出' || String(usage?.note || '').includes('預借借出'), usage?.source || usage?.note);

  const second = await callCheckout(token, {
    id: reservationId,
    condition: '現場核對正常',
    idempotencyKey: reservationId
  });
  const usagesAfterRetry = await root.collection('hkp_usage_records').getList(1, 5, {
    filter: `reservation = "${reservationId}"`
  });
  const assetAfterRetry = await root.collection('hkp_assets').getOne(assetId, { fields: 'usage_count' });
  record('retry_http_ok', second.status === 200 && second.body?.ok, JSON.stringify(second.body));
  record('retry_still_one_usage', usagesAfterRetry.totalItems === 1, `n=${usagesAfterRetry.totalItems}`);
  record('retry_count_unchanged', Number(assetAfterRetry.usage_count || 0) === 1, `count=${assetAfterRetry.usage_count}`);

  // Simulate incomplete legacy state: checked_out without usage (delete usage, keep status/count).
  for (const id of usageIds) {
    await root.collection('hkp_usage_records').delete(id).catch(() => {});
  }
  await root.collection('hkp_assets').update(assetId, { usage_count: 0, availability_status: 'checked_out' });
  await root.collection('hkp_reservations').update(reservationId, { status: RESERVATION_STATUS.CHECKED_OUT });
  const repair = await callCheckout(token, { id: reservationId, condition: 'repair' });
  const usagesAfterRepair = await root.collection('hkp_usage_records').getList(1, 5, {
    filter: `reservation = "${reservationId}"`
  });
  const assetAfterRepair = await root.collection('hkp_assets').getOne(assetId, { fields: 'usage_count' });
  usageIds = (await root.collection('hkp_usage_records').getFullList({
    filter: `reservation = "${reservationId}"`
  })).map((u) => u.id);
  record('repair_http_ok', repair.status === 200 && repair.body?.ok, JSON.stringify(repair.body));
  record('repair_one_usage', usagesAfterRepair.totalItems === 1, `n=${usagesAfterRepair.totalItems}`);
  record('repair_count_plus_one', Number(assetAfterRepair.usage_count || 0) === 1, `count=${assetAfterRepair.usage_count}`);

  await root.collection('hkp_reservations').update(reservationId, {
    status: RESERVATION_STATUS.RETURNED,
    returned_at: new Date().toISOString(),
    condition_return: '正常'
  });
  await root.collection('hkp_assets').update(assetId, { availability_status: 'available' });
  const usagesAfterReturn = await root.collection('hkp_usage_records').getList(1, 5, {
    filter: `reservation = "${reservationId}"`
  });
  const assetAfterReturn = await root.collection('hkp_assets').getOne(assetId, { fields: 'usage_count' });
  record('return_keeps_usage', usagesAfterReturn.totalItems === 1, `n=${usagesAfterReturn.totalItems}`);
  record('return_count_unchanged', Number(assetAfterReturn.usage_count || 0) === 1, `count=${assetAfterReturn.usage_count}`);
} finally {
  for (const id of usageIds) {
    await root.collection('hkp_usage_records').delete(id).catch(() => {});
  }
  if (reservationId) await root.collection('hkp_reservations').delete(reservationId).catch(() => {});
  if (created.asset && assetId) await root.collection('hkp_assets').delete(assetId).catch(() => {});
  if (tempStaffId) await root.collection('hkp_staff_users').delete(tempStaffId).catch(() => {});
}

const outDir = path.join('docs', 'exports', 'usage_reservation_link');
fs.mkdirSync(outDir, { recursive: true });
const report = {
  url,
  at: new Date().toISOString(),
  results,
  failed: results.filter((r) => !r.pass).map((r) => r.name)
};
fs.writeFileSync(path.join(outDir, 'acceptance-latest.json'), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
if (report.failed.length) process.exit(1);
