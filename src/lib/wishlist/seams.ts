import 'server-only';
// Cross-domain seams wishlist calls (v0.5). Real modules since integration.
export { cleanUrl, isRedirectLink, REDIRECT_LINK_MESSAGE } from '@/lib/ingest/cleanUrl';
export { trackUrl } from '@/lib/ingest/track';
export { getDealStatsBatch } from '@/lib/deals/stats';
export { mintInvite, revokeInvitesBy } from '@/lib/auth/invites';
