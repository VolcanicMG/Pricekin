// Cross-domain contracts (docs/teamup/pricekin.md). Frozen: changes go through the lead.
// DTO timestamps are ISO-8601 strings (JSON); money is integer cents.

// ───────────── core ─────────────

/** Resolved session (H4). `totpPending` sessions may only reach TOTP-enrollment routes. */
export type Session = { userId: string; role: 'admin' | 'member'; totpPending: boolean; stepUpAt: Date | null };

/** Every error code the API can return (H9). Body shape: `{ error: { code, message } }`. */
export type ErrorCode =
  | 'bad_request' | 'unauthenticated' | 'not_found' | 'rate_limited' | 'busy' | 'locked' | 'csrf'
  | 'step_up_required' | 'totp_required' | 'totp_enroll_required' | 'pending_approval' | 'invalid_invite'
  | 'conflict' | 'ai_unavailable' | 'internal';

/** JSON error body every failing route returns (H9). */
export type ApiError = { error: { code: ErrorCode; message: string } };

export type Role = 'admin' | 'member';
export type UserStatus = 'active' | 'pending' | 'suspended';

// ───────────── route envelope (H1/H2) ─────────────

/** H2 rate tiers. */
export type RateTier = 'auth' | 'read' | 'write' | 'expensive';

/**
 * H1 auth levels. `'none'` is for routes with no session by design: health, setup status,
 * and the pre-session auth routes (signup/login/recovery/invite redeem).
 */
export type AuthLevel = 'user' | 'admin' | 'setup' | 'none';

/** H1 route options. `allowTotpPending` marks the TOTP-enrollment routes a `totpPending` session may reach. */
export type RouteOpts<A extends AuthLevel = AuthLevel> = {
  auth: A;
  rate: RateTier;
  csrf: boolean;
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

/** Names in `app_secrets` (C1–C6). `ai_key`'s AAD also binds provider + base-URL origin (C1). */
export type SecretName = 'bestbuy_api_key' | 'ebay_client_id' | 'ebay_client_secret' | 'ai_key' | 'vapid_private_key';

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

export type AiProvider = 'anthropic' | 'openai-compatible';

/** GET/PUT /api/admin/ai. Model is admin-set (no hardcoded ID); `baseUrl` only for openai-compatible. */
export type AiConfig = {
  enabled: boolean;
  provider: AiProvider;
  baseUrl: string | null;
  model: string;
  userDailyCap: number;
  globalDailyCap: number;
  key: SecretStatus;
};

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
  current: { cents: number; retailer: string; listingId: string; inStock: boolean } | null;
  listCents: number | null;
  /** Only windows with data. */
  windows: { days: 30 | 90 | 365; lowCents: number; medianCents: number; highCents: number; points: number }[];
  percentile365: number | null;
  fakeSale: { flagged: boolean; reason?: string } | null;
  otherRetailers: { retailer: string; cents: number; listingId: string }[];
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
  listingId: string;
  retailer: string;
  previousCents: number | null;
  cents: number;
  inStock: boolean;
  observedAt: Date;
};

// ───────────── wishlist ─────────────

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
export type Occasion = { id: string; name: string; onDate: string; recurs: 'yearly' | null; createdAt: string };

/** Fields of an item everyone allowed to see it gets. */
type ItemFields = {
  id: string;
  title: string;
  url: string | null;
  notes: string;
  priority: number;
  productId: string | null;
  occasionId: string | null;
  mode: ItemMode;
  targetCents: number | null;
  status: ItemStatus;
  createdAt: string;
  pastAt: string | null;
};

/**
 * Owner-facing item (A1, view matrix row "owner"): item fields only. No grab rows, counts,
 * states, booleans, timestamps, notes or identities; JSON identical for 0, 1 or N grabs.
 * Enforced by type below (`_a1`). `cleanedAffiliateTag` appears only on write responses (R1).
 */
export type OwnerItem = ItemFields & { groupIds: string[]; cleanedAffiliateTag?: true };

/** The viewer's own grab on an item (view matrix row "grabber / contributor"). */
export type OwnGrab = { id: string; state: GrabState; amountCents: number | null; note: string; createdAt: string; updatedAt: string };

