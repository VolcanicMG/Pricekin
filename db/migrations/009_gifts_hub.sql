-- v0.16 (gifts hub).

-- Item type: the owner's choice wins, else the linked product's category, else title rules, else an AI guess.
-- Values are validated in the app (CATEGORIES + 'other'); the DB only pins the shape.
alter table items
  add column type text check (type ~ '^[a-z]{1,24}$'),
  add column type_source text check (type_source in ('owner', 'product', 'rules', 'ai')),
  add constraint items_type_source check ((type is null) = (type_source is null));

-- Shopping checklist: a giver-private "wrapped" tick and private note (never shown to fellow contributors).
alter table grabs
  add column wrapped boolean not null default false,
  add column private_note text not null default '' check (char_length(private_note) <= 2000);

-- Reveals: only a fellow group member asks a solo grabber; the owner never can. Owner-era requests are closed:
-- their answers, notifications and pending jobs go (the owner's names view is removed with them).
delete from jobs where kind = 'wishlist.reveal_requested';
delete from notifications where kind in ('reveal_requested', 'reveal_answered');
drop table reveal_answers;
delete from reveal_requests;
alter table reveal_requests
  add column asker_id uuid not null references users on delete cascade,
  add column grabber_id uuid not null references users on delete cascade,
  add column answer text check (answer in ('accepted', 'declined', 'withdrawn')),
  add column display_name_snapshot text check (char_length(display_name_snapshot) <= 80),
  add column answered_at timestamptz,
  add constraint reveal_requests_snapshot check (answer = 'accepted' or display_name_snapshot is null),
  add constraint reveal_requests_not_self check (asker_id <> grabber_id);
-- One open ask per asker per item.
create unique index reveal_requests_pending on reveal_requests (item_id, asker_id) where answer is null;
create index reveal_requests_grabber_idx on reveal_requests (grabber_id, created_at desc);
create index reveal_requests_asker_idx on reveal_requests (asker_id, created_at desc);

-- Per-user, per-group gift budget. Private: only its user reads it; leaving the group deletes it.
create table group_budgets (
  group_id  uuid not null,
  user_id   uuid not null,
  min_cents int check (min_cents between 0 and 1000000000),
  max_cents int check (max_cents between 0 and 1000000000),
  primary key (user_id, group_id),
  foreign key (group_id, user_id) references group_members (group_id, user_id) on delete cascade,
  check (min_cents is null or max_cents is null or min_cents <= max_cents)
);
