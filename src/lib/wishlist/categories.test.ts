import { describe, expect, it } from 'vitest';
import { guessCategory } from './categories';

describe('guessCategory', () => {
  it('reads big screens and TV panel types as tv without a keyword', () => {
    expect(guessCategory('Hisense 55 inch U8 Mini-LED')).toBe('tv');
    expect(guessCategory('Sony Bravia 65-inch')).toBe('tv');
    expect(guessCategory('Samsung QLED Q80')).toBe('tv');
  });

  it('leaves small screens and unknowns alone', () => {
    expect(guessCategory('Kindle 6 inch')).toBeUndefined();
    expect(guessCategory('Mystery box')).toBeUndefined();
  });
});
