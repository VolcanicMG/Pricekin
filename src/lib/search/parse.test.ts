import { describe, expect, it } from 'vitest';
import type { ParsedQuery } from '@/lib/types';
import { CATEGORIES } from './categories';
import { describeParsed, lookingFor } from './describe';
import { parseQuery, singular, specPatterns } from './parse';
import { expandTerms, synonymsOf } from './synonyms';

describe('parseQuery', () => {
  it('price caps', () => {
    expect(parseQuery('tv under $50')).toMatchObject({ maxCents: 5000, terms: [], category: 'tv' });
    expect(parseQuery('headphones $20-$40')).toMatchObject({ minCents: 2000, maxCents: 4000, terms: [] });
    expect(parseQuery('laptop < 100')).toMatchObject({ maxCents: 10000 });
    expect(parseQuery('lamp over 30')).toMatchObject({ minCents: 3000 });
    expect(parseQuery('desk under $1,299.99').maxCents).toBe(129999);
    expect(parseQuery('mouse 20 to 40 dollars')).toMatchObject({ minCents: 2000, maxCents: 4000 });
  });
  it('does not read model numbers or sizes as prices', () => {
    const p = parseQuery('canon r5-2 lens');
    expect(p.minCents).toBeUndefined();
    expect(p.maxCents).toBeUndefined();
    expect(parseQuery('over 27 inch monitor')).toMatchObject({ specs: { size: '27in' }, terms: [] });
    expect(parseQuery('over 27 inch monitor').minCents).toBeUndefined();
  });
  it('specs', () => {
    expect(parseQuery('65" tv').specs).toEqual({ size: '65in' });
    expect(parseQuery('65 inch tv').specs).toEqual({ size: '65in' });
    expect(parseQuery('1tb ssd').specs).toEqual({ storage: '1tb' });
    expect(parseQuery('laptop 16gb ram 512gb').specs).toEqual({ ram: '16gb', storage: '512gb' });
    expect(parseQuery('monitor 144hz').specs).toEqual({ refresh: '144hz' });
    expect(parseQuery('65 inch tv under 500')).toMatchObject({ maxCents: 50000, terms: [], specs: { size: '65in' } });
  });
  it('category words', () => {
    expect(parseQuery('cheap televisions').category).toBe('tv');
    expect(parseQuery('gaming laptops').category).toBe('laptops');
    expect(parseQuery('xyzzy').category).toBeUndefined();
    expect(CATEGORIES).toContain(parseQuery('earbuds').category);
  });
  it('caps terms', () => {
    expect(parseQuery('a b c d e f g h i j k l m n').terms.length).toBeLessThanOrEqual(10);
    expect(parseQuery('x'.repeat(200)).terms[0]).toHaveLength(40);
  });

  // Realistic queries → what an AI would infer. `terms` is exact; other fields are partial matches.
  const CASES: [string, Partial<ParsedQuery> & { terms: string[] }][] = [
    ['4K tv under $500', { category: 'tv', maxCents: 50000, specs: { resolution: '4K' }, terms: [] }],
    ['65 inch oled', { category: 'tv', specs: { size: '65in', panel: 'OLED' }, terms: [] }],
    ['sony wireless headphones under 200 bucks', { category: 'headphones', maxCents: 20000, specs: { brand: 'Sony', connectivity: 'wireless' }, terms: [] }],
    ['cheap 1tb ssd', { category: 'storage', specs: { storage: '1tb', sort: 'cheapest' }, terms: [] }],
    ['laptop between 600 and 900', { category: 'laptops', minCents: 60000, maxCents: 90000, terms: [] }],
    ['iphone 15 case', { category: 'phones', terms: ['iphone', '15', 'case'] }],
    ['headphones less than $100', { category: 'headphones', maxCents: 10000, terms: [] }],
    ['tv around $300', { category: 'tv', minCents: 25500, maxCents: 34500, terms: [] }],
    ['monitor $300ish', { category: 'computers', minCents: 25500, maxCents: 34500, terms: [] }],
    ['27" 144hz monitor', { category: 'computers', specs: { size: '27in', refresh: '144hz' }, terms: [] }],
    ['samsung qled 55"', { category: 'tv', specs: { size: '55in', panel: 'QLED', brand: 'Samsung' }, terms: [] }],
    ['gaming laptop 16gb ram under 1.5k', { category: 'laptops', maxCents: 150000, specs: { ram: '16gb' }, terms: ['gaming'] }],
    ['bose earbuds', { category: 'headphones', specs: { brand: 'Bose' }, terms: [] }],
    ['black hoodie under 40', { category: 'clothing', maxCents: 4000, specs: { color: 'black' }, terms: [] }],
    ['budget 4k monitor', { category: 'computers', specs: { resolution: '4K', sort: 'cheapest' }, terms: [] }],
    ['kitchenaid stand mixer red', { category: 'kitchen', specs: { brand: 'KitchenAid', color: 'red' }, terms: ['stand'] }],
    ['lego star wars set', { category: 'toys', specs: { brand: 'Lego' }, terms: ['star', 'wars', 'set'] }],
    ['usb-c charger', { specs: { connectivity: 'usb-c' }, terms: ['charger'] }],
    ['1080p webcam', { category: 'computers', specs: { resolution: '1080p' }, terms: [] }],
    ['8k tvs', { category: 'tv', specs: { resolution: '8K' }, terms: [] }],
    ['wifi router under $150', { category: 'computers', maxCents: 15000, specs: { connectivity: 'wifi' }, terms: [] }],
    ['the north face jacket', { category: 'clothing', specs: { brand: 'The North Face' }, terms: [] }],
    ['mini-led tv 75 inch', { category: 'tv', specs: { size: '75in', panel: 'Mini-LED' }, terms: [] }],
    ['iphone 15 in black', { category: 'phones', specs: { color: 'black' }, terms: ['iphone', '15'] }],
    ['tv $500', { category: 'tv', maxCents: 50000, terms: [] }],
    ['printer 200 to 300 dollars', { category: 'office', minCents: 20000, maxCents: 30000, terms: [] }],
    ['uhd tv from $400 to $700', { category: 'tv', minCents: 40000, maxCents: 70000, specs: { resolution: '4K' }, terms: [] }],
    ['air fryer no more than 80 dollars', { category: 'kitchen', maxCents: 8000, terms: [] }],
    ['bluetooth speaker over $50', { category: 'audio', minCents: 5000, specs: { connectivity: 'bluetooth' }, terms: [] }],
    ['dell xps 13 laptop 32gb ram 1tb', { category: 'laptops', specs: { brand: 'Dell', ram: '32gb', storage: '1tb' }, terms: ['xps', '13'] }],
    ['$500 or less 2160p television', { category: 'tv', maxCents: 50000, specs: { resolution: '4K' }, terms: [] }],
  ];
  it.each(CASES)('%s', (q, want) => {
    const got = parseQuery(q);
    expect(got).toMatchObject(want);
    expect(got.terms).toEqual(want.terms);
  });
});

