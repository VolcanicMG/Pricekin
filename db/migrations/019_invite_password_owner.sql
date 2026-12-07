-- v0.27 invite passwords: account invites carry an admin-set password, stored only as an H3 scrypt hash.
-- failed_attempts counts wrong passwords; the 10th revokes the invite.
alter table invites
  add column password_hash text,
  add column failed_attempts int not null default 0 check (failed_attempts >= 0);
-- Account invites minted before this have no password: revoke them (an admin re-issues), so every live one has one.
update invites set revoked_at = now() where kind = 'account' and password_hash is null and revoked_at is null;
alter table invites add constraint invites_account_password check (kind <> 'account' or password_hash is not null or revoked_at is not null);

-- v0.27 owner: the first admin (setup) can never become a member, be suspended or be deleted.
alter table users add column owner boolean not null default false;
update users set owner = true
 where id = (select id from users where role = 'admin' and status = 'active' order by created_at, id limit 1);
create unique index users_one_owner on users (owner) where owner;
alter table users add constraint users_owner_admin check (not owner or (role = 'admin' and status = 'active'));
