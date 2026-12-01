// Cross-domain contracts (docs/teamup/pricekin.md). Frozen: changes go through the lead.
// DTO timestamps are ISO-8601 strings (JSON); money is integer cents.
import type { Dispatcher } from 'undici';

// ───────────── core ─────────────

/**
 * Resolved session (H4). `totpPending` (v0.13: the admin's TOTP policy covers this unenrolled user)
 * sessions may only reach TOTP-enrollment routes (403 `totp_enroll_required` elsewhere).
 */
export type Session = { userId: string; role: 'admin' | 'member'; totpPending: boolean; totpEnabled: boolean; stepUpAt: Date | null };

/** Every error code the API can return (H9). Body shape: `{ error: { code, message } }`. */
export type ErrorCode =
  | 'bad_request' | 'unauthenticated' | 'not_found' | 'rate_limited' | 'busy' | 'locked' | 'csrf'
  | 'step_up_required' | 'totp_required' | 'totp_enroll_required' | 'totp_code_required' | 'pending_approval' | 'invalid_invite'
  | 'conflict' | 'claim_changed' | 'track_limit' | 'ai_unavailable' | 'internal';

/** JSON error body every failing route returns (H9). */
export type ApiError = { error: { code: ErrorCode; message: string } };

export type Role = 'admin' | 'member';
/** `deleted` = anonymized account (v0.3); never logs in again. */
export type UserStatus = 'active' | 'pending' | 'suspended' | 'deleted';

// ───────────── route envelope (H1/H2) ─────────────

/** H2 rate tiers. */
export type RateTier = 'auth' | 'read' | 'write' | 'expensive';
/** `route()`'s cheap per-IP-prefix bucket, taken before the session lookup. */
export type PreTier = 'ip';

/**
 * H1 auth levels (v0.3). `'none'` only for health, setup status, `/api/auth/{signup,login,recovery}`
 * and `/api/invites/redeem`. Admin routes 404 for non-admins.
 */
export type AuthLevel = 'user' | 'admin' | 'setup' | 'none';

/**
 * H1 route options. CSRF (H5) is always enforced on non-GET/HEAD/OPTIONS, so there is no flag.
 * `allowTotpPending` marks the TOTP-enrollment routes a `totpPending` session may reach.
 */
export type RouteOpts<A extends AuthLevel = AuthLevel> = {
  auth: A;
  rate: RateTier;
  stepUp?: boolean;
  allowTotpPending?: boolean;
};

/** What a `route()` handler receives besides the request. `session` is non-null for `user`/`admin`. */
export type RouteCtx<A extends AuthLevel = AuthLevel> = {
  session: A extends 'user' | 'admin' ? Session : Session | null;
  params: Record<string, string>;
  /** From `X-Real-IP` only (H6). */
  ip: string;
  /** /64 for v6, /32 for v4 (H2 rate key, audit). */
  ipPrefix: string;
};

/** A route handler: returns a JSON-able value (wrapped by `route()`) or a ready `Response` (e.g. images). */
export type RouteHandler<A extends AuthLevel = AuthLevel> = (req: Request, ctx: RouteCtx<A>) => Promise<unknown>;

// ───────────── platform ─────────────

/** Names in `app_secrets` (C1-C6). `ai_key`'s AAD is `ai_key|<provider>` (v0.4). `brave_key` (v0.20): Brave Search API key. */
export type SecretName = 'ai_key' | 'vapid_private_key' | 'brave_key';

/** v0.20 search price fallback source: SearXNG (default, operator's internal service), Brave (API key) or off. */
export type SearchSourceName = 'searxng' | 'brave' | 'off';

/**
 * v0.20 GET /api/admin/search-fallback: the chosen source and limits (Brave monthly cap, SearXNG daily budget), Brave's
 * key status (C4), SearXNG's target host and health as last reported by the worker (SEARXNG_URL is worker-only env; never a token), usage (this UTC month / today for the chosen source,
 * today's budget) and the schedule (listings covered, high priority, due now, next search).
 */
export type SearchFallbackStatus = {
  source: SearchSourceName; monthlyCap: number; searxngDailyBudget: number;
  braveKey: SecretStatus; searxng: { host: string | null; okAt: string | null; error: string | null; errorAt: string | null };
  month: string; usedThisMonth: number; usedToday: number; budgetToday: number;
  covered: number; hot: number; due: number; nextSearchAt: string | null;
};

