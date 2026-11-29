/** Next boot hook: fail closed on a bad APP_KEY (C2), then mint the first-run setup token. Node runtime only. */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return;
  const { assertAppKey } = await import('@/lib/crypto/secrets');
  assertAppKey();
  const { ensureSetupToken } = await import('@/lib/auth/setup');
  await ensureSetupToken();
}
