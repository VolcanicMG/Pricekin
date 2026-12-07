import { execFileSync } from 'node:child_process';
import { createHmac } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
import { type Page, expect } from '@playwright/test';

/** `docker compose` in the repo root (the stack e2e runs against); `E2E_COMPOSE_PROJECT` picks a `-p` project. */
export function compose(...args: string[]): string {
  const project = process.env.E2E_COMPOSE_PROJECT ? ['-p', process.env.E2E_COMPOSE_PROJECT] : [];
  return execFileSync('docker', ['compose', ...project, ...args], { cwd: new URL('..', import.meta.url).pathname, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] });
}

/** Runs SQL as the superuser inside the db container (Postgres publishes no host port). Values must be literals the test owns. */
export const sql = (text: string): string => compose('exec', '-T', 'db', 'psql', '-U', 'postgres', '-d', 'pricekin', '-At', '-v', 'ON_ERROR_STOP=1', '-c', text).trim();

/** First-run token: env override, else the file the app writes (Access model). */
export const setupToken = (): string => process.env.E2E_SETUP_TOKEN ?? compose('exec', '-T', 'app', 'cat', '/run/pricekin/setup-token').trim();

/** RFC 6238 TOTP (SHA-1, 6 digits, 30 s) from a base32 secret, `stepOffset` steps from now. */
export function totp(secretB32: string, stepOffset = 0): string {
  const alpha = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = '';
  for (const c of secretB32.replace(/[\s=]/g, '').toUpperCase()) bits += alpha.indexOf(c).toString(2).padStart(5, '0');
  const key = Buffer.from(bits.match(/.{8}/g)!.map((b) => parseInt(b, 2)));
  const ctr = Buffer.alloc(8);
  ctr.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000) + stepOffset));
  const h = createHmac('sha1', key).update(ctr).digest();
  const o = h[h.length - 1]! & 15;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

/** A TOTP code for a step the server hasn't seen (replay is blocked via totp_last_step). */
let lastStep = 0;
export async function freshTotp(secret: string): Promise<string> {
  const step = Math.floor(Date.now() / 30_000);
  if (step <= lastStep) await new Promise((r) => setTimeout(r, (lastStep + 1) * 30_000 - Date.now() + 200));
  lastStep = Math.floor(Date.now() / 30_000);
  return totp(secret);
}