/**
 * One audit_log row to write (H11). The action namespace excludes grabs and reveals by type (A8).
 * `meta` must never carry secret values (C4).
 */
export type AuditEvent = {
  action: `${'setup' | 'auth' | 'admin' | 'user' | 'invite' | 'secret' | 'settings' | 'ai'}.${string}`;
  actorId: string | null;
  ipPrefix?: string | null;
  target?: string | null;
  meta?: Record<string, unknown>;
};

/** GET /api/me. */
export type Me = {
  id: string;
  email: string;
  displayName: string;
  role: Role;
  tz: string;
  totpEnabled: boolean;
  totpPending: boolean;
  /** The admin's TOTP policy (v0.13) covers this account: TOTP can't be turned off. */
  totpRequired: boolean;
  /** Last step-up (H4d); valid for 5 min. */
  stepUpAt: string | null;
  createdAt: string;
};

/** A user's own session row (GET /api/me/sessions). `id` is an opaque handle, never the token hash. */
export type MySession = {
  id: string;
  current: boolean;
  createdAt: string;
  lastSeenAt: string;
  expiresAt: string;
  ipPrefix: string | null;
  ua: string | null;
};

/** Admin user list row. Emails are always unverified in v1 (no email). */
export type AdminUserRow = {
  id: string;
  email: string;
  displayName: string;
  role: Role;
  status: UserStatus;
  totpEnabled: boolean;
  createdAt: string;
  lastSeenAt: string | null;
  /** Which invite brought a pending user in and who minted it (approval UI). */
  viaInvite: { kind: InviteKind; groupName: string | null; createdBy: UserRef } | null;
};

/** GET /api/admin/audit row. */
export type AuditRow = {
  id: string;
  at: string;
  actor: UserRef | null;
  ipPrefix: string | null;
  action: string;
  target: string | null;
  meta: Record<string, unknown>;
};

/** C4: the only thing a secret read ever returns. */
export type SecretStatus = { name: SecretName; configured: boolean; source: 'db' | 'env' | null; updatedAt: string | null };

/** v0.4: cloud providers only, fixed base URLs (api.anthropic.com, api.openai.com). */
export type AiProvider = 'anthropic' | 'openai';

/**
 * GET/PUT /api/admin/ai, stored in `app_settings.ai`. `provider: null` = AI off. `model` is picked
 * from the provider's own `GET /v1/models` list (no hardcoded ID). Key status comes from SecretStatus.
 */
export type AiConfig = { provider: AiProvider | null; model: string | null; dailyPerUser: number; dailyGlobal: number };

export type InviteKind = 'account' | 'group';

/** Admin/group invite row. `id` is the hex token hash; the token itself is shown once at mint. */
export type InviteRow = {
  id: string;
  kind: InviteKind;
  groupId: string | null;
  groupName: string | null;
  email: string | null;
  createdBy: UserRef;
  maxUses: number;
  uses: number;
  expiresAt: string;
  createdAt: string;
  revokedAt: string | null;
};

/** Minimal user reference shown to other users. */
export type UserRef = { id: string; displayName: string };

// ───────────── catalog ─────────────

export type Verdict = 'buy' | 'fair' | 'wait' | 'unknown';

/** Deal math for one product (formula in docs/deal-score.md). Never carries grab data (A7). */
export interface DealStats {
  productId: string; currency: string;
  /** `viaSearch` (v0.20): the price came from a search result snippet, not a page check (may lag). */
  current: { cents: number; retailer: string; listingId: string; inStock: boolean; viaSearch?: boolean } | null;
  listCents: number | null;
  /** Only windows with data. */
  windows: { days: 30 | 90 | 365; lowCents: number; medianCents: number; highCents: number; points: number }[];
  percentile365: number | null;
  fakeSale: { flagged: boolean; reason?: string } | null;
  otherRetailers: { retailer: string; cents: number; listingId: string; viaSearch?: boolean }[];
  seasonal: string | null;
  verdict: Verdict; reasons: string[]; historyDays: number;
}

/** Rule-parser or validated AI output; values only ever used as SQL parameters. */
export interface ParsedQuery { terms: string[]; category?: string; minCents?: number; maxCents?: number; specs: Record<string, string> }
export interface SearchQuery { q: string; ai?: boolean; limit?: number }
export interface SearchResult {
  parsed: ParsedQuery; usedAi: boolean;
  results: { productId: string; title: string; imageId?: string; best: DealStats['current']; verdict: Verdict; matchReason: string }[];
}

