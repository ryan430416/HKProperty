/**
 * Read-only Phase 3A.2 smoke impact audit.
 * Never prints PII, tokens, verification codes, or secrets.
 * Never mutates data.
 */
import fs from 'node:fs';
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

const env = { ...readEnv('.env'), ...readEnv('.env.local'), ...readEnv('.env.service.local') };
const pb = new PocketBase(env.POCKETBASE_URL || env.VITE_POCKETBASE_URL);
await pb.collection('hkp_staff_users').authWithPassword(
  env.HKP_FORMAL_ADMIN_EMAIL || env.POCKETBASE_SERVICE_EMAIL,
  env.HKP_FORMAL_PASSWORD || env.POCKETBASE_SERVICE_PASSWORD
);

/** Known from 3A.2 smoke console / exports (formal assets touched or selected). */
const KNOWN = [
  {
    source: 'phase3a-prod-smoke successful run (exports + console)',
    assetId: '8elo2t0x2r5nt2o',
    propertyId: '1000344000',
    usageBeforeReported: 3,
    usageAfterReported: 4,
    flowCompleted: true
  },
  {
    source: 'phase3a-prod-smoke failed pick (asset_already_reserved; no new reservation)',
    assetId: 'vx01tbsxg0g6w1c',
    propertyId: '820091001',
    usageBeforeReported: null,
    usageAfterReported: null,
    flowCompleted: false
  }
];

const TMP_CREATED_IDS = [
  'q6rzxf1vxoj55cp',
  'unjeu75at8e5tt3',
  'mxwaz3alajaf4an'
];

function isDeleted(row) {
  return row?.deleted_at != null && String(row.deleted_at).trim() !== '';
}

const formalImpact = [];
for (const known of KNOWN) {
  let asset = null;
  try {
    asset = await pb.collection('hkp_assets').getOne(known.assetId, {
      fields: 'id,property_id,name,enabled,is_active,is_borrowable,deleted_at,availability_status,usage_count'
    });
  } catch {
    asset = null;
  }

  const reservations = await pb.collection('hkp_reservations').getFullList({
    filter: `asset = "${known.assetId}"`,
    fields: 'id,request_no,status,purpose,created,updated',
    sort: '-created'
  }).catch(() => []);

  const smokeReservations = (reservations || []).filter((r) =>
    /prod-smoke/i.test(String(r.purpose || '')) || /Production/i.test(String(r.purpose || ''))
  );

  const usages = await pb.collection('hkp_usage_records').getFullList({
    filter: `asset = "${known.assetId}"`,
    fields: 'id,note,purpose,used_at,created,updated',
    sort: '-created'
  }).catch(() => []);

  const smokeUsages = (usages || []).filter((u) =>
    /prod-smoke/i.test(String(u.note || '')) || /prod-smoke/i.test(String(u.purpose || ''))
  );

  const logs = await pb.collection('hkp_operation_logs').getFullList({
    filter: `asset = "${known.assetId}"`,
    fields: 'id,action,entity_type,entity_id,detail,created',
    sort: '-created'
  }).catch(() => []);

  const recentLogs = (logs || []).slice(0, 15).map((l) => ({
    id: l.id,
    action: l.action || '',
    entity_type: l.entity_type || '',
    entity_id: l.entity_id || '',
    event: l.detail && typeof l.detail === 'object' ? (l.detail.event || null) : null,
    created: l.created || null
  }));

  const smokeRelatedLogs = recentLogs.filter((l) =>
    /smoke|公開預借|核准|借出|歸還|軟刪|新增財產/i.test(String(l.action || ''))
    || /reservation_|checkout|return|asset_/i.test(String(l.event || ''))
  );

  formalImpact.push({
    classification: 'formal_390_asset',
    pollution_flag: known.flowCompleted ? '可能污染正式使用次數' : '選取但流程未完成（無新增預借）',
    source: known.source,
    property_id: known.propertyId,
    asset_id: known.assetId,
    still_exists: !!asset,
    soft_deleted: asset ? isDeleted(asset) : null,
    availability_status: asset?.availability_status || null,
    enabled: asset?.enabled ?? null,
    is_active: asset?.is_active ?? null,
    is_borrowable: asset?.is_borrowable ?? null,
    usage_count_current: asset != null ? Number(asset.usage_count || 0) : null,
    usage_count_smoke_before: known.usageBeforeReported,
    usage_count_smoke_after: known.usageAfterReported,
    usage_count_delta_reported: known.usageBeforeReported != null && known.usageAfterReported != null
      ? known.usageAfterReported - known.usageBeforeReported
      : null,
    reservation_ids_all: (reservations || []).map((r) => r.id),
    reservation_ids_smoke_purpose: smokeReservations.map((r) => r.id),
    reservation_status_smoke_purpose: smokeReservations.map((r) => ({ id: r.id, status: r.status, created: r.created })),
    usage_record_ids_all_count: (usages || []).length,
    usage_record_ids_smoke: smokeUsages.map((u) => u.id),
    operation_log_ids_recent: recentLogs.map((l) => l.id),
    operation_logs_smoke_related: smokeRelatedLogs,
    note: known.flowCompleted
      ? 'Cleanup deleted reservation (+ usage rows matched by note); usage_count on asset may remain elevated.'
      : 'Create reservation failed with asset_already_reserved; no smoke reservation created.'
  });
}

