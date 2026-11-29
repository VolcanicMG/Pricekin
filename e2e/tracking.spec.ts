// Flow 2: track a link → price history → deal panel. Never hits live sites: the listing and its
// history are seeded, so trackUrl dedupes on (retailer, url) without fetching (S1 blocks local
// fixture servers; see qa→lead question).
import { expect, test } from '@playwright/test';
import { axe, seedUser, signIn, sql, uniq } from './lib';

const id = uniq();
const url = `https://shop.example.com/products/e2e-kettle-${id}`;
const title = `E2E Kettle ${id}`;

test('track a seeded link, see its history and an honest deal panel', async ({ page }) => {
  const [productId] = sql(`insert into products (title, brand, category) values ('${title}', 'E2E', 'kitchen') returning id`).split('\n');
  const listingId = sql(
    `insert into listings (product_id, retailer, url, last_checked_at) values ('${productId}', 'shop.example.com', '${url}', now()) returning id`,
  ).split('\n')[0];
  // 40 days of history, list price above, a real drop today.
  sql(`insert into price_points (listing_id, observed_at, price_cents, in_stock, list_price_cents)
       select '${listingId}', now() - (d || ' days')::interval, case when d = 0 then 2999 else 3999 + (d % 5) * 100 end, true, 5999
       from generate_series(0, 40) d`);

  const { token } = seedUser();
  await signIn(page, token);

  await page.goto('/tracking');
  await axe(page);
  await page.getByLabel(/link|url/i).fill(`${url}?utm_source=e2e&aff_id=e2e-20`);
  await page.getByRole('button', { name: /track/i }).click();
  // R1: tracking/affiliate params stripped; `tag` is only stripped on Amazon, so use a global one.
  await expect(page.getByText(/link cleaned/i)).toBeVisible();

  // v0.7: track writes a placeholder and web polls /api/listings?mine; the seeded listing is already checked.
  await expect(page.getByText(/checking/i)).toHaveCount(0, { timeout: 30_000 });
  if (!page.url().includes(`/products/${productId}`)) await page.getByRole('link', { name: title }).click();
  await expect(page).toHaveURL(new RegExp(`/products/${productId}`));
  await expect(page.getByRole('heading', { name: title })).toBeVisible();
  await expect(page.getByRole('img', { name: /price history/i })).toBeVisible();
  const deal = page.getByRole('region', { name: /deal/i });
  await expect(deal).toContainText('$29.99');
  await expect(deal).toContainText(/days of history/i);
  await expect(deal).toContainText(/buy|fair|wait|not enough data/i);
  // S2: no remote images in the page.
  const remote = await page.$$eval('img', (imgs) => imgs.map((i) => i.getAttribute('src') ?? '').filter((s) => /^(https?:)?\/\//.test(s)));
  expect(remote).toEqual([]);
  await axe(page);
});
