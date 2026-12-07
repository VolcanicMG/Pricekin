import { describe, expect, it } from 'vitest';
import { easter, holidaysBetween, nthWeekday } from './holidays';

const on = (name: string, y: number) => holidaysBetween(`${y}-01-01`, `${y}-12-31`).find((h) => h.name === name)?.date;

describe('v0.30 holidays', () => {
  it('Easter (computus)', () => {
    expect(easter(2024)).toEqual({ m: 3, d: 31 });
    expect(easter(2025)).toEqual({ m: 4, d: 20 });
    expect(easter(2026)).toEqual({ m: 4, d: 5 });
    expect(easter(2027)).toEqual({ m: 3, d: 28 });
    expect(easter(2038)).toEqual({ m: 4, d: 25 });
  });

  it('nth-weekday holidays', () => {
    expect(nthWeekday(2026, 5, 0, 2)).toBe(10);
    expect(on("Mother's Day", 2025)).toBe('2025-05-11');
    expect(on("Father's Day", 2026)).toBe('2026-06-21');
    expect(on("Father's Day", 2027)).toBe('2027-06-20');
  });

  it('Thanksgiving, Black Friday and Cyber Monday (incl. a month rollover)', () => {
    expect([on('Thanksgiving', 2025), on('Black Friday', 2025), on('Cyber Monday', 2025)]).toEqual(['2025-11-27', '2025-11-28', '2025-12-01']);
    expect([on('Thanksgiving', 2026), on('Black Friday', 2026), on('Cyber Monday', 2026)]).toEqual(['2026-11-26', '2026-11-27', '2026-11-30']);
    expect([on('Thanksgiving', 2028), on('Cyber Monday', 2028)]).toEqual(['2028-11-23', '2028-11-27']);
  });

  it('range spans years, sorted; Hanukkah from the table; fixed dates', () => {
    const r = holidaysBetween('2026-12-20', '2027-01-02');
    expect(r.map((h) => [h.date, h.name])).toEqual([
      ['2026-12-24', 'Christmas Eve'], ['2026-12-25', 'Christmas Day'], ['2026-12-31', "New Year's Eve"], ['2027-01-01', "New Year's Day"],
    ]);
    expect(on('Hanukkah (first night)', 2026)).toBe('2026-12-04');
    expect(on('Hanukkah (first night)', 2040)).toBeUndefined();
    expect(on('Independence Day', 2030)).toBe('2030-07-04');
  });
});
