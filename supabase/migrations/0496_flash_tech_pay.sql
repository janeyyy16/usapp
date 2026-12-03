-- =====================================================================
-- 0496 — Flash Tech Pay: weekly Flash Tech mileage + ticket bonus
--
-- Accounting → Flash Tech → Flash Pay. One row per technician per week
-- (or per imported sheet period): the miles from the technician to the
-- branch they're covering, the mileage rate ($0.20 with Car IQ, $0.50
-- without), the week's ticket count (for the ticket bonus), and — for the
-- older weeks imported from the Google Sheet — the old per-day / per-ticket
-- allowance. The amounts themselves (mileage = miles × rate, bonus from
-- the ticket tiers) are worked out in the app (src/lib/flashTechPay.ts).
--
-- Tracking only: nothing here writes payroll. Accounting still enters the
-- "Week N Flash Tech …" pay lines on the Tech Activity Report; the page
-- just shows whether they're there.
--
-- A blank field means "not typed": the page fills it from the Flash Tech
-- trip (area), the Car IQ history (rate) and the payroll "Week N Minor"
-- line (tickets).
--
-- Accounting (Finance / Accounting Manager), Admin and Super Admin only.
-- New table only — no existing data or policies change. Safe to re-run.
-- =====================================================================

create table if not exists flash_tech_pay (
  id               uuid primary key default gen_random_uuid(),
  company_id       uuid not null references companies(id) on delete cascade,
  profile_id       uuid references profiles(id) on delete set null,
  technician_name  text not null check (btrim(technician_name) <> ''),
  period_start     date not null,
  period_end       date not null check (period_end >= period_start),
  area             text,
  miles            numeric(10,2) check (miles is null or miles >= 0),
  mileage_rate     numeric(6,3) check (mileage_rate is null or mileage_rate >= 0),
  tickets          integer check (tickets is null or tickets >= 0),
  days             integer check (days is null or days >= 0),
  allowance        numeric(10,2),
  notes            text,
  created_by       uuid references profiles(id) on delete set null,
  updated_by_name  text,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);

-- One row per person (account, or the sheet's name when there's no account) per period.
create unique index if not exists flash_tech_pay_unique
  on flash_tech_pay (company_id, period_start, period_end, coalesce(profile_id::text, lower(btrim(technician_name))));
create index if not exists flash_tech_pay_company_period
  on flash_tech_pay (company_id, period_start);

-- ---------- Who may read / edit: Accounting, Admin, Super Admin (and the platform role) ----------
create or replace function flash_tech_pay_can_edit()
returns boolean language sql stable security definer set search_path = public as $$
  select is_finance() or is_admin() or is_company_superadmin() or is_superadmin();
$$;

-- ---------- Auto-stamp company_id + created_by; keep updated_at current ----------
create or replace function flash_tech_pay_stamp()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    if new.company_id is null then
      new.company_id := auth_company_id();
    end if;
    if new.created_by is null then
      new.created_by := auth_profile_id();
    end if;
  end if;
  new.technician_name := btrim(new.technician_name);
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists trg_flash_tech_pay_stamp on flash_tech_pay;
create trigger trg_flash_tech_pay_stamp
  before insert or update on flash_tech_pay
  for each row execute function flash_tech_pay_stamp();

-- ---------- RLS ----------
alter table flash_tech_pay enable row level security;
alter table flash_tech_pay force row level security;

drop policy if exists flash_tech_pay_select on flash_tech_pay;
create policy flash_tech_pay_select on flash_tech_pay
  for select using ((company_id = auth_company_id() and flash_tech_pay_can_edit()) or is_superadmin());

-- A linked account must be in the same company as the row.
drop policy if exists flash_tech_pay_insert on flash_tech_pay;
create policy flash_tech_pay_insert on flash_tech_pay
  for insert with check (
    (company_id = auth_company_id() and flash_tech_pay_can_edit()
      and (profile_id is null or exists (select 1 from profiles p where p.id = profile_id and p.company_id = auth_company_id())))
    or is_superadmin()
  );

drop policy if exists flash_tech_pay_update on flash_tech_pay;
create policy flash_tech_pay_update on flash_tech_pay
  for update using ((company_id = auth_company_id() and flash_tech_pay_can_edit()) or is_superadmin())
  with check (
    (company_id = auth_company_id() and flash_tech_pay_can_edit()
      and (profile_id is null or exists (select 1 from profiles p where p.id = profile_id and p.company_id = auth_company_id())))
    or is_superadmin()
  );

drop policy if exists flash_tech_pay_delete on flash_tech_pay;
create policy flash_tech_pay_delete on flash_tech_pay
  for delete using ((company_id = auth_company_id() and flash_tech_pay_can_edit()) or is_superadmin());