/** Emitted by the catalog worker after a new price point; consumed by wishlist `onPriceChange`. */
export type PriceChange = {
  productId: string;
  /** v0.11: every product id this change applies to (target + `merged_into` placeholders), so one change alerts each user once. */
  productIds: string[];
  listingId: string;
  retailer: string;
  previousCents: number | null;
  cents: number;
  inStock: boolean;
  observedAt: Date;
};

/** v0.18 `unsupported`: never fetched (Amazon product pages) or over MAX_HTML_BYTES after repeated checks; not rechecked unless someone asks (`POST /api/listings/:id/recheck`). */
export type ListingStatus = 'ok' | 'blocked' | 'gone' | 'error' | 'unsupported';

/** v0.20 `listings.fail_reason`: why the last page check failed (null after a success). */
export type FailReason = 'blocked' | 'robots' | 'no_product' | 'too_large' | 'redirect' | 'not_found' | 'network' | 'http' | 'amazon';

/** GET /api/products/:id. */
export type ProductPage = {
  id: string;
  title: string;
  brand: string | null;
  category: string | null;
  gtin: string | null;
  model: string | null;
  unitQty: number | null;
  unitKind: string | null;
  imageId: string | null;
  /** `url` is null unless the listing had a successful check and isn't gone/blocked (R1, v0.15): render the retailer as plain text. */
  /** v0.20: `viaSearch` = the latest price came from search results; `failReason` = why the last page check failed. */
  listings: { id: string; retailer: string; url: string | null; status: ListingStatus; hadAffiliateTag: boolean; currentCents: number | null; inStock: boolean | null; lastCheckedAt: string | null; viaSearch?: boolean; failReason?: FailReason | null }[];
  deal: DealStats;
  /** v0.20: the search price fallback is on (SearXNG, or Brave with a key): prices for stores that block page checks. */
  searchFallback?: boolean;
  /** v0.8: plain outbound link to camelcamelcamel for Amazon listings with an ASIN; never fetched. */
  externalHistory: { label: 'camelcamelcamel'; url: string } | null;
};

/** GET /api/products/:id/history?days=. */
export type PriceHistory = { points: { listingId: string; at: string; cents: number }[] };

/** GET /api/listings?mine: listings the viewer tracks. */
export type MyListingRow = {
  listingId: string;
  productId: string;
  title: string;
  retailer: string;
  /** Null unless the listing had a successful check and isn't gone/blocked (R1, v0.15). */
  url: string | null;
  status: ListingStatus;
  currentCents: number | null;
  trackedAt: string;
  lastCheckedAt: string | null;
  /** v0.20: see ProductPage.listings / searchFallback. */
  viaSearch?: boolean;
  failReason?: FailReason | null;
  searchFallback?: boolean;
};

// ───────────── wishlist ─────────────

/** GET /api/watches row. Explicit watches only; implicit grabber watches are never shown (price alerts). */
export type Watch = { productId: string; title: string; imageId: string | null; targetPriceCents: number | null; armed: boolean; createdAt: string; sourceSearchId: string | null };

/** v0.8 saved search (catalog). `aiDiscovery` sends `q` to the admin-connected AI provider. */
export type SavedSearch = { id: string; q: string; maxCents: number | null; aiDiscovery: boolean; lastRunAt: string | null; nextRunAt: string; createdAt: string; matchCount: number };

/** v0.12: the gift type is giver-side (`gift_claims`), chosen by the first giver; never on the owner's item. */
export type ItemMode = 'solo' | 'group';
export type ItemStatus = 'active' | 'past' | 'removed';
export type GrabState = 'reserved' | 'bought';
/** Solo-item claim as a non-grabbing member sees it (view matrix): state only, no identity. */
export type Claim = 'none' | GrabState;
/** Group-item progress: `funded` = contributions reach `targetCents`; `bought` = a contributor marked it (A5). */
export type FundedState = 'open' | 'funded' | 'bought';

export type Group = { id: string; name: string; myRole: Role; memberCount: number; createdAt: string };
/** Group member list entry; always visible to members with join date (access model). */
export type Member = { userId: string; displayName: string; role: Role; joinedAt: string };
/** GET /api/groups/:id. */
export type GroupDetail = Group & { members: Member[] };
export type Occasion = { id: string; name: string; onDate: string; recurs: 'yearly' | null; createdAt: string };

