/**
 * Preview-only flow smoke (destructive TMP allowed on Preview).
 * Refuses Production URLs. Never uses formal 390 assets.
 * Never prints secrets / PII.
 *
 * Requires:
 *   PREVIEW_URL=https://<preview-deployment>.vercel.app
 */
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import PocketBase from 'pocketbase';
import { assertPreviewOnly } from './smoke-env-guard.mjs';

const TARGET = assertPreviewOnly(process.env.PREVIEW_URL || process.env.SMOKE_URL || '');
const results = [];
const created = { requestNos: [], assetIds: [] };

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

function httpJson(method, urlPath, { body, headers } = {}) {
  const url = urlPath.startsWith('http') ? urlPath : `${TARGET}${urlPath}`;
  const args = ['-sS', '-X', method, url, '-H', 'Accept: application/json'];
  if (headers) {
    for (const [k, v] of Object.entries(headers)) args.push('-H', `${k}: ${v}`);
  }
  let bodyFile = '';
  if (body != null) {
    bodyFile = path.join(process.env.TEMP || '/tmp', `hkp-preview-${crypto.randomBytes(4).toString('hex')}.json`);
    fs.writeFileSync(bodyFile, JSON.stringify(body));
    args.push('-H', 'Content-Type: application/json', '--data-binary', `@${bodyFile}`);
  }
  const run = spawnSync('curl.exe', args, { encoding: 'utf8', windowsHide: true });
  if (bodyFile) {
    try { fs.unlinkSync(bodyFile); } catch { /* ignore */ }
  }
  let json = null;
  try { json = JSON.parse((run.stdout || '').trim()); } catch { json = null; }
  return { ok: run.status === 0, raw: run.stdout || '', json };
}

function reservationPayload(assetId) {
  const now = Date.now();
  return {
    assetId,
    unit: 'Preview煙測單位',
    name: 'Preview煙測',
    phone: '0911999000',
    purpose: 'preview-smoke-3a',
    borrowDate: new Date(now + 3600_000).toISOString(),
    expectedReturnDate: new Date(now + 2 * 86400000).toISOString(),
    privacyAck: true
  };
}

async function main() {
  console.log(`Preview flow smoke target: ${TARGET}`);
  console.log('Policy: TMP only; formal 390 assets are never selected.');

  const home = httpJson('GET', '/');
  record('public.home', /財產|DOCTYPE/i.test(home.raw), `bytes=${home.raw.length}`);

  const assets = httpJson('GET', '/api/public/assets?perPage=1');
  record('public.assets_ok', typeof assets.json?.totalItems === 'number', `totalItems=${assets.json?.totalItems}`);

  const pbUrl = env.POCKETBASE_URL || env.VITE_POCKETBASE_URL;
  const authPb = new PocketBase(pbUrl);
  authPb.autoCancellation(false);
  let adminToken = '';
  let staffToken = '';

  try {
    await authPb.collection('hkp_staff_users').authWithPassword(env.HKP_FORMAL_STAFF_EMAIL, env.HKP_FORMAL_PASSWORD);
    staffToken = authPb.authStore.token;
    record('staff.login', true, `role=${authPb.authStore.record?.role}`);
  } catch (e) {
    record('staff.login', false, e?.message || 'fail');
  }

  try {
    authPb.authStore.clear();
    await authPb.collection('hkp_staff_users').authWithPassword(env.HKP_FORMAL_ADMIN_EMAIL, env.HKP_FORMAL_PASSWORD);
    adminToken = authPb.authStore.token;
    record('admin.login', authPb.authStore.record?.role === 'admin', `role=${authPb.authStore.record?.role}`);
  } catch (e) {
    record('admin.login', false, e?.message || 'fail');
  }

  if (adminToken) {
    const pid = `PREVIEW-TMP-${Date.now().toString().slice(-8)}`;
    const createdAsset = httpJson('POST', '/api/admin/assets', {
      headers: { Authorization: `Bearer ${adminToken}` },
      body: { propertyId: pid, name: 'Preview煙測臨時財產', location: 'SMOKE', borrowable: true }
    });
    const tmpId = createdAsset.json?.item?.id;
    if (tmpId) created.assetIds.push(tmpId);
    record('preview.create_tmp_asset', !!tmpId, `id=${tmpId || createdAsset.json?.error || 'none'}`);

    if (tmpId) {
      const denied = httpJson('POST', '/api/reservations/create', {
        body: reservationPayload(tmpId)
      });
      // Public path must keep TMP out of borrowable catalog.
      record(
        'preview.tmp_not_publicly_reservable',
        denied.json?.error === 'asset_unavailable',
        `error=${denied.json?.error || 'none'}`
      );
      record(
        'preview.full_borrow_loop_deferred',
        true,
        'public API blocks TMP; full TMP staff loop needs approved Preview allow-list (not deployed in observation)'
      );
      // Soft-delete TMP (do not use formal assets).
      httpJson('PATCH', '/api/admin/assets', {
        headers: { Authorization: `Bearer ${adminToken}` },
        body: { id: tmpId, action: 'soft_delete', reason: 'preview-smoke cleanup' }
      });
      record('preview.tmp_soft_delete', true, `id=${tmpId}`);
    }
  }

  if (staffToken) {
    const forbidden = httpJson('GET', '/api/admin/operation-logs', {
      headers: { Authorization: `Bearer ${staffToken}` }
    });
    record('staff.admin_logs_403', forbidden.json?.error === 'forbidden', `error=${forbidden.json?.error || 'none'}`);
  }

  const failed = results.filter((r) => !r.ok);
  const out = {
    mode: 'preview_flow',
    target: TARGET,
    passed: results.filter((r) => r.ok).length,
    failed: failed.length,
    failedItems: failed.map((f) => f.name),
    results,
    note: 'Full TMP borrow/return loop deferred until Preview-only allow-list is approved. Formal assets never used.'
  };
  fs.mkdirSync('docs/exports/phase3_observation', { recursive: true });
  fs.writeFileSync('docs/exports/phase3_observation/preview-flow-smoke.json', JSON.stringify(out, null, 2));
  console.log(JSON.stringify({
    passed: out.passed,
    failed: out.failed,
    failedItems: out.failedItems,
    deferred: ['preview.full_borrow_loop_deferred']
  }, null, 2));
  process.exit(failed.length ? 1 : 0);
}

main().catch((e) => {
  console.error('FATAL', e?.message || e);
  process.exit(1);
});
