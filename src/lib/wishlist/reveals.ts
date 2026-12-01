import 'server-only';
import { query, tx, type Db } from '@/lib/db';
import { HttpError } from '@/lib/http/errors';
import { obj, oneOf } from '@/lib/http/validate';
import { notifyMany } from '@/lib/notify/notify';
import type { RevealAsk, RevealRequestForGrabber } from '@/lib/types';
import { notFound } from './common';
import { VISIBLE_TO_VIEWER } from './items';

/** One ask per asker per item per this many days, whatever the answer (a decline must not be distinguishable). */
export const ASK_WINDOW_DAYS = 30;

export const answerBody = obj({ answer: oneOf(['accepted', 'declined'] as const) });

/** `holds` = the grabber the ask was put to still holds a grab on the item (an accept goes stale when it changes hands). */
type AskRow = { id: string; item_id: string; created_at: Date; answer: string | null; display_name_snapshot: string | null; holds?: boolean };

/** SQL: users `a` and `b` share at least one group (the "named only to people who already share one" rule). */
const SHARE_GROUP = (a: string, b: string) =>
  `exists (select 1 from group_members x join group_members y on y.group_id = x.group_id where x.user_id = ${a} and y.user_id = ${b})`;

/** A2: pending, declined, withdrawn and stale accepts all read the same to the asker; only a live accept shows the name. */
const toAsk = (r: AskRow): RevealAsk => ({
  requestId: r.id,
  itemId: r.item_id,
  createdAt: r.created_at.toISOString(),
  revealed: r.answer === 'accepted' && r.holds && r.display_name_snapshot ? { displayName: r.display_name_snapshot } : null,
});

/**
 * v0.16 A2: a fellow group member asks the solo grabber of an item "who's getting this?".
 * The owner can never ask: their own items are 404 before anything reads grabs (A1/A3), as is anything not visible.
 * Only reserved/bought solo items (409 otherwise; group contributors already see each other). One ask per asker per
 * item per {@link ASK_WINDOW_DAYS} days (429 + `Retry-After`) whether it's pending or was declined; 409 once accepted.
 */
export async function askReveal(askerId: string, itemId: string): Promise<RevealAsk> {
  return tx(async (c) => {
    const [it] = await query<{ title: string }>(
      `select i.title from items i where i.id = $2 and i.owner_id <> $1 and i.status = 'active' and ${VISIBLE_TO_VIEWER}`,
      [askerId, itemId],
      c,
    );
    if (!it) throw notFound();
    // Serializes asks on this item by this asker; a grab tx's FOR KEY SHARE doesn't conflict with it.
    await query('select pg_advisory_xact_lock(hashtext($1))', [`reveal:${itemId}:${askerId}`], c);
    const [g] = await query<{ user_id: string }>(
      `select g.user_id from gift_claims gc join grabs g on g.item_id = gc.item_id where gc.item_id = $1 and gc.mode = 'solo'`,
      [itemId],
      c,
    );
    if (!g) throw new HttpError('conflict', 409, 'You can only ask about a reserved item.');
    if (g.user_id === askerId) throw new HttpError('conflict', 409, "You're the one getting it.");
    const [last] = await query<AskRow & { retry: number; grabber_id: string }>(
      `select id, item_id, created_at, answer, display_name_snapshot, grabber_id,
              ceil(extract(epoch from (created_at + make_interval(days => $3) - now())))::int as retry
         from reveal_requests where item_id = $1 and asker_id = $2 order by created_at desc, id limit 1`,
      [itemId, askerId, ASK_WINDOW_DAYS],
      c,
    );
    // Only an accept from the current grabber settles it; after a hand-over the normal window applies.
    if (last?.answer === 'accepted' && last.grabber_id === g.user_id) throw new HttpError('conflict', 409, 'They already told you.');
    if (last && last.retry > 0) {
      throw new HttpError('rate_limited', 429, `You can ask about an item once every ${ASK_WINDOW_DAYS} days.`, { 'Retry-After': String(last.retry) });
    }
    // An unanswered ask past the window is replaced (one open ask per asker per item).
    if (last && last.answer === null) await dropAsk(c, last.id);
    const [r] = await query<AskRow>(
      `insert into reveal_requests (item_id, asker_id, grabber_id) values ($1, $2, $3)
       returning id, item_id, created_at, answer, display_name_snapshot`,
      [itemId, askerId, g.user_id],
      c,
    );
    // The asker is named to the grabber only if they already share a group.
    const [asker] = await query<{ display_name: string; named: boolean }>(
      `select display_name, ${SHARE_GROUP('$1', '$2')} as named from users where id = $1`,
      [askerId, g.user_id],
      c,
    );
    const ref = asker!.named ? { id: askerId, displayName: asker!.display_name } : null;
    await notifyMany(c, [g.user_id], 'reveal_requested', { requestId: r!.id, itemId, title: it.title, asker: ref });
    return toAsk(r!);
  });
}