/** v0.16 item type: catalog's `CATEGORIES` plus `'other'`. Null reads as "Other". */
export type ItemType = (typeof import('@/lib/search/categories').CATEGORIES)[number] | 'other';
/** Where an item's type came from; anything but `owner` is a guess the owner can fix in one click. */
export type ItemTypeSource = 'owner' | 'product' | 'rules' | 'ai';
/** The linked product as the viewer sees it (A7 viewer-relative deal stats; never grab-derived). */
export type ItemProduct = { imageId: string | null; cents: number | null; verdict: Verdict; viaSearch?: boolean };

/** Fields of an item everyone allowed to see it gets. */
type ItemFields = {
  id: string;
  title: string;
  url: string | null;
  notes: string;
  priority: number;
  productId: string | null;
  occasionId: string | null;
  status: ItemStatus;
  createdAt: string;
  pastAt: string | null;
  type: ItemType | null;
  typeSource: ItemTypeSource | null;
  /** Null when the item has no linked product. */
  product: ItemProduct | null;
};

/**
 * Owner-facing item (A1, view matrix row "owner"): item fields only. No grab rows, counts,
 * states, booleans, timestamps, notes or identities; JSON identical for 0, 1 or N grabs.
 * Enforced by type below (`_a1`). `cleanedAffiliateTag` appears only on write responses (R1).
 */
export type OwnerItem = ItemFields & {
  groupIds: string[]; cleanedAffiliateTag?: true;
  /**
   * v0.18: the link isn't price-tracked and nothing is queued to track it ("Track now" re-saves the URL);
   * `track_limit` while the owner is at the tracking cap. Null otherwise. Owner-only, never on member reads.
   */
  trackNote: 'untracked' | 'track_limit' | null;
};

/** The viewer's own grab on an item (view matrix row "grabber / contributor"). */
export type OwnGrab = {
  id: string; state: GrabState; amountCents: number | null; note: string; createdAt: string; updatedAt: string;
  /** v0.16 shopping checklist: giver-private, never shown to anyone else (fellow contributors included). */
  wrapped: boolean; privateNote: string;
};

/**
 * A contributor on a group item, shown only to fellow contributors (A5, view matrix).
 * `displayName` is null when this contributor shares no group with the viewer (named only to people who already share one).
 */
export type Contributor = { displayName: string | null; state: GrabState; amountCents: number | null; note: string; isMe: boolean };

type MemberItemBase = ItemFields & {
  owner: UserRef;
  /** Groups the item is shared to that the viewer is also in. */
  groupIds: string[];
  /** v0.16: the owner's occasion for this item (name + "for" date), for due dates and the calendar. */
  occasion: { name: string; onDate: string } | null;
};

/**
 * Item as a group member sees it (view matrix). Never the viewer's own items (A1); items not
 * shared to one of the viewer's groups are absent, not redacted. Discriminate on `mode`, then `viewer`.
 * v0.12: `mode`/`targetCents` come from the givers' claim. An unclaimed item reads as solo + `claim: 'none'`
 * (available: a giver may reserve it or start a group gift).
 */
export type MemberItem =
  | (MemberItemBase & { mode: 'solo'; targetCents: null } & (
      | { viewer: 'member'; claim: Claim }
      | { viewer: 'grabber'; claim: GrabState; myGrab: OwnGrab }
    ))
  | (MemberItemBase & { mode: 'group'; targetCents: number | null; funded: FundedState } & (
      | { viewer: 'member'; contributors: number }
      | { viewer: 'contributor'; contributors: Contributor[]; myGrab: OwnGrab }
    ));

/** Shopping-list row (GET /api/grabs?mine): the viewer's grab plus what they need to buy it. */
export type MyGrab = {
  grab: OwnGrab;
  item: {
    id: string; title: string; url: string | null; owner: UserRef; mode: ItemMode; status: ItemStatus; occasion: Pick<Occasion, 'id' | 'name' | 'onDate'> | null;
    /** v0.16: the viewer's groups the item is shared to (budget totals), and its product's price. */
    groupIds: string[]; product: ItemProduct | null;
  };
};

/** v0.16 A2: a fellow member asked this solo grabber "who's getting this?". The owner can never ask. */
export type RevealRequestForGrabber = {
  id: string;
  item: { id: string; title: string; owner: UserRef };
  /** Null unless the asker already shares a group with the grabber (named only to people who already share one). */
  asker: UserRef | null;
  createdAt: string;
  myAnswer: 'accepted' | 'declined' | 'withdrawn' | null;
};

