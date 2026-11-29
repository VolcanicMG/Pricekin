// C0/C1 controls except \t \n, bidi marks, overrides and isolates (H10); same set as http/validate.
const STRIP = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F؜‎‏‪-‮⁦-⁩]/g;

/**
 * H10 for scraped text: NFC, control/bidi stripped, whitespace collapsed, capped.
 * @returns The cleaned string, or null if nothing is left.
 */
export function cleanText(v: unknown, max: number): string | null {
  if (typeof v !== 'string') return null;
  const s = v.normalize('NFC').replace(STRIP, '').replace(/\s+/g, ' ').trim().slice(0, max);
  return s || null;
}
