// v0.30 mainstream gift-relevant holidays for the Gifts calendar. Pure date math, no network, no dependency.

export type HolidayIcon = 'party' | 'heart' | 'egg' | 'flower' | 'tie' | 'flag' | 'pumpkin' | 'turkey' | 'tag' | 'candle' | 'tree';
export type Holiday = { date: string; name: string; icon: HolidayIcon };

const iso = (y: number, m: number, d: number) => `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
const addDays = (y: number, m: number, d: number, n: number) => {
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return iso(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate());
};

/** Day of month of the nth `weekday` (0 = Sunday) in month `m` (1-12). */
export function nthWeekday(y: number, m: number, weekday: number, n: number): number {
  const first = new Date(Date.UTC(y, m - 1, 1)).getUTCDay();
  return 1 + ((weekday - first + 7) % 7) + (n - 1) * 7;
}

/** Western Easter Sunday (anonymous Gregorian computus). */
export function easter(y: number): { m: number; d: number } {
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4;
  const f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  return { m: month, d: ((h + l - 7 * m + 114) % 31) + 1 };
}

// ponytail: Hanukkah's first night (evening) from a table, 2025-2036; replace with a Hebrew-calendar computation if it must run past 2036
const HANUKKAH: Record<number, string> = {
  2025: '12-14', 2026: '12-04', 2027: '12-24', 2028: '12-12', 2029: '12-01', 2030: '12-20',
  2031: '12-09', 2032: '11-27', 2033: '12-16', 2034: '12-06', 2035: '12-25', 2036: '12-13',
};

/** One year's list, in one array so another region can be added later. US mainstream set plus Black Friday / Cyber Monday. */
function yearHolidays(y: number): Holiday[] {
  const e = easter(y);
  const thanks = nthWeekday(y, 11, 4, 4);
  const list: Holiday[] = [
    { date: iso(y, 1, 1), name: "New Year's Day", icon: 'party' },
    { date: iso(y, 2, 14), name: "Valentine's Day", icon: 'heart' },
    { date: iso(y, e.m, e.d), name: 'Easter', icon: 'egg' },
    { date: iso(y, 5, nthWeekday(y, 5, 0, 2)), name: "Mother's Day", icon: 'flower' },
    { date: iso(y, 6, nthWeekday(y, 6, 0, 3)), name: "Father's Day", icon: 'tie' },
    { date: iso(y, 7, 4), name: 'Independence Day', icon: 'flag' },
    { date: iso(y, 10, 31), name: 'Halloween', icon: 'pumpkin' },
    { date: iso(y, 11, thanks), name: 'Thanksgiving', icon: 'turkey' },
    { date: addDays(y, 11, thanks, 1), name: 'Black Friday', icon: 'tag' },
    { date: addDays(y, 11, thanks, 4), name: 'Cyber Monday', icon: 'tag' },
    { date: iso(y, 12, 24), name: 'Christmas Eve', icon: 'tree' },
    { date: iso(y, 12, 25), name: 'Christmas Day', icon: 'tree' },
    { date: iso(y, 12, 31), name: "New Year's Eve", icon: 'party' },
  ];
  if (HANUKKAH[y]) list.push({ date: `${y}-${HANUKKAH[y]}`, name: 'Hanukkah (first night)', icon: 'candle' });
  return list;
}

/**
 * Holidays between two ISO dates (inclusive), sorted by date.
 * @param from `YYYY-MM-DD`
 * @param to `YYYY-MM-DD`
 */
export function holidaysBetween(from: string, to: string): Holiday[] {
  const out: Holiday[] = [];
  for (let y = Number(from.slice(0, 4)); y <= Number(to.slice(0, 4)); y++) out.push(...yearHolidays(y).filter((h) => h.date >= from && h.date <= to));
  return out.sort((a, b) => a.date.localeCompare(b.date));
}
