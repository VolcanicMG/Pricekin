-- v0.20: search price fallback (SearXNG primary, Brave optional) for listings whose page check is blocked, failed or unsupported.
-- A price read from a search result snippet is a normal price point marked source = 'search'.
alter table price_points add column source text not null default 'page' check (source in ('page', 'search'));

-- Why the last page check failed (UI reason text). Null after a success or before any failure.
alter table listings add column fail_reason text null
  check (fail_reason in ('blocked', 'robots', 'no_product', 'too_large', 'redirect', 'not_found', 'network', 'http', 'amazon'));
-- Last search-fallback attempt (match or not) and the last time a search price changed (drives priority: daily vs every 4 days).
alter table listings add column search_checked_at timestamptz null;
alter table listings add column search_changed_at timestamptz null;

update listings set fail_reason = 'amazon'
 where status = 'unsupported' and retailer ~ '^(amazon\.[a-z.]{2,6}|amzn\.com)$';
update listings set fail_reason = 'too_large' where status = 'unsupported' and fail_reason is null;
update listings set fail_reason = 'blocked' where status = 'blocked';

-- Search queries sent per UTC day and source (month totals are sums): Brave's monthly cap is spread evenly over the
-- month; SearXNG has a flat daily budget.
create table search_usage (
  day     date not null,
  source  text not null check (source in ('searxng', 'brave')),
  queries int not null default 0 check (queries >= 0),
  primary key (day, source)
);

-- Last success / last (generic, capped) error per source, for Admin's health line, and SearXNG's target host as the
-- worker sees it (SEARXNG_URL is worker-only env). Never a key, token or query.
create table search_health (
  source   text primary key check (source in ('searxng', 'brave')),
  target   text null check (length(target) <= 300),
  ok_at    timestamptz null,
  error    text null check (length(error) <= 200),
  error_at timestamptz null
);
