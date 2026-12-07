import { describe, expect, it } from 'vitest';
import { findAtLinks, searchQuery } from './findAt';

describe('v0.30 Find it at', () => {
  it('uses brand + model when known, else the title', () => {
    expect(searchQuery({ title: 'XREAL One S AR Glasses - 52° FOV', brand: 'XREAL', model: 'One S' })).toBe('XREAL One S');
    expect(searchQuery({ title: 'x', brand: 'XREAL', model: 'XREAL 1S' })).toBe('XREAL 1S');
    expect(searchQuery({ title: '  XREAL 1S\n\tAR  glasses ', brand: 'XREAL', model: null })).toBe('XREAL 1S AR glasses');
  });

  it('cuts a long title at a word boundary within 80 characters', () => {
    const q = searchQuery({ title: `${'Super deluxe '.repeat(10)}blender`, brand: null, model: null });
    expect(q.length).toBeLessThanOrEqual(80);
    expect(q.endsWith('deluxe')).toBe(true);
    expect(searchQuery({ title: 'x'.repeat(200), brand: null, model: null })).toHaveLength(80);
  });

  it('encodes special characters and builds the fixed store list with no tracking params', () => {
    const links = findAtLinks({ title: 'Ben & Jerry’s 50% #1 "Mug"/Cup?', brand: null, model: null }, []);
    expect(links.map((l) => l.name)).toEqual(['Amazon', 'Walmart', 'Best Buy', 'Target', 'eBay', 'Google Shopping']);
    const enc = encodeURIComponent('Ben & Jerry’s 50% #1 "Mug"/Cup?');
    expect(links[0]!.url).toBe(`https://www.amazon.com/s?k=${enc}`);
    expect(links.at(-1)!.url).toBe(`https://www.google.com/search?tbm=shop&q=${enc}`);
    for (const l of links) expect(new URL(l.url).searchParams.size).toBe(l.name === 'Google Shopping' ? 2 : 1);
  });

  it('hides stores the product already has a listing at (any Amazon store), never Google', () => {
    const names = findAtLinks({ title: 'XREAL 1S', brand: null, model: null }, ['amazon.co.uk', 'bestbuy.com', 'us.shop.xreal.com']).map((l) => l.name);
    expect(names).toEqual(['Walmart', 'Target', 'eBay', 'Google Shopping']);
    expect(findAtLinks({ title: '   ', brand: null, model: null }, [])).toEqual([]);
  });
});
