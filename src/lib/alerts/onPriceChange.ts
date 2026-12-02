import 'server-only';
import { query, tx } from '@/lib/db';
import { publishedListing, visibleListing as sharedVisibleListing } from '@/lib/deals/visibility';
import { notifyMany } from '@/lib/notify/notify';
import type { OnPriceChange, PriceChange } from '@/lib/types';

const COOLDOWN_MS = 24 * 3600 * 1000;

/** A7 (v0.6): the listing at placeholder `listing` is visible to recipient column `uid`, via catalog's single predicate (F5). */
const visibleListing = (uid: string, listing: string) =>
  `exists (select 1 from listings l where l.id = ${listing} and ${sharedVisibleListing(uid, 'l')})`;
const DROP = 0.9; // ≥10 % drop

type WatchState = { targetCents: number | null; armed: boolean; lastAlertAt: Date | null };

/**
 * Price-alert rule for one explicit watch. With a target: alert once per crossing below it, then
 * stay quiet until the price goes back above (hysteresis). Without one: alert on a ≥10 % drop.
 * Either way at most once per 24 h and only while in stock.
 * @returns Whether to alert, and the next `armed` value.
 */
export function decide(w: WatchState, e: Pick<PriceChange, 'cents' | 'previousCents' | 'inStock'>, now: Date): { alert: boolean; armed: boolean } {
  const cooled = !w.lastAlertAt || now.getTime() - w.lastAlertAt.getTime() >= COOLDOWN_MS;
  if (w.targetCents !== null) {
    if (e.cents > w.targetCents) return { alert: false, armed: true };
    const alert = w.armed && cooled && e.inStock;
    return { alert, armed: w.armed && !alert };
  }
  const dropped = e.previousCents !== null && e.cents <= e.previousCents * DROP;
  return { alert: dropped && cooled && e.inStock, armed: w.armed };
}

/**
 * Called by catalog's worker after each new price point. Alerts explicit watchers per `decide`,
 * and grabbers of active items on this product through an implicit watch (≥10 % drop, 24 h
 * cooldown from their last price_drop for the product) that is never stored, counted or shown (A7).
 * Listing visibility gates explicit watches only: A7 protects the owner, and grabbers should see
 * drops on the owner's own fresh listing (lead decision, v0.10). v0.23: grabbers never hear from an unpublished
 * "Add this store" listing (`publishedListing`).
 */
export const onPriceChange: OnPriceChange = async (e) => {
  const now = new Date();
  // v0.11: the target plus its merged placeholders; one event alerts each user at most once.
  const ids = [...new Set([e.productId, ...e.productIds])];
  await tx(async (c) => {
    const [p] = await query<{ title: string }>('select title from products where id = $1', [e.productId], c);
    if (!p) return;
    const payload = (targetCents: number | null) => ({
      productId: e.productId,
      title: p.title,
      listingId: e.listingId,
      retailer: e.retailer,
      cents: e.cents,
      previousCents: e.previousCents,
      targetCents,
    });

    const watches = await query<{ user_id: string; product_id: string; target_price_cents: number | null; armed: boolean; last_alert_at: Date | null }>(
      // Invisible listings neither alert nor re-arm: no state change the owner could observe (A7).
      `select w.user_id, w.product_id, w.target_price_cents, w.armed, w.last_alert_at from watches w
        where w.product_id = any($1::uuid[]) and ${visibleListing('w.user_id', '$2')}
        order by w.user_id, w.product_id = $3 desc, w.product_id
          for update of w`,
      [ids, e.listingId, e.productId],
      c,
    );
    const alerted = new Set<string>();
    for (const w of watches) {
      const d = decide({ targetCents: w.target_price_cents, armed: w.armed, lastAlertAt: w.last_alert_at }, e, now);
      if (d.alert) {
        // Every firing watch records the alert (hysteresis stays consistent); the user hears once.
        await query('update watches set armed = $3, last_alert_at = $4, last_alert_cents = $5 where user_id = $1 and product_id = $2', [w.user_id, w.product_id, d.armed, now, e.cents], c);
        if (!alerted.has(w.user_id)) await notifyMany(c, [w.user_id], 'price_drop', payload(w.target_price_cents));
        alerted.add(w.user_id);
      } else if (d.armed !== w.armed) {
        await query('update watches set armed = $3 where user_id = $1 and product_id = $2', [w.user_id, w.product_id, d.armed], c);
      }
    }

    if (!e.inStock || e.previousCents === null || e.cents > e.previousCents * DROP) return;
    // v0.23: a private "Add this store" listing never alerts grabbers
    const grabbers = await query<{ user_id: string }>(
      `select distinct g.user_id from grabs g join items i on i.id = g.item_id
        where i.product_id = any($1::uuid[]) and i.status = 'active'
          and exists (select 1 from listings pl where pl.id = $3 and ${publishedListing('pl')})
          and not exists (select 1 from watches w where w.user_id = g.user_id and w.product_id = any($1::uuid[]))
          and not exists (select 1 from notifications n where n.user_id = g.user_id and n.kind = 'price_drop'
                           and n.payload->>'productId' = any($1::text[]) and n.created_at > $2::timestamptz - interval '24 hours')`,
      [ids, now, e.listingId],
      c,
    );
    await notifyMany(c, grabbers.map((g) => g.user_id), 'price_drop', payload(null));
  });
};