describe('singular', () => {
  it('handles common plurals and leaves the rest', () => {
    expect(['tvs', 'batteries', 'boxes', 'headphones', 'glass', 'us', 'ssd'].map(singular)).toEqual(['tv', 'battery', 'box', 'headphone', 'glass', 'us', 'ssd']);
  });
});

describe('specPatterns', () => {
  it('splits hard filters from soft boosts and escapes values', () => {
    const p = specPatterns({ size: '65in', resolution: '4K', brand: 'TP-Link', color: 'black', connectivity: 'wireless', sort: 'cheapest' });
    expect(p.hard).toHaveLength(3);
    expect(p.soft).toHaveLength(2);
    expect(p.labels).toEqual(['65"', '4K', 'TP-Link']);
    expect(specPatterns({ brand: 'a.b(c)' }).hard[0]).toBe(String.raw`\ma\.b\(c\)\M`);
  });
  it('reads AI-style values', () => {
    expect(specPatterns({ size: '65 in', resolution: '4k' }).hard).toHaveLength(2);
    expect(specPatterns({ resolution: '3840x2160' }).hard).toHaveLength(0);
  });
});

describe('expandTerms / synonymsOf', () => {
  it('swaps synonyms and reports them', () => {
    expect(expandTerms(['65', 'tv'])).toEqual({ text: '65 television', swaps: [['tv', 'television']] });
    expect(expandTerms(['xyzzy'])).toBeNull();
  });
  it('is plural-aware', () => {
    expect(synonymsOf('cases')).toEqual(['cover']);
    expect(synonymsOf('phones')).toEqual(['smartphone', 'cellphone', 'mobile']);
  });
});

describe('describeParsed / lookingFor', () => {
  it('plain words, category first', () => {
    expect(describeParsed(parseQuery('4K tv under $500'))).toEqual(['TV', '4K', 'under $500']);
    expect(describeParsed(parseQuery('sony wireless headphones around $200'))).toEqual(['Headphones', 'Sony', 'Wireless', '$170–$230']);
    expect(describeParsed(parseQuery('cheap 1tb ssd'))).toEqual(['Storage', '1 TB', 'cheapest first']);
    expect(lookingFor(parseQuery('4K tv under $500'))).toBe('4K TVs under $500');
    expect(lookingFor(parseQuery('zyxel thing'))).toBe('“zyxel” “thing” matches');
  });
});
