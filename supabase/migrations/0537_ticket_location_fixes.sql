-- =====================================================================
-- 0537_ticket_location_fixes.sql
-- "Report Wrong Location" (Work Planner, 2026-12-18): when a ticket's pin
-- lands in the wrong place — e.g. a customer address that's only a city
-- ("HUNTINGDON", no state/ZIP) geocoded to Huntingdon, PA for a Jackson, TN
-- branch ticket — the planner looks the address up again (branch state,
-- distance from the branch office) or takes a typed correction, and saves
-- the corrected pin HERE, for that one ticket. Work Planner and Work Map use
-- it before geocoding. The customer's own address is not changed.
--
-- One row per ticket (the latest correction wins); who reported it and
-- when stays on the row, and each report is also written to the ticket's
-- history (ticket_audit_log) by the app.
--
-- Adds a table only; no existing row changes. Run once in the Supabase SQL
-- Editor.
-- =====================================================================

create table if not exists ticket_location_fixes (
  id               uuid primary key default gen_random_uuid(),
  company_id       uuid not null default auth_company_id() references companies(id) on delete cascade,
  ticket_id        uuid not null references tickets(id) on delete cascade,
  ticket_no        text not null,
  lat              double precision not null check (lat between -90 and 90),
  lng              double precision not null check (lng between -180 and 180),
  -- What was looked up to get this pin, e.g. "HUNTINGDON, TN".
  address_used     text,
  -- Where the pin was before (null when it had none).
  previous_lat     double precision,
  previous_lng     double precision,
  reported_by      uuid references profiles(id),
  reported_by_name text,
  reported_at      timestamptz not null default now(),
  constraint ticket_location_fixes_one_per_ticket unique (ticket_id)
);

create index if not exists idx_ticket_location_fixes_company on ticket_location_fixes (company_id);

-- The ticket must be this company's; the time is the server's.
create or replace function ticket_location_fixes_check()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from tickets t where t.id = new.ticket_id and t.company_id = new.company_id) then
    raise exception 'That ticket is not in your company.';
  end if;
  new.reported_at := now();
  return new;
end;
$$;

drop trigger if exists trg_ticket_location_fixes_check on ticket_location_fixes;
create trigger trg_ticket_location_fixes_check before insert or update on ticket_location_fixes
  for each row execute function ticket_location_fixes_check();

alter table ticket_location_fixes enable row level security;

drop policy if exists ticket_location_fixes_select on ticket_location_fixes;
create policy ticket_location_fixes_select on ticket_location_fixes
  for select using (company_id = auth_company_id());

drop policy if exists ticket_location_fixes_insert on ticket_location_fixes;
create policy ticket_location_fixes_insert on ticket_location_fixes
  for insert with check (company_id = auth_company_id());

drop policy if exists ticket_location_fixes_update on ticket_location_fixes;
create policy ticket_location_fixes_update on ticket_location_fixes
  for update using (company_id = auth_company_id()) with check (company_id = auth_company_id());

drop policy if exists ticket_location_fixes_delete on ticket_location_fixes;
create policy ticket_location_fixes_delete on ticket_location_fixes
  for delete using (company_id = auth_company_id());

revoke all on ticket_location_fixes from anon, public;
grant select, insert, update, delete on ticket_location_fixes to authenticated;