/** Deletes an unanswered ask and the grabber's note about it. */
async function dropAsk(db: Db, requestId: string): Promise<void> {
  await query(`delete from notifications where kind = 'reveal_requested' and payload->>'requestId' = $1::uuid::text`, [requestId], db);
  await query('delete from reveal_requests where id = $1', [requestId], db);
}

/** GET /api/reveals?asked: the caller's latest ask per item still visible to them. */
export async function myAsks(askerId: string): Promise<RevealAsk[]> {
  const rows = await query<AskRow>(
    `select distinct on (r.item_id) r.id, r.item_id, r.created_at, r.answer, r.display_name_snapshot,
            exists (select 1 from grabs g where g.item_id = r.item_id and g.user_id = r.grabber_id) as holds
       from reveal_requests r join items i on i.id = r.item_id
      where r.asker_id = $1 and i.status <> 'removed' and ${VISIBLE_TO_VIEWER}
      order by r.item_id, r.created_at desc, r.id`,
    [askerId],
  );
  return rows.map(toAsk);
}

type GrabberRow = {
  id: string; created_at: Date; item_id: string; title: string; owner_id: string; owner_name: string;
  asker_id: string; asker_name: string; asker_named: boolean; answer: RevealRequestForGrabber['myAnswer'];
};

// Who may see/answer a request: the grabber it was put to, while they still hold the grab or once they've answered.
const GRABBER_SQL = `
  select r.id, r.created_at, i.id as item_id, i.title, i.owner_id, ou.display_name as owner_name,
         r.asker_id, au.display_name as asker_name, ${SHARE_GROUP('r.asker_id', '$1')} as asker_named, r.answer
    from reveal_requests r
    join items i on i.id = r.item_id
    join users ou on ou.id = i.owner_id
    join users au on au.id = r.asker_id
   where r.grabber_id = $1 and i.status <> 'removed'
     and (r.answer is not null or exists (select 1 from grabs g where g.item_id = r.item_id and g.user_id = $1))`;

const toGrabberView = (r: GrabberRow): RevealRequestForGrabber => ({
  id: r.id,
  item: { id: r.item_id, title: r.title, owner: { id: r.owner_id, displayName: r.owner_name } },
  asker: r.asker_named ? { id: r.asker_id, displayName: r.asker_name } : null,
  createdAt: r.created_at.toISOString(),
  myAnswer: r.answer ?? null,
});

/** GET /api/reveals?mine: asks put to the caller as a grabber. */
export async function myReveals(userId: string): Promise<RevealRequestForGrabber[]> {
  return (await query<GrabberRow>(`${GRABBER_SQL} order by r.created_at desc, r.id`, [userId])).map(toGrabberView);
}

/** A2: at most one `reveal_answered` note per request, and it goes when the accept does. */
async function syncAnsweredNote(db: Db, requestId: string, r: GrabberRow, accepted: boolean): Promise<void> {
  await query(`delete from notifications where user_id = $1 and kind = 'reveal_answered' and payload->>'requestId' = $2::uuid::text`, [r.asker_id, requestId], db);
  if (accepted) await notifyMany(db, [r.asker_id], 'reveal_answered', { requestId, itemId: r.item_id, title: r.title });
}

/**
 * The grabber answers. `accepted` snapshots their display name for the asker only and notifies them;
 * `declined` is never shown or notified (the asker sees "no answer").
 */
export async function answerReveal(userId: string, requestId: string, answer: 'accepted' | 'declined'): Promise<RevealRequestForGrabber> {
  return tx(async (c) => {
    const [r] = await query<GrabberRow>(`${GRABBER_SQL} and r.id = $2 for update of r`, [userId, requestId], c);
    if (!r) throw notFound();
    await query(
      `update reveal_requests set answer = $2, answered_at = now(),
              display_name_snapshot = case when $2 = 'accepted' then (select display_name from users where id = $3) end
        where id = $1`,
      [requestId, answer, userId],
      c,
    );
    await syncAnsweredNote(c, requestId, r, answer === 'accepted');
    return toGrabberView({ ...r, answer });
  });
}

/** The grabber withdraws an accept: the name disappears from the asker's view, and so does their note. */
export async function withdrawReveal(userId: string, requestId: string): Promise<RevealRequestForGrabber> {
  return tx(async (c) => {
    const [r] = await query<GrabberRow>(`${GRABBER_SQL} and r.id = $2 and r.answer = 'accepted' for update of r`, [userId, requestId], c);
    if (!r) throw notFound();
    await query(`update reveal_requests set answer = 'withdrawn', display_name_snapshot = null, answered_at = now() where id = $1`, [requestId], c);
    await syncAnsweredNote(c, requestId, r, false);
    return toGrabberView({ ...r, answer: 'withdrawn' });
  });
}
