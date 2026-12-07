-- v0.27 review: minting an account invite needs no step-up, so every other active admin gets an 'invite_minted' notice.
alter table notifications drop constraint notifications_kind_check;
alter table notifications add constraint notifications_kind_check
  check (kind in ('price_drop', 'item_removed', 'item_unshared', 'reveal_requested', 'reveal_answered',
                  'occasion_past', 'member_joined', 'approval_needed', 'invite_minted'));
