import 'server-only';
import type { SafeFetch } from '@/lib/types';

/**
 * The only outbound HTTP for user-influenced URLs (S1): vetted-address undici Agent, http(s) on
 * 80/443, manual redirects (≤3, re-validated), 5 s, 2 MB decompressed cap. Day-0 stub: platform builds it.
 */
export const safeFetch: SafeFetch = async (url) => {
  void url;
  throw new Error('safeFetch: not implemented');
};
