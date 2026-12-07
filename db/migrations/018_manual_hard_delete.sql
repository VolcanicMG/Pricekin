-- v0.26 review: removing a manual entry is a hard delete (prices cascade), so archived rows can't pile up past the cap.
delete from manual_entries where archived_at is not null;
-- Dropping the column also drops the partial index whose predicate used it.
alter table manual_entries drop column archived_at;
create index manual_entries_user_idx on manual_entries (user_id, created_at, id);
