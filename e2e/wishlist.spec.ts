// Flow 1: setup → admin enrolls TOTP and requires it for admins (v0.13: optional by default) → group invite → signup pending → approval → group → wishlist → grab →
// owner sees nothing → the owner can't ask; a fellow member asks → the grabber accepts (v0.16) → the giver turns it into a group gift / starts one (v0.12).
// Serial: each step builds on the last (first-run setup is once per DB).
// Selectors match web c918a53.
import { type Browser, type Locator, type Page, expect, test } from '@playwright/test';
import { PASSWORD, apiFromPage, axe, freshTotp, seedUser, setupToken, signIn, sql, uniq } from './lib';

test.describe.configure({ mode: 'serial' });

const id = uniq();
const admin = { email: `admin-${id}@e2e.invalid`, name: 'Avery Admin' };
const fam = { email: `fam-${id}@e2e.invalid`, name: 'Frankie Family' };
let totpSecret = '';
let groupId = '';
let inviteUrl = '';
const itemTitle = `Cast iron pan ${id}`;
let adminPage: Page;
let famPage: Page;

async function newPage(browser: Browser): Promise<Page> {
  return (await browser.newContext()).newPage();
}

/** Answers the step-up dialog ('Confirm it's you') if it is open; password-only until the admin enrolls TOTP. */
async function stepUp(page: Page) {
  const dialog = page.getByRole('dialog', { name: "Confirm it's you" });
  if (await dialog.isVisible().catch(() => false)) {
    await dialog.getByLabel('Password').fill(PASSWORD);
    if (totpSecret) await dialog.getByLabel('Authenticator code').fill(await freshTotp(totpSecret));
    await dialog.getByRole('button', { name: 'Confirm' }).click();
    await expect(dialog).toBeHidden();
  }
}

const groupPath = () => `/gifts?view=groups&group=${groupId}`;

/** The owner's item card on Gifts → My wishlist (an article named by its title). */
const ownerItem = (page: Page): Locator => page.getByRole('article', { name: itemTitle });

/** Everything the owner can see on My wishlist: must not change when someone grabs (A1). */
async function ownerView(page: Page): Promise<string> {
  await page.goto('/gifts?view=mine');
  await expect(ownerItem(page)).toBeVisible();
  return page.getByRole('main').innerText();
}

test('first run: setup token creates the admin with a full session (TOTP optional, v0.13)', async ({ browser }) => {
  adminPage = await newPage(browser);
  await adminPage.goto('/');
  await expect(adminPage).toHaveURL(/\/setup/);
  await axe(adminPage);
  await adminPage.getByLabel('Setup token').fill(setupToken());
  await adminPage.getByLabel('Email').fill(admin.email);
  await adminPage.getByLabel('Display name').fill(admin.name);
  await adminPage.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await adminPage.getByRole('button', { name: 'Create admin' }).click();

  await expect(adminPage).toHaveURL(/\/admin/);
  expect((await apiFromPage(adminPage, 'GET', '/api/groups')).status).toBe(200);
  expect((await apiFromPage<{ totpPolicy: string }>(adminPage, 'GET', '/api/admin/settings')).json.totpPolicy).toBe('off');
});

test('admin enrolls TOTP from Account (password-only step-up), then requires it for admins', async () => {
  await adminPage.goto('/account/totp');
  await axe(adminPage);
  // The secret is only shown after asking for it, behind a step-up (password only: no TOTP yet).
  await adminPage.getByRole('button', { name: 'Get my setup key' }).click();
  await expect(adminPage.getByRole('dialog', { name: "Confirm it's you" })).toBeVisible();
  await stepUp(adminPage);
  totpSecret = (await adminPage.getByTestId('totp-secret').innerText()).trim();
  await adminPage.getByLabel('6-digit code').fill(await freshTotp(totpSecret));
  await adminPage.getByRole('button', { name: 'Confirm' }).click();
  await expect(adminPage.getByRole('heading', { name: 'Save your recovery codes' })).toBeVisible();
  await expect(adminPage.getByTestId('recovery-codes').getByRole('listitem')).toHaveCount(10);
  await adminPage.getByRole('button', { name: 'I saved them' }).click();
  await expect(adminPage).toHaveURL(/\/admin/);

  await adminPage.goto('/admin/settings');
  const panel = adminPage.getByRole('region', { name: 'Two-factor sign-in' });
  await panel.getByRole('radio', { name: /Required for admins/ }).check();
  await panel.getByRole('button', { name: 'Save' }).click();
  await expect(adminPage.getByRole('dialog', { name: "Confirm it's you" })).toBeVisible();
  await stepUp(adminPage);
  await expect(panel.getByRole('status')).toHaveText('Saved.');
  expect((await apiFromPage<{ totpPolicy: string }>(adminPage, 'GET', '/api/admin/settings')).json.totpPolicy).toBe('admins');
  await axe(adminPage);
});

