import { describe, expect, it } from 'vitest';
import { parseShare } from './share';

describe('parseShare', () => {
  it('uses the url param and the shared title', () => {
    expect(parseShare({ title: 'Echo Dot', url: 'https://www.amazon.com/dp/B0D1' })).toEqual({ url: 'https://www.amazon.com/dp/B0D1', title: 'Echo Dot' });
  });

  it('finds the link inside text (Android) and keeps the rest as the title', () => {
    expect(parseShare({ text: 'XREAL 1S glasses https://us.shop.xreal.com/products/xreal-1s' })).toEqual({ url: 'https://us.shop.xreal.com/products/xreal-1s', title: 'XREAL 1S glasses' });
  });

  it('takes the first of several links and drops trailing punctuation', () => {
    expect(parseShare({ text: 'Look: https://a.example/p/1. Also https://b.example/p/2' }).url).toBe('https://a.example/p/1');
  });

  it('rejects non-http schemes and junk', () => {
    expect(parseShare({ url: 'javascript:alert(1)', text: 'ftp://x.example/file' }).url).toBeNull();
    expect(parseShare({ url: 'not a url' }).url).toBeNull();
  });

  it('no link: the text becomes the title', () => {
    expect(parseShare({ text: '  Blue   wool scarf ' })).toEqual({ url: null, title: 'Blue wool scarf' });
  });

  it('caps the title and handles nothing at all', () => {
    expect(parseShare({ title: 'x'.repeat(400) }).title).toHaveLength(300);
    expect(parseShare({})).toEqual({ url: null, title: '' });
  });
});
