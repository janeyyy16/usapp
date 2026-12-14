-- =====================================================================
-- 0526 — Lock Boxes: the code opens the files (upgrade of 0525).
--
-- 0525 let everyone in the company read every lock box's code and kept the
-- files in Firebase Storage. Now the code is the key:
--   * Admin and Super Admin (IT counts as Super Admin, 0450) — primary or
--     extra role — add lock boxes, set and see the codes, and open every
--     lock box's files without a code.
--   * Everyone else sees the lock boxes (name, branch, notes) but never the
--     code and never the files until they enter the right code. The right
--     code opens that lock box for them for 15 minutes: they can then
--     preview, add, download and delete its files. 5 wrong codes in 15
--     minutes lock that person out of that lock box for 15 minutes.
--     Changing the code (or removing the lock box) closes it for everyone.
--
-- What this does to 0525's tables:
--   * location_lockbox_codes (new, Admin / Super Admin only): each lock
--     box's code is MOVED here (with who set it and when), then the
--     code columns are dropped from location_lockboxes, so nobody else can
--     read them any more.
--   * location_lockbox_files: files saved by 0525 sat in Firebase Storage
--     (any signed-in user with the link could open them). Those rows are
--     deleted (the change log keeps a "File removed" line for each) — add
--     those files again after this runs. New files go to the private
--     Storage bucket "lockbox-files" (made here), reached only through the
--     app server (/api/lockbox-files), which asks the database as the
--     signed-in person before every upload, preview, download or delete.
--     The url column is dropped (links are made per download now).
--   * location_lockbox_access (new): who opened which lock box, until when.
--   * location_lockbox_log: new actions (opened with the code, wrong code,
--     file viewed / downloaded). Old lines are kept as they are.
--
-- Run once in the Supabase SQL Editor, after 0525. Safe to rerun.
-- =====================================================================

set lock_timeout = '5s';

create table if not exists location_lockboxes (
  id               uuid primary key default uuid_generate_v4(),
  company_id       uuid not null references companies(id) on delete cascade,
  location_id      uuid not null references location_mgmt_locations(id) on delete restrict,
  name             text not null check (length(btrim(name)) > 0),
  notes            text not null default '',
  created_at       timestamptz not null default now(),
  created_by       uuid references profiles(id) on delete set null,
  created_by_name  text,
  updated_at       timestamptz not null default now(),
  updated_by       uuid references profiles(id) on delete set null,
  updated_by_name  text,
  removed_at       timestamptz,
  removed_by       uuid references profiles(id) on delete set null,
  removed_by_name  text
);
create index if not exists idx_location_lockboxes_company_location on location_lockboxes(company_id, location_id);

create table if not exists location_lockbox_codes (
  lockbox_id       uuid primary key references location_lockboxes(id) on delete cascade,
  company_id       uuid not null references companies(id) on delete cascade,
  code             text not null default '',
  changed_at       timestamptz not null default now(),
  changed_by       uuid references profiles(id) on delete set null,
  changed_by_name  text
);

create table if not exists location_lockbox_files (
  id                uuid primary key default uuid_generate_v4(),
  company_id        uuid not null references companies(id) on delete cascade,
  lockbox_id        uuid not null references location_lockboxes(id) on delete cascade,
  file_name         text not null check (length(btrim(file_name)) > 0),
  storage_path      text not null unique,
  size_bytes        bigint,
  content_type      text,
  uploaded_at       timestamptz not null default now(),
  uploaded_by       uuid references profiles(id) on delete set null,
  uploaded_by_name  text
);
create index if not exists idx_location_lockbox_files_lockbox on location_lockbox_files(lockbox_id, uploaded_at);

create table if not exists location_lockbox_access (
  id          uuid primary key default uuid_generate_v4(),
  company_id  uuid not null references companies(id) on delete cascade,
  lockbox_id  uuid not null references location_lockboxes(id) on delete cascade,
  profile_id  uuid not null references profiles(id) on delete cascade,
  granted_at  timestamptz not null default now(),
  expires_at  timestamptz not null
);
create index if not exists idx_location_lockbox_access_lookup on location_lockbox_access(lockbox_id, profile_id, expires_at);

