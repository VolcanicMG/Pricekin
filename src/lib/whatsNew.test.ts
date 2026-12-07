import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import pkg from '../../package.json';
import { forViewer, inline, parseWhatsNew } from './whatsNew';

const md = readFileSync(new URL('../../docs/whats-new.md', import.meta.url), 'utf8');

describe("what's new (v0.28)", () => {
  it('docs/whats-new.md parses cleanly, newest first, and its newest entry is package.json version', () => {
    const { releases, issues } = parseWhatsNew(md);
    expect(issues).toEqual([]);
    expect(releases[0]!.version).toBe(pkg.version);
    const key = (v: string) => v.split('.').map((n) => n.padStart(6, '0')).join('.');
    const keys = releases.map((r) => key(r.version));
    expect(keys).toEqual([...new Set(keys)].sort().reverse());
    for (const r of releases) expect(r.sections.every((s) => s.items.length > 0)).toBe(true);
  });

  it('inline: code, bold and http(s) links only; anything else stays text', () => {
    expect(inline('a **b** `c` [d](https://x.test/p) e')).toEqual([
      { t: 'text', v: 'a ' }, { t: 'bold', v: 'b' }, { t: 'text', v: ' ' }, { t: 'code', v: 'c' }, { t: 'text', v: ' ' },
      { t: 'link', v: 'd', href: 'https://x.test/p' }, { t: 'text', v: ' e' },
    ]);
    expect(inline('[x](javascript:alert(1)) <b>y</b>')).toEqual([{ t: 'text', v: '[x](javascript:alert(1)) <b>y</b>' }]);
    expect(inline('`**not bold**`')).toEqual([{ t: 'code', v: '**not bold**' }]);
  });

  it('reports malformed lines, continues bullets, and hides "For admins" from members', () => {
    const r = parseWhatsNew('## [1.0.0] - 2026-01-01\n\n### New\n\n- one\n  two\n### Weird\n- x\n# stray\n\n### For admins\n\n- secret');
    expect(r.issues).toEqual(['line 7: unknown section "Weird"', 'line 8: bullet outside a section', 'line 9: unexpected line "# stray"']);
    expect(r.releases[0]!.sections.map((s) => [s.type, s.items.length])).toEqual([['New', 1], ['For admins', 1]]);
    expect(r.releases[0]!.sections[0]!.items[0]).toEqual([{ t: 'text', v: 'one two' }]);
    expect(forViewer(r.releases, false)[0]!.sections.map((s) => s.type)).toEqual(['New']);
    const adminOnly = parseWhatsNew('## [1.0.0] - 2026-01-01\n### For admins\n- x').releases;
    expect(forViewer(adminOnly, false)).toEqual([]);
  });
});
