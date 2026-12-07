// Pure parser for docs/whats-new.md, the user-facing release notes (v0.28). Strict shape, newest first:
//   ## [0.28.0] - 2026-12-07
//   ### New | Improved | Fixed | Security | For admins
//   - one bullet per change (an indented line continues the bullet above)
// Inline `code`, **bold** and [links](https://…) become segments the UI renders as React elements; never HTML.

/** Section headings the file may use, in the order the UI shows them. */
export const SECTIONS = ['New', 'Improved', 'Fixed', 'Security', 'For admins'] as const;
export type SectionType = (typeof SECTIONS)[number];
/** The section only admins see. */
export const ADMIN_SECTION: SectionType = 'For admins';

export type Segment = { t: 'text' | 'code' | 'bold'; v: string } | { t: 'link'; v: string; href: string };
export type Section = { type: SectionType; items: Segment[][] };
export type Release = { version: string; date: string; sections: Section[] };

const RELEASE_RE = /^## \[(\d+\.\d+\.\d+)\] - (\d{4}-\d{2}-\d{2})\s*$/;
const SECTION_RE = /^### (.+?)\s*$/;
const BULLET_RE = /^- (.+)$/;
const CONTINUE_RE = /^\s{2,}(\S.*)$/;
// code first, so ** or [ inside backticks stays literal; links are http(s) only
const INLINE_RE = /`([^`]+)`|\*\*([^*]+)\*\*|\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g;

/** Splits one bullet into inline segments; anything that isn't a safe link stays plain text. */
export function inline(text: string): Segment[] {
  const out: Segment[] = [];
  let last = 0;
  for (const m of text.matchAll(INLINE_RE)) {
    if (m.index > last) out.push({ t: 'text', v: text.slice(last, m.index) });
    if (m[1] != null) out.push({ t: 'code', v: m[1] });
    else if (m[2] != null) out.push({ t: 'bold', v: m[2] });
    else out.push({ t: 'link', v: m[3]!, href: m[4]! });
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push({ t: 'text', v: text.slice(last) });
  return out;
}

/**
 * Parses the notes. Every line the strict format can't place is reported in `issues` (the test keeps it empty).
 * @returns Releases newest first, as written.
 */
export function parseWhatsNew(md: string): { releases: Release[]; issues: string[] } {
  const releases: Release[] = [];
  const issues: string[] = [];
  let rel: Release | null = null;
  let sec: Section | null = null;
  let raw: string | null = null;
  const close = () => {
    if (raw != null && sec) sec.items.push(inline(raw.trim()));
    raw = null;
  };
  md.split(/\r?\n/).forEach((line, i) => {
    const at = `line ${i + 1}`;
    let m: RegExpExecArray | null;
    if ((m = RELEASE_RE.exec(line))) {
      close();
      rel = { version: m[1]!, date: m[2]!, sections: [] };
      releases.push(rel);
      sec = null;
    } else if ((m = SECTION_RE.exec(line))) {
      close();
      sec = null;
      const type = SECTIONS.find((s) => s === m![1]);
      if (!rel) issues.push(`${at}: section outside a release`);
      else if (!type) issues.push(`${at}: unknown section "${m[1]}"`);
      else rel.sections.push((sec = { type, items: [] }));
    } else if ((m = BULLET_RE.exec(line))) {
      close();
      if (!sec) issues.push(`${at}: bullet outside a section`);
      else raw = m[1]!;
    } else if ((m = CONTINUE_RE.exec(line)) && raw != null) {
      raw += ` ${m[1]}`;
    } else if (line.trim()) {
      close();
      issues.push(`${at}: unexpected line "${line}"`);
    } else close();
  });
  close();
  return { releases, issues };
}

/** Drops the admin-only section for everyone else (and releases left empty). */
export const forViewer = (releases: Release[], admin: boolean): Release[] =>
  admin ? releases : releases.map((r) => ({ ...r, sections: r.sections.filter((s) => s.type !== ADMIN_SECTION) })).filter((r) => r.sections.length);
