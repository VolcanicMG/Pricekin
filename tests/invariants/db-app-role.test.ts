// security S0 (v0.5): the app role runs with server-side timeouts, so a stuck query or an abandoned
// transaction can't pin connections or hold locks (A3 owner writes rely on this).
import { afterAll, describe, expect, it } from 'vitest';
import { pool, query } from '@/lib/db';

afterAll(() => pool.end());

const ms = async (name: string) => {
  const [r] = await query<{ v: string }>('select setting as v from pg_settings where name = $1', [name]);
  return Number(r!.v); // pg_settings reports these in ms
};

describe('pricekin_app timeouts', () => {
  it('connects as pricekin_app', async () => {
    const [r] = await query<{ u: string }>('select current_user as u');
    expect(r!.u).toBe('pricekin_app');
  });

  for (const name of ['statement_timeout', 'idle_in_transaction_session_timeout'])
    it(`${name} is set (0 = unlimited is a fail) and ≤ 60 s`, async () => {
      const v = await ms(name);
      expect(v).toBeGreaterThan(0);
      expect(v).toBeLessThanOrEqual(60_000);
    });

  it('a runaway statement is cancelled by the server', { timeout: 70_000 }, async () => {
    const limit = await ms('statement_timeout');
    if (!limit) return expect(limit).toBeGreaterThan(0);
    await expect(query('select pg_sleep($1)', [limit / 1000 + 1])).rejects.toThrow(/statement timeout/);
  });
});
