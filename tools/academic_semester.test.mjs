import assert from 'node:assert/strict';
import { test } from 'node:test';
import { academicSemesterRange, currentAcademicSemester, isInAcademicSemester } from '../shared/academicSemester.js';
import { toRocDate } from '../services/usageLogPdf.js';

test('academic semesters use the academic year of the August start', () => {
  assert.deepEqual(academicSemesterRange(115, 1), {
    label: '115學年度第1學期',
    startDay: '2026-08-01',
    lastDay: '2027-01-31',
    endExclusiveDay: '2027-02-01'
  });
  assert.deepEqual(academicSemesterRange('115', '2'), {
    label: '115學年度第2學期',
    startDay: '2027-02-01',
    lastDay: '2027-07-31',
    endExclusiveDay: '2027-08-01'
  });
  assert.equal(academicSemesterRange(114, 1).startDay, '2025-08-01');
  assert.equal(academicSemesterRange(116, 2).lastDay, '2028-07-31');
  for (const year of ['', 0, 115.5]) assert.throws(() => academicSemesterRange(year, 1), /有效的民國學年度/);
  assert.throws(() => academicSemesterRange(115, 3), /第 1 或第 2 學期/);
});

test('use Taiwan midnight to classify PocketBase dates at every boundary', () => {
  const periods = [academicSemesterRange(114, 2), academicSemesterRange(115, 1), academicSemesterRange(115, 2), academicSemesterRange(116, 1)];
  const cases = [
    ['2026-07-31 15:59:59.999Z', '114學年度第2學期'],
    ['2026-07-31 16:00:00.000Z', '115學年度第1學期'],
    ['2027-01-31T15:59:59.999Z', '115學年度第1學期'],
    ['2027-01-31T16:00:00.000Z', '115學年度第2學期'],
    ['2027-07-31T15:59:59.999Z', '115學年度第2學期'],
    ['2027-07-31T16:00:00.000Z', '116學年度第1學期']
  ];
  for (const [value, expected] of cases) {
    assert.deepEqual(periods.filter((period) => isInAcademicSemester(value, period)).map(({ label }) => label), [expected]);
    const { academicYear, semester } = currentAcademicSemester(value.replace(' ', 'T'));
    assert.equal(academicSemesterRange(academicYear, semester).label, expected);
  }
  assert.equal(isInAcademicSemester('2028-02-29', academicSemesterRange(116, 2)), true);
  assert.equal(isInAcademicSemester('2027-02-29', academicSemesterRange(115, 2)), false);
  assert.equal(toRocDate('2027-01-31 16:00:00.000Z'), '116/02/01');
});