-- ---------------------------------------------------------------------
-- Upgrade from 0525.
-- ---------------------------------------------------------------------
-- 1. Move each lock box's code into location_lockbox_codes (before its
--    triggers exist, so the move isn't logged as a code change), then drop
--    the code columns everyone could read.
do $$
begin
  if exists (select 1 from information_schema.columns
              where table_schema = 'public' and table_name = 'location_lockboxes' and column_name = 'code') then
    execute $m$
      insert into location_lockbox_codes (lockbox_id, company_id, code, changed_at, changed_by, changed_by_name)
      select id, company_id, btrim(code), coalesce(code_changed_at, created_at), code_changed_by, code_changed_by_name
        from location_lockboxes
       where btrim(coalesce(code, '')) <> ''
      on conflict (lockbox_id) do nothing
    $m$;
  end if;
end;
$$;
alter table location_lockboxes
  drop column if exists code,
  drop column if exists code_changed_at,
  drop column if exists code_changed_by,
  drop column if exists code_changed_by_name;

-- 2. Files 0525 kept in Firebase Storage (storage_path companies/...):
--    their rows go (logged as removed); add those files again.
delete from location_lockbox_files where storage_path like 'companies/%';
alter table location_lockbox_files drop column if exists url;
create unique index if not exists uq_location_lockbox_files_path on location_lockbox_files(storage_path);

-- 3. The log's new actions.
alter table location_lockbox_log drop constraint if exists location_lockbox_log_action_check;
alter table location_lockbox_log add constraint location_lockbox_log_action_check check (action in (
  'created', 'renamed', 'moved', 'notes_changed', 'removed', 'restored',
  'code_changed', 'unlocked', 'wrong_code',
  'file_added', 'file_viewed', 'file_downloaded', 'file_removed'));

-- 4. 0525 forced row-level security on these two; the functions below read
--    them on the database's own behalf, so it's enabled (not forced) like
--    the other tables.
alter table location_lockboxes no force row level security;
alter table location_lockbox_files no force row level security;

create table if not exists location_lockbox_log (
  id               uuid primary key default uuid_generate_v4(),
  company_id       uuid not null references companies(id) on delete cascade,
  lockbox_id       uuid references location_lockboxes(id) on delete set null,
  location_id      uuid,
  lockbox_name     text not null default '',
  branch_name      text not null default '',
  action           text not null check (action in (
                     'created', 'renamed', 'moved', 'notes_changed', 'removed', 'restored',
                     'code_changed', 'unlocked', 'wrong_code',
                     'file_added', 'file_viewed', 'file_downloaded', 'file_removed')),
  old_value        text,
  new_value        text,
  changed_by       uuid references profiles(id) on delete set null,
  changed_by_name  text,
  changed_at       timestamptz not null default now()
);
create index if not exists idx_location_lockbox_log_company on location_lockbox_log(company_id, changed_at desc);
create index if not exists idx_location_lockbox_log_lockbox on location_lockbox_log(lockbox_id, changed_at desc);
create index if not exists idx_location_lockbox_log_attempts on location_lockbox_log(lockbox_id, changed_by, action, changed_at desc);

