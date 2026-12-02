import { describe, expect, it } from 'vitest';
import { amazonReason, failReasonText } from './CheckReason';

describe('failReasonText (v0.22 Amazon copy)', () => {
  it('robot-check text only for an Amazon listing blocked for `blocked`; robots.txt keeps its own reason', () => {
    expect(failReasonText('blocked', 'blocked', 'amazon.com')).toMatch(/^Amazon showed a robot check/);
    expect(failReasonText('blocked', 'robots', 'amazon.com')).toMatch(/robots\.txt/);
    expect(failReasonText('error', 'blocked', 'amazon.com')).toMatch(/^This store blocks/);
    expect(failReasonText('blocked', 'blocked', 'shop.example')).toMatch(/^This store blocks/);
  });

  it('the unread-Amazon reason lists only the stores of the instance currency', () => {
    expect(failReasonText('unsupported', 'amazon', 'amazon.co.uk')).toBe(amazonReason('USD'));
    expect(amazonReason('USD')).toBe('Pricekin reads only Amazon product pages (/dp/ links) on amazon.com, so it doesn’t check this link.');
    expect(amazonReason('EUR')).toMatch(/on amazon\.de, amazon\.fr, amazon\.it and amazon\.es,/);
    expect(failReasonText('unsupported', 'amazon', 'amazon.de', 'GBP')).toMatch(/on amazon\.co\.uk,/);
    expect(amazonReason('JPY')).toMatch(/doesn’t read Amazon pages for this currency/);
  });
});
