import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// Parses the :root tokens in globals.css (`--x: light-dark(#day, #night)`, `--x: #both` or `--x: var(--y)`).
const css = readFileSync(new URL('./globals.css', import.meta.url), 'utf8');
const rootBlock = css.slice(css.indexOf(':root {'), css.indexOf('\n}', css.indexOf(':root {')));
const raw = new Map<string, string>();
for (const m of rootBlock.matchAll(/^\s*--([\w-]+):\s*([^;]+);/gm)) raw.set(m[1]!, m[2]!.trim());

/** A token's hex colour in one mode, following var() aliases. */
function token(name: string, mode: 0 | 1): string {
  const v = raw.get(name);
  if (!v) throw new Error(`no token --${name}`);
  const alias = /^var\(--([\w-]+)\)$/.exec(v);
  if (alias) return token(alias[1]!, mode);
  const ld = /^light-dark\(\s*(#[0-9a-f]{6})\s*,\s*(#[0-9a-f]{6})\s*\)$/i.exec(v);
  if (ld) return ld[mode + 1]!;
  if (/^#[0-9a-f]{6}$/i.test(v)) return v;
  throw new Error(`--${name} is not a colour: ${v}`);
}

const luminance = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
};
const contrast = (a: string, b: string) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
};

// [text, background] pairs that actually occur in the UI.
const PAIRS: [string, string][] = [
  ...['text', 'text-2', 'text-3'].flatMap((t) => ['bg', 'bg-1', 'bg-3', 'note-bg', 'input-bg'].map((b): [string, string] => [t, b])),
  ...['accent-text', 'pine-text', 'fair-text', 'buy-text', 'wait-text', 'unknown-text', 'gold-text'].flatMap((t) => ['bg', 'bg-1'].map((b): [string, string] => [t, b])),
  ['accent-text', 'accent-soft'], ['wait-text', 'accent-soft'], ['buy-text', 'buy-soft'], ['pine-text', 'buy-soft'],
  ['fair-text', 'fair-soft'], ['pine-text', 'tag'], ['text', 'tag'],
  // ivory on fills: primary button, verdict ribbons, bought claims, bell count
  ['accent-ink', 'accent'], ['accent-ink', 'accent-hover'], ['accent-ink', 'pine'], ['accent-ink', 'fair'], ['accent-ink', 'unknown'],
];

describe('theme token contrast (WCAG AA, 4.5:1)', () => {
  for (const [mode, name] of [[0, 'light'], [1, 'dark']] as const) {
    it(`${name}: every text/background pair reaches 4.5:1`, () => {
      const fails = PAIRS.map(([t, b]) => ({ pair: `--${t} on --${b}`, ratio: contrast(token(t, mode), token(b, mode)) }))
        .filter((p) => p.ratio < 4.5)
        .map((p) => `${p.pair}: ${p.ratio.toFixed(2)}`);
      expect(fails).toEqual([]);
    });
  }

  it('dark mode actually differs from light', () => {
    expect(token('bg', 1)).not.toBe(token('bg', 0));
    expect(luminance(token('bg', 1))).toBeLessThan(0.05);
  });
});
