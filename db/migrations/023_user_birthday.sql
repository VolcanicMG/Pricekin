-- v0.30 birthday on the account: month and day only (no year, no age). Feb 29 is allowed.
-- Shown to fellow group members only when birthday_shared; always on the user's own calendar.
alter table users
  add column birthday text check (birthday ~ '^(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$'
                                  and birthday not in ('02-30', '02-31', '04-31', '06-31', '09-31', '11-31')),
  add column birthday_shared boolean not null default false;
