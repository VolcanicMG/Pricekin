import 'server-only';
import { query, tx, type Db } from '@/lib/db';
import { HttpError } from '@/lib/http/errors';
import { obj, oneOf } from '@/lib/http/validate';
import { enqueue, notifyMany } from '@/lib/notify/notify';
import type { OwnerRevealView, RevealRequestForGrabber } from '@/lib/types';
import { notFound } from './common';

/** Job: notify the item's current grabbers of a reveal request (A3: never read grabs in the owner tx). */
export const REVEAL_REQUESTED_JOB = 'wishlist.reveal_requested';

const WINDOW_DAYS = 30; // keep in sync with GRABBER_SQL's interval

export const answerBody = obj({ answer: oneOf(['accepted', 'declined'] as const) });

/** Latest request on an owned item, with accepted snapshots only (A2). */
async function ownerView(ownerId: string, itemId: string, db?: Db): Promise<OwnerRevealView | null> {
  const [r] = await query<{ id: string; created_at: Date }>(
    `select r.id, r.created_at from reveal_requests r join items i on i.id = r.item_id
      where r.item_id = $1 and i.owner_id = $2 order by r.created_at desc, r.id limit 1`,
    [itemId, ownerId],
    db,
  );
  if (!r) return null;
  // Declines, withdrawals and non-answers are indistinguishable: they simply aren't here (A2).
  const accepted = await query<{ display_name_snapshot: string }>(
    `select display_name_snapshot from reveal_answers where request_id = $1 and answer = 'accepted'
      order by display_name_snapshot, user_id`,
    [r.id],
    db,
  );
  return { requestId: r.id, createdAt: r.created_at.toISOString(), accepted: accepted.map((a) => ({ displayName: a.display_name_snapshot })) };
}

/** 404 unless the caller owns the item (any non-removed status). */
async function assertOwned(ownerId: string, itemId: string, db?: Db): Promise<void> {
  const [it] = await query(`select 1 from items where id = $1 and owner_id = $2 and status <> 'removed'`, [itemId, ownerId], db);
  if (!it) throw notFound();
}

/** GET /api/items/:id/reveal: the owner's view of the latest request, or null. */
export async function getOwnerReveal(ownerId: string, itemId: string): Promise<OwnerRevealView | null> {
  await assertOwned(ownerId, itemId);
  return ownerView(ownerId, itemId);
}

/**
 * The owner asks who grabbed an item: at most one request per item per 30 days (429 with
 * `Retry-After` otherwise). The response never depends on how many grabbers there are (A2/A3).
 */
export async function requestReveal(ownerId: string, itemId: string): Promise<OwnerRevealView> {
  return tx(async (c) => {
    // Serializes concurrent requests on this item; FOR NO KEY UPDATE doesn't block grab txs (A3).
    const [it] = await query(`select 1 from items where id = $1 and owner_id = $2 and status <> 'removed' for no key update`, [itemId, ownerId], c);
    if (!it) throw notFound();
    const [recent] = await query<{ retry: number }>(
      `select ceil(extract(epoch from (created_at + make_interval(days => $2) - now())))::int as retry
         from reveal_requests where item_id = $1 and created_at > now() - make_interval(days => $2)
        order by created_at desc limit 1`,
      [itemId, WINDOW_DAYS],
      c,
    );
    if (recent) throw new HttpError('rate_limited', 429, 'one reveal request per item per 30 days', { 'Retry-After': String(Math.max(1, recent.retry)) });
    const [r] = await query<{ id: string; created_at: Date }>('insert into reveal_requests (item_id) values ($1) returning id, created_at', [itemId], c);
    await enqueue(c, REVEAL_REQUESTED_JOB, { requestId: r!.id });
    return { requestId: r!.id, createdAt: r!.created_at.toISOString(), accepted: [] };
  });
}

/**
 * A2: once no `accepted` answers remain on a request, the owner's `reveal_answered` notification
 * for it goes too, so a withdrawn (or flipped-to-decline) consent leaves no trace.
 */
async function dropStaleAnsweredNote(db: Db, requestId: string, ownerId: string): Promise<void> {
  await query(
    `delete from notifications n
      where n.user_id = $2 and n.kind = 'reveal_answered' and n.payload->>'requestId' = $1::uuid::text
        and not exists (select 1 from reveal_answers a where a.request_id = $1::uuid and a.answer = 'accepted')`,
    [requestId, ownerId],
    db,
  );
}

