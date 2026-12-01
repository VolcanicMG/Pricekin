import { query } from '@/lib/db';
import { HttpError } from '@/lib/http/errors';
import { vouchedUrl } from '@/lib/ingest/cleanUrl';
import { route } from '@/lib/http/route';
import { searchFallbackOn } from '@/lib/ingest/searchPrice';
import type { FailReason, MyListingRow } from '@/lib/types';

/** The viewer's tracked listings. */
export const GET = route({ auth: 'user', rate: 'read' }, async (req, ctx) => {
  if (!new URL(req.url).searchParams.has('mine')) throw new HttpError('bad_request', 400, 'expected ?mine');
  const rows = await query<{
    listing_id: string; product_id: string; title: string; retailer: string; url: string; status: MyListingRow['status'];
    price_cents: number | null; tracked_at: Date; last_checked_at: Date | null; source: string | null; fail_reason: FailReason | null; has_page_price: boolean;
  }>(
    `select l.id listing_id, l.product_id, p.title, l.retailer, l.url, l.status, pp.price_cents,
            lt.created_at tracked_at, l.last_checked_at, pp.source, l.fail_reason,
            exists (select 1 from price_points x where x.listing_id = l.id and x.source = 'page') as has_page_price
       from listing_trackers lt
       join listings l on l.id = lt.listing_id
       join products p on p.id = l.product_id
       left join lateral (select price_cents, source from price_points where listing_id = l.id order by observed_at desc limit 1) pp on true
      where lt.user_id = $1
      order by lt.created_at desc, l.id`,
    [ctx.session.userId],
  );
  const searchFallback = await searchFallbackOn();
  return rows.map<MyListingRow>((r) => ({
    listingId: r.listing_id,
    productId: r.product_id,
    title: r.title,
    retailer: r.retailer,
    // R1: only a successful page check vouches for the URL; a search point never does
    url: vouchedUrl({ url: r.url, status: r.status, hasPrice: r.has_page_price }),
    status: r.status,
    currentCents: r.price_cents,
    trackedAt: r.tracked_at.toISOString(),
    lastCheckedAt: r.last_checked_at?.toISOString() ?? null,
    viaSearch: r.source === 'search',
    failReason: r.status === 'ok' ? null : r.fail_reason,
    searchFallback,
  }));
});
