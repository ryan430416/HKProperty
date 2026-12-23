const TAIPEI_OFFSET_MS = 8 * 60 * 60 * 1000;

export function taipeiUsageDay(value = Date.now()) {
  return new Date(new Date(value).getTime() + TAIPEI_OFFSET_MS).toISOString().slice(0, 10);
}

export function usageDateToIso(value) {
  const raw = String(value ?? '').trim();
  const calendarDay = raw.match(/^\d{4}-\d{2}-\d{2}/)?.[0];
  if (calendarDay) {
    const noon = new Date(`${calendarDay}T12:00:00.000Z`);
    if (!Number.isFinite(noon.getTime()) || noon.toISOString().slice(0, 10) !== calendarDay) return '';
    if (raw === calendarDay) return noon.toISOString();
  }
  const date = new Date(raw.replace(/^(\d{4}-\d{2}-\d{2}) /, '$1T'));
  return Number.isFinite(date.getTime()) ? date.toISOString() : '';
}

export function usageDateError(borrowedAt, returnedAt) {
  if (!borrowedAt) return 'borrow_date_required';
  if (!returnedAt) return 'return_date_required';
  const today = taipeiUsageDay();
  if (taipeiUsageDay(borrowedAt) > today) return 'borrow_date_in_future';
  if (taipeiUsageDay(returnedAt) > today) return 'return_date_in_future';
  if (new Date(returnedAt) < new Date(borrowedAt)) return 'return_before_borrow';
  return '';
}

export const USAGE_DATE_MESSAGES = {
  borrow_date_required: '請填寫有效的借用日期',
  return_date_required: '請填寫有效的歸還日期',
  borrow_date_in_future: '借用日期不得晚於今天',
  return_date_in_future: '歸還日期不得晚於今天',
  return_before_borrow: '歸還日期不得早於借用日期'
};
