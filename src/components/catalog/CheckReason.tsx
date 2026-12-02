'use client';
import Link from 'next/link';
import { AMAZON_READ_STORES, AMAZON_RETAILER } from '@/lib/ingest/cleanUrl';
import { searchEligible } from '@/lib/ingest/searchMatch';
import type { FailReason, ListingStatus } from '@/lib/types';

const REASON: Record<Exclude<FailReason, 'amazon'>, string> = {
  blocked: 'This store blocks automated price checks. Pricekin never tries to get around that.',
  robots: 'This store asks automated tools not to check this page (robots.txt), so Pricekin doesn’t.',
  no_product: 'Couldn’t find a price on this page. The store may be showing a bot check or loading prices with scripts.',
  too_large: 'Page too large to read, several times in a row, so Pricekin stopped checking it.',
  redirect: 'Store link redirects somewhere Pricekin won’t follow (a short link or an affiliate link).',
  not_found: 'This page no longer exists at the store.',
  network: 'Couldn’t connect to this store (the connection was refused, reset or timed out).',
  http: 'The store answered with an error page.',
};

// v0.22: an Amazon robot check parks the listing blocked at once (a 403/429 park has the same fail_reason)
const ROBOT_CHECK_TEXT = 'Amazon showed a robot check or refused automated requests; Pricekin doesn’t get around those, so it stopped checking this page.';

/** v0.22: the Amazon links Pricekin reads: `/dp/` pages on the stores that price in `currency`. */
export function amazonReason(currency: string): string {
  const stores = Object.keys(AMAZON_READ_STORES).filter((s) => AMAZON_READ_STORES[s] === currency);
  if (!stores.length) return 'Pricekin doesn’t read Amazon pages for this currency, so it doesn’t check this link.';
  const list = stores.length > 1 ? `${stores.slice(0, -1).join(', ')} and ${stores.at(-1)}` : stores[0];
  return `Pricekin reads only Amazon product pages (/dp/ links) on ${list}, so it doesn’t check this link.`;
}

/**
 * v0.20 plain reason a listing's page check failed, from its status + `failReason`; an Amazon listing `blocked` for
 * `blocked` is the v0.22 robot check. Null when the listing is fine.
 * @param currency The instance currency (picks the Amazon stores Pricekin reads); USD when the caller doesn't know it.
 */
export function failReasonText(status: ListingStatus, failReason: FailReason | null | undefined, retailer: string, currency = 'USD'): string | null {
  if (status === 'ok') return null;
  const amazon = AMAZON_RETAILER.test(retailer);
  if (amazon && status === 'blocked' && (failReason === 'blocked' || !failReason)) return ROBOT_CHECK_TEXT;
  if (failReason === 'amazon') return amazonReason(currency);
  if (failReason) return REASON[failReason];
  if (status === 'blocked') return REASON.blocked;
  if (status === 'unsupported') return amazon ? amazonReason(currency) : REASON.too_large;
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
export function CheckReason({ status, failReason, retailer, searchFallback, admin, currency }: {
  status: ListingStatus; failReason?: FailReason | null; retailer: string; searchFallback?: boolean; admin?: boolean; currency?: string;
}) {
  const reason = failReasonText(status, failReason, retailer, currency);
  if (!reason) return null;
  const eligible = searchEligible(status, failReason);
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