/** Serializes answers on one request so the single-note invariant below can't race. */
async function lockRequest(db: Db, requestId: string): Promise<void> {
  await query('select 1 from reveal_requests where id = $1 for update', [requestId], db);
}

/**
 * A2: at most ONE `reveal_answered` note per request, however many accept, so the note count never
 * tells the owner how many accepted or that someone backed out. (An already-delivered push can't be recalled.)
 */
async function ensureAnsweredNote(db: Db, requestId: string, r: { owner_id: string; item_id: string; title: string }): Promise<void> {
  const [has] = await query(
    `select 1 from notifications where user_id = $1 and kind = 'reveal_answered' and payload->>'requestId' = $2::uuid::text`,
    [r.owner_id, requestId],
    db,
  );
  if (!has) await notifyMany(db, [r.owner_id], 'reveal_answered', { requestId, itemId: r.item_id, title: r.title });
}

type GrabberRow = { id: string; created_at: Date; item_id: string; title: string; owner_id: string; owner_name: string; answer: RevealRequestForGrabber['myAnswer'] };

// Who may see/answer a request: a current grabber of the item, or someone who already answered it.
const GRABBER_SQL = `
  select r.id, r.created_at, i.id as item_id, i.title, i.owner_id, ou.display_name as owner_name, a.answer
    from reveal_requests r
    join items i on i.id = r.item_id
    join users ou on ou.id = i.owner_id
    left join reveal_answers a on a.request_id = r.id and a.user_id = $1
   where i.status <> 'removed'
     and (a.user_id is not null
          or (r.created_at > now() - interval '30 days'
              and exists (select 1 from grabs g where g.item_id = r.item_id and g.user_id = $1)))`;

const toGrabberView = (r: GrabberRow): RevealRequestForGrabber => ({
  id: r.id,
  item: { id: r.item_id, title: r.title, owner: { id: r.owner_id, displayName: r.owner_name } },
  createdAt: r.created_at.toISOString(),
  myAnswer: r.answer ?? null,
});

/** GET /api/reveals?mine: requests the caller can answer or has answered. */
export async function myReveals(userId: string): Promise<RevealRequestForGrabber[]> {
  return (await query<GrabberRow>(`${GRABBER_SQL} order by r.created_at desc, r.id`, [userId])).map(toGrabberView);
}

/**
 * A grabber answers. `accepted` snapshots their current display name and notifies the owner;
 * `declined` is never shown or notified (A2). Answers survive an un-grab.
 */
export async function answerReveal(userId: string, requestId: string, answer: 'accepted' | 'declined'): Promise<RevealRequestForGrabber> {
  return tx(async (c) => {
    const [r] = await query<GrabberRow>(`${GRABBER_SQL} and r.id = $2`, [userId, requestId], c);
    if (!r) throw notFound();
    await lockRequest(c, requestId);
    await query(
      `insert into reveal_answers (request_id, user_id, answer, display_name_snapshot, answered_at)
       select $1, $2, $3, case when $3 = 'accepted' then u.display_name end, now() from users u where u.id = $2
       on conflict (request_id, user_id) do update
         set answer = excluded.answer, display_name_snapshot = excluded.display_name_snapshot, answered_at = excluded.answered_at`,
      [requestId, userId, answer],
      c,
    );
    if (answer === 'accepted') await ensureAnsweredNote(c, requestId, r);
    else await dropStaleAnsweredNote(c, requestId, r.owner_id);
    return toGrabberView({ ...r, answer });
  });
}

/** An accepter withdraws consent: their name disappears from the owner's view (A2). */
export async function withdrawReveal(userId: string, requestId: string): Promise<RevealRequestForGrabber> {
  return tx(async (c) => {
    const [r] = await query<GrabberRow>(`${GRABBER_SQL} and r.id = $2 and a.user_id is not null`, [userId, requestId], c);
    if (!r) throw notFound();
    await lockRequest(c, requestId);
    await query(
      `update reveal_answers set answer = 'withdrawn', display_name_snapshot = null, answered_at = now()
        where request_id = $1 and user_id = $2`,
      [requestId, userId],
      c,
    );
    await dropStaleAnsweredNote(c, requestId, r.owner_id);
    return toGrabberView({ ...r, answer: 'withdrawn' });
  });
}