/** A named contributor on a group item, shown only to fellow contributors (A5, view matrix). */
export type Contributor = { displayName: string; state: GrabState; amountCents: number | null; note: string; isMe: boolean };

type MemberItemBase = Omit<ItemFields, 'mode' | 'targetCents'> & {
  owner: UserRef;
  /** Groups the item is shared to that the viewer is also in. */
  groupIds: string[];
};

/**
 * Item as a group member sees it (view matrix). Never the viewer's own items (A1); items not
 * shared to one of the viewer's groups are absent, not redacted. Discriminate on `mode`, then `viewer`.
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
  item: { id: string; title: string; url: string | null; owner: UserRef; mode: ItemMode; status: ItemStatus; occasion: Pick<Occasion, 'id' | 'name' | 'onDate'> | null };
};

/** A reveal request as a grabber sees it (A2). The owner never sees declines or who was asked. */
export type RevealRequestForGrabber = {
  id: string;
  item: { id: string; title: string; owner: UserRef };
  createdAt: string;
  myAnswer: 'accepted' | 'declined' | 'withdrawn' | null;
};

/** Payload per notification kind. Owner-bound kinds never carry grab info (A7). */
export type NotificationPayloads = {
  price_drop: { productId: string; title: string; listingId: string; retailer: string; cents: number; previousCents: number | null; targetCents: number | null };
  /** To grabbers: an item they grabbed was removed. */
  item_removed: { itemId: string; title: string };
  /** To grabbers: an item they grabbed is no longer shared with them. */
  item_unshared: { itemId: string; title: string };
  /** To grabbers: the owner asked who grabbed it. */
  reveal_requested: { requestId: string; itemId: string; title: string };
  /** To the owner: a grabber accepted (declines never notify, A2). */
  reveal_answered: { requestId: string; itemId: string; title: string };
  /** To the owner: "re-list any of these?" (A6). */
  occasion_past: { occasionId: string; name: string; itemIds: string[] };
  member_joined: { groupId: string; groupName: string; member: UserRef };
  /** To admins. */
  approval_needed: { userId: string; email: string; displayName: string };
};

export type NotificationKind = keyof NotificationPayloads;

/** GET /api/notifications row, discriminated on `kind`. */
export type Notification = {
  [K in NotificationKind]: { id: string; kind: K; payload: NotificationPayloads[K]; createdAt: string; readAt: string | null };
}[NotificationKind];

// ───────────── worker ─────────────

/** A job handler; validates its own `payload` (jobs rows are data). */
export type JobHandler = (payload: unknown) => Promise<void>;
/** What each `src/lib/<domain>/jobs.ts` exports as `jobs`, keyed by `jobs.kind`. */
export type JobHandlers = Record<string, JobHandler>;

// ───────────── frozen cross-domain signatures ─────────────

export type GetSession = (req: Request) => Promise<Session | null>;
export type RequireSession = () => Promise<Session>;
export type SafeFetch = (url: string, opts?: { method?: 'GET' | 'HEAD'; headers?: Record<string, string>; maxBytes?: number; signal?: AbortSignal }) => Promise<Response>;
export type SafeHref = (url: string) => string | null;
export type GetSecret = (name: SecretName) => Promise<string | null>;
export type RewriteQuery = (q: string, userId: string) => Promise<ParsedQuery | null>;
export type Audit = (e: AuditEvent) => Promise<void>;
export type TrackUrl = (url: string, userId: string) => Promise<{ productId: string; listingId: string }>;
export type GetDealStats = (productId: string) => Promise<DealStats>;
export type Search = (q: SearchQuery, userId: string) => Promise<SearchResult>;
export type EmbedText = (text: string) => Promise<number[]>;
export type OnPriceChange = (e: PriceChange) => Promise<void>;
export type RunOccasionLifecycle = (now: Date) => Promise<void>;

// A1 by type: adding any grab-derived key to OwnerItem breaks the build.
type GrabKey = 'claim' | 'contributors' | 'funded' | 'myGrab' | 'grabbed' | 'grabs' | 'grabCount' | 'viewer';
const _a1: Extract<keyof OwnerItem, GrabKey> extends never ? true : never = true;
void _a1;
