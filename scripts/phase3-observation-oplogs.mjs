/**
 * Supplement read-only op-log lookup for smoke-impacted formal asset.
 * No PII / tokens / codes.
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

const env = { ...readEnv('.env'), ...readEnv('.env.local'), ...readEnv('.env.service.local') };
const pb = new PocketBase(env.POCKETBASE_URL || env.VITE_POCKETBASE_URL);
pb.autoCancellation(false);
await pb.collection('hkp_staff_users').authWithPassword(
  env.HKP_FORMAL_ADMIN_EMAIL,
  env.HKP_FORMAL_PASSWORD
);

const assetId = '8elo2t0x2r5nt2o';
let byAsset = { items: [] };
try {
  byAsset = await pb.collection('hkp_operation_logs').getList(1, 50, {
    filter: `asset = "${assetId}"`,
    fields: 'id,action,entity_type,entity_id,asset,detail,created'
  });
} catch (e) {
  console.error('by_asset_error', e?.status, e?.message);
}

let byEntity = { items: [] };
try {
  byEntity = await pb.collection('hkp_operation_logs').getList(1, 50, {
    filter: `entity_id = "${assetId}"`,
    fields: 'id,action,entity_type,entity_id,asset,detail,created'
  });
} catch (e) {
  console.error('by_entity_error', e?.status, e?.message);
}

function mapLog(l) {
  return {
    id: l.id,
    action: l.action,
    entity_type: l.entity_type,
    entity_id: l.entity_id,
    asset_id: typeof l.asset === 'string' ? l.asset : (l.asset?.id || null),
    event: l.detail && typeof l.detail === 'object' ? (l.detail.event || null) : null,
    created: l.created
  };
}

const ids = [];
let page = 1;
for (;;) {
  const list = await pb.collection('hkp_assets').getList(page, 200, {
    fields: 'property_id',
    sort: 'property_id',
    filter: '(deleted_at = "" || deleted_at = null)'
  });
  ids.push(...list.items.map((r) => String(r.property_id || '')));
  if (page >= list.totalPages) break;
  page += 1;
}
const fp = crypto.createHash('sha256').update(ids.join('\n'), 'utf8').digest('hex');

const out = {
  by_asset: (byAsset.items || []).map(mapLog),
  by_entity_id: (byEntity.items || []).map(mapLog),
  fingerprint: {
    active_count: ids.length,
    value: fp,
    match_expected: fp === '421e9ee0b22544a47ecf3ec0be3beeb7d0b73f97accf026e3f5e8c14af423132'
  }
};
fs.mkdirSync('docs/exports/phase3_observation', { recursive: true });
fs.writeFileSync('docs/exports/phase3_observation/smoke-oplogs-supplement.json', JSON.stringify(out, null, 2));
console.log(JSON.stringify(out, null, 2));
