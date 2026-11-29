// H4c: turn TOTP off for an account and revoke its sessions. Run: tsx --conditions=react-server scripts/reset-totp.ts <email>
import { audit } from '@/lib/audit/audit';
import { clearTotp } from '@/lib/auth/account';
import { pool, query, tx } from '@/lib/db';

try {
  const email = process.argv[2];
  if (!email) throw new Error('usage: reset-totp.ts <email>');
  const [u] = await query<{ id: string }>("select id from users where email = $1 and status <> 'deleted'", [email]);
  if (!u) throw new Error('no such user');
  await tx(async (c) => {
    await clearTotp(u.id, c);
    await audit({ action: 'admin.reset_totp', actorId: null, target: u.id, meta: { via: 'cli' } }, c);
  });
  console.log('TOTP reset and sessions revoked; the user re-enrolls at next login');
} catch (err) {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
} finally {
  await pool.end();
}