-- ---------------------------------------------------------------------
-- Who may manage lock boxes, who may open one right now.
-- ---------------------------------------------------------------------
create or replace function location_lockbox_is_manager(p_company uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select (p_company = auth_company_id() and (is_admin() or is_company_superadmin())) or is_superadmin();
$$;

create or replace function location_lockbox_has_access(p_lockbox uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1
      from location_lockboxes l
     where l.id = p_lockbox
       and l.removed_at is null
       and (
         location_lockbox_is_manager(l.company_id)
         or (l.company_id = auth_company_id()
             and exists (select 1 from location_lockbox_access a
                          where a.lockbox_id = l.id
                            and a.profile_id = auth_profile_id()
                            and a.expires_at > now()))
       )
  );
$$;

-- ---------------------------------------------------------------------
-- The change log writer — only this migration's functions call it (it is
-- not callable through the API).
-- ---------------------------------------------------------------------
create or replace function location_lockbox_log_write(p_lockbox uuid, p_action text, p_old text, p_new text)
returns void language plpgsql security definer set search_path = public as $$
begin
  insert into location_lockbox_log (company_id, lockbox_id, location_id, lockbox_name, branch_name, action, old_value, new_value, changed_by, changed_by_name)
  select l.company_id, l.id, l.location_id, l.name, coalesce(m.location, ''), p_action, p_old, p_new, auth_profile_id(),
         (select coalesce(nullif(p.display_name, ''), p.email) from profiles p where p.id = auth_profile_id())
    from location_lockboxes l
    left join location_mgmt_locations m on m.id = l.location_id
   where l.id = p_lockbox;
end;
$$;

do $$
begin
  revoke all on function location_lockbox_log_write(uuid, text, text, text) from public;
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on function location_lockbox_log_write(uuid, text, text, text) from anon';
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    execute 'revoke all on function location_lockbox_log_write(uuid, text, text, text) from authenticated';
  end if;
end;
$$;

-- ---------------------------------------------------------------------
-- location_lockboxes: stamps + log.
-- ---------------------------------------------------------------------
create or replace function location_lockboxes_stamp()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  me uuid := auth_profile_id();
  my_name text := (select coalesce(nullif(display_name, ''), email) from profiles where id = auth_profile_id());
begin
  new.name := btrim(new.name);
  new.notes := coalesce(new.notes, '');
  if tg_op = 'INSERT' then
    new.company_id := coalesce(new.company_id, auth_company_id());
    new.created_at := now();
    new.created_by := me;
    new.created_by_name := my_name;
    new.updated_at := now();
    new.updated_by := me;
    new.updated_by_name := my_name;
    new.removed_at := null;
    new.removed_by := null;
    new.removed_by_name := null;
    return new;
  end if;
  if new.company_id is distinct from old.company_id then
    raise exception 'A lock box can''t be moved to another company.';
  end if;
  new.created_at := old.created_at;
  new.created_by := old.created_by;
  new.created_by_name := old.created_by_name;
  new.updated_at := now();
  new.updated_by := me;
  new.updated_by_name := my_name;
  if new.removed_at is not null and old.removed_at is null then
    new.removed_at := now();
    new.removed_by := me;
    new.removed_by_name := my_name;
  elsif new.removed_at is null then
    new.removed_by := null;
    new.removed_by_name := null;
  else
    new.removed_at := old.removed_at;
    new.removed_by := old.removed_by;
    new.removed_by_name := old.removed_by_name;
  end if;
  return new;
end;
$$;

drop trigger if exists trg_location_lockboxes_stamp on location_lockboxes;
create trigger trg_location_lockboxes_stamp before insert or update on location_lockboxes
  for each row execute function location_lockboxes_stamp();

create or replace function location_lockboxes_log_changes()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    perform location_lockbox_log_write(new.id, 'created', null, null);
    return null;
  end if;
  if new.name is distinct from old.name then
    perform location_lockbox_log_write(new.id, 'renamed', old.name, new.name);
  end if;
  if new.location_id is distinct from old.location_id then
    perform location_lockbox_log_write(new.id, 'moved',
      (select location from location_mgmt_locations where id = old.location_id),
      (select location from location_mgmt_locations where id = new.location_id));
  end if;
  if new.notes is distinct from old.notes then
    perform location_lockbox_log_write(new.id, 'notes_changed', nullif(old.notes, ''), nullif(new.notes, ''));
  end if;
  if new.removed_at is not null and old.removed_at is null then
    delete from location_lockbox_access where lockbox_id = new.id;
    perform location_lockbox_log_write(new.id, 'removed', null, null);
  elsif new.removed_at is null and old.removed_at is not null then
    perform location_lockbox_log_write(new.id, 'restored', null, null);
  end if;
  return null;
