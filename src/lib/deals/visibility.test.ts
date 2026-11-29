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

  it('F5: accepts a qualified column as the viewer (correlated use, e.g. per watcher)', () => {
    const sql = visibleListing('w.user_id');
    expect(sql).toContain('l.created_by = w.user_id::uuid');
    expect(sql).toContain('t.user_id = w.user_id::uuid');
  });

  it('F5: rejects anything that is not a placeholder or identifier (no value interpolation)', () => {
    expect(() => visibleListing("'abc'")).toThrow();
    expect(() => visibleListing('$0')).toThrow();
    expect(() => visibleListing('$2', 'l; drop table x')).toThrow();
    for (const bad of ['user_id', 'w.user_id; --', 'W.user_id', 'a.b.c', 'w.user_id or true', '$2 or true']) expect(() => visibleListing(bad)).toThrow();
  });
});