/** axe: no violations on the current page (Definition of done). */
export async function axe(page: Page): Promise<void> {
  const { violations } = await new AxeBuilder({ page }).analyze();
  expect(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([]);
}

/**
 * No text overflows its box: the page doesn't scroll sideways, and no element with visible
 * overflow has content wider/taller than itself (Definition of done, global rule).
 */
export async function noOverflow(page: Page): Promise<void> {
  const bad = await page.evaluate(() => {
    const out: string[] = [];
    const root = document.documentElement;
    if (root.scrollWidth > root.clientWidth + 1) out.push(`page scrolls sideways: ${root.scrollWidth} > ${root.clientWidth}`);
    for (const el of Array.from(document.body.querySelectorAll<HTMLElement>('*'))) {
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden' || !el.textContent?.trim()) continue;
      const clipsX = ['hidden', 'auto', 'scroll', 'clip'].includes(cs.overflowX);
      const clipsY = ['hidden', 'auto', 'scroll', 'clip'].includes(cs.overflowY);
      // Clipped text is fine only with an ellipsis and the full text on hover (title).
      const ellipsis = cs.textOverflow === 'ellipsis' && (el.title || el.closest('[title]'));
      const wide = el.scrollWidth > el.clientWidth + 1 && el.clientWidth > 0;
      const tall = el.scrollHeight > el.clientHeight + 1 && el.clientHeight > 0;
      const r = el.getBoundingClientRect();
      const tag = `${el.tagName.toLowerCase()}${el.id ? '#' + el.id : ''}${el.className && typeof el.className === 'string' ? '.' + el.className.split(' ')[0] : ''}`;
      // The price chart's low-price marker (9px, decorative) pokes 4.5px past the plot's right edge by design.
      const chartMarker = el.matches('.chart, .chart-plot') && el.scrollWidth <= el.clientWidth + 8;
      if (wide && !clipsX && !chartMarker) out.push(`${tag} overflows x (${el.scrollWidth} > ${el.clientWidth})`);
      else if (wide && cs.overflowX === 'hidden' && !ellipsis) out.push(`${tag} clips text without ellipsis+title`);
      if (tall && !clipsY) out.push(`${tag} overflows y (${el.scrollHeight} > ${el.clientHeight})`);
      // Inside a clipping ancestor that itself fits, the overflow is clipped, not visible.
      const clipped = (() => { for (let a = el.parentElement; a && a !== document.body; a = a.parentElement) { const o = getComputedStyle(a).overflowX; if (o !== 'visible' && a.getBoundingClientRect().right <= root.clientWidth + 1) return true; } return false; })();
      if (r.right > root.clientWidth + 1 && r.width > 0 && !clipped) out.push(`${tag} extends past the viewport (${Math.round(r.right)})`);
    }
    return [...new Set(out)].slice(0, 30);
  });
  expect.soft(bad).toEqual([]);
}

/** Mutating fetch from the page's own context (same cookies, Origin, CSRF header per H5). */
export async function apiFromPage<T = unknown>(page: Page, method: string, path: string, body?: unknown): Promise<{ status: number; json: T }> {
  return page.evaluate(
    async ([m, p, b]) => {
      const r = await fetch(p as string, {
        method: m as string,
        headers: { 'content-type': 'application/json', 'x-pricekin': '1' },
        body: b === undefined ? undefined : JSON.stringify(b),
      });
      return { status: r.status, json: await r.json().catch(() => null) };
    },
    [method, path, body] as const,
  ) as Promise<{ status: number; json: T }>;
}

export const PASSWORD = 'e2e correct horse battery staple';
export const uniq = (): string => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

/** Seeds an active member plus a session row (only the sha256 is stored, H4). Values are test-owned literals. */
export function seedUser(displayName = `E2E ${uniq()}`, email = `e2e-${uniq()}@e2e.invalid`): { userId: string; token: string } {
  const userId = sql(`insert into users (email, display_name, password_hash, status) values ('${email}', '${displayName}', 'x', 'active') returning id`).split('\n')[0]!;
  const token = `e2e-${uniq()}-${uniq()}-${uniq()}`;
  sql(`insert into sessions (token_hash, user_id, expires_at) values (sha256(convert_to('${token}', 'UTF8')), '${userId}', now() + interval '1 day')`);
  return { userId, token };
}

/** Puts a seeded session cookie into the page's context. */
export async function signIn(page: Page, token: string, baseURL = process.env.E2E_BASE_URL ?? 'http://localhost'): Promise<void> {
  const { hostname } = new URL(baseURL);
  await page.context().addCookies([{ name: '__Host-pk_session', value: token, domain: hostname, path: '/', secure: true, httpOnly: true, sameSite: 'Lax' }]);
}

/**
 * Touch-friendliness (mobile): every visible control is at least 24x24 CSS px, primary controls
 * (buttons, inputs, nav links, tabs) at least 44x44, and text fields use >= 16px so iOS doesn't zoom on focus.
 * Links inside running text are exempt (WCAG 2.5.8 inline exception).
 */
export async function tapTargetsOk(page: Page): Promise<void> {
  const bad = await page.evaluate(() => {
    const out: string[] = [];
    const sel = 'a[href], button, input, select, textarea, summary, [role="button"], [role="tab"]';
    const primary = '.btn:not(.btn-sm), .btn-icon, .input, .select:not(.select-sm), .textarea, .side-link, .gifts-tabs a, .nav a';
    for (const el of Array.from(document.body.querySelectorAll<HTMLElement>(sel))) {
      const cs = getComputedStyle(el);
      const type = (el as HTMLInputElement).type;
      if (cs.display === 'none' || cs.visibility === 'hidden' || el.closest('[inert], [hidden]') || type === 'hidden') continue;
      const isCheck = type === 'checkbox' || type === 'radio';
      // A checkbox/radio is tapped through its label.
      const box = (isCheck ? el.closest('label') ?? el : el).getBoundingClientRect();
      if (box.width === 0 || box.height === 0 || el.matches('.skip-link') || el.closest('.sr-only')) continue;
      const inline = el.tagName === 'A' && cs.display === 'inline' && !el.matches(primary);
      if (inline) continue;
      const tag = `${el.tagName.toLowerCase()}${typeof el.className === 'string' && el.className ? '.' + el.className.split(' ')[0] : ''}[${(el.getAttribute('aria-label') ?? el.textContent ?? '').trim().slice(0, 24)}]`;
      const min = el.matches(primary) ? 44 : 24;
      if (box.width < min - 0.5 || box.height < min - 0.5) out.push(`${tag} ${Math.round(box.width)}x${Math.round(box.height)} < ${min}`);
      if (/^(INPUT|SELECT|TEXTAREA)$/.test(el.tagName) && !isCheck && !['range', 'file', 'color', 'submit', 'button'].includes(type) && parseFloat(cs.fontSize) < 16) out.push(`${tag} font-size ${cs.fontSize} < 16px`);
    }
    return [...new Set(out)].slice(0, 30);
  });
  expect.soft(bad).toEqual([]);
}
