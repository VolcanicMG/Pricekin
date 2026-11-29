import { afterAll, describe, expect, it } from 'vitest';
import { pool, query } from '@/lib/db';
import { getDealStats } from './stats';

// Force every pooled connection into a far-off zone as a startup parameter (a connect-hook query races the first one).
pool.options.options = '-c timezone=Pacific/Kiritimati';
afterAll(() => pool.end());

describe('L-14 UTC day bucketing', () => {
  it('L-14: daily buckets follow UTC, not the session timezone', async () => {
    const [tz] = await query<{ tz: string }>("select current_setting('TimeZone') as tz");
    expect(tz!.tz).toBe('Pacific/Kiritimati');
    const [p] = await query<{ id: string }>("insert into products (title) values ('Tzium') returning id");
    const [l] = await query<{ id: string }>("insert into listings (product_id, retailer, url, created_at) values ($1, 'tz.example', 'https://tz.example/1', now() - interval '60 days') returning id", [p!.id]);
    // 23:30 UTC and 00:30 UTC next day: two UTC days, but one day in UTC+14.
    await query("insert into price_points (listing_id, observed_at, price_cents, in_stock) values ($1, date_trunc('day', now() at time zone 'UTC' - interval '3 days') at time zone 'UTC' + interval '23 hours 30 minutes', 100, true), ($1, date_trunc('day', now() at time zone 'UTC' - interval '2 days') at time zone 'UTC' + interval '30 minutes', 200, true)", [l!.id]);
    const d = await getDealStats(p!.id, '00000000-0000-4000-8000-0000000000aa');
    expect(d.windows[0]!.points).toBe(2);
  });
});