/**
 * v0.16 A2: the asker's view of their ask (GET /api/reveals?asked, POST /api/items/:id/reveal). `revealed` is the
 * grabber's name snapshot once they accept; pending, declined and withdrawn all read as null (a decline is never shown).
 */
export type RevealAsk = { requestId: string; itemId: string; createdAt: string; revealed: { displayName: string } | null };

/** v0.16 per-user, per-group gift budget (GET /api/budgets, PUT /api/budgets/:groupId). Private to its user. */
export type GroupBudget = { groupId: string; minCents: number | null; maxCents: number | null };

/** v0.16 gifts calendar (GET /api/gifts/calendar). */
export type CalendarEntryKind = 'for_date' | 'archive' | 'buy_by' | 'sale_season' | 'price_hit';
/**
 * One calendar entry. `mine` = the viewer's own item: A1, so it carries nothing about grabs, claims or groups
 * (`groupIds` is empty). `price` is the item/product's current price as the viewer sees it.
 */
export type CalendarEntry = {
  date: string;
  kind: CalendarEntryKind;
  title: string;
  itemId: string | null;
  productId: string | null;
  mine: boolean;
  owner: UserRef | null;
  occasion: string | null;
  type: ItemType | null;
  priceCents: number | null;
  groupIds: string[];
  note: string | null;
  /** Someone else's item that is no longer available (reserved, bought, or a funded group gift). Always false for `mine` (A1). */
  taken: boolean;
};

/** Payload per notification kind. Owner-bound kinds never carry grab info (A7). */
export type NotificationPayloads = {
  price_drop: { productId: string; title: string; listingId: string; retailer: string; cents: number; previousCents: number | null; targetCents: number | null };
  /** To grabbers: an item they grabbed was removed. */
  item_removed: { itemId: string; title: string };
  /** To grabbers: an item they grabbed is no longer shared with them. */
  item_unshared: { itemId: string; title: string };
  /** To a solo grabber: a fellow member asked who's getting it (v0.16; never the owner). */
  reveal_requested: { requestId: string; itemId: string; title: string; asker: UserRef | null };
  /** To the asker: the grabber accepted (declines never notify, A2). */
  reveal_answered: { requestId: string; itemId: string; title: string };
  /** To the owner: "re-list any of these?" (A6). */
  occasion_past: { occasionId: string; name: string; itemIds: string[] };
  member_joined: { groupId: string; groupName: string; member: UserRef };
  /** To admins. */
  approval_needed: { userId: string; email: string; displayName: string };
  /** v0.8: a saved search found a new match and started watching it. */
  search_match: { searchId: string; q: string; productId: string; title: string };
};

export type NotificationKind = keyof NotificationPayloads;

/** GET /api/notifications row, discriminated on `kind`. */
export type Notification = {
  [K in NotificationKind]: { id: string; kind: K; payload: NotificationPayloads[K]; createdAt: string; readAt: string | null };
}[NotificationKind];

/** GET /api/setup/status. */
export type SetupStatus = { needsSetup: boolean };
/** GET /api/notifications/vapid-key. */
export type VapidKey = { publicKey: string };

// ───────────── worker ─────────────

/** A job handler; validates its own `payload` (jobs rows are data). `signal` aborts on worker SIGTERM. */
export type JobHandler = (payload: unknown, signal: AbortSignal) => Promise<void>;
/** What each `src/lib/<domain>/jobs.ts` exports as `jobs`, keyed by `jobs.kind`. */
export type JobHandlers = Record<string, JobHandler>;

// ───────────── frozen cross-domain signatures ─────────────