end;
$$;

drop trigger if exists trg_location_lockboxes_log on location_lockboxes;
create trigger trg_location_lockboxes_log after insert or update on location_lockboxes
  for each row execute function location_lockboxes_log_changes();

-- ---------------------------------------------------------------------
-- location_lockbox_codes: stamps + log. A new code closes the lock box for
-- everyone who had opened it with the old one.
-- ---------------------------------------------------------------------
create or replace function location_lockbox_codes_stamp()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  new.code := btrim(coalesce(new.code, ''));
  if tg_op = 'INSERT' then
    new.company_id := (select company_id from location_lockboxes where id = new.lockbox_id);
  else
    if new.lockbox_id is distinct from old.lockbox_id or new.company_id is distinct from old.company_id then
      raise exception 'A code belongs to its own lock box.';
    end if;
    if new.code is not distinct from old.code then
      new.changed_at := old.changed_at;
      new.changed_by := old.changed_by;
      new.changed_by_name := old.changed_by_name;
      return new;
    end if;
  end if;
  new.changed_at := now();
  new.changed_by := auth_profile_id();
  new.changed_by_name := (select coalesce(nullif(display_name, ''), email) from profiles where id = auth_profile_id());
  return new;
end;
$$;

drop trigger if exists trg_location_lockbox_codes_stamp on location_lockbox_codes;
create trigger trg_location_lockbox_codes_stamp before insert or update on location_lockbox_codes
  for each row execute function location_lockbox_codes_stamp();

create or replace function location_lockbox_codes_log_changes()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' and new.code = '' then return null; end if;
  if tg_op = 'UPDATE' and new.code is not distinct from old.code then return null; end if;
  delete from location_lockbox_access where lockbox_id = new.lockbox_id;
  perform location_lockbox_log_write(new.lockbox_id, 'code_changed',
    case when tg_op = 'UPDATE' then nullif(old.code, '') end, nullif(new.code, ''));
  return null;
end;
$$;

drop trigger if exists trg_location_lockbox_codes_log on location_lockbox_codes;
create trigger trg_location_lockbox_codes_log after insert or update on location_lockbox_codes
  for each row execute function location_lockbox_codes_log_changes();

-- ---------------------------------------------------------------------
-- location_lockbox_files: stamps, no edits, log.
-- ---------------------------------------------------------------------
create or replace function location_lockbox_files_stamp()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  new.company_id := (select company_id from location_lockboxes where id = new.lockbox_id);
  new.file_name := btrim(new.file_name);
  -- The stored file must sit in this lock box's own folder, so a row can
  -- never point at another lock box's file.
  if new.storage_path is null or new.storage_path not like (new.company_id::text || '/' || new.lockbox_id::text || '/%') then
    raise exception 'That file isn''t in this lock box''s folder.';
  end if;
  new.uploaded_at := now();
  new.uploaded_by := auth_profile_id();
  new.uploaded_by_name := (select coalesce(nullif(display_name, ''), email) from profiles where id = auth_profile_id());
  return new;
end;
$$;

drop trigger if exists trg_location_lockbox_files_stamp on location_lockbox_files;
create trigger trg_location_lockbox_files_stamp before insert on location_lockbox_files
  for each row execute function location_lockbox_files_stamp();

create or replace function location_lockbox_files_no_edit()
returns trigger language plpgsql as $$
begin
  raise exception 'A lock box file can''t be changed — remove it and add the new one.';
end;
$$;

drop trigger if exists trg_location_lockbox_files_no_edit on location_lockbox_files;
create trigger trg_location_lockbox_files_no_edit before update on location_lockbox_files
  for each row execute function location_lockbox_files_no_edit();

create or replace function location_lockbox_files_log_changes()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    perform location_lockbox_log_write(new.lockbox_id, 'file_added', null, new.file_name);
  else
    perform location_lockbox_log_write(old.lockbox_id, 'file_removed', old.file_name, null);
  end if;
  return null;
