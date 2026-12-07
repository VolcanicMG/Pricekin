'use client';
import Link from 'next/link';
import { useState, type ReactNode } from 'react';
import { holidaysBetween, type Holiday, type HolidayIcon } from '@/lib/holidays';
import type { BirthdayEntry } from '@/lib/types';

// v0.30: holidays and birthdays on the Gifts calendar, as small icons in a day's top-right corner.

const P = { fill: 'none', stroke: 'currentColor', strokeWidth: 1.75, strokeLinecap: 'round', strokeLinejoin: 'round' } as const;
const ICON: Record<HolidayIcon | 'cake', ReactNode> = {
  party: <><path d="M4 20l5-14 9 9z" /><path d="M14 4v2M18 6l-1.5 1.5M20 10h-2" /></>,
  heart: <path d="M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z" />,
  egg: <path d="M12 3c3.5 0 6 6 6 10a6 6 0 0 1-12 0c0-4 2.5-10 6-10z" />,
  flower: <><circle cx="12" cy="9" r="2.5" /><path d="M12 4.5a2.5 2.5 0 0 1 0 2M7.5 9a2.5 2.5 0 0 1 2 0M16.5 9a2.5 2.5 0 0 0-2 0M12 11.5V21M12 17c-2 0-3.5-1-4-3M12 17c2 0 3.5-1 4-3" /></>,
  tie: <><path d="M10 3h4l-1 3h-2z" /><path d="M11 6l-2 10 3 4 3-4-2-10" /></>,
  flag: <><path d="M5 21V4" /><path d="M5 4h12l-2 4 2 4H5" /></>,
  pumpkin: <><path d="M12 7c-5 0-8 3-8 7s3 6 8 6 8-2 8-6-3-7-8-7z" /><path d="M12 7V4l2-1M9 8c-1 3-1 8 0 11M15 8c1 3 1 8 0 11" /></>,
  turkey: <><circle cx="12" cy="14" r="4" /><path d="M12 10V4M8.5 11l-3-4M15.5 11l3-4M8 14H4M16 14h4M10 18l-1 3M14 18l1 3" /></>,
  tag: <><path d="M3 12V4h8l10 10-8 8z" /><circle cx="7.5" cy="8.5" r="1.5" /></>,
  candle: <><path d="M12 3c1 1.5 1.5 2.5 0 4-1.5-1.5-1-2.5 0-4z" /><path d="M10 9h4v12h-4zM5 21h14" /></>,
  tree: <><path d="M12 3l5 7h-3l4 6H6l4-6H7z" /><path d="M12 16v5" /></>,
  cake: <><path d="M4 21h16v-8H4zM4 16c2 1.5 4 1.5 6 0s4-1.5 6 0 4 1.5 4 0" /><path d="M8 13V9M12 13V9M16 13V9M8 6v.01M12 6v.01M16 6v.01" /></>,
};
const Icon = ({ name }: { name: keyof typeof ICON }) => (
  <svg width="14" height="14" viewBox="0 0 24 24" aria-hidden focusable="false" {...P}>{ICON[name]}</svg>
);

const MAX_NAMES = 5;
const NAME_MAX = 32;
const short = (s: string) => (s.length > NAME_MAX ? `${s.slice(0, NAME_MAX - 1)}…` : s);
const label = (b: BirthdayEntry) => (b.mine ? 'Your birthday' : `${b.displayName}'s birthday`);

export type DayMarks = { holidays: Holiday[]; birthdays: BirthdayEntry[] };

/**
 * Holidays and birthdays per day between two dates. A Feb 29 birthday shows on Feb 28 in other years.
 * @returns date → marks, only for days that have any.
 */
export function marksBetween(from: string, to: string, birthdays: BirthdayEntry[]): Map<string, DayMarks> {
  const out = new Map<string, DayMarks>();
  const at = (d: string) => out.get(d) ?? (out.set(d, { holidays: [], birthdays: [] }), out.get(d)!);
  for (const h of holidaysBetween(from, to)) at(h.date).holidays.push(h);
  for (let y = Number(from.slice(0, 4)); y <= Number(to.slice(0, 4)); y++) {
    const leap = new Date(Date.UTC(y, 1, 29)).getUTCMonth() === 1;
    for (const b of birthdays) {
      const d = `${y}-${b.birthday === '02-29' && !leap ? '02-28' : b.birthday}`;
      if (d >= from && d <= to) at(d).birthdays.push(b);
    }
  }
  return out;
}

/** One icon with its own tooltip (hover, keyboard focus, or a tap toggles it). */
function Mark({ icon, tip, aria, badge }: { icon: keyof typeof ICON; tip: string; aria: string; badge?: number }) {
  const [open, setOpen] = useState(false);
  return (
    <button type="button" className={`cal-mark cal-mark-${icon}${open ? ' is-open' : ''}`} aria-label={aria} data-tip={tip} onClick={() => setOpen((o) => !o)} onBlur={() => setOpen(false)}>
      <Icon name={icon} />
      {badge && badge > 1 ? <span className="cal-mark-badge" aria-hidden>{badge}</span> : null}
    </button>
  );
}

/** The top-right icon group of a calendar cell: each holiday, then one cake for everyone's birthday that day. */
export function CellMarks({ marks }: { marks: DayMarks | undefined }) {
  if (!marks) return null;
  const bs = marks.birthdays;
  const names = bs.map(label);
  const tip = [...names.slice(0, MAX_NAMES).map(short), ...(names.length > MAX_NAMES ? [`+${names.length - MAX_NAMES} more`] : [])].join('\n');
  return (
    <span className="cal-marks">
      {marks.holidays.map((h) => <Mark key={h.name} icon={h.icon} tip={h.name} aria={h.name} />)}
      {bs.length > 0 && <Mark icon="cake" tip={tip} aria={names.join(', ')} badge={bs.length} />}
    </span>
  );
}

/** Holidays and birthdays as lines (day dialog and the phone agenda), each with its icon and full name. */
export function MarkLines({ marks }: { marks: DayMarks | undefined }) {
  if (!marks) return null;
  return (
    <ul className="cal-entries">
      {marks.holidays.map((h) => (
        <li key={h.name} className="cal-entry cal-k-holiday"><span className={`cal-mark-${h.icon}`}><Icon name={h.icon} /></span><span className="grow cal-text">{h.name}</span></li>
      ))}
      {marks.birthdays.map((b) => {
        const href = b.mine ? '/gifts?view=mine' : b.groupId ? `/gifts?view=groups&group=${encodeURIComponent(b.groupId)}` : null;
        return (
          <li key={b.userId} className="cal-entry cal-k-birthday">
            <span className="cal-mark-cake"><Icon name="cake" /></span>
            {href ? <Link prefetch={false} href={href} className="grow cal-text cal-open">{label(b)}</Link> : <span className="grow cal-text">{label(b)}</span>}
          </li>
        );
      })}
    </ul>
  );
}
