-- =====================================================================
-- 0531 — A clock-in clears an "Unnoticed" (or old "Absent") HR status.
--
-- HR marks a day Unnoticed on the Absent List when there's no clock-in.
-- When a clock-in is recorded for that day later (a timecard correction,
-- a manager edit, a late punch), the person wasn't absent — but the mark
-- stayed, so the Time Off Calendar kept a red "A", and absence counts,
-- Sick / Days-off alerts and Exceeded reports kept counting it (Jonathan
-- Knox 12/04 and 12/09: clocked in 08:30, still Unnoticed).
--
-- Now:
--   * saving a timecard_entries row with a check-in clears that day's
--     Unnoticed / Absent HR status (only those two — Sick, Vacation and
--     other statuses are left alone), and logs it in the HR activity log
--     (the row's history on the Absent List);
--   * existing days with both are cleared once, below.
--
-- The HR note text (content) and any attachment stay. Clearing the status
-- is part of the same Timecard change, so it follows the payroll lock
-- like the punch itself. The one-time cleanup runs past the lock.
--
-- Run once in the Supabase SQL Editor. Safe to run again.
-- =====================================================================

create or replace function hr_status_is_no_show(p_note text)
returns boolean language sql immutable as $$
  select btrim(coalesce(p_note, '')) in ('Unnoticed', 'Absent');
$$;

create or replace function clear_no_show_on_clock_in()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_note text;
  v_company uuid;
  v_name text;
begin
  if new.profile_id is null or nullif(btrim(coalesce(new.check_in, '')), '') is null then
    return null;
  end if;
  select n.hr_note, n.company_id into v_note, v_company
    from attendance_notes n
   where n.profile_id = new.profile_id and n.note_date = new.work_date;
  if not found or not hr_status_is_no_show(v_note) then
    return null;
  end if;

  update attendance_notes
     set hr_note = null
   where profile_id = new.profile_id and note_date = new.work_date;

  -- History on the Absent List row; never let logging block a punch.
  begin
    select coalesce(nullif(display_name, ''), email) into v_name from profiles where id = new.profile_id;
    insert into hr_activity_log (company_id, action, target_type, target_id, target_label, details)
    values (
      coalesce(v_company, new.company_id),
      'attendance_hr_status_changed',
      'attendance_hr_status',
      new.profile_id::text || '|' || new.work_date::text,
      coalesce(v_name, new.profile_id::text) || ' — ' || new.work_date::text,
      jsonb_build_object('from', btrim(v_note), 'to', '(none)', 'automatic', true,
                         'reason', 'Clock-in recorded (' || btrim(new.check_in) || ')')
    );
  exception when others then
    null;
  end;
  return null;
end;
$$;

drop trigger if exists trg_clear_no_show_on_clock_in on timecard_entries;
create trigger trg_clear_no_show_on_clock_in
  after insert or update of check_in, profile_id, work_date on timecard_entries
  for each row execute function clear_no_show_on_clock_in();

-- ---------- One-time cleanup: days already marked Unnoticed / Absent that have a clock-in ----------
-- The payroll lock trigger is paused for this statement only (past periods
-- are mostly locked); every other trigger still runs.
do $$
begin
  if exists (select 1 from pg_trigger where tgname = 'trg_payroll_lock' and tgrelid = 'attendance_notes'::regclass) then
    alter table attendance_notes disable trigger trg_payroll_lock;
  end if;
end $$;

with fixed as (
  update attendance_notes n
     set hr_note = null
    from timecard_entries t
   where t.profile_id = n.profile_id
     and t.work_date = n.note_date
     and nullif(btrim(coalesce(t.check_in, '')), '') is not null
     and hr_status_is_no_show(n.hr_note)
  returning n.company_id, n.profile_id, n.note_date, t.check_in
)
insert into hr_activity_log (company_id, action, target_type, target_id, target_label, details)
select coalesce(f.company_id, p.company_id),
       'attendance_hr_status_changed',
       'attendance_hr_status',
       f.profile_id::text || '|' || f.note_date::text,
       coalesce(nullif(p.display_name, ''), p.email, f.profile_id::text) || ' — ' || f.note_date::text,
       jsonb_build_object('from', 'Unnoticed', 'to', '(none)', 'automatic', true,
                          'reason', 'Clock-in on file (' || btrim(f.check_in) || ') — cleared by migration 0528')
  from fixed f
  left join profiles p on p.id = f.profile_id;

do $$
begin
  if exists (select 1 from pg_trigger where tgname = 'trg_payroll_lock' and tgrelid = 'attendance_notes'::regclass) then
    alter table attendance_notes enable trigger trg_payroll_lock;
  end if;
end $$;