end;
$$;

drop trigger if exists trg_location_lockbox_files_log on location_lockbox_files;
create trigger trg_location_lockbox_files_log after insert or delete on location_lockbox_files
  for each row execute function location_lockbox_files_log_changes();

-- ---------------------------------------------------------------------
-- Opening a lock box with its code.
--   { ok: true, manager: true }               Admin / Super Admin (no code needed)
--   { ok: true, expires_at }                  right code — open for 15 minutes
--   { ok: false, reason: 'wrong_code', tries_left }
--   { ok: false, reason: 'too_many', retry_at }   5 wrong codes in 15 minutes
--   { ok: false, reason: 'no_code' }          no code has been set yet
-- ---------------------------------------------------------------------
create or replace function location_lockbox_unlock(p_lockbox uuid, p_code text)
returns jsonb language plpgsql volatile security definer set search_path = public as $$
declare
  me uuid := auth_profile_id();
  v_company uuid;
  v_code text;
  v_fails int;
  v_oldest timestamptz;
  v_expires timestamptz;
begin
  if me is null then
    raise exception 'Not signed in.';
  end if;
  select company_id into v_company
    from location_lockboxes
   where id = p_lockbox and company_id = auth_company_id() and removed_at is null;
  if v_company is null then
    raise exception 'Lock box not found.';
  end if;
  if location_lockbox_is_manager(v_company) then
    return jsonb_build_object('ok', true, 'manager', true);
  end if;

  select count(*), min(t.changed_at) into v_fails, v_oldest
    from (select changed_at from location_lockbox_log
           where lockbox_id = p_lockbox and changed_by = me and action = 'wrong_code'
             and changed_at > now() - interval '15 minutes'
           order by changed_at desc
           limit 5) t;
  if v_fails >= 5 then
    return jsonb_build_object('ok', false, 'reason', 'too_many', 'retry_at', v_oldest + interval '15 minutes');
  end if;

  select code into v_code from location_lockbox_codes where lockbox_id = p_lockbox;
  if coalesce(v_code, '') = '' then
    return jsonb_build_object('ok', false, 'reason', 'no_code');
  end if;

  if lower(btrim(coalesce(p_code, ''))) <> lower(v_code) then
    perform location_lockbox_log_write(p_lockbox, 'wrong_code', null, null);
    return jsonb_build_object('ok', false, 'reason', 'wrong_code', 'tries_left', greatest(4 - v_fails, 0));
  end if;

  delete from location_lockbox_access where lockbox_id = p_lockbox and profile_id = me;
  v_expires := now() + interval '15 minutes';
  insert into location_lockbox_access (company_id, lockbox_id, profile_id, expires_at)
  values (v_company, p_lockbox, me, v_expires);
  perform location_lockbox_log_write(p_lockbox, 'unlocked', null, null);
  return jsonb_build_object('ok', true, 'expires_at', v_expires);
end;
$$;

-- Close it again before the 15 minutes are up.
create or replace function location_lockbox_lock(p_lockbox uuid)
returns void language sql volatile security definer set search_path = public as $$
  delete from location_lockbox_access where lockbox_id = p_lockbox and profile_id = auth_profile_id();
$$;

-- For the app server (/api/lockbox-files), called as the signed-in person:
-- the folder a new file goes in, only while they may open the lock box.
create or replace function location_lockbox_file_folder(p_lockbox uuid)
returns text language plpgsql stable security definer set search_path = public as $$
begin
  if not location_lockbox_has_access(p_lockbox) then
    raise exception 'This lock box is locked — enter its code first.' using errcode = '42501';
  end if;
  return (select company_id::text || '/' || id::text || '/' from location_lockboxes where id = p_lockbox);
end;
$$;

-- For the app server: a file to preview (p_view) or download, only while
-- they may open its lock box. Logs the view / download.
create or replace function location_lockbox_file_download(p_file uuid, p_view boolean default false)
returns jsonb language plpgsql volatile security definer set search_path = public as $$
declare
  v_lockbox uuid;
  v_path text;
  v_name text;
  v_type text;
