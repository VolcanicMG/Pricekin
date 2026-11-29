// H3b: clear every lock and delay for an account. Run: tsx --conditions=react-server scripts/unlock.ts <email>
import { audit } from '@/lib/audit/audit';
import { unlockUser } from '@/lib/auth/lockout';
import { pool, query } from '@/lib/db';

try {
  const email = process.argv[2];
  if (!email) throw new Error('usage: unlock.ts <email>');
  const [u] = await query<{ id: string }>('select id from users where email = $1', [email]);
  if (!u) throw new Error('no such user');
  const n = await unlockUser(u.id);
  await audit({ action: 'admin.unlock', actorId: null, target: u.id, meta: { via: 'cli', rows: n } });
  console.log(`unlocked (${n} throttle row(s) cleared)`);
} catch (err) {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
} finally {
  await pool.end();
}
