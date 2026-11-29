import { afterAll, expect, it } from 'vitest';
import { pool, query } from '@/lib/db';

afterAll(() => pool.end());

it('app pool has non-zero statement and idle-in-transaction timeouts', async () => {
  const [r] = await query<{ s: string; i: string }>(
    `select current_setting('statement_timeout') s, current_setting('idle_in_transaction_session_timeout') i`,
  );
  expect(r!.s).not.toBe('0');
  expect(r!.i).not.toBe('0');
});
