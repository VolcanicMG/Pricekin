# Deal score

How Pricekin decides whether a price is good. Code: `src/lib/deals/score.ts` (pure scoring, every threshold in the exported `T`) and `src/lib/deals/stats.ts` (SQL). Stats never read grabs, watches or tracker counts (A7). Ranking uses only relevance + these stats (R1).

## Inputs (per product, per viewer)

| Input | Meaning |
|---|---|
| `current` | Cheapest **in-stock** latest price across `ok` listings; if none in stock, the cheapest out-of-stock one. |
| `listCents` | List / "was" price on the current listing's latest point. |
| `otherRetailers` | Cheapest latest in-stock price at every other retailer of the same product. |
| series | Cheapest in-stock price **per day** across the product's listings, last 365 days. |
| `historyDays` | Days since the product's earliest observation. |

- **Viewer visibility (A7).** A listing counts for viewer V only if `created_by = V`, or V tracks it, or it is ≥ 30 days old. A shopper's fresh listing therefore never changes what anyone else sees about a product for 30 days.
- **Merged products.** A placeholder product merged into another (`products.merged_into`) shows the target's stats.
- **Same product.** A trusted GTIN (from an API adapter or an admin-allowlisted retailer) or the same `(retailer, external_id)`. A page-scraped GTIN never merges products across retailers (v0.6 GTIN trust), so `otherRetailers` can't be spoofed by a page claiming a GTIN.

## Windows

| Window | Shown when |
|---|---|
| 30 d | any points |
| 90 d | `historyDays` ≥ 30 |
| 365 d | `historyDays` ≥ 90 |

- Each window reports the low, median and high of the daily prices, plus the number of daily points.
- `percentile365` is the share of the 365-day daily prices strictly below `current` (0 = cheapest ever). It only appears with the 365 d window.

## Verdict

**Full mode:** `historyDays` ≥ 30 and the longest window has ≥ 5 daily points.

| Verdict | Rule |
|---|---|
| `buy` | `current` ≤ window low × 1.03, **or** percentile ≤ 15 |
| `wait` | percentile ≥ 60 |
| `fair` | otherwise |

**Thin mode** (honest about thin data): uses the list price and other retailers only.

| Verdict | Rule |
|---|---|
| `wait` | another retailer is ≥ 5 % cheaper |
| `buy` | list discount ≥ 20 %, ≥ 1 other retailer is tracked, and none is cheaper |
| `fair` | list discount ≥ 20 % but nothing confirms it |
| `unknown` | otherwise, which is **normal for a newly tracked product** |

**Adjustments** (both modes):
- Another retailer ≥ 5 % cheaper downgrades `buy` → `fair`.
- Out of stock caps `buy` at `fair`.
- No price at all → `unknown`.

## fakeSale and seasonal

- **fakeSale:** full mode with a list price only. Flagged when list ≥ median × 1.15 **and** median ≤ current × 1.05, meaning the item usually sells near today's price, so the "discount" is inflated. `null` when the data can't support a call.
- **seasonal:** needs `historyDays` ≥ 365 and ≥ 6 calendar months with ≥ 3 daily points each. The result is "Usually cheapest in <Month>" when the best month averages ≥ 10 % below the yearly average; otherwise `null`.

## Reason strings (shown verbatim in the UI)

- No price has been recorded for this product yet.
- We only just started tracking this product, so there is no price history yet.
- Only N day(s) of price history so far, so the verdict leans on the list price and other retailers.
- Priced N% below the list price of $X, but list prices can be inflated and there is not enough history to check.
- No other retailer we track has it cheaper, which backs up the discount.
- Cheaper than X% of the daily prices seen over the last N days (low, median, high).
- Over the full year it sits at the Nth percentile (0 = cheapest).
- <retailer> has it for $X less ($Y).
- No other retailer we track beats <retailer>.
- It is out of stock right now, so this price may not be available.
- The list price of $X is N% above what it usually sells for (median $Y over N days), so the discount looks inflated.
- Usually cheapest in <Month> (about N% below the yearly average).
- <retailer> price shown live; its history isn't stored (retailer terms).
- Not enough information to call this a good or bad price yet.

## Best Buy and eBay: live price only (licence check, 2026-11-28)

Both APIs forbid the long-term storage our history model needs, so their listings are **live price only** (v0.6, Ethan's decision).

| | Best Buy (developer.bestbuy.com/legal, updated 2021-02-23) | eBay (API License Agreement, dated 2025-09-03) |
|---|---|---|
| Storage | "store or cache any Content except on a temporary basis not to exceed seventy-two (72) hours … solely as necessary to provide better response times" | §3.1: intermediate copies only, "deleted when they are no longer required"; §8.1(a)(2): delete when the listing is no longer public |
| Freshness | — | §8.1(a)(3): displayed listing data ≤ 6 h older than ebay.com; disclose the age if older |
| Pricing use | No use "for the purposes of analyzing … Best Buy pricing" on behalf of third parties | §9 item 5: may not "use eBay Content … to suggest or model prices"; §8.1(a)(4): derivations need prior written permission |
| Display | "clearly and conspicuously attribute"; the Best Buy logo wherever the API has a presence; no Best Buy name in the app name | Visually isolate eBay content; no Partner Network/affiliate links (R1) |

What Pricekin does:
- **Retention.** The worker's retention sweep purges `price_points` for `bestbuy.com` after 72 h and for `ebay.com` after 6 h. Ended eBay listings go `gone` and lose their points. Both are rechecked inside their window.
- **No history from them.** They are excluded from windows, percentile, fakeSale, seasonal, `historyDays` and the verdict, and appear only as the live `current` / `otherRetailers` price with "checked Xh ago" (labelled with its age past 6 h) and attribution.
- **Product identity.** Comes from the page's JSON-LD where robots.txt allows; the API supplies only the price.
- **Off by default.** Both adapters are disabled until an admin sets their keys.
- **eBay account deletion.** Opt out of eBay's Marketplace Account Deletion notifications in the developer portal: Pricekin stores no eBay user data.
- **Scraping is not an alternative.** Scraping either site's pages instead runs into their site terms plus bot protection, which Pricekin never evades.
- **Long-term history needs permission.** Storing their history long-term would need written permission from Best Buy Legal / eBay.

This is a reading of the published terms, not legal advice. Re-check the live pages before relying on it.

