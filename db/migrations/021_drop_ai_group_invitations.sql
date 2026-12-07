-- v0.28: AI removed. Item types come from the owner's choice, the linked product's category or title rules.
-- An old AI guess stays as a guess, now labelled like a rule guess.
update items set type_source = 'rules' where type_source = 'ai';
alter table items drop constraint items_type_source_check;
alter table items add constraint items_type_source_check check (type_source in ('owner', 'product', 'rules'));

drop table ai_usage;
delete from app_settings where key in ('ai', 'ai_item_types');
delete from app_secrets where name = 'ai_key';
delete from jobs where kind = 'wishlist.ai_item_type';

-- v0.28 group invitations: a group admin invites by email; the invitee accepts or declines.
-- Every invite stores a row, so the admin's pending list can't tell which emails have accounts.
-- user_id is set only for an active non-member account; only those rows notify and can be answered.
create table group_invitations (
  id         uuid primary key default gen_random_uuid(),
  group_id   uuid not null references groups on delete cascade,
  email      citext not null check (char_length(email) <= 254),
  user_id    uuid references users on delete cascade,
  invited_by uuid not null references users on delete cascade,
  created_at timestamptz not null default now(),
  unique (group_id, email)
);
create index group_invitations_user_idx on group_invitations (user_id, created_at) where user_id is not null;

alter table notifications drop constraint notifications_kind_check;
alter table notifications add constraint notifications_kind_check
  check (kind in ('price_drop', 'item_removed', 'item_unshared', 'reveal_requested', 'reveal_answered',
                  'occasion_past', 'member_joined', 'approval_needed', 'invite_minted', 'group_invited'));
