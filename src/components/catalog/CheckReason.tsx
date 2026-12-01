'use client';
import Link from 'next/link';
import { AMAZON_RETAILER } from '@/lib/ingest/cleanUrl';
import { searchEligible } from '@/lib/ingest/searchMatch';
import type { FailReason, ListingStatus } from '@/lib/types';

const REASON: Record<FailReason, string> = {
  amazon: 'Amazon blocks automatic price checks, so Pricekin never fetches its pages.',
  blocked: 'This store blocks automated price checks. Pricekin never tries to get around that.',
  robots: 'This store asks automated tools not to check this page (robots.txt), so Pricekin doesn’t.',
  no_product: 'Couldn’t find a price on this page. The store may be showing a bot check or loading prices with scripts.',
  too_large: 'Page too large to read, several times in a row, so Pricekin stopped checking it.',
  redirect: 'Store link redirects somewhere Pricekin won’t follow (a short link or an affiliate link).',
  not_found: 'This page no longer exists at the store.',
  network: 'Couldn’t connect to this store (the connection was refused, reset or timed out).',
  http: 'The store answered with an error page.',
};

/**
 * v0.20 plain reason a listing's page check failed, from its status + `failReason` (Amazon by retailer). Null when the
 * listing is fine.
 */
export function failReasonText(status: ListingStatus, failReason: FailReason | null | undefined, retailer: string): string | null {
  if (status === 'ok') return null;
  if (AMAZON_RETAILER.test(retailer)) return REASON.amazon;
  if (failReason) return REASON[failReason];
  if (status === 'blocked') return REASON.blocked;
  if (status === 'unsupported') return REASON.too_large;
  if (status === 'gone') return REASON.not_found;
  return 'The last price check failed; Pricekin will try again later.';
}

/** "via search · may lag": this price came from search results, not a page check (v0.20). */
export function ViaSearch() {
  return <span className="badge badge-search" title="Read from search engine results for this exact page, not from the store page itself. It may lag the store.">via search · may lag</span>;
}

/**
 * The failure reason plus, when the search fallback applies, where prices come from instead: "Prices come from search
 * results" when it's on (SearXNG, or Brave with a key), else how to turn it on (admins get the link).
 */
export function CheckReason({ status, failReason, retailer, searchFallback, admin }: {
  status: ListingStatus; failReason?: FailReason | null; retailer: string; searchFallback?: boolean; admin?: boolean;
}) {
  const reason = failReasonText(status, failReason, retailer);
  if (!reason) return null;
  const eligible = searchEligible(status, AMAZON_RETAILER.test(retailer) ? 'amazon' : failReason);
  return (
    <p className="small muted check-reason" style={{ margin: 0 }}>
      {reason}{' '}
      {eligible && (searchFallback
        ? 'Prices come from search results instead.'
        : admin
          ? <><Link prefetch={false} href="/admin/integrations">Turn on search prices in Admin</Link> to get prices for this store.</>
          : 'An admin can turn on search prices to get prices for this store.')}
    </p>
  );
}