begin
  select lockbox_id, storage_path, file_name, content_type into v_lockbox, v_path, v_name, v_type
    from location_lockbox_files where id = p_file;
  if v_lockbox is null or not location_lockbox_has_access(v_lockbox) then
    raise exception 'This lock box is locked — enter its code first.' using errcode = '42501';
  end if;
  perform location_lockbox_log_write(v_lockbox, case when p_view then 'file_viewed' else 'file_downloaded' end, null, v_name);
  return jsonb_build_object('path', v_path, 'name', v_name, 'type', v_type);
end;
$$;

-- ---------------------------------------------------------------------
-- Row-level security.
-- ---------------------------------------------------------------------
alter table location_lockboxes enable row level security;
alter table location_lockbox_codes enable row level security;
alter table location_lockbox_files enable row level security;
alter table location_lockbox_access enable row level security;
alter table location_lockbox_log enable row level security;

drop policy if exists location_lockboxes_select on location_lockboxes;
create policy location_lockboxes_select on location_lockboxes
  for select using (company_id = auth_company_id() or is_superadmin());

drop policy if exists location_lockboxes_insert on location_lockboxes;
create policy location_lockboxes_insert on location_lockboxes
  for insert with check (
    location_lockbox_is_manager(company_id)
    and exists (select 1 from location_mgmt_locations l where l.id = location_lockboxes.location_id and l.company_id = location_lockboxes.company_id)
  );

drop policy if exists location_lockboxes_update on location_lockboxes;
create policy location_lockboxes_update on location_lockboxes
  for update
  using (location_lockbox_is_manager(company_id))
  with check (
    location_lockbox_is_manager(company_id)
    and exists (select 1 from location_mgmt_locations l where l.id = location_lockboxes.location_id and l.company_id = location_lockboxes.company_id)
  );
-- No delete policy: a lock box is removed with removed_at, so its history stays.

drop policy if exists location_lockbox_codes_select on location_lockbox_codes;
create policy location_lockbox_codes_select on location_lockbox_codes
  for select using (location_lockbox_is_manager(company_id));

drop policy if exists location_lockbox_codes_insert on location_lockbox_codes;
create policy location_lockbox_codes_insert on location_lockbox_codes
  for insert with check (company_id is not null and location_lockbox_is_manager(company_id));

drop policy if exists location_lockbox_codes_update on location_lockbox_codes;
create policy location_lockbox_codes_update on location_lockbox_codes
  for update using (location_lockbox_is_manager(company_id)) with check (location_lockbox_is_manager(company_id));

drop policy if exists location_lockbox_files_select on location_lockbox_files;
create policy location_lockbox_files_select on location_lockbox_files
  for select using (location_lockbox_has_access(lockbox_id));

drop policy if exists location_lockbox_files_insert on location_lockbox_files;
create policy location_lockbox_files_insert on location_lockbox_files
  for insert with check (location_lockbox_has_access(lockbox_id));

drop policy if exists location_lockbox_files_delete on location_lockbox_files;
create policy location_lockbox_files_delete on location_lockbox_files
  for delete using (location_lockbox_has_access(lockbox_id));

drop policy if exists location_lockbox_access_select on location_lockbox_access;
create policy location_lockbox_access_select on location_lockbox_access
  for select using (profile_id = auth_profile_id());

drop policy if exists location_lockbox_log_select on location_lockbox_log;
create policy location_lockbox_log_select on location_lockbox_log
  for select using (location_lockbox_is_manager(company_id));

-- ---------------------------------------------------------------------
-- The private Storage bucket for the files. No Storage policies: only the
-- app server (service key) reads or writes it, after the checks above.
-- ---------------------------------------------------------------------
insert into storage.buckets (id, name, public)
values ('lockbox-files', 'lockbox-files', false)
on conflict (id) do nothing;

notify pgrst, 'reload schema';
