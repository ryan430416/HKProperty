/**
 * Reconcile hkp_assets.usage_count using:
 *   expected = imported_baseline_count + post_cutover_usage_records
 *
 * FORBIDDEN model: usage_count === count(usage_records)
 * Legacy imported totals are NOT fully present in hkp_usage_records.
 *
 * Default: dry-run only. Never prints PII / tokens / verification codes.
 * Never deletes reservation, usage, or operation logs.
 * Observation period: do not apply without owner confirmation after 2026-09-25.
 *
 * Usage:
 *   node scripts/reconcile-asset-usage-count.mjs --property-id=1000344000
 *   node scripts/reconcile-asset-usage-count.mjs --property-id=1000344000 --apply --confirm=YES
 */
import fs from 'node:fs';
import PocketBase from 'pocketbase';

/** Formal rebuild Production cutover (Phase 3A merge / Ready). Documented only — no schema field. */
export const SYSTEM_CUTOVER_TIME = '2026-09-15T16:43:00.000Z';
export const SYSTEM_CUTOVER_EVIDENCE = 'docs/PHASE3A_PRODUCTION_ACCEPTANCE.md §1 部署時間（約）';

/**
 * Known imported baselines preserved outside incomplete usage_records.
 * 1000344000: value captured immediately before 3A.2 Production smoke checkout.
 */
const KNOWN_BASELINES = {
  '1000344000': {
    imported_baseline_count: 3,
    evidence_source: [
      'docs/exports/phase3a/prod-smoke-results.json → smoke.usage_plus_one detail before=3,after=4',
      'docs/exports/phase3_observation/smoke-impact-audit.json → property_id 1000344000'
    ],
    smoke_side_effect: {
      before: 3,
      after: 4,
      checkout_completed: true,
      cleanup_deleted_reservation_and_usage_row: true,
      cleanup_did_not_rollback_usage_count: true
    },
    recommended_correction: { from: 4, to: 3, forbid_zero: true }
  }
};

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

function parseArgs(argv) {
  const out = { propertyId: '', apply: false, confirm: '' };
  for (const arg of argv) {
    if (arg.startsWith('--property-id=')) out.propertyId = arg.slice('--property-id='.length).trim();
    else if (arg === '--apply') out.apply = true;
    else if (arg.startsWith('--confirm=')) out.confirm = arg.slice('--confirm='.length).trim();
  }
  return out;
}

const SMOKE_RE = /prod-smoke|preview-smoke|preview-tmp|prod-smoke-tmp|previews?-tmp|smoke-3a|phase3a.*smoke|preview煙測|production煙測/i;
const OPEN_RESERVATION = '(status = "pending" || status = "approved" || status = "checked_out" || status = "return_requested" || status = "overdue")';

function isSoftDeleted(row) {
  if (!row || typeof row !== 'object') return false;
  if (row.is_deleted === true || row.deleted === true) return true;
  const deletedAt = row.deleted_at ?? row.deletedAt;
  return deletedAt != null && String(deletedAt).trim() !== '';
}

function isSmokeOrPreviewUsage(row) {
  const blob = [row.purpose, row.note, row.property_id, row.property_name]
    .map((v) => String(v || ''))
    .join(' ');
  return SMOKE_RE.test(blob);
}

function usedAtMs(row) {
  const raw = row.used_at || row.created || null;
  if (!raw) return null;
  const t = Date.parse(String(raw).replace(' ', 'T'));
  return Number.isFinite(t) ? t : null;
}

function isIncompleteCheckoutUsage(row, openReservationIds) {
  const note = String(row.note || '');
  const m = note.match(/reservation:([a-z0-9]+)/i);
  if (m && openReservationIds.has(m[1])) return true;
  if (row.reservation && openReservationIds.has(String(row.reservation))) return true;
  if (row.loan && openReservationIds.has(String(row.loan))) return true;
  const status = String(row.status || row.usage_status || '').toLowerCase();
  if (status && ['checked_out', 'pending', 'approved', 'return_requested', 'overdue', 'open'].includes(status)) {
    return true;
  }
  return false;
}

