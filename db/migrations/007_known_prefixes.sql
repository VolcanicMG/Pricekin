-- P11-1: remember IP prefixes a user logged in from, so the account-wide login delay never starves the owner.
-- Written on each successful login; platform.sweep prunes rows older than 90 days.
create table known_prefixes (
  user_id    uuid not null references users on delete cascade,
  ip_prefix  text not null check (char_length(ip_prefix) <= 64),
  last_ok_at timestamptz not null default now(),
  primary key (user_id, ip_prefix)
);
