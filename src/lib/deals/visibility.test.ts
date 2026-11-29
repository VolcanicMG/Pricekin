import { describe, expect, it } from 'vitest';
import { visibleListing } from './visibility';

describe('visibleListing (A7 single source)', () => {
  it('builds the predicate for a placeholder and alias', () => {
    const sql = visibleListing('$3', 'x');
    expect(sql).toContain("x.created_at <= now() - interval '30 days'");
    expect(sql).toContain('x.created_by = $3::uuid');
    expect(sql).toContain('t.listing_id = x.id and t.user_id = $3::uuid');
    expect(visibleListing('$2')).toContain('l.created_by = $2::uuid');
  });

  it('F5: rejects anything that is not a placeholder or identifier (no value interpolation)', () => {
    expect(() => visibleListing("'abc'")).toThrow();
    expect(() => visibleListing('$0')).toThrow();
    expect(() => visibleListing('$2', 'l; drop table x')).toThrow();
  });
});
