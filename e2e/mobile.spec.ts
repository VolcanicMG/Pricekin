// Mobile: every page at phone/tablet widths, light and dark, with the longest realistic strings:
// no sideways scroll, no text overflowing its box, tap targets and form font sizes, the nav drawer.
import { expect, test, type Page } from '@playwright/test';
import { noOverflow, seedUser, signIn, sql, tapTargetsOk, uniq } from './lib';

const WIDTHS = [320, 360, 390, 768];
const SCHEMES = ['light', 'dark'] as const;
const LONG_WORD = 'W'.repeat(80);
const longTitle = `${'Ｗ'.repeat(40)}${'M'.repeat(160)} ${'x'.repeat(99)}`.slice(0, 300);
const longNotes = `${'https://shop.example.com/' + 'a'.repeat(400)} ${'lorem '.repeat(260)}`.slice(0, 2000);
const first = (s: string) => s.split('\n')[0]!;

/** Seeds one admin with a watched product (two long-named retailers, big prices, 60 days of history), a group, items, notifications. */
function seed() {
  const { userId, token } = seedUser(LONG_WORD, `${'e'.repeat(60)}-${uniq()}@${'d'.repeat(60)}.invalid`);
  sql(`update users set role = 'admin', totp_enabled = true where id = '${userId}'`);
  const productId = first(sql(`insert into products (title, brand, category, model) values ('${longTitle}', '${'B'.repeat(60)}', 'kitchen', '${'M'.repeat(60)}') returning id`));
  for (const [i, retailer] of [`${'s'.repeat(50)}.example.com`, 'shop.example.com'].entries()) {
    const l = first(sql(`insert into listings (product_id, retailer, url, last_checked_at) values ('${productId}', '${retailer}', 'https://${retailer}/p/${'q'.repeat(300)}${i}-${uniq()}', now()) returning id`));
    sql(`insert into listing_trackers (listing_id, user_id) values ('${l}', '${userId}')`); // A7: visible to its trackers
    sql(`insert into price_points (listing_id, observed_at, price_cents, in_stock, list_price_cents)
         select '${l}', now() - (d || ' days')::interval, case when d = 0 then 123456789 - ${i} * 1000 else 234567890 + (d % 7) * 1000000 end, true, 345678901 from generate_series(0, 60) d`);
  }
  sql(`insert into watches (user_id, product_id, target_price_cents) values ('${userId}', '${productId}', 99999999)`);

  const groupId = first(sql(`insert into groups (name, created_by) values ('${'Ǥ'.repeat(100)}', '${userId}') returning id`));
  sql(`insert into group_members (group_id, user_id, role) values ('${groupId}', '${userId}', 'admin')`);
  const occId = first(sql(`insert into occasions (owner_id, name, on_date) values ('${userId}', '${'Birthday'.repeat(12)}', current_date) returning id`));
  const itemId = first(sql(`insert into items (owner_id, title, notes, url, product_id, occasion_id) values ('${userId}', '${longTitle}', '${longNotes}', 'https://shop.example.com/${'p'.repeat(1500)}', '${productId}', '${occId}') returning id`));
  sql(`insert into item_groups (item_id, group_id) values ('${itemId}', '${groupId}')`);
  const { userId: other } = seedUser(`${'Ö'.repeat(40)}${'N'.repeat(40)}`);
  sql(`insert into group_members (group_id, user_id) values ('${groupId}', '${other}')`);
  for (const k of ['A', 'B', 'C']) {
    const it = first(sql(`insert into items (owner_id, title, notes) values ('${other}', '${longTitle.slice(0, 296)} ${k}', '${longNotes}') returning id`));
    sql(`insert into item_groups (item_id, group_id) values ('${it}', '${groupId}')`);
  }
  sql(`insert into notifications (user_id, kind, payload) values
    ('${userId}', 'price_drop', jsonb_build_object('productId', '${productId}', 'title', '${longTitle}', 'retailer', '${'s'.repeat(50)}.example.com', 'cents', 123456789, 'previousCents', 234567890)),
    ('${userId}', 'member_joined', jsonb_build_object('groupId', '${groupId}', 'groupName', '${'Ǥ'.repeat(100)}', 'member', jsonb_build_object('id', '${other}', 'displayName', '${LONG_WORD}')))`);
  return { token, groupId, productId };
}

const stable = async (page: Page, path: string) => {
  await page.goto(path);
  await expect(page.locator('main, form').first()).toBeVisible();
  await page.waitForLoadState('networkidle');
};

for (const colorScheme of SCHEMES) {
  for (const width of WIDTHS) {
    test.describe(`${width}px ${colorScheme}`, () => {
      test.use({ colorScheme, viewport: { width, height: 700 }, hasTouch: true });

      test('public pages', async ({ page }) => {
        for (const path of ['/login', '/setup', '/signup', '/reset', '/invite?token=x']) {
          await stable(page, path);
          await test.step(`${path}: overflow`, () => noOverflow(page));
          await test.step(`${path}: tap targets`, () => tapTargetsOk(page));
        }
      });

      test('signed-in pages and the nav drawer', async ({ page }) => {
        const { token, groupId, productId } = seed();
        await signIn(page, token);
        const paths = [
          '/tracking', `/products/${productId}`, '/gifts?view=calendar', '/gifts?view=mine', `/gifts?view=groups&group=${groupId}`, '/gifts?view=shopping',
          '/notifications', '/account', '/admin', '/admin/users', '/admin/invites', '/admin/settings', '/admin/integrations', '/admin/ai', '/admin/audit',
        ];
        for (const path of paths) {
          await stable(page, path);
          await test.step(`${path}: overflow`, () => noOverflow(page));
          await test.step(`${path}: tap targets`, () => tapTargetsOk(page));
        }
        // The All items table (a card list on phones).
        await stable(page, `/gifts?view=groups&group=${groupId}`);
        await page.getByRole('button', { name: 'All items' }).click();
        await test.step('All items: overflow', () => noOverflow(page));
        await test.step('All items: tap targets', () => tapTargetsOk(page));

        // Viewport meta opts into safe-area insets.
        expect(await page.locator('meta[name=viewport]').getAttribute('content')).toContain('viewport-fit=cover');

        if (width < 900) {
          await stable(page, '/tracking');
          const menu = page.getByRole('button', { name: 'Menu' });
          await menu.click();
          const drawer = page.getByRole('complementary', { name: 'Sidebar' });
          await expect(drawer).toBeVisible();
          await expect(page.getByRole('button', { name: 'Close menu' })).toBeFocused();
          await expect.poll(async () => (await drawer.boundingBox())!.x).toBeGreaterThanOrEqual(0); // slide-in finished
          const box = (await drawer.boundingBox())!;
          expect(box.x + box.width).toBeLessThanOrEqual(width);
          expect(box.y + box.height).toBeLessThanOrEqual(701);
          await test.step('open drawer: overflow + tap targets', async () => { await noOverflow(page); await tapTargetsOk(page); });
          await page.keyboard.press('Escape');
          await expect(drawer).toBeHidden();
          await expect(menu).toBeFocused();
        }
      });
    });
  }
}
