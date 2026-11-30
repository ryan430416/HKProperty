import { getStaffClient } from '../pb.js';
import { clientError, json, methodNotAllowed, readJson, safeError } from '../http.js';
import { assertTransition, RESERVATION_STATUS } from '../status.js';

const USAGE_SOURCE_RESERVATION = '預借借出';
const OUT_STATUSES = new Set([
  RESERVATION_STATUS.CHECKED_OUT,
  RESERVATION_STATUS.RETURN_REQUESTED,
  RESERVATION_STATUS.OVERDUE
]);

async function loadReservation(client, idOrNo) {
  const key = String(idOrNo || '').trim();
  try {
    return await client.collection('hkp_reservations').getOne(key);
  } catch {
    return client.collection('hkp_reservations').getFirstListItem(`request_no = "${key.replace(/"/g, '')}"`);
  }
}

async function findUsageByReservation(client, reservationId) {
  const id = String(reservationId || '').replace(/"/g, '');
  if (!id) return null;
  try {
    return await client.collection('hkp_usage_records').getFirstListItem(`reservation = "${id}"`);
  } catch {
    return null;
  }
}

function isMissingFieldError(error) {
  const msg = String(error?.message || error?.data?.message || '').toLowerCase();
  return msg.includes('reservation') || msg.includes('unknown field') || msg.includes('invalid');
}

function isUniqueConflict(error) {
  const status = error?.status || error?.response?.status;
  const msg = String(error?.message || '').toLowerCase();
  return status === 400 && (msg.includes('unique') || msg.includes('reservation'));
}

/**
 * Preferred path: PocketBase hook runs reservation + usage + count in one DB transaction.
 */
async function checkoutViaHook(client, { id, condition, idempotencyKey }) {
  try {
    const result = await client.send('/api/hkp/staff/reservation-checkout', {
      method: 'POST',
      body: { id, condition, idempotencyKey }
    });
    if (result?.ok && result?.id) return { ok: true, via: 'hook', ...result };
    return null;
  } catch (error) {
    const status = error?.status || error?.response?.status || 0;
    // Hook not deployed / route missing → caller may use constrained fallback.
    if (status === 404) return null;
    throw error;
  }
}

/**
 * Fallback when hook is unavailable. Not a real transaction.
 * Relies on unique(reservation) + write usage first, then count, then status.
 * Never reports success unless a usage row for this reservation exists.
 */
async function checkoutViaRest(client, user, row, { condition, idempotencyKey }) {
  const existing = await findUsageByReservation(client, row.id);
  if (OUT_STATUSES.has(row.status) && existing) {
    return {
      ok: true,
      id: row.id,
      status: row.status,
      usageId: existing.id,
      idempotent: true,
      via: 'rest',
      consistency: 'unique_constraint_fallback'
    };
  }

  if (!OUT_STATUSES.has(row.status)) {
    assertTransition(row.status, RESERVATION_STATUS.CHECKED_OUT);
  }

  const asset = await client.collection('hkp_assets').getOne(row.asset, {
    fields: 'id,property_id,name,usage_count,availability_status'
  });
  const now = new Date().toISOString();
  let usage = existing;
  let repaired = false;
  let createdUsage = false;

  if (!usage) {
    try {
      usage = await client.collection('hkp_usage_records').create({
        asset: row.asset,
        reservation: row.id,
        user_name: row.borrower_name,
        department: row.borrower_unit,
        purpose: row.purpose || USAGE_SOURCE_RESERVATION,
        used_at: row.checked_out_at || now,
        property_id: asset.property_id || '',
        property_name: asset.name || '',
        source: USAGE_SOURCE_RESERVATION,
        note: `${USAGE_SOURCE_RESERVATION} ${row.request_no || row.id}`
      });
      createdUsage = true;
    } catch (error) {
      if (isUniqueConflict(error)) {
        usage = await findUsageByReservation(client, row.id);
        createdUsage = false;
      } else if (isMissingFieldError(error)) {
        const err = new Error('usage_reservation_field_missing');
        err.status = 503;
        err.code = 'migration_required';
        throw err;
      } else {
        throw error;
      }
    }

    if (!usage) {
      const err = new Error('usage_record_missing');
      err.status = 500;
      throw err;
    }

    // Only +1 when this request actually inserted the usage row.
    if (createdUsage) {
      await client.collection('hkp_assets').update(row.asset, {
        availability_status: 'checked_out',
        usage_count: Number(asset.usage_count || 0) + 1
      });
      repaired = OUT_STATUSES.has(row.status);
    } else if (asset.availability_status !== 'checked_out') {
      await client.collection('hkp_assets').update(row.asset, {
        availability_status: 'checked_out'
      });
    }
  } else if (asset.availability_status !== 'checked_out') {
    await client.collection('hkp_assets').update(row.asset, {
      availability_status: 'checked_out'
    });
  }

  let status = row.status;
  if (!OUT_STATUSES.has(row.status)) {
    const updated = await client.collection('hkp_reservations').update(row.id, {
      status: RESERVATION_STATUS.CHECKED_OUT,
      checked_out_at: now,
      handled_by: user.id,
      condition_out: String(condition || '').trim(),
      idempotency_key: idempotencyKey || row.idempotency_key || row.id
    });
    status = updated.status;
  }

  const confirmed = await findUsageByReservation(client, row.id);
  if (!confirmed) {
    const err = new Error('checkout_incomplete_usage_missing');
    err.status = 500;
    throw err;
  }

  return {
    ok: true,
    id: row.id,
    status,
    usageId: confirmed.id,
    idempotent: Boolean(existing) && OUT_STATUSES.has(row.status),
    repaired,
    via: 'rest',
    consistency: 'unique_constraint_fallback'
  };
}

export default async function handler(req, res) {
  if (req.method !== 'POST') return methodNotAllowed(res);
  try {
    const { client, user } = await getStaffClient(req.headers.authorization);
    const body = await readJson(req);
    const idOrNo = body.id || body.requestNo;
    const condition = String(body.condition || '').trim();
    const idempotencyKey = String(body.idempotencyKey || body.id || '').trim();

    const hooked = await checkoutViaHook(client, {
      id: idOrNo,
      condition,
      idempotencyKey
    });
    if (hooked) {
      return json(res, 200, hooked);
    }

    const row = await loadReservation(client, idOrNo);
    const result = await checkoutViaRest(client, user, row, { condition, idempotencyKey });
    return json(res, 200, result);
  } catch (error) {
    if (error?.code === 'migration_required' || error?.message === 'usage_reservation_field_missing') {
      return json(res, 503, {
        error: 'migration_required',
        detail: 'hkp_usage_records.reservation field/unique index required before checkout'
      });
    }
    if (error?.message?.includes('不允許')) return clientError(res, 409, 'invalid_transition');
    return safeError(res, error);
  }
}
