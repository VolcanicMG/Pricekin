import { describe, expect, it } from 'vitest';
import { CATEGORIES } from './categories';
import { parseQuery } from './parse';
import { expandTerms } from './synonyms';

describe('parseQuery', () => {
  it('price caps', () => {
    expect(parseQuery('tv under $50')).toMatchObject({ maxCents: 5000, terms: ['tv'] });
    expect(parseQuery('headphones $20-$40')).toMatchObject({ minCents: 2000, maxCents: 4000, terms: ['headphones'] });
    expect(parseQuery('laptop < 100')).toMatchObject({ maxCents: 10000 });
    expect(parseQuery('lamp over 30')).toMatchObject({ minCents: 3000 });
    expect(parseQuery('desk under $1,299.99').maxCents).toBe(129999);
    expect(parseQuery('mouse 20 to 40 dollars')).toMatchObject({ minCents: 2000, maxCents: 4000 });
  });
  it('does not read model numbers as prices', () => {
    const p = parseQuery('canon r5-2 lens');
    expect(p.minCents).toBeUndefined();
    expect(p.maxCents).toBeUndefined();
  });
  it('specs', () => {
    expect(parseQuery('65" tv').specs).toEqual({ size: '65in' });
    expect(parseQuery('65 inch tv').specs).toEqual({ size: '65in' });
    expect(parseQuery('1tb ssd').specs).toEqual({ storage: '1tb' });
    expect(parseQuery('laptop 16gb ram 512gb').specs).toEqual({ ram: '16gb', storage: '512gb' });
    expect(parseQuery('monitor 144hz').specs).toEqual({ refresh: '144hz' });
    expect(parseQuery('65 inch tv under 500')).toMatchObject({ maxCents: 50000, terms: ['tv'], specs: { size: '65in' } });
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
});

describe('expandTerms', () => {
  it('swaps synonyms and reports them', () => {
    expect(expandTerms(['65', 'tv'])).toEqual({ text: '65 television', swaps: [['tv', 'television']] });
    expect(expandTerms(['xyzzy'])).toBeNull();
  });
});