test('admin makes a group and mints a group invite', async () => {
  const g = await apiFromPage<{ id: string }>(adminPage, 'POST', '/api/groups', { name: 'The Family' });
  expect(g.status).toBeLessThan(300);
  groupId = g.json.id;
  await adminPage.goto(groupPath());
  await axe(adminPage);
  // v0.28: the invite flow is a dialog opened from the group header
  await adminPage.getByRole('button', { name: 'Invite', exact: true }).click();
  await adminPage.getByRole('button', { name: 'Create invite link' }).click();
  await stepUp(adminPage);
  inviteUrl = (await adminPage.getByTestId('invite-link').inputValue()).trim();
  expect(inviteUrl).toMatch(/\/invite#.+/); // token travels in the fragment
});

test('a new person signs up from the invite and is pending', async ({ browser }) => {
  famPage = await newPage(browser);
  await famPage.goto(inviteUrl);
  await axe(famPage);
  await famPage.getByLabel('Email').fill(fam.email);
  await famPage.getByLabel('Display name').fill(fam.name);
  await famPage.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await famPage.getByRole('button', { name: 'Create account' }).click();
  await expect(famPage.getByRole('status').getByRole('heading', { name: 'Waiting for approval' })).toBeVisible();
  // Pending users never get a session.
  expect((await apiFromPage(famPage, 'GET', '/api/me')).status).toBe(401);
});

test('admin approves without step-up (v0.17), seeing the invite provenance', async () => {
  await adminPage.goto('/admin/users');
  await stepUp(adminPage);
  const user = adminPage.getByRole('article', { name: `User: ${fam.name}` });
  await expect(user).toContainText(fam.email);
  await expect(user).toContainText(/unverified/i);
  await expect(user).toContainText('pending');
  await expect(user).toContainText(`via group invite · The Family · minted by ${admin.name}`);
  await axe(adminPage);
  // Expire the admin's step-up: approving a pending sign-up must not ask for one.
  sql(`update sessions set step_up_at = null where user_id = (select id from users where email = '${admin.email}')`);
  await user.getByRole('button', { name: 'Approve' }).click();
  await expect(user.getByText('active', { exact: true })).toBeVisible();
  await expect(adminPage.getByRole('dialog', { name: "Confirm it's you" })).toHaveCount(0);
});

test('the member logs in and is in the group', async () => {
  await famPage.goto('/login');
  await axe(famPage);
  await famPage.getByLabel('Email').fill(fam.email);
  await famPage.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await famPage.getByRole('button', { name: 'Sign in' }).click();
  await expect(famPage).toHaveURL(/\/tracking/);
  await famPage.goto(groupPath());
  await expect(famPage.getByRole('main')).toContainText(admin.name);
  await expect(famPage.getByRole('main')).toContainText(fam.name);
});

test('owner adds a wishlist item shared to the group', async () => {
  await adminPage.goto('/gifts?view=mine');
  // The 'Add an item' form is always visible.
  await adminPage.getByLabel('Title').fill(itemTitle);
  await adminPage.getByRole('group', { name: 'Share to groups' }).getByRole('checkbox', { name: 'The Family' }).check();
  await adminPage.getByRole('button', { name: 'Add item' }).click();
  await expect(ownerItem(adminPage)).toBeVisible();
  await axe(adminPage);
});

test('member reserves it; the owner’s view does not change at all (A1)', async () => {
  const before = await ownerView(adminPage);
  await famPage.goto(groupPath());
  await axe(famPage);
  await expect(famPage.getByText(/hidden from the owner/i).first()).toBeVisible(); // A9 note
  const card = famPage.getByRole('article', { name: itemTitle });
  await card.getByRole('button', { name: "I'll get it" }).click();
  await expect(card).toContainText('You reserved this.');
  const after = await ownerView(adminPage);
  expect(after).toBe(before);
  expect(after).not.toContain(fam.name);
  // Owner's notifications carry nothing either.
  await adminPage.goto('/notifications');
  const inbox = adminPage.getByRole('main');
  // Waits for the list to load; the earlier group-join notice legitimately names the member.
  await expect(inbox).toContainText(`${fam.name} joined`);
  const text = (await inbox.innerText()).replaceAll(`${fam.name} joined`, '');
  expect(text).not.toContain(fam.name);
  expect(text).not.toContain(itemTitle);
});

test('v0.16: the owner can never ask; a fellow member asks, the grabber accepts, only the asker sees the name', async ({ browser }) => {
  const before = await ownerView(adminPage);
  await expect(ownerItem(adminPage).getByRole('button', { name: /who/i })).toHaveCount(0);
  expect((await apiFromPage(adminPage, 'POST', `/api/items/${await itemId()}/reveal`)).status).toBe(404);

  // A third member of the group asks from the reserved item's card.
  const { userId, token } = seedUser(`Asker ${id}`);
  sql(`insert into group_members (group_id, user_id) values ('${groupId}', '${userId}')`);
  const askerPage = await newPage(browser);
  await signIn(askerPage, token);
  await askerPage.goto(groupPath());
  const card = askerPage.getByRole('article', { name: itemTitle });
  await card.getByRole('button', { name: "Ask who's getting it" }).click();
  await expect(card).toContainText('No answer yet');
  await axe(askerPage);

  // The grabber answers from Shopping.
  await famPage.goto('/gifts?view=shopping');
  const ask = famPage.getByRole('group', { name: `Asker ${id} asked` });
  await ask.getByRole('button', { name: 'Accept' }).click();
  await expect(ask.getByRole('button', { name: 'Withdraw' })).toBeVisible();
  await axe(famPage);

  await askerPage.reload();
  await expect(askerPage.getByRole('article', { name: itemTitle })).toContainText(`${fam.name} is getting this`);
  // The owner's view never moved.
  const after = await ownerView(adminPage);
  expect(after).toBe(before);
  expect(after).not.toContain(fam.name);
});

/** The test item's id, from the owner's own list. */
async function itemId(): Promise<string> {
  const r = await apiFromPage<{ id: string; title: string }[]>(adminPage, 'GET', '/api/items?owner=me');
  return r.json.find((i) => i.title === itemTitle)!.id;
}

test('the grabber turns the reservation into a group gift; the owner’s view does not change (v0.12)', async () => {
  const before = await ownerView(adminPage);
  await famPage.goto(groupPath());
  const card = famPage.getByRole('article', { name: itemTitle });
  await card.getByRole('button', { name: 'Turn into a group gift' }).click();
  await card.getByLabel('Goal amount').fill('120');
  await card.getByLabel('Your amount (optional)').fill('40');
  await card.getByRole('button', { name: 'Make it a group gift' }).click();
  await expect(card).toContainText(/40\.00 of .*120\.00/);
  await expect(card).toContainText(`${fam.name} (you)`);
  await axe(famPage);
  expect(await ownerView(adminPage)).toBe(before);
});

test('a giver starts a group gift on an available item; the owner’s view does not change (v0.12)', async () => {
  const title = `Stand mixer ${id}`;
  const made = await apiFromPage<{ id: string }>(adminPage, 'POST', '/api/items', { title, groupIds: [groupId] });
  expect(made.status).toBe(201);
  const before = await ownerView(adminPage);
  await famPage.goto(groupPath());
  const card = famPage.getByRole('article', { name: title });
  await expect(card.getByRole('button', { name: "I'll get it" })).toBeVisible();
  await card.getByRole('button', { name: 'Start a group gift' }).click();
  await card.getByLabel('Goal amount').fill('300');
  await card.getByRole('button', { name: 'Start group gift' }).click();
  await expect(card).toContainText(/0\.00 of .*300\.00/);
  // The UI sends an explicit intent; one that no longer fits the claim is refused, never reinterpreted.
  const stale = await apiFromPage<{ error: { code: string } }>(famPage, 'POST', `/api/items/${made.json.id}/grab`, { intent: 'solo' });
  expect([stale.status, stale.json.error.code]).toEqual([409, 'claim_changed']);
  await axe(famPage);
  expect(await ownerView(adminPage)).toBe(before);
});
