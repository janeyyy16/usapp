-- =====================================================================
-- 0525 — Location Management → Lock Boxes.
--
-- A new "Lock Boxes" tab next to Covered Zip Codes. Each branch can have
-- one or more lock boxes, each with a name, its current code, notes
-- (where it is, how to open it) and files (PDF, Excel, Word, pictures ...).
--
--   location_lockboxes       one row per lock box, tied to a branch
--                            (location_mgmt_locations). Removing one only
--                            hides it (removed_at), so its history stays.
--   location_lockbox_files   the files kept in a lock box. The file itself
--                            is in Firebase Storage under
--                            companies/{company}/lockboxes/{lockbox id}/.
--   location_lockbox_log     who changed what and when: lock box added,
--                            code changed (old → new), renamed, moved to
--                            another branch, notes changed, file added or
--                            removed, lock box removed. Written only by the
--                            triggers below — nobody can add, edit or
--                            delete a log line by hand.
--
-- Who can do what:
--   * everyone in the company who can open Location Management sees the
--     lock boxes, their codes and files (same read rule as the rest of
--     Location Management);
--   * only Admin and Super Admin (IT counts as Super Admin, 0450) — primary
--     or extra role — add, edit, remove lock boxes and add / remove files;
--   * only Admin and Super Admin read the change log (it holds old codes).
--
-- New tables only: nothing existing is changed or deleted.
-- Run once in the Supabase SQL Editor, after 0524. Safe to rerun.
-- =====================================================================

set lock_timeout = '5s';

create table if not exists location_lockboxes (
  id                    uuid primary key default uuid_generate_v4(),
  company_id            uuid not null references companies(id) on delete cascade,
  location_id           uuid not null references location_mgmt_locations(id) on delete restrict,
  name                  text not null check (length(btrim(name)) > 0),
  code                  text not null default '',
  notes                 text not null default '',
  code_changed_at       timestamptz,
  code_changed_by       uuid references profiles(id) on delete set null,
  code_changed_by_name  text,
  created_at            timestamptz not null default now(),
  created_by            uuid references profiles(id) on delete set null,
  created_by_name       text,
  updated_at            timestamptz not null default now(),
  updated_by            uuid references profiles(id) on delete set null,
  updated_by_name       text,
  removed_at            timestamptz,
  removed_by            uuid references profiles(id) on delete set null,
  removed_by_name       text
);
create index if not exists idx_location_lockboxes_company_location on location_lockboxes(company_id, location_id);

create table if not exists location_lockbox_files (
  id                uuid primary key default uuid_generate_v4(),
  company_id        uuid not null references companies(id) on delete cascade,
  lockbox_id        uuid not null references location_lockboxes(id) on delete cascade,
  file_name         text not null check (length(btrim(file_name)) > 0),
  storage_path      text not null,
  url               text not null,
  size_bytes        bigint,
  content_type      text,
  uploaded_at       timestamptz not null default now(),
  uploaded_by       uuid references profiles(id) on delete set null,
  uploaded_by_name  text
);
create index if not exists idx_location_lockbox_files_lockbox on location_lockbox_files(lockbox_id, uploaded_at);

create table if not exists location_lockbox_log (
  id              uuid primary key default uuid_generate_v4(),
  company_id      uuid not null references companies(id) on delete cascade,
  lockbox_id      uuid references location_lockboxes(id) on delete set null,
  location_id     uuid,
  lockbox_name    text not null default '',
  branch_name     text not null default '',
  action          text not null check (action in ('created', 'code_changed', 'renamed', 'moved', 'notes_changed', 'file_added', 'file_removed', 'removed', 'restored')),
  old_value       text,
  new_value       text,
  changed_by      uuid references profiles(id) on delete set null,
  changed_by_name text,
  changed_at      timestamptz not null default now()
);
create index if not exists idx_location_lockbox_log_company on location_lockbox_log(company_id, changed_at desc);
create index if not exists idx_location_lockbox_log_lockbox on location_lockbox_log(lockbox_id, changed_at desc);

