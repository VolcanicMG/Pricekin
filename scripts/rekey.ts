// C3: re-seal every secret under the primary APP_KEY. Run: tsx --conditions=react-server scripts/rekey.ts
import { pool } from '@/lib/db';
import { rekey } from '@/lib/crypto/secrets';

try {
  const { resealed, leftovers } = await rekey();
  console.log(`rekey: resealed ${resealed} row(s) under the primary key`);
  if (leftovers.length) {
    console.error(`rekey: ${leftovers.length} row(s) no key could open (left untouched):\n  ${leftovers.join('\n  ')}`);
    process.exitCode = 1;
  }
} catch (err) {
  console.error('rekey failed, nothing changed:', err instanceof Error ? err.message : err);
  process.exitCode = 1;
} finally {
  await pool.end();
}
