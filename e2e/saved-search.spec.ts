// Flow 4 (v0.8): save a search over seeded products (no AI) → run now → match count → the match is a
// watch marked "from saved search" → a search_match notification. Plus the AI toggle's privacy text.
import { expect, test } from '@playwright/test';
import { axe, noOverflow, seedUser, signIn, sql, uniq } from './lib';

const id = uniq();
const title = `E2E Lantern ${id}`;

test('saved search finds a seeded product and turns it into a watch', async ({ page }) => {
  const productId = sql(`insert into products (title, brand, category) values ('${title}', 'E2E', 'outdoor') returning id`).split('\n')[0];
  // 31-day-old listing: visible to every viewer under the A7 predicate.
  const listingId = sql(
    `insert into listings (product_id, retailer, url, last_checked_at, created_at)
     values ('${productId}', 'shop.example.com', 'https://shop.example.com/p/lantern-${id}', now(), now() - interval '31 days') returning id`,
  ).split('\n')[0];
  sql(`insert into price_points (listing_id, observed_at, price_cents, in_stock) values ('${listingId}', now(), 1999, true)`);

  const { token } = seedUser();
  await signIn(page, token);
  await page.goto('/saved-searches');
  await axe(page);

  await page.getByRole('button', { name: /new saved search|save a search|add/i }).click();
  await page.getByLabel(/search/i).first().fill(`lantern ${id}`);
  await page.getByLabel(/max price/i).fill('25');
  // The AI toggle must disclose that the search text leaves the box (v0.8 privacy).
  const ai = page.getByRole('checkbox', { name: /ai|discover/i }).or(page.getByRole('switch', { name: /ai|discover/i }));
  await expect(ai).not.toBeChecked();
  await expect(page.getByText(/sends your search text to the AI provider/i)).toBeVisible();
  await page.getByRole('button', { name: /^save/i }).click();

  const row = page.getByRole('article').filter({ hasText: `lantern ${id}` }).or(page.getByRole('row').filter({ hasText: `lantern ${id}` }));
  await expect(row).toBeVisible();
  await row.getByRole('button', { name: /run now/i }).click();
  await expect(row).toContainText(/1 match/i, { timeout: 30_000 });
  await axe(page);
  await noOverflow(page);

  await page.goto('/watches');
  const watch = page.getByRole('article').filter({ hasText: title }).or(page.getByRole('row').filter({ hasText: title }));
  await expect(watch).toContainText(/from saved search/i);
  await expect(watch).toContainText('$25.00');

  await page.goto('/notifications');
  await expect(page.getByRole('main')).toContainText(title);
  await axe(page);
});
