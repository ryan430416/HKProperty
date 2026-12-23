import { taipeiUsageDay, usageDateToIso } from './usageDates.js';

const ROC_YEAR_OFFSET = 1911;

export function currentAcademicSemester(date = Date.now()) {
  const [year, month] = taipeiUsageDay(date).split('-').map(Number);
  return {
    academicYear: year - ROC_YEAR_OFFSET - (month < 8 ? 1 : 0),
    semester: month >= 2 && month <= 7 ? 2 : 1
  };
}

export function academicSemesterRange(academicYear, semester) {
  const year = Number(academicYear);
  const term = Number(semester);
  const startYear = year + ROC_YEAR_OFFSET;
  const nextYear = startYear + 1;
  if (!Number.isInteger(year) || year < 1 || nextYear > 9999) throw new Error('請輸入有效的民國學年度');
  if (term !== 1 && term !== 2) throw new Error('請選擇第 1 或第 2 學期');

  return {
    label: `${year}學年度第${term}學期`,
    startDay: term === 1 ? `${startYear}-08-01` : `${nextYear}-02-01`,
    lastDay: term === 1 ? `${nextYear}-01-31` : `${nextYear}-07-31`,
    endExclusiveDay: term === 1 ? `${nextYear}-02-01` : `${nextYear}-08-01`
  };
}

export function isInAcademicSemester(value, period) {
  const timestamp = usageDateToIso(value);
  if (!timestamp) return false;
  const day = taipeiUsageDay(timestamp);
  return day >= period.startDay && day < period.endExclusiveDay;
}
