// Prints a single-use, 24 h password reset link. Run: tsx --conditions=react-server scripts/reset-password.ts <email>
import { audit } from '@/lib/audit/audit';
import { issueResetToken, resetUrl } from '@/lib/auth/account';
import { pool, query } from '@/lib/db';

try {
  const email = process.argv[2];
  if (!email) throw new Error('usage: reset-password.ts <email>');
  if (!process.env.APP_ORIGIN) throw new Error('APP_ORIGIN is required to build the link');
  const [u] = await query<{ id: string }>("select id from users where email = $1 and status = 'active'", [email]);
  const token = u && (await issueResetToken(u.id));
  if (!u || !token) throw new Error('no such active user');
  await audit({ action: 'admin.reset_link', actorId: null, target: u.id, meta: { via: 'cli' } });
  console.log(resetUrl(token));
} catch (err) {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
} finally {
  await pool.end();
}