-- ---------------------------------------------------------------------
-- Stamps: company, who added / changed it and when — set here, so the
-- app can't send someone else's name.
-- ---------------------------------------------------------------------
create or replace function location_lockboxes_stamp()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  me uuid := auth_profile_id();
  my_name text := (select coalesce(nullif(display_name, ''), email) from profiles where id = auth_profile_id());
begin
  new.name := btrim(new.name);
  new.code := btrim(coalesce(new.code, ''));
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
    if new.code <> '' then
      new.code_changed_at := now();
      new.code_changed_by := me;
      new.code_changed_by_name := my_name;
    else
      new.code_changed_at := null;
      new.code_changed_by := null;
      new.code_changed_by_name := null;
    end if;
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
  if new.code is distinct from old.code then
    new.code_changed_at := now();
    new.code_changed_by := me;
    new.code_changed_by_name := my_name;
  else
    new.code_changed_at := old.code_changed_at;
    new.code_changed_by := old.code_changed_by;
    new.code_changed_by_name := old.code_changed_by_name;
  end if;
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

create or replace function location_lockbox_files_stamp()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  new.company_id := (select company_id from location_lockboxes where id = new.lockbox_id);
  new.file_name := btrim(new.file_name);
  new.uploaded_at := now();
  new.uploaded_by := auth_profile_id();
  new.uploaded_by_name := (select coalesce(nullif(display_name, ''), email) from profiles where id = auth_profile_id());
  return new;
end;
$$;

drop trigger if exists trg_location_lockbox_files_stamp on location_lockbox_files;
create trigger trg_location_lockbox_files_stamp before insert on location_lockbox_files
  for each row execute function location_lockbox_files_stamp();

-- A file row is never edited — remove it and add the new one.
create or replace function location_lockbox_files_no_edit()
returns trigger language plpgsql as $$
begin
  raise exception 'A lock box file can''t be changed — remove it and add the new one.';
end;
$$;

drop trigger if exists trg_location_lockbox_files_no_edit on location_lockbox_files;
create trigger trg_location_lockbox_files_no_edit before update on location_lockbox_files
  for each row execute function location_lockbox_files_no_edit();

-- ---------------------------------------------------------------------
-- Change log — one line per change, written by these triggers only (they
-- aren't callable through the API, so a log line can't be made up).
-- ---------------------------------------------------------------------
create or replace function location_lockboxes_log_changes()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  me uuid := auth_profile_id();
  my_name text := (select coalesce(nullif(display_name, ''), email) from profiles where id = auth_profile_id());
  branch text := coalesce((select location from location_mgmt_locations where id = new.location_id), '');
  r record;
begin
  if tg_op = 'INSERT' then
    insert into location_lockbox_log (company_id, lockbox_id, location_id, lockbox_name, branch_name, action, old_value, new_value, changed_by, changed_by_name)
    values (new.company_id, new.id, new.location_id, new.name, branch, 'created', null, nullif(new.code, ''), me, my_name);
    return null;
  end if;
  for r in
    select v.action, v.old_value, v.new_value
      from (values
        (1, 'code_changed', nullif(old.code, ''), nullif(new.code, ''), new.code is distinct from old.code),
        (2, 'renamed', old.name, new.name, new.name is distinct from old.name),
        (3, 'moved', (select location from location_mgmt_locations where id = old.location_id), branch, new.location_id is distinct from old.location_id),
        (4, 'notes_changed', nullif(old.notes, ''), nullif(new.notes, ''), new.notes is distinct from old.notes),
        (5, 'removed', null, null, new.removed_at is not null and old.removed_at is null),
        (6, 'restored', null, null, new.removed_at is null and old.removed_at is not null)
      ) as v(n, action, old_value, new_value, happened)
     where v.happened
     order by v.n
  loop
    insert into location_lockbox_log (company_id, lockbox_id, location_id, lockbox_name, branch_name, action, old_value, new_value, changed_by, changed_by_name)
    values (new.company_id, new.id, new.location_id, new.name, branch, r.action, r.old_value, r.new_value, me, my_name);
  end loop;
  return null;
end;
$$;

