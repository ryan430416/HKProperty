/**
 * Minimal additive migration for reservation→usage linkage.
 * Adds hkp_usage_records.reservation (relation) + unique index.
 * Does not create collections, delete rows, or rewrite history.
 *
 * Usage:
 *   node scripts/migrate-usage-reservation-link.mjs           # dry-run
 *   node scripts/migrate-usage-reservation-link.mjs --apply   # apply
 *
 * Refuses production URL unless --allow-prod is passed.
 */
import fs from 'node:fs';
import path from 'node:path';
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

const apply = process.argv.includes('--apply');
const allowProd = process.argv.includes('--allow-prod');
const env = { ...readEnv('.env'), ...readEnv('.env.local') };
const url = String(process.env.POCKETBASE_URL || env.POCKETBASE_URL || '').replace(/\/$/, '');
if (!url) {
  console.error(JSON.stringify({ error: 'POCKETBASE_URL_missing' }));
  process.exit(1);
}
if (/keson\.pro|vercel\.app/i.test(url) && !allowProd) {
  console.error(JSON.stringify({
    error: 'refusing_production_url',
    url,
    hint: 'Point POCKETBASE_URL at an isolated test DB, or pass --allow-prod deliberately.'
  }));
  process.exit(1);
}

const pb = new PocketBase(url);
await pb.collection('_superusers').authWithPassword(
  env.POCKETBASE_ADMIN_EMAIL,
  env.POCKETBASE_ADMIN_PASSWORD
);

const usage = await pb.collections.getOne('hkp_usage_records');
const reservations = await pb.collections.getOne('hkp_reservations');
const fields = [...(usage.fields || [])];
const indexes = [...(usage.indexes || [])];
const report = { url, apply, addedFields: [], addedIndexes: [], skipped: [] };

const UNIQUE_INDEX = 'CREATE UNIQUE INDEX idx_hkp_usage_records_reservation ON hkp_usage_records (reservation)';

if (!fields.some((f) => f.name === 'reservation')) {
  fields.push({
    name: 'reservation',
    type: 'relation',
    required: false,
    collectionId: reservations.id,
    maxSelect: 1,
    cascadeDelete: false
  });
  report.addedFields.push({ name: 'reservation', dryRun: !apply });
} else {
  report.skipped.push('field:reservation');
}

if (!fields.some((f) => f.name === 'source')) {
  fields.push({
    name: 'source',
    type: 'text',
    required: false
  });
  report.addedFields.push({ name: 'source', dryRun: !apply });
} else {
  report.skipped.push('field:source');
}

if (!indexes.some((idx) => String(idx).includes('idx_hkp_usage_records_reservation'))) {
  indexes.push(UNIQUE_INDEX);
  report.addedIndexes.push({ index: UNIQUE_INDEX, dryRun: !apply });
} else {
  report.skipped.push('index:idx_hkp_usage_records_reservation');
}

if (apply && (report.addedFields.length || report.addedIndexes.length)) {
  await pb.collections.update(usage.id, { fields, indexes });
}

const outDir = path.join('docs', 'exports', 'usage_reservation_link');
fs.mkdirSync(outDir, { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
fs.writeFileSync(path.join(outDir, `migrate-${stamp}.json`), JSON.stringify(report, null, 2));
fs.writeFileSync(path.join(outDir, 'migrate-latest.json'), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
if (!apply) console.error('Dry-run only. Re-run with --apply to mutate schema.');
