import { describe, expect, it } from 'vitest';
import { matchTier, modelTokens, sameBrand, type Identity } from './identity';

const id = (o: Partial<Identity> & { title: string }): Identity => ({ brand: null, gtin: null, mpn: null, model: null, ...o });

describe('modelTokens', () => {
  it('keeps alphanumeric model numbers (≥4 chars, a digit), punctuation dropped', () => {
    expect([...modelTokens('Sony WH-1000XM5 Wireless Headphones')]).toEqual(['wh1000xm5']);
    expect([...modelTokens('LEGO Ideas Wallace & Gromit Building Set 21371')]).toEqual(['21371']);
    expect([...modelTokens('LG 65" C5 OLED evo OLED65C5PUA')]).toEqual(['oled65c5pua']);
  });

  it('bare numbers count only with 5+ digits and no unit/count word after them; title tokens must mix letters and digits', () => {
    expect([...modelTokens('LEGO Puzzle 1000 Piece')]).toEqual([]);
    expect([...modelTokens('Anker Power Bank 10000 mAh')]).toEqual([]);
    expect([...modelTokens('Jigsaw 10000 pieces')]).toEqual([]);
    expect([...modelTokens('Set 21371 for adults')]).toEqual(['21371']);
    expect([...modelTokens('Item 1234 here')]).toEqual([]);
  });

  it('ignores sizes, units, counts, ordinals, years and dimensions', () => {
    expect([...modelTokens('Instant Pot Duo 6qt 7-in-1, 6 Quart, 6-qt, 12oz, 40oz, 1.5L, 2024, 2025 model, 4-pack, 12x12, 100th, 1500W, 1080p')]).toEqual([]);
    expect([...modelTokens('Stanley Quencher H2.0 40oz Tumbler')]).toEqual([]);
  });
});

describe('sameBrand', () => {
  it('is case/punctuation-insensitive and lets one brand extend the other; a missing brand falls back to the title start', () => {
    expect(sameBrand(id({ title: 'x', brand: 'LEGO' }), id({ title: 'y', brand: 'Lego System A/S' }))).toBe(true);
    expect(sameBrand(id({ title: 'x', brand: 'Instant Pot' }), id({ title: 'y', brand: 'instant-pot' }))).toBe(true);
    expect(sameBrand(id({ title: 'x', brand: 'Sony' }), id({ title: 'Sony WH-1000XM5' }))).toBe(true);
    expect(sameBrand(id({ title: 'x', brand: 'Sony' }), id({ title: 'Bose QC45, not a Sony' }))).toBe(false);
    expect(sameBrand(id({ title: 'Sony x' }), id({ title: 'Sony y' }))).toBe(false);
    expect(sameBrand(id({ title: 'x', brand: 'Sony' }), id({ title: 'y', brand: 'Bose' }))).toBe(false);
  });
});

describe('matchTier', () => {
  const xm5 = id({ title: 'Sony WH-1000XM5 Wireless Noise Canceling Headphones', brand: 'Sony', gtin: '027242923782', mpn: 'WH1000XM5/B' });

  it('exact: the same GTIN in any length, or brand + MPN', () => {
    expect(matchTier(xm5, id({ title: 'Totally different words', gtin: '0027242923782' }))).toBe('exact');
    expect(matchTier(xm5, id({ title: 'Headphones', brand: 'SONY', mpn: 'wh-1000xm5-b' }))).toBe('exact');
  });

  it('likely: the same brand and a shared model token', () => {
    expect(matchTier(xm5, id({ title: 'Sony WH1000XM5 Over-Ear, Black', brand: 'Sony' }))).toBe('likely');
    const lego = id({ title: 'LEGO Ideas Wallace & Gromit Building Set 21371', brand: 'LEGO' });
    expect(matchTier(lego, id({ title: 'Wallace and Gromit 21371 set', brand: 'LEGO', mpn: 'IDEAS' }))).toBe('likely');
  });

  it('possible: brand mismatch never likely, sizes alone never match', () => {
    expect(matchTier(xm5, id({ title: 'Bose WH-1000XM5 case', brand: 'Bose' }))).toBe('possible');
    const pot = id({ title: 'Instant Pot Duo 6qt 7-in-1 Pressure Cooker 2024', brand: 'Instant Pot' });
    expect(matchTier(pot, id({ title: 'Instant Pot Pro 6qt 10-in-1 2024', brand: 'Instant Pot' }))).toBe('possible');
    expect(matchTier(xm5, id({ title: 'Bose 700', brand: 'Bose', gtin: '4006381333931' }))).toBe('possible');
    expect(matchTier(xm5, id({ title: 'Sony headphones', brand: 'Sony' }))).toBe('possible');
  });

  it('differing valid GTINs are possible unless brand + MPN match exactly (colour variants carry their own UPCs)', () => {
    expect(matchTier(xm5, id({ title: 'Sony WH-1000XM5 Black', brand: 'Sony', gtin: '027242923232', mpn: 'WH1000XM5/B' }))).toBe('exact');
    expect(matchTier(xm5, id({ title: 'Sony WH-1000XM5 Silver', brand: 'Sony', gtin: '4006381333931', mpn: 'WH1000XM5/S' }))).toBe('possible');
    expect(matchTier(xm5, id({ title: 'Sony WH-1000XM5', brand: 'Sony', gtin: '4006381333931' }))).toBe('possible');
  });

  it('an MPN without a digit or under 4 chars never makes a match (Walmart "IDEAS")', () => {
    const lego = id({ title: 'LEGO Ideas Wallace & Gromit', brand: 'LEGO', mpn: 'IDEAS' });
    expect(matchTier(lego, id({ title: 'LEGO Ideas Something Else', brand: 'LEGO', mpn: 'IDEAS' }))).toBe('possible');
    expect(matchTier(id({ title: 'Acme thing', brand: 'Acme', mpn: 'A1' }), id({ title: 'Acme other', brand: 'Acme', mpn: 'A1' }))).toBe('possible');
  });

  it('an invalid GTIN is ignored, not trusted', () => {
    expect(matchTier(xm5, id({ title: 'Nothing alike', gtin: '0027242923783' }))).toBe('possible');
  });
});
