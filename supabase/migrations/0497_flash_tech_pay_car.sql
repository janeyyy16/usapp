-- =====================================================================
-- 0497 — Flash Pay: the Car choice per technician per week
--
-- Accounting → Flash Tech → Flash Pay's Car column. Blank (null) = the
-- page works it out from the Flash Tech trip (Rental / Rental needed /
-- Company car / Own car); a pick from the dropdown is saved here and wins:
--   'rental'  — on a rental car that week
--   'company' — company car / vehicle
--   'own'     — their own car
-- View only: it doesn't change the mileage or bonus amounts.
--
-- Adds one empty, optional column to flash_tech_pay (migration 0496). No
-- existing data or policies change; the table's RLS already covers it.
-- Safe to re-run.
-- =====================================================================

set lock_timeout = '5s';

alter table flash_tech_pay
  add column if not exists car text;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'flash_tech_pay_car_check') then
    alter table flash_tech_pay
      add constraint flash_tech_pay_car_check check (car is null or car in ('rental', 'company', 'own'));
  end if;
end $$;

notify pgrst, 'reload schema';
