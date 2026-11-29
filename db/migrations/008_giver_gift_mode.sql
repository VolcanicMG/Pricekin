-- v0.12: the gift type and goal belong to the givers, not the owner. One giver-side row per claimed item:
-- the first giver creates it (solo or group, PK = item_id, so racing first givers get a unique violation).
-- Owner reads never touch it (A1). Grabs point at it, so a solo->group conversion cascades to the grab.
create table gift_claims (
  item_id      uuid primary key references items on delete restrict,
  mode         text not null check (mode in ('solo', 'group')),
  target_cents int check (target_cents is null or (target_cents >= 0 and mode = 'group')),
  unique (item_id, mode)  -- target of grabs (item_id, mode) FK
);

-- Grabbed items keep their mode (and a group's target); ungrabbed group items become plain items.
insert into gift_claims (item_id, mode, target_cents)
select i.id, i.mode, case when i.mode = 'group' then i.target_cents end
  from items i
 where exists (select 1 from grabs g where g.item_id = i.id);

alter table grabs drop constraint grabs_item_id_mode_fkey;
alter table grabs add constraint grabs_claim_fkey foreign key (item_id, mode)
  references gift_claims (item_id, mode) on update cascade on delete restrict;

drop trigger items_mode_immutable on items;
drop function items_mode_immutable();
alter table items drop column target_cents, drop column mode;