export type GetSession = (req: Request) => Promise<Session | null>;
/** Pages: admin pages 404 non-admins; `totpPending` → /account/totp unless allowed. */
export type RequireSession = (opts?: { admin?: boolean; allowTotpPending?: boolean }) => Promise<Session>;
/** S1. `headers` never carry cookies/auth (platform enforces). */
export type SafeFetch = (
  url: string,
  opts?: {
    method?: 'GET' | 'HEAD' | 'POST'; body?: Uint8Array | string; headers?: Record<string, string>; maxBytes?: number; signal?: AbortSignal;
    /** 'manual' (default): ≤3 re-validated hops. 'error': any 3xx rejects (AI + API adapters, S1b). */
    redirect?: 'manual' | 'error';
    /** Total budget, default 5000, capped at 10000 (AI uses 10000). */
    timeoutMs?: number;
  },
) => Promise<Response>;
/** S1's vetted-address undici dispatcher, for clients that need one directly (web-push delivery, N1). */
export type GetVettedDispatcher = () => Dispatcher;
export type SafeHref = (url: string) => string | null;
export type GetSecret = (name: SecretName) => Promise<string | null>;
export type RewriteQuery = (q: string, userId: string) => Promise<ParsedQuery | null>;
/** H11. Pass the transaction client so the audit row commits atomically with the change it records (P3-2). */
export type Audit = (e: AuditEvent, db?: import('pg').Pool | import('pg').PoolClient) => Promise<void>;
export type TrackUrl = (url: string, userId: string) => Promise<{ productId: string; listingId: string }>;
/** A7: stats are viewer-relative — listings another user created <30 d ago (and not tracked by the viewer) are invisible. */
export type GetDealStats = (productId: string, viewerId: string) => Promise<DealStats>;
export type Search = (q: SearchQuery, userId: string) => Promise<SearchResult>;
export type OnPriceChange = (e: PriceChange) => Promise<void>;
export type RunOccasionLifecycle = (now: Date) => Promise<void>;

// ───────────── v0.5 seam signatures (module paths pinned in the contract) ─────────────
/** Postgres pool or a transaction client; seams that take it run inside the caller's transaction. */
export type DbClient = import('pg').Pool | import('pg').PoolClient;
/** R1 link hygiene (catalog, `@/lib/ingest/cleanUrl`). Throws `HttpError('bad_request')` for non-http(s) or credentialed URLs. */
export type CleanUrl = (url: string) => { url: string; stripped: boolean };
/** Mint an invite (platform, `@/lib/auth/invites`). Returns the raw token once; only its hash is stored (S6). */
export type MintInvite = (
  i: { kind: InviteKind; groupId: string | null; createdBy: string; email?: string | null; maxUses?: number; ttlDays?: number },
  db?: DbClient,
) => Promise<{ token: string; row: InviteRow }>;
/** Revoke unrevoked invites a user minted, for one group or all (platform, `@/lib/auth/invites`). */
export type RevokeInvitesBy = (i: { createdBy: string; groupId?: string }, db?: DbClient) => Promise<void>;
/** Idempotent join + "X joined" notifications in the same tx (wishlist, `@/lib/wishlist/groups`). */
export type JoinGroup = (userId: string, groupId: string, db?: DbClient) => Promise<void>;
/** Account deletion helpers (wishlist): run inside platform's deletion tx. */
export type LeaveAllGroups = (userId: string, db: DbClient) => Promise<void>;
export type RemoveAllItemsForUser = (userId: string, db: DbClient) => Promise<void>;
/** C2 fail-closed boot check (platform, `@/lib/crypto/secrets`); throws when APP_KEY / APP_KEY_OLD are missing or malformed. */
export type AssertAppKey = () => void;
/** v0.8 AI web lookup (platform, `@/lib/ai/discover`): ≤10 validated product-page URLs, or null when AI is off/invalid. */
export type DiscoverProducts = (q: string, userId: string) => Promise<{ urls: string[] } | null>;
/** v0.8 (wishlist, `@/lib/wishlist/watches`): create or update a watch; saved searches pass their id. */
export type UpsertWatch = (userId: string, productId: string, targetCents: number | null, sourceSearchId?: string | null, db?: DbClient) => Promise<void>;
/** v0.8 (wishlist, `@/lib/notify/notify`): insert a notification (and queue push) for one user. */
/** v0.10 (catalog, `@/lib/savedSearch/searches`): delete a user's saved searches inside platform's account-deletion tx. */
export type DeleteSavedSearchesForUser = (userId: string, db: DbClient) => Promise<void>;
export type Notify = <K extends NotificationKind>(userId: string, kind: K, payload: NotificationPayloads[K], db?: DbClient) => Promise<void>;

// A1 by type: adding any grab-derived key to OwnerItem breaks the build.
type GrabKey = 'claim' | 'contributors' | 'funded' | 'myGrab' | 'grabbed' | 'grabs' | 'grabCount' | 'viewer' | 'mode' | 'targetCents';
const _a1: Extract<keyof OwnerItem, GrabKey> extends never ? true : never = true;
void _a1;