drop trigger if exists trg_location_lockboxes_log on location_lockboxes;
create trigger trg_location_lockboxes_log after insert or update on location_lockboxes
  for each row execute function location_lockboxes_log_changes();

create or replace function location_lockbox_files_log_changes()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  f_lockbox uuid;
  f_name text;
  b record;
begin
  if tg_op = 'INSERT' then
    f_lockbox := new.lockbox_id; f_name := new.file_name;
  else
    f_lockbox := old.lockbox_id; f_name := old.file_name;
  end if;
  select l.company_id, l.id, l.location_id, l.name, coalesce(m.location, '') as branch
    into b
    from location_lockboxes l
    left join location_mgmt_locations m on m.id = l.location_id
   where l.id = f_lockbox;
  if not found then return null; end if; -- the lock box itself is being deleted
  insert into location_lockbox_log (company_id, lockbox_id, location_id, lockbox_name, branch_name, action, old_value, new_value, changed_by, changed_by_name)
  values (
    b.company_id, b.id, b.location_id, b.name, b.branch,
    case when tg_op = 'INSERT' then 'file_added' else 'file_removed' end,
    case when tg_op = 'DELETE' then f_name end,
    case when tg_op = 'INSERT' then f_name end,
    auth_profile_id(),
    (select coalesce(nullif(display_name, ''), email) from profiles where id = auth_profile_id())
  );
  return null;
end;
$$;

drop trigger if exists trg_location_lockbox_files_log on location_lockbox_files;
create trigger trg_location_lockbox_files_log after insert or delete on location_lockbox_files
  for each row execute function location_lockbox_files_log_changes();

-- ---------------------------------------------------------------------
-- Row-level security.
-- ---------------------------------------------------------------------
alter table location_lockboxes enable row level security;
alter table location_lockboxes force row level security;
alter table location_lockbox_files enable row level security;
alter table location_lockbox_files force row level security;
-- Not forced: the log triggers (security definer, table owner) write it.
alter table location_lockbox_log enable row level security;

drop policy if exists location_lockboxes_select on location_lockboxes;
create policy location_lockboxes_select on location_lockboxes
  for select using (company_id = auth_company_id() or is_superadmin());

drop policy if exists location_lockboxes_insert on location_lockboxes;
create policy location_lockboxes_insert on location_lockboxes
  for insert with check (
    (company_id = auth_company_id() and (is_admin() or is_company_superadmin())
      and exists (select 1 from location_mgmt_locations l where l.id = location_id and l.company_id = auth_company_id()))
    or is_superadmin()
  );

drop policy if exists location_lockboxes_update on location_lockboxes;
create policy location_lockboxes_update on location_lockboxes
  for update
  using ((company_id = auth_company_id() and (is_admin() or is_company_superadmin())) or is_superadmin())
  with check (
    (company_id = auth_company_id() and (is_admin() or is_company_superadmin())
      and exists (select 1 from location_mgmt_locations l where l.id = location_id and l.company_id = auth_company_id()))
    or is_superadmin()
  );
-- No delete policy: a lock box is removed with removed_at, so its history stays.

drop policy if exists location_lockbox_files_select on location_lockbox_files;
create policy location_lockbox_files_select on location_lockbox_files
  for select using (company_id = auth_company_id() or is_superadmin());

drop policy if exists location_lockbox_files_insert on location_lockbox_files;
create policy location_lockbox_files_insert on location_lockbox_files
  for insert with check (
    (exists (select 1 from location_lockboxes b where b.id = lockbox_id and b.company_id = auth_company_id() and b.removed_at is null)
      and (is_admin() or is_company_superadmin()))
    or is_superadmin()
  );

drop policy if exists location_lockbox_files_delete on location_lockbox_files;
create policy location_lockbox_files_delete on location_lockbox_files
  for delete using ((company_id = auth_company_id() and (is_admin() or is_company_superadmin())) or is_superadmin());

drop policy if exists location_lockbox_log_select on location_lockbox_log;
create policy location_lockbox_log_select on location_lockbox_log
  for select using ((company_id = auth_company_id() and (is_admin() or is_company_superadmin())) or is_superadmin());

notify pgrst, 'reload schema';
