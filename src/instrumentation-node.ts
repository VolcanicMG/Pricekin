/**
 * Node-only boot (C2): fail closed on a bad APP_KEY, then mint the first-run setup token.
 * Any failure exits the process: Next would otherwise keep serving 500s, which hides a bad key from the operator.
 */
export async function boot(): Promise<void> {
  try {
    const { assertAppKey } = await import('@/lib/crypto/secrets');
    assertAppKey();
    const { ensureSetupToken } = await import('@/lib/auth/setup');
    await ensureSetupToken();
  } catch (err) {
    console.error(`pricekin: refusing to boot: ${(err as Error).message}`);
    process.exit(1);
  }
}
