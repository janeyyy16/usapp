-- =====================================================================
-- 0509 — Sick / days-off alerts: who has been marked Reviewed.
--
-- Home shows HR (and the Technical Assistant Director, for technicians)
-- "People with 5 sick days or 3+ days off": 5+ sick days in a person's
-- sick-leave year, or 3+ working days in a row that are sick or Unnoticed
-- (worked out in the app — lib/attendanceAlerts.ts). Each alert stays until
-- someone marks it Reviewed on Absent List → Exceeded → Sick & Days Off;
-- that mark is shared, so it clears for everyone.
--
--   alert_key  "sick-year:<profile id>:<sick-leave year start>" or
--              "days-off:<profile id>:<first day of the run>"
--
-- Read: HR, Admin, Super Admin, Technical Assistant Director.
-- Mark / undo: HR, Admin, Super Admin.
--
-- New table and functions only — nothing else is changed, no data touched.
-- Safe to run again. Run once in the Supabase SQL Editor.
-- =====================================================================

create or replace function attendance_alert_reviews_can_read()
returns boolean language sql stable security definer set search_path = public as $$
  select is_hr() or is_admin() or is_company_superadmin() or is_superadmin() or is_tech_scope_viewer();
$$;

create or replace function attendance_alert_reviews_can_mark()
returns boolean language sql stable security definer set search_path = public as $$
  select is_hr() or is_admin() or is_company_superadmin() or is_superadmin();
$$;

create table if not exists attendance_alert_reviews (
  id               uuid primary key default gen_random_uuid(),
  company_id       uuid not null references companies(id) on delete cascade,
  alert_key        text not null check (btrim(alert_key) <> ''),
  profile_id       uuid references profiles(id) on delete cascade,
  note             text not null default '',
  reviewed_by      uuid references profiles(id) on delete set null,
  reviewed_by_name text,
  reviewed_at      timestamptz not null default now(),
  unique (company_id, alert_key)
);

create index if not exists idx_attendance_alert_reviews_profile on attendance_alert_reviews(company_id, profile_id);

-- Who marked it and when, from the signed-in profile (not trusted from the page).
create or replace function attendance_alert_reviews_stamp()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  new.company_id := auth_company_id();
  new.reviewed_by := auth_profile_id();
  new.reviewed_by_name := (select coalesce(nullif(btrim(display_name), ''), email) from profiles where id = auth_profile_id());
  new.reviewed_at := now();
  return new;
end;
$$;

drop trigger if exists trg_attendance_alert_reviews_stamp on attendance_alert_reviews;
create trigger trg_attendance_alert_reviews_stamp before insert on attendance_alert_reviews
  for each row execute function attendance_alert_reviews_stamp();

alter table attendance_alert_reviews enable row level security;

drop policy if exists attendance_alert_reviews_select on attendance_alert_reviews;
create policy attendance_alert_reviews_select on attendance_alert_reviews
  for select using (company_id = auth_company_id() and attendance_alert_reviews_can_read());

drop policy if exists attendance_alert_reviews_insert on attendance_alert_reviews;
create policy attendance_alert_reviews_insert on attendance_alert_reviews
  for insert with check (attendance_alert_reviews_can_mark());

drop policy if exists attendance_alert_reviews_delete on attendance_alert_reviews;
create policy attendance_alert_reviews_delete on attendance_alert_reviews
  for delete using (company_id = auth_company_id() and attendance_alert_reviews_can_mark());

notify pgrst, 'reload schema';
