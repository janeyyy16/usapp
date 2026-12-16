-- =====================================================================
-- 0529 — Seal (sealed-system) status per technician.
--
-- Seal ability doesn't follow Tier Level one-to-one (Tier 2 = "knows how
-- to do seal OR with the company 1+ yr"), so it's its own per-person
-- field, set by HR on Master List → Current Technicians (Seal column) and
-- shown on that tab's By Branch board as "(Seal)" / "(Seal trainee)".
--
--   'certified' — Seal System Certified
--   'trainee'   — Seal System Trainee (learning sealed-system work)
--   null        — not seal / not set
--
-- Plain flag, no effective-dated history (unlike Car IQ, 0323): it doesn't
-- change pay. Each change is written to the HR activity log by the app.
-- Run once in the Supabase SQL Editor.
-- =====================================================================

alter table profiles
  add column if not exists seal_status text;

do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'profiles_seal_status_check'
  ) then
    alter table profiles
      add constraint profiles_seal_status_check
      check (seal_status is null or seal_status in ('certified', 'trainee'));
  end if;
end $$;

notify pgrst, 'reload schema';
