import type { DealStats } from '@/lib/types';

const DAY = 86_400_000;
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** Thresholds (docs/deal-score.md draft). Exported so tests and docs cite the same numbers. */
export const T = {
  /** Below this many days of history the verdict comes from list price + other retailers only. */
  thinDays: 30,
  /** Minimum distinct daily prices in the longest window before history drives the verdict. */
  minPoints: 5,
  /** Buy when the price is in the cheapest 15 % of the window, or within 3 % of its low. */
  buyPercentile: 15,
  nearLow: 1.03,
  /** Wait when the price is above 60 % of the window's prices. */
  waitPercentile: 60,
  /** A failed ('error') listing's last price still counts for this many days (one blip must not hide the price). */
  staleErrorDays: 3,
  /** Thin data: a list-price discount this big is worth mentioning. */
  listDiscount: 0.2,
  /** Another retailer this much cheaper (5 %) makes us say wait. */
  crossGap: 0.05,
  /** Fake sale: list price >= median * 1.15 while current is within 5 % of the median. */
  fakeListOverMedian: 1.15,
  fakeCurNearMedian: 1.05,
  /** Seasonal: best month averages >= 10 % under the yearly average. */
  seasonalDrop: 0.1,
  seasonalMinMonths: 6,
  seasonalMinPointsPerMonth: 3,
} as const;

/** Pure scoring input: everything the SQL layer gathers, no DB access here. */
export type ScoreInput = {
  now: Date;
  currency: string;
  current: DealStats['current'];
  listCents: number | null;
  /** Cheapest in-stock price at each other retailer. */
  others: DealStats['otherRetailers'];
  /** Cheapest in-stock price per day across the product's listings, last 365 days. */
  series: { day: Date; cents: number }[];
  /** Earliest observation of any kind, or null when there is none. */
  firstSeen: Date | null;
  /** Age in days when `current` comes from a listing whose last check failed (status 'error'), else null. */
  staleDays?: number | null;
};

export type Score = Pick<DealStats, 'windows' | 'percentile365' | 'fakeSale' | 'seasonal' | 'verdict' | 'reasons' | 'historyDays'>;

/** Formats cents in the instance currency (falls back to "12.34 XXX" for unknown codes). */
export function money(cents: number, currency: string): string {
  try {
    return new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(cents / 100);
  } catch {
    return `${(cents / 100).toFixed(2)} ${currency}`;
  }
}

const median = (sorted: number[]): number => {
  const m = sorted.length >> 1;
  return sorted.length % 2 ? sorted[m]! : Math.round((sorted[m - 1]! + sorted[m]!) / 2);
};
const pctBelow = (prices: number[], cents: number): number => Math.round((100 * prices.filter((p) => p < cents).length) / prices.length);
const pctAbove = (prices: number[], cents: number): number => Math.round((100 * prices.filter((p) => p > cents).length) / prices.length);
const plural = (n: number, w: string): string => `${n} ${w}${n === 1 ? '' : 's'}`;

function seasonalNote(series: ScoreInput['series']): string | null {
  const byMonth = new Map<number, number[]>();
  for (const s of series) {
    const k = s.day.getUTCMonth();
    byMonth.set(k, [...(byMonth.get(k) ?? []), s.cents]);
  }
  const avg = (a: number[]) => a.reduce((x, y) => x + y, 0) / a.length;
  const usable = [...byMonth].filter(([, v]) => v.length >= T.seasonalMinPointsPerMonth);
  if (usable.length < T.seasonalMinMonths) return null;
  const overall = avg(usable.flatMap(([, v]) => v));
  const [month, prices] = usable.reduce((a, b) => (avg(b[1]) < avg(a[1]) ? b : a));
  const drop = 1 - avg(prices) / overall;
  return drop >= T.seasonalDrop ? `Usually cheapest in ${MONTHS[month]!} (about ${Math.round(drop * 100)}% below the yearly average).` : null;
}

/**
 * Turns gathered price facts into windows, verdict and plain-English reasons (formula: docs/deal-score.md draft).
 * Honest about thin data: under 30 days of history only list price and other retailers speak, and
 * `unknown` is a normal answer. 90/365 windows, `fakeSale` and `seasonal` appear as history accumulates.
 */
