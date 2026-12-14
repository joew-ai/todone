import { expect, it } from 'vitest';
import { isValidDueDate, isValidTodoTitle, isOverdue } from '../../../shared/todoContract';

it('counts Unicode code points after trimming on both sides of the title boundary', () => {
  expect(isValidTodoTitle('   ')).toBe(false);
  expect(isValidTodoTitle(['task'])).toBe(false);
  expect(isValidTodoTitle('  ' + '🌲'.repeat(200) + ' ')).toBe(true);
  expect(isValidTodoTitle('a'.repeat(201))).toBe(false);
});

it.each([
  '2027-02-29',
  '2028-02-30',
  '2028-04-31',
  '2026-12-01T00:00:00Z',
  '2026-1-01',
  '0000-01-01',
  '',
  null,
  42,
])('rejects invalid date %s', (value) => expect(isValidDueDate(value)).toBe(false));

it.each(['2028-02-29', '2027-01-31', '0001-01-01', '9999-12-31'])(
  'accepts calendar date %s',
  (value) => expect(isValidDueDate(value)).toBe(true),
);

it.each([
  ['America/Chicago', '2026-03-08', '2026-03-09T05:00:00Z'],
  ['America/Chicago', '2026-11-01', '2026-11-02T06:00:00Z'],
  ['Pacific/Kiritimati', '2028-02-29', '2028-02-29T10:00:00Z'],
  ['Asia/Kathmandu', '2026-12-31', '2026-12-31T18:15:00Z'],
])('uses local midnight after %s %s', (zone, dueDate, boundary) => {
  const midnight = new Date(boundary);
  expect(isOverdue(dueDate, zone, new Date(midnight.getTime() - 1))).toBe(false);
  expect(isOverdue(dueDate, zone, midnight)).toBe(true);
  expect(isOverdue(undefined, zone, midnight)).toBe(false);
});

it('keeps the date visible without an overdue claim for an unsupported household timezone', () => {
  expect(isOverdue('2020-01-01', 'Invalid/Zone', new Date('2026-01-01T00:00:00Z'))).toBe(false);
});
