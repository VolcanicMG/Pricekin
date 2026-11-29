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

  // The create form is always on screen (web: panel headed 'New saved search').
  const form = page.getByRole('region', { name: 'New saved search' }).or(page.locator('section, form').filter({ has: page.getByRole('heading', { name: 'New saved search' }) })).first();
  await form.getByLabel(/search/i).first().fill(`lantern ${id}`);
  await form.getByLabel(/max price/i).fill('25');
  // The AI toggle must disclose that the search text leaves the box (v0.8 privacy).
  const ai = form.getByRole('switch', { name: /ai/i });
  await expect(ai).not.toBeChecked();
  await expect(form.getByText(/sends your search text to the AI provider/i)).toBeVisible();
  await form.getByRole('button', { name: 'Save search' }).click();

  const row = page.getByRole('article', { name: `Saved search: lantern ${id}` });
  await expect(row).toBeVisible();
  await row.getByRole('button', { name: /run now/i }).click();
  await expect(row).toContainText(/1 match/i, { timeout: 30_000 });
  await axe(page);
  await noOverflow(page);

  // Watches live on /tracking (web: 'Watches' panel).
  await page.goto('/tracking');
  const watch = page.getByRole('article', { name: `Watch: ${title}` });
  await expect(watch).toContainText(/from saved search/i);
  await expect(watch).toContainText('Target $25.00');

  await page.goto('/notifications');
  await expect(page.getByRole('main')).toContainText(title);
  await axe(page);
});
