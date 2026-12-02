-- =====================================================================
-- 0492 — Parts Manager branches: the extra branches a Parts Manager handles
--
-- A Parts Manager approves and receives Truck Stock pulls / transfers
-- (0047, 0164) for their own Office Location (profiles.assigned_branch).
-- Most branches have no Parts Manager of their own, so everything for
-- them falls to an Admin. This lists the EXTRA branches each Parts
-- Manager also handles (e.g. Atlanta's Parts Manager also covering
-- Memphis and Nashville): they can approve / receive for those too and
-- get those branches' bell notifications (and the Parts "Done" digest).
--
-- Its own table, not a profiles column: profiles' self-edit guard (0450)
-- only blocks the columns it names, so a new profiles column would let a
-- Parts Manager add branches to themselves. Here only Admin / SuperAdmin /
-- IT can add or remove rows; everyone in the company can read them (the
-- Truck Stock pages work out who can approve from them).
--
-- New table only — no existing data or policies change. Safe to re-run.
-- =====================================================================

create table if not exists parts_manager_branches (
  id          uuid primary key default gen_random_uuid(),
  company_id  uuid not null references companies(id) on delete cascade,
  profile_id  uuid not null references profiles(id) on delete cascade,
  branch      text not null check (btrim(branch) <> ''),
  created_by  uuid references profiles(id) on delete set null,
  created_at  timestamptz not null default now()
);

create unique index if not exists parts_manager_branches_unique
  on parts_manager_branches (company_id, profile_id, lower(btrim(branch)));
create index if not exists parts_manager_branches_company
  on parts_manager_branches (company_id);

-- ---------- Who may add / remove: Admin, SuperAdmin, IT (and the platform role) ----------
create or replace function parts_manager_branches_can_edit()
returns boolean language sql stable security definer set search_path = public as $$
  select is_admin() or is_company_superadmin() or is_superadmin();
$$;

-- ---------- Auto-stamp company_id + created_by, tidy the branch name ----------
create or replace function parts_manager_branches_stamp()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.company_id is null then
    new.company_id := auth_company_id();
  end if;
  if new.created_by is null then
    new.created_by := auth_profile_id();
  end if;
  new.branch := btrim(new.branch);
  return new;
end;
$$;

drop trigger if exists trg_parts_manager_branches_stamp on parts_manager_branches;
create trigger trg_parts_manager_branches_stamp
  before insert on parts_manager_branches
  for each row execute function parts_manager_branches_stamp();

-- ---------- RLS ----------
alter table parts_manager_branches enable row level security;
alter table parts_manager_branches force row level security;

drop policy if exists parts_manager_branches_select on parts_manager_branches;
create policy parts_manager_branches_select on parts_manager_branches
  for select using (company_id = auth_company_id() or is_superadmin());

-- The person must be in the same company as the row.
drop policy if exists parts_manager_branches_insert on parts_manager_branches;
create policy parts_manager_branches_insert on parts_manager_branches
  for insert with check (
    (company_id = auth_company_id() and parts_manager_branches_can_edit()
      and exists (select 1 from profiles p where p.id = profile_id and p.company_id = auth_company_id()))
    or is_superadmin()
  );

drop policy if exists parts_manager_branches_delete on parts_manager_branches;
create policy parts_manager_branches_delete on parts_manager_branches
  for delete using ((company_id = auth_company_id() and parts_manager_branches_can_edit()) or is_superadmin());

-- No update policy: a branch is added or removed, never edited in place.
