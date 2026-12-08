-- v0.32 new gifts: when a gift was shared to a group, and when each member last opened that group.
-- Existing rows get the same now(), so nothing already shared counts as new (strictly-after comparison).
alter table item_groups add column added_at timestamptz not null default now();
alter table group_members add column seen_at timestamptz not null default now();
create index item_groups_group_added_idx on item_groups (group_id, added_at);

alter table notifications drop constraint notifications_kind_check;
alter table notifications add constraint notifications_kind_check
  check (kind in ('price_drop', 'item_removed', 'item_unshared', 'reveal_requested', 'reveal_answered',
                  'occasion_past', 'member_joined', 'approval_needed', 'invite_minted', 'group_invited',
                  'occasion_soon', 'gift_reminder', 'item_added'));
