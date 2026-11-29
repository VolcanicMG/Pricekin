// Flow 3: no text overflows its box with the longest real strings at 320 px (Definition of done).
import { expect, test } from '@playwright/test';
import { apiFromPage, noOverflow, seedUser, signIn, sql, uniq } from './lib';

test.use({ viewport: { width: 320, height: 640 } });

// Max lengths from the schema/H10, with no spaces (worst case for wrapping) and some wide glyphs.
const LONG_WORD = 'W'.repeat(80);
const longTitle = `${'Ｗ'.repeat(40)}${'M'.repeat(160)} ${'x'.repeat(99)}`.slice(0, 300);
const longNotes = `${'https://shop.example.com/' + 'a'.repeat(400)} ${'lorem '.repeat(260)}`.slice(0, 2000);

test('longest strings at 320 px: wishlist, item, group, notifications, account', async ({ page }) => {
  const id = uniq();
  const email = `${'e'.repeat(60)}-${id}@${'d'.repeat(60)}.invalid`;
  const { userId, token } = seedUser(LONG_WORD, email);
  const groupId = sql(`insert into groups (name, created_by) values ('${'Ǥ'.repeat(100)}', '${userId}') returning id`).split('\n')[0];
  sql(`insert into group_members (group_id, user_id, role) values ('${groupId}', '${userId}', 'admin')`);
  const itemId = sql(
    `insert into items (owner_id, title, notes, url, mode) values ('${userId}', '${longTitle}', '${longNotes}', 'https://shop.example.com/${'p'.repeat(1500)}', 'solo') returning id`,
  ).split('\n')[0];
  sql(`insert into item_groups (item_id, group_id) values ('${itemId}', '${groupId}')`);
  sql(`insert into occasions (owner_id, name, on_date) values ('${userId}', '${'Birthday'.repeat(12)}', current_date + 30)`);

  sql(`insert into saved_searches (user_id, q, max_cents) values ('${userId}', '${'q'.repeat(200)}', 999999999)`);
  await signIn(page, token);

  for (const path of ['/wishlist', `/items/${itemId}`, `/groups/${groupId}`, '/groups', '/occasions', '/notifications', '/account', '/account/sessions', '/saved-searches', '/tracking']) {
    await page.goto(path);
    await expect(page.getByRole('main')).toBeVisible();
    await test.step(`no overflow on ${path}`, () => noOverflow(page));
  }
  // The long strings were actually rendered somewhere (guards against an empty page passing).
  await page.goto('/wishlist');
  expect((await apiFromPage(page, 'GET', '/api/me')).status).toBe(200);
  await expect(page.getByRole('main')).toContainText(longTitle.slice(0, 20));
});
