import { PB } from '../pocketbase/schema.mjs';
import { isDemoMode } from './authService.js';
import { demoAddUsage, demoUsage } from './demoStore.js';
import { isCurrentMonth } from '../js/format.js';
import { getItem, loadCatalog } from './inventoryService.js';
import { getFullList, hkpPost, relationId } from './hkpApi.js';

const SOURCE_RESERVATION = '預借借出';
const SOURCE_MANUAL = '手動登記';

let cache = [];
let usageInFlight = false;

export function clearUsageCache() {
  cache = [];
}

function inferSource(row) {
  const explicit = String(row.source || '').trim();
  if (explicit) return explicit;
  if (relationId(row.reservation) || row.reservation) return SOURCE_RESERVATION;
  const note = String(row.note || '');
  if (note.includes(SOURCE_RESERVATION) || note.includes('reservation:')) return SOURCE_RESERVATION;
  return SOURCE_MANUAL;
}

function requestNoFromRow(row) {
  const expanded = row.expand?.reservation?.request_no;
  if (expanded) return expanded;
  const note = String(row.note || '');
  const m = note.match(/(?:預借借出|reservation:)\s*([A-Za-z0-9_-]+)/);
  return m ? m[1] : '';
}

export function mapUsage(row, item) {
  const assetId = relationId(row.asset) || row.asset_id;
  const propertyId = item?.propertyId || row.property_id || '';
  const propertyName = item?.name || row.property_name || '';
  return {
    id: row.id,
    propertyId,
    propertyName,
    assetId,
    userName: row.user_name,
    department: row.department,
    usedAt: row.used_at,
    purpose: row.purpose,
    note: row.note || '',
    source: inferSource(row),
    requestNo: requestNoFromRow(row),
    reservationId: relationId(row.reservation) || '',
    loanId: relationId(row.loan) || row.loan_id
  };
}

export async function loadUsage() {
  if (isDemoMode()) {
    cache = demoUsage().map((row) => mapUsage(row, getItem(relationId(row.asset))));
    return cache;
  }
  let rows;
  try {
    rows = await getFullList(PB.usage, {
      sort: '-used_at',
      expand: 'reservation'
    });
  } catch {
    rows = await getFullList(PB.usage, { sort: '-used_at' });
  }
  cache = (rows || []).map((row) => mapUsage(row, getItem(relationId(row.asset))));
  return cache;
}

export function listUsage(propertyId) {
  const logs = Array.isArray(cache) ? cache.slice() : [];
  if (!propertyId) return logs;
  return logs.filter((log) => log.propertyId === propertyId || log.assetId === propertyId);
}

export async function addUsage({ propertyId, userName, userNumber, department, usedAt, purpose, note }) {
  if (usageInFlight) throw new Error('登記處理中，請勿重複送出');
  const item = getItem(propertyId);
  if (!item) throw new Error('找不到財產');
  if (!String(userName || '').trim()) throw new Error('請填寫使用人姓名');
  if (String(userNumber || '').trim().length < 4) throw new Error('學號或教職員編號至少 4 個字元');
  if (!String(purpose || '').trim()) throw new Error('請填寫使用用途');
  if (!usedAt) throw new Error('請填寫使用時間');
  usageInFlight = true;
  try {
    const payload = {
      asset_id: item.id,
      user_name: userName,
      user_number: userNumber,
      department,
      used_at: new Date(usedAt).toISOString(),
      purpose,
      note: note || null
    };
    const data = isDemoMode()
      ? demoAddUsage(payload)
      : await hkpPost('/api/hkproperty/usage', payload);
    await loadCatalog();
    await loadUsage();
    return { entry: mapUsage(data, item), item: getItem(propertyId) };
  } finally {
    usageInFlight = false;
  }
}

export function monthUsageCount() {
  return cache.filter((log) => isCurrentMonth(log.usedAt)).length;
}
