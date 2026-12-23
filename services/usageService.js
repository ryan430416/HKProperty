import { PB } from '../pocketbase/schema.mjs';
import { isDemoMode } from './authService.js';
import { demoAddUsage, demoUsage } from './demoStore.js';
import { isCurrentMonth } from '../js/format.js';
import { getItem, loadCatalog } from './inventoryService.js';
import { getFullList, hkpPost, relationId } from './hkpApi.js';
import { listLoans } from './loanService.js';

let cache = [];
let usageInFlight = false;

export function clearUsageCache() {
  cache = [];
}

export function mapUsage(row, item) {
  const assetId = relationId(row.asset) || row.asset_id;
  return {
    id: row.id,
    propertyId: item?.propertyId || row.property_id,
    assetId,
    userName: row.user_name,
    department: row.department,
    usedAt: row.used_at,
    purpose: row.purpose,
    note: row.note || '',
    loanId: relationId(row.loan) || row.loan_id
  };
}

export async function loadUsage() {
  if (isDemoMode()) {
    cache = demoUsage().map((row) => mapUsage(row, getItem(relationId(row.asset))));
    return cache;
  }
  const rows = await getFullList(PB.usage, { sort: '-used_at' });
  cache = (rows || []).map((row) => mapUsage(row, getItem(relationId(row.asset))));
  return cache;
}

export function listUsage(propertyId) {
  const linkedLoans = new Set(cache.map((log) => log.loanId).filter(Boolean));
  const publicFills = listLoans(propertyId)
    .filter((loan) => loan.status === 'returned' && loan.checkoutOperator === '公開填報'
      && !linkedLoans.has(loan.recordId) && !linkedLoans.has(loan.id))
    .map((loan) => ({
      id: loan.recordId,
      propertyId: loan.propertyId,
      assetId: loan.assetId,
      userName: loan.borrowerName,
      department: loan.borrowerDepartment,
      usedAt: loan.checkedOutAt,
      purpose: loan.purpose,
      note: loan.note,
      loanId: loan.recordId
    }));
  const logs = propertyId
    ? cache.filter((log) => log.propertyId === propertyId || log.assetId === propertyId)
    : cache;
  return [...logs, ...publicFills].sort((leftLog, rightLog) => new Date(rightLog.usedAt) - new Date(leftLog.usedAt));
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
  return listUsage().filter((log) => isCurrentMonth(log.usedAt)).length;
}
