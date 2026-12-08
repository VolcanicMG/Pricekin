-- v0.31 occasion reminders (14 and 5 days before). One row per (occasion, date, window) once sent, so each
-- reminder goes out once; a new date (yearly roll-forward, an edit) re-arms it.
create table occasion_reminders (
  occasion_id uuid not null references occasions on delete cascade,
  on_date     date not null,
  window_days smallint not null check (window_days in (5, 14)),
  sent_at     timestamptz not null default now(),
  primary key (occasion_id, on_date, window_days)
);

alter table notifications drop constraint notifications_kind_check;
alter table notifications add constraint notifications_kind_check
  check (kind in ('price_drop', 'item_removed', 'item_unshared', 'reveal_requested', 'reveal_answered',
                  'occasion_past', 'member_joined', 'approval_needed', 'invite_minted', 'group_invited',
                  'occasion_soon', 'gift_reminder'));
