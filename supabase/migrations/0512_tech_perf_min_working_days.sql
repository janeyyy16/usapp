-- =====================================================================
-- 0512 — Technician Performance: minimum Working Days to be graded.
--
-- A technician with fewer Working Days in the period than this number is
-- "Not graded" on Technician Performance (no grade, no points) — too few
-- days to judge. The number is editable, but only by a Super Admin (role
-- or extra role; IT counts, see 0450) or the platform SuperSuperAdmin.
--
-- Stored in companies.settings (same pattern as 0324's Car IQ rates):
--   techPerfMinWorkingDays           0–14 (0 = grade everyone)
--   techPerfMinWorkingDaysChangedBy  who last changed it
--   techPerfMinWorkingDaysChangedAt  when
-- Until it's set, the page uses 7. Adds one function; no table, row or
-- policy changes.
--
-- Run once in the Supabase SQL Editor, after 0511.
-- =====================================================================

create or replace function set_tech_perf_min_working_days(p_days int)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_name text;
begin
  if not (is_company_superadmin() or is_superadmin()) then
    raise exception 'Only a Super Admin can change the minimum working days for grading';
  end if;
  if p_days is null or p_days < 0 or p_days > 14 then
    raise exception 'Minimum working days must be a whole number from 0 to 14';
  end if;

  select display_name into v_name from profiles where id = auth_profile_id();

  update companies
     set settings = coalesce(settings, '{}'::jsonb) || jsonb_build_object(
           'techPerfMinWorkingDays', p_days,
           'techPerfMinWorkingDaysChangedBy', v_name,
           'techPerfMinWorkingDaysChangedAt', now()
         )
   where id = auth_company_id();
  if not found then
    raise exception 'No company found for this account';
  end if;
end;
$$;

revoke execute on function set_tech_perf_min_working_days(int) from public, anon;
grant execute on function set_tech_perf_min_working_days(int) to authenticated;