const tmpAudit = [];
for (const id of TMP_CREATED_IDS) {
  let row = null;
  try {
    row = await pb.collection('hkp_assets').getOne(id, {
      fields: 'id,property_id,enabled,is_active,deleted_at,availability_status,usage_count'
    });
  } catch {
    row = null;
  }
  tmpAudit.push({
    attempted_asset_id: id,
    still_exists: !!row,
    property_id: row?.property_id || null,
    soft_deleted: row ? isDeleted(row) : null,
    availability_status: row?.availability_status || null,
    usage_count: row != null ? Number(row.usage_count || 0) : null
  });
}

// Public API health (read-only)
let publicTotal = null;
try {
  const res = await fetch('https://hk-property.vercel.app/api/public/assets?perPage=1');
  const json = await res.json();
  publicTotal = json.totalItems ?? null;
} catch {
  publicTotal = null;
}

// Fingerprint / counts (read-only, same as soft-delete audit filter)
const all = [];
let page = 1;
for (;;) {
  const list = await pb.collection('hkp_assets').getList(page, 200, {
    fields: 'id,property_id,deleted_at,enabled',
    sort: 'property_id'
  });
  all.push(...list.items);
  if (page >= list.totalPages) break;
  page += 1;
}
const softDeleted = all.filter((r) => isDeleted(r));
const active = all.filter((r) => !isDeleted(r));

const out = {
  audited_at: new Date().toISOString(),
  mode: 'read_only',
  production_url: 'https://hk-property.vercel.app',
  public_api_totalItems: publicTotal,
  catalog: {
    physical_records: all.length,
    active_not_soft_deleted: active.length,
    soft_deleted: softDeleted.length
  },
  formal_assets_touched_by_smoke: formalImpact,
  tmp_assets_created_during_3a2_smoke: tmpAudit,
  proposed_remediation: {
    status: 'awaiting_user_confirmation',
    do_not_apply_yet: true,
    summary: 'Successful smoke used formal property_id 1000344000 and increased usage_count 3→4; reservation/usage rows were cleaned but counter may not have been restored.',
    options: [
      {
        id: 'A_decrement_usage_count',
        description: 'Admin-only PATCH usage_count back by 1 on property_id 1000344000 (3←4), after confirming no legitimate checkout occurred in the same window.',
        risk: 'low if verified; wrong if a real borrow also incremented'
      },
      {
        id: 'B_leave_as_is',
        description: 'Accept +1 as known smoke artifact; document in observation log; do not mutate.',
        risk: 'usage_count permanently off by +1 for that asset'
      },
      {
        id: 'C_future_smoke_tmp_only',
        description: 'Change prod smoke to create PROD-SMOKE-TMP-* and allow reservation only for TMP via a dedicated staff/admin smoke path OR temporarily mark TMP borrowable only inside staff checkout APIs—never via public catalog. Observation period: no deploy unless P0/P1.',
        risk: 'requires careful design so TMP never appears in public 390'
      }
    ]
  },
  constraints: [
    'No PII/tokens/verification codes in this report',
    'No deletes or updates performed',
    'No Phase 3B',
    'No new Production borrow smoke during observation'
  ]
};

fs.mkdirSync('docs/exports/phase3_observation', { recursive: true });
fs.writeFileSync('docs/exports/phase3_observation/smoke-impact-audit.json', JSON.stringify(out, null, 2));
console.log(JSON.stringify({
  formal: formalImpact.map((f) => ({
    property_id: f.property_id,
    usage_before: f.usage_count_smoke_before,
    usage_after_reported: f.usage_count_smoke_after,
    usage_current: f.usage_count_current,
    available: f.availability_status,
    reservation_ids_remaining_smoke: f.reservation_ids_smoke_purpose,
    usage_ids_remaining_smoke: f.usage_record_ids_smoke,
    pollution: f.pollution_flag
  })),
  tmp: tmpAudit,
  catalog: out.catalog,
  public_api_totalItems: publicTotal
}, null, 2));
