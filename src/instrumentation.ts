/** Next boot hook. The body lives in a Node-only module so the Edge bundle never sees `process.exit`. */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME === 'nodejs') await (await import('./instrumentation-node')).boot();
}