export function scoreDeal(i: ScoreInput): Score {
  const { now, currency, current, others } = i;
  // Non-positive prices are bad data: never let them reach medians or divisions.
  const series = i.series.filter((x) => x.cents > 0);
  const listCents = i.listCents != null && i.listCents > 0 ? i.listCents : null;
  const m = (c: number) => money(c, currency);
  const historyDays = i.firstSeen ? Math.max(0, Math.floor((now.getTime() - i.firstSeen.getTime()) / DAY)) : 0;

  const windows: DealStats['windows'] = [];
  const winPrices = new Map<number, number[]>();
  for (const days of [30, 90, 365] as const) {
    if ((days === 90 && historyDays < 30) || (days === 365 && historyDays < 90)) continue;
    const prices = series.filter((s) => s.day.getTime() >= now.getTime() - days * DAY).map((s) => s.cents).sort((a, b) => a - b);
    if (!prices.length) continue;
    windows.push({ days, lowCents: prices[0]!, medianCents: median(prices), highCents: prices.at(-1)!, points: prices.length });
    winPrices.set(days, prices);
  }
  const top = windows.at(-1);
  const full = historyDays >= T.thinDays && !!top && top.points >= T.minPoints;
  const percentile365 = current && winPrices.has(365) ? pctBelow(winPrices.get(365)!, current.cents) : null;
  const seasonal = historyDays >= 365 ? seasonalNote(series) : null;

  let fakeSale: Score['fakeSale'] = null;
  if (full && top && top.medianCents > 0 && listCents != null) {
    const flagged = listCents >= top.medianCents * T.fakeListOverMedian && !!current && top.medianCents <= current.cents * T.fakeCurNearMedian;
    fakeSale = flagged
      ? { flagged, reason: `The list price of ${m(listCents)} is ${Math.round((listCents / top.medianCents - 1) * 100)}% above what it usually sells for (median ${m(top.medianCents)} over ${plural(Math.min(top.days, historyDays), 'day')}), so the discount looks inflated.` }
      : { flagged };
  }

  if (!current) {
    return { windows, percentile365, fakeSale, seasonal, historyDays, verdict: 'unknown', reasons: ['No price has been recorded for this product yet.'] };
  }

  const reasons: string[] = [];
  let verdict: Score['verdict'] = 'unknown';
  const cheapestOther = others.reduce<(typeof others)[number] | null>((a, b) => (!a || b.cents < a.cents ? b : a), null);
  const otherCheaper = !!cheapestOther && cheapestOther.cents < current.cents * (1 - T.crossGap);

  if (full && top) {
    const prices = winPrices.get(top.days)!;
    const pct = pctBelow(prices, current.cents);
    const span = plural(Math.min(top.days, historyDays), 'day');
    reasons.push(`Cheaper than ${pctAbove(prices, current.cents)}% of the daily prices seen over the last ${span} (low ${m(top.lowCents)}, median ${m(top.medianCents)}, high ${m(top.highCents)}).`);
    if (current.cents <= top.lowCents * T.nearLow || pct <= T.buyPercentile) verdict = 'buy';
    else if (pct >= T.waitPercentile) verdict = 'wait';
    else verdict = 'fair';
    if (percentile365 != null && top.days !== 365) reasons.push(`Over the full year it sits at the ${percentile365}th percentile (0 = cheapest).`);
  } else {
    reasons.push(historyDays === 0 ? 'We only just started tracking this product, so there is no price history yet.' : `Only ${plural(historyDays, 'day')} of price history so far, so the verdict leans on the list price and other retailers.`);
    const discount = listCents != null && listCents > current.cents ? (listCents - current.cents) / listCents : 0;
    if (otherCheaper) {
      verdict = 'wait';
    } else if (discount >= T.listDiscount) {
      reasons.push(`Priced ${Math.round(discount * 100)}% below the list price of ${m(listCents!)}, but list prices can be inflated and there is not enough history to check.`);
      verdict = cheapestOther && current.cents <= cheapestOther.cents ? 'buy' : 'fair';
      if (verdict === 'buy') reasons.push(`No other retailer we track has it cheaper, which backs up the discount.`);
    }
  }

  if (otherCheaper && cheapestOther) {
    reasons.push(`${cheapestOther.retailer} has it for ${m(current.cents - cheapestOther.cents)} less (${m(cheapestOther.cents)}).`);
    if (verdict === 'buy') verdict = 'fair';
  } else if (cheapestOther && verdict !== 'unknown') {
    reasons.push(`No other retailer we track beats ${current.retailer}.`);
  }
  if (i.staleDays != null) {
    reasons.push(`Last price check at ${current.retailer} failed; showing the price from ${i.staleDays < 1 ? 'earlier today' : `${plural(i.staleDays, 'day')} ago`}.`);
  }
  if (!current.inStock) {
    reasons.push('It is out of stock right now, so this price may not be available.');
    if (verdict === 'buy') verdict = 'fair';
  }
  if (fakeSale?.flagged && fakeSale.reason) reasons.push(fakeSale.reason);
  if (verdict === 'unknown') reasons.push('Not enough information to call this a good or bad price yet.');
  if (seasonal) reasons.push(seasonal);
  return { windows, percentile365, fakeSale, seasonal, historyDays, verdict, reasons };
}
