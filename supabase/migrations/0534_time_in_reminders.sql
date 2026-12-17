-- =====================================================================
-- 0534 — Time In reminders for Technicians and Tech Managers.
--
-- The every-5-minute attendance check now also reminds the technician
-- themselves (in the AHS bell): 5 minutes before their required Time In,
-- and 5 minutes after it if they still haven't clocked in. Each reminder
-- goes out at most once a day — recorded in attendance_alerts like the
-- other attendance alerts, so this widens its alert_type list (0217).
--
-- Nothing existing is changed or deleted. Run once in the Supabase SQL
-- Editor. Safe to run again.
-- =====================================================================

alter table attendance_alerts drop constraint if exists attendance_alerts_alert_type_check;
alter table attendance_alerts add constraint attendance_alerts_alert_type_check
  check (alert_type in (
    'missing_clock_in', 'missing_clock_out',
    'grace_warning_clock_in', 'grace_warning_clock_out',
    'time_in_reminder_before', 'time_in_reminder_after'
  ));
