// Flow 1: setup → admin TOTP → group invite → signup pending → approval → group → wishlist → grab →
// owner sees nothing → reveal → accept. Serial: each step builds on the last (first-run setup is once per DB).
import { type Browser, type Page, expect, test } from '@playwright/test';
import { PASSWORD, apiFromPage, axe, freshTotp, setupToken, uniq } from './lib';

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

async function stepUp(page: Page) {
  const dialog = page.getByRole('dialog');
  if (await dialog.isVisible().catch(() => false)) {
    await dialog.getByLabel('Password').fill(PASSWORD);
    await dialog.getByLabel('6-digit code').fill(await freshTotp(totpSecret));
    await dialog.getByRole('button', { name: /confirm|continue|verify/i }).click();
  }
}

/** The owner-visible text of the wishlist + item page: must not change when someone grabs. */
async function ownerView(page: Page): Promise<string> {
  await page.goto('/wishlist');
  const list = await page.getByRole('main').innerText();
  await page.getByRole('link', { name: itemTitle }).click();
  return `${list}\n---\n${await page.getByRole('main').innerText()}`;
}

test('first run: setup token creates the admin, who must enroll TOTP', async ({ browser }) => {
  adminPage = await newPage(browser);
  await adminPage.goto('/');
  await expect(adminPage).toHaveURL(/\/setup/);
  await axe(adminPage);
  await adminPage.getByLabel('Setup token').fill(setupToken());
  await adminPage.getByLabel('Email').fill(admin.email);
  await adminPage.getByLabel('Display name').fill(admin.name);
  await adminPage.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await adminPage.getByRole('button', { name: /create/i }).click();

  await expect(adminPage).toHaveURL(/\/setup\/totp/);
  await axe(adminPage);
  // A totpPending session can reach nothing else.
  expect((await apiFromPage(adminPage, 'GET', '/api/groups')).status).toBe(403);
  // The secret is only shown after asking for it.
  await adminPage.getByRole('button', { name: 'Get my setup key' }).click();
  totpSecret = (await adminPage.getByTestId('totp-secret').innerText()).trim();
  await adminPage.getByLabel('6-digit code').fill(await freshTotp(totpSecret));
  await adminPage.getByRole('button', { name: /enable|verify|confirm/i }).click();
  await expect(adminPage.getByTestId('recovery-codes')).toBeVisible();
  expect((await adminPage.getByTestId('recovery-codes').innerText()).split(/\s+/).filter(Boolean)).toHaveLength(10);
  await adminPage.getByRole('button', { name: /continue|done|saved/i }).click();
  await expect(adminPage).not.toHaveURL(/\/setup/);
});

test('admin makes a group and mints a group invite', async () => {
  const g = await apiFromPage<{ id: string }>(adminPage, 'POST', '/api/groups', { name: 'The Family' });
  expect(g.status).toBeLessThan(300);
  groupId = g.json.id;
  await adminPage.goto(`/groups/${groupId}`);
  await axe(adminPage);
  await adminPage.getByRole('button', { name: /invite/i }).click();
  inviteUrl = (await adminPage.getByTestId('invite-link').innerText()).trim();
  expect(inviteUrl).toMatch(/#/); // token travels in the fragment
});

test('a new person signs up from the invite and is pending', async ({ browser }) => {
  famPage = await newPage(browser);
  await famPage.goto(inviteUrl);
  await axe(famPage);
  await famPage.getByLabel('Email').fill(fam.email);
  await famPage.getByLabel('Display name').fill(fam.name);
  await famPage.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await famPage.getByRole('button', { name: /sign up|create account/i }).click();
  await expect(famPage.getByText(/pending|waiting for approval/i)).toBeVisible();
  // Pending users never get a session.
  expect((await apiFromPage(famPage, 'GET', '/api/me')).status).toBe(401);
});

test('admin approves (step-up), seeing the invite provenance', async () => {
  await adminPage.goto('/admin/users');
  await stepUp(adminPage);
  const row = adminPage.getByRole('row').filter({ hasText: fam.email });
  await expect(row).toContainText('The Family');
  await expect(row).toContainText(admin.name);
  await expect(row).toContainText(/unverified/i);
  await axe(adminPage);
  await row.getByRole('button', { name: /approve/i }).click();
  await stepUp(adminPage);
  await expect(row).toContainText(/active/i);
});

test('the member logs in and is in the group', async () => {
  await famPage.goto('/login');
  await axe(famPage);
  await famPage.getByLabel('Email').fill(fam.email);
  await famPage.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await famPage.getByRole('button', { name: /sign in|log in/i }).click();
  await famPage.goto(`/groups/${groupId}`);
  await expect(famPage.getByRole('main')).toContainText(admin.name);
  await expect(famPage.getByRole('main')).toContainText(fam.name);
});

test('owner adds a wishlist item shared to the group', async () => {
  await adminPage.goto('/wishlist');
  await adminPage.getByRole('button', { name: /add item/i }).click();
  await adminPage.getByLabel('Title').fill(itemTitle);
  await adminPage.getByRole('checkbox', { name: 'The Family' }).check();
  await adminPage.getByRole('button', { name: /save|add/i }).click();
  await expect(adminPage.getByRole('link', { name: itemTitle })).toBeVisible();
  await axe(adminPage);
});

test('member grabs it; the owner’s view does not change at all (A1)', async () => {
  const before = await ownerView(adminPage);
  await famPage.goto(`/groups/${groupId}`);
  await axe(famPage);
  const card = famPage.getByRole('article').filter({ hasText: itemTitle });
  await card.getByRole('button', { name: /grab|reserve/i }).click();
  await expect(card).toContainText(/reserved|you grabbed/i);
  await expect(famPage.getByText(/anonym/i).first()).toBeVisible(); // A9 one-line note in the grab UI
  const after = await ownerView(adminPage);
  expect(after).toBe(before);
  expect(after).not.toContain(fam.name);
  // Owner's notifications carry nothing either.
  await adminPage.goto('/notifications');
  await expect(adminPage.getByRole('main')).not.toContainText(fam.name);
});

test('owner asks for a reveal; the grabber accepts; the owner sees only that name', async () => {
  await adminPage.goto('/wishlist');
  await adminPage.getByRole('link', { name: itemTitle }).click();
  await adminPage.getByRole('button', { name: /ask who|reveal/i }).click();
  await expect(adminPage.getByRole('main')).not.toContainText(fam.name);

  await famPage.goto('/reveals');
  await axe(famPage);
  const req = famPage.getByRole('article').filter({ hasText: itemTitle });
  await req.getByRole('button', { name: /accept|tell them/i }).click();

  await adminPage.reload();
  await expect(adminPage.getByRole('main')).toContainText(fam.name);
  await axe(adminPage);
});