function sanitizeUsageSummary(row, flags) {
  return {
    id: row.id,
    used_at: row.used_at || null,
    created: row.created || null,
    post_cutover: flags.postCutover,
    excluded_soft_deleted: flags.softDeleted,
    excluded_smoke_preview: flags.smoke,
    excluded_incomplete_checkout: flags.incomplete,
    excluded_pre_cutover: flags.preCutover,
    included_post_cutover: flags.included
  };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.propertyId) {
    console.error('Usage: node scripts/reconcile-asset-usage-count.mjs --property-id=<id> [--apply --confirm=YES]');
    console.error('Model: expected = imported_baseline_count + post_cutover_usage_records');
    console.error('Forbidden: equating usage_count to total usage_records.');
    process.exit(2);
  }

  const env = { ...readEnv('.env'), ...readEnv('.env.local'), ...readEnv('.env.service.local') };
  const pb = new PocketBase(env.POCKETBASE_URL || env.VITE_POCKETBASE_URL);
  pb.autoCancellation(false);

  const authCandidates = [
    [env.HKP_FORMAL_ADMIN_EMAIL, env.HKP_FORMAL_PASSWORD],
    [env.POCKETBASE_SERVICE_EMAIL, env.POCKETBASE_SERVICE_PASSWORD]
  ].filter(([e, p]) => e && p);

  let authed = false;
  let lastAuthError = null;
  for (const [email, password] of authCandidates) {
    try {
      pb.authStore.clear();
      await pb.collection('hkp_staff_users').authWithPassword(email, password);
      authed = true;
      break;
    } catch (e) {
      lastAuthError = e;
      break; // one failure path only — do not hammer auth
    }
  }

  // If auth fails, still emit evidence-based dry-run for known baseline assets (no writes).
  if (!authed) {
    const knownOffline = KNOWN_BASELINES[args.propertyId];
    if (!knownOffline || args.apply) {
      throw new Error(`auth_failed status=${lastAuthError?.status || 'n/a'}`);
    }
    let prior = {};
    try {
      prior = JSON.parse(fs.readFileSync('docs/exports/phase3_observation/smoke-impact-audit.json', 'utf8'));
    } catch { /* optional */ }
    const formal = (prior.formal_assets_touched_by_smoke || [])
      .find((r) => r.property_id === args.propertyId) || {};
    const current = formal.usage_count_current ?? knownOffline.smoke_side_effect.after;
    const postCutover = 0;
    const expected = knownOffline.imported_baseline_count + postCutover;
    const report = {
      mode: 'dry-run_evidence_only',
      auth: {
        ok: false,
        http_status: lastAuthError?.status || null,
        pb_message: lastAuthError?.response?.message || lastAuthError?.data?.message || null,
        note: 'Live PB read skipped due to auth failure; values from smoke evidence + last audit.'
      },
      model: 'imported_baseline_count + post_cutover_usage_records',
      forbidden_model: 'usage_count = count(usage_records)',
      audited_at: new Date().toISOString(),
      cutover_time: SYSTEM_CUTOVER_TIME,
      cutover_evidence: SYSTEM_CUTOVER_EVIDENCE,
      property_id: args.propertyId,
      asset_id: formal.asset_id || null,
      availability_status: formal.availability_status || null,
      imported_baseline_count: knownOffline.imported_baseline_count,
      post_cutover_usage_records: postCutover,
      usage_records_total_present: formal.usage_record_ids_all_count ?? 0,
      current_usage_count: current,
      expected_usage_count: expected,
      unexplained_delta: current - expected,
      evidence_source: knownOffline.evidence_source,
      smoke_side_effect: knownOffline.smoke_side_effect,
      eligibility_for_post_observation_fix: {
        known_baseline: true,
        current_usage_count_is_4: current === 4,
        expected_is_3: expected === 3,
        unexplained_delta_is_plus_1: current - expected === 1,
        asset_available: formal.availability_status === 'available',
        no_open_reservations: (formal.reservation_ids_smoke_purpose || []).length === 0
          && (formal.reservation_ids_all || []).length === 0,
        forbid_zero_correction: true,
        owner_confirmation_required: true,
        observation_ends: '2026-09-25',
        may_propose_fix_4_to_3: current === 4 && expected === 3 && formal.availability_status === 'available'
      },
      recommended_correction: knownOffline.recommended_correction,
      recommendation: 'After 2026-09-25 owner confirmation: set usage_count 4→3 (NOT 0). Re-run live dry-run when auth recovers before apply.',
      schema_proposal_for_3b: {
        status: 'proposal_only_observation_forbids_schema_change',
        options: ['legacy_usage_count', 'usage_count_baseline']
      },
      apply_result: null
    };
    fs.mkdirSync('docs/exports/phase3_observation', { recursive: true });
    const outPath = 'docs/exports/phase3_observation/usage-count-reconciliation.json';
    fs.writeFileSync(outPath, JSON.stringify(report, null, 2));
    console.log(JSON.stringify({
      mode: report.mode,
      property_id: report.property_id,
      cutover_time: report.cutover_time,
      imported_baseline_count: report.imported_baseline_count,
      post_cutover_usage_records: report.post_cutover_usage_records,
      current_usage_count: report.current_usage_count,
      expected_usage_count: report.expected_usage_count,
      unexplained_delta: report.unexplained_delta,
      evidence_source: report.evidence_source,
      recommendation: report.recommendation,
      eligibility: report.eligibility_for_post_observation_fix,
      export: outPath
    }, null, 2));
    return;
  }

  const asset = await pb.collection('hkp_assets').getFirstListItem(
    `property_id = "${args.propertyId.replace(/"/g, '')}"`,
    {
      fields: 'id,property_id,usage_count,availability_status,enabled,is_active,is_borrowable,deleted_at'
    }
  );

  let usages = [];
  try {
    usages = await pb.collection('hkp_usage_records').getFullList({
      filter: `asset = "${asset.id}"`,
      fields: 'id,asset,purpose,note,used_at,created,updated'
    });
  } catch (e) {
    throw new Error(`usage_list_failed status=${e?.status || 'n/a'}`);
  }

  const openReservations = await pb.collection('hkp_reservations').getFullList({
    filter: `asset = "${asset.id}" && ${OPEN_RESERVATION}`,
    fields: 'id,status,created,updated,purpose'
  }).catch(() => []);
  const openReservationIds = new Set((openReservations || []).map((r) => r.id));

  const cutoverMs = Date.parse(SYSTEM_CUTOVER_TIME);
  const known = KNOWN_BASELINES[asset.property_id] || null;

  let postCutover = 0;
  let excludedSoft = 0;
  let excludedSmoke = 0;
  let excludedIncomplete = 0;
  let excludedPreCutover = 0;
  const summaries = [];

  for (const row of usages || []) {
    const softDeleted = isSoftDeleted(row);
    const smoke = isSmokeOrPreviewUsage(row);
    const incomplete = !softDeleted && !smoke
      ? isIncompleteCheckoutUsage(row, openReservationIds)
      : false;
    const ts = usedAtMs(row);
    const preCutover = ts != null && ts < cutoverMs;
    const postCutoverFlag = ts == null || ts >= cutoverMs;
    const included = !softDeleted && !smoke && !incomplete && postCutoverFlag;

    if (softDeleted) excludedSoft += 1;
    else if (smoke) excludedSmoke += 1;
    else if (incomplete) excludedIncomplete += 1;
    else if (preCutover) excludedPreCutover += 1;
    if (included) postCutover += 1;

    summaries.push(sanitizeUsageSummary(row, {
      softDeleted,
      smoke,
      incomplete,
      preCutover,
      postCutover: postCutoverFlag,
      included
    }));
  }

  const current = Number(asset.usage_count || 0);
  const importedBaseline = known ? known.imported_baseline_count : null;
  const expected = importedBaseline == null ? null : importedBaseline + postCutover;
  const unexplainedDelta = expected == null ? null : current - expected;

  const eligibility = {
    known_baseline: Boolean(known),
    current_usage_count_is_4: current === 4,
    expected_is_3: expected === 3,
    unexplained_delta_is_plus_1: unexplainedDelta === 1,
    asset_available: asset.availability_status === 'available',
    no_open_reservations: (openReservations || []).length === 0,
    forbid_zero_correction: known?.recommended_correction?.forbid_zero !== false,
    owner_confirmation_required: true,
    observation_ends: '2026-09-25',
    may_propose_fix_4_to_3: false
  };
  eligibility.may_propose_fix_4_to_3 = Boolean(known)
    && eligibility.current_usage_count_is_4
    && eligibility.expected_is_3
    && eligibility.unexplained_delta_is_plus_1
    && eligibility.asset_available
    && eligibility.no_open_reservations;

  let recommendation;
  if (known?.recommended_correction) {
    recommendation = eligibility.may_propose_fix_4_to_3
      ? `After 2026-09-25 owner confirmation: set usage_count ${known.recommended_correction.from}→${known.recommended_correction.to} (NOT 0). Smoke side-effect; baseline preserved.`
      : `Known baseline asset: expected=${expected}, current=${current}. Do not set to 0. Re-check eligibility before apply.`;
  } else if (importedBaseline == null) {
    recommendation = 'No imported_baseline_count on file. Do NOT overwrite usage_count with usage_records total. Record baseline before any correction.';
  } else {
    recommendation = unexplainedDelta === 0
      ? 'In balance under baseline+post_cutover model.'
      : `Unexplained delta=${unexplainedDelta}. Investigate before any write.`;
  }

  const report = {
    mode: args.apply ? 'apply_attempt' : 'dry-run',
    model: 'imported_baseline_count + post_cutover_usage_records',
    forbidden_model: 'usage_count = count(usage_records)',
    audited_at: new Date().toISOString(),
    cutover_time: SYSTEM_CUTOVER_TIME,
    cutover_evidence: SYSTEM_CUTOVER_EVIDENCE,
    property_id: asset.property_id,
    asset_id: asset.id,
    availability_status: asset.availability_status,
    enabled: asset.enabled,
    soft_deleted_asset: isSoftDeleted(asset),
    imported_baseline_count: importedBaseline,
    post_cutover_usage_records: postCutover,
    usage_records_total_present: (usages || []).length,
    current_usage_count: current,
    expected_usage_count: expected,
    unexplained_delta: unexplainedDelta,
    evidence_source: known?.evidence_source || ['none — baseline unknown without schema field'],
    smoke_side_effect: known?.smoke_side_effect || null,
    excluded: {
      soft_deleted: excludedSoft,
      smoke_or_preview: excludedSmoke,
      incomplete_checkout: excludedIncomplete,
      pre_cutover: excludedPreCutover
    },
    open_reservation_ids: (openReservations || []).map((r) => r.id),
    open_reservation_statuses: (openReservations || []).map((r) => ({ id: r.id, status: r.status })),
    usage_record_summaries: summaries,
    eligibility_for_post_observation_fix: eligibility,
    recommended_correction: known?.recommended_correction || null,
    recommendation,
    schema_proposal_for_3b: {
      status: 'proposal_only_observation_forbids_schema_change',
      options: ['legacy_usage_count', 'usage_count_baseline']
    },
    apply_result: null
  };

  if (args.apply) {
    const target = known?.recommended_correction?.to;
    if (args.confirm !== 'YES') {
      report.apply_result = { applied: false, reason: 'missing_confirm_YES' };
    } else if (target !== 3 || known?.recommended_correction?.from !== 4) {
      report.apply_result = { applied: false, reason: 'not_the_approved_4_to_3_case' };
    } else if (!eligibility.may_propose_fix_4_to_3) {
      report.apply_result = { applied: false, reason: 'eligibility_failed' };
    } else if (current !== 4) {
      report.apply_result = { applied: false, reason: 'current_usage_count_changed_stop' };
    } else if (process.env.ALLOW_USAGE_COUNT_RECONCILE_APPLY !== '1') {
      report.apply_result = {
        applied: false,
        reason: 'apply_blocked_until_ALLOW_USAGE_COUNT_RECONCILE_APPLY=1_after_owner_confirmation_post_2026-09-25'
      };
    } else {
      const before = current;
      const after = 3;
      await pb.collection('hkp_assets').update(asset.id, { usage_count: after });
      await pb.collection('hkp_operation_logs').create({
        action: 'usage_count_reconciliation',
        entity_type: 'hkp_assets',
        entity_id: asset.id,
        asset: asset.id,
        actor: pb.authStore.record?.id || '',
        actor_name: pb.authStore.record?.role || 'admin',
        detail: {
          event: 'usage_count_reconciliation',
          property_id: asset.property_id,
          before,
          after,
          reason: '回復 Production smoke 執行前已保存的歷史基準值',
          evidence: 'phase3a prod smoke result / smoke impact audit',
          cutover_time: SYSTEM_CUTOVER_TIME,
          at: new Date().toISOString()
        }
      }).catch(() => {});
      report.apply_result = { applied: true, before, after };
    }
  }

  fs.mkdirSync('docs/exports/phase3_observation', { recursive: true });
  const outPath = 'docs/exports/phase3_observation/usage-count-reconciliation.json';
  fs.writeFileSync(outPath, JSON.stringify(report, null, 2));

  console.log(JSON.stringify({
    mode: report.mode,
    property_id: report.property_id,
    cutover_time: report.cutover_time,
    imported_baseline_count: report.imported_baseline_count,
    post_cutover_usage_records: report.post_cutover_usage_records,
    current_usage_count: report.current_usage_count,
    expected_usage_count: report.expected_usage_count,
    unexplained_delta: report.unexplained_delta,
    evidence_source: report.evidence_source,
    recommendation: report.recommendation,
    eligibility: report.eligibility_for_post_observation_fix,
    export: outPath,
    apply_result: report.apply_result
  }, null, 2));
}

main().catch((e) => {
  console.error('FATAL', e?.status || e?.message || e);
  process.exit(1);
});
