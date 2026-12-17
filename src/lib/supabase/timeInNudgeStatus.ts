/**
 * Should the signed-in person see the "You haven't clocked in today" pop-up
 * (lib/timeInNudge.ts) right now? Only a Technician / Tech Manager (main
 * role) with a required Time In, no Time In yet today (trainees: their
 * trainee timecard), on a workday — not a rest day, approved leave, leave HR
 * marked on the Absent List, or a company holiday (same day rules as the
 * attendance alerts). Day rules are best-effort: one that can't be read
 * counts as a workday (the pop-up never blocks anything).
 */
import { supabase } from "./client";
import { getMyProfileId } from "./users";
import { buildRestDayHistory, offDaysOn } from "@/lib/restDays";
import { nowInTimezone, technicianTimeZone } from "@/lib/attendanceGrace";
import { isTimeInNudgeRole } from "@/lib/timeInNudge";

export interface TimeInNudgeStatus {
  profileId: string;
  /** Their "today" (their own time zone). */
  dateISO: string;
  timeZone: string;
  requiredCheckIn: string | null;
  /** Show the pop-up now. */
  show: boolean;
  /** Nothing to show for the rest of today (not a Technician / Tech Manager, clocked in, rest day, leave, holiday). */
  doneForToday: boolean;
}

// Same leave statuses as the attendance alerts (server/attendanceAlerts.ts).
const LEAVE_HR_STATUSES = new Set(["Vacation", "Sick", "Personal", "Holiday", "Unpaid", "Bereavement"]);

/** null = couldn't tell (signed out, or today's punch unreadable) — show nothing. */
export async function getTimeInNudgeStatus(firebaseUid: string): Promise<TimeInNudgeStatus | null> {
  const profileId = await getMyProfileId(firebaseUid);
  if (!profileId) return null;
  const { data: p, error } = await supabase
    .from("profiles")
    .select("id, company_id, role, employment_type, required_check_in, off_days, schedule_timezone, assigned_branch")
    .eq("id", profileId)
    .maybeSingle();
  if (error || !p) return null;

  const timeZone = technicianTimeZone(p.schedule_timezone, p.assigned_branch);
  const { dateISO } = nowInTimezone(timeZone);
  const base = { profileId, dateISO, timeZone, requiredCheckIn: (p.required_check_in as string | null) ?? null };
  const done: TimeInNudgeStatus = { ...base, show: false, doneForToday: true };
  if (!isTimeInNudgeRole(p.role) || !String(p.required_check_in ?? "").trim()) return done;

  const table = p.employment_type === "trainee" ? "trainee_timecard_entries" : "timecard_entries";
  const { data: entry, error: entryError } = await supabase.from(table).select("check_in").eq("profile_id", profileId).eq("work_date", dateISO).maybeSingle();
  if (entryError) return null;
  if (String((entry as { check_in?: string | null } | null)?.check_in ?? "").trim()) return done;

  const [rest, pto, note, holiday] = await Promise.all([
    supabase.from("rest_day_history").select("profile_id, off_days, effective_from").eq("profile_id", profileId),
    supabase.from("pto_requests").select("id").eq("profile_id", profileId).eq("status", "approved").lte("start_date", dateISO).or(`end_date.gte.${dateISO},end_date.is.null`).limit(1),
    supabase.from("attendance_notes").select("hr_note").eq("profile_id", profileId).eq("note_date", dateISO).maybeSingle(),
    supabase.from("company_holidays").select("id").eq("company_id", p.company_id).eq("date", dateISO).eq("country", p.assigned_branch === "Philippines" ? "PH" : "US").limit(1),
  ]);
  const history = rest.error ? null : buildRestDayHistory((rest.data ?? []) as { profile_id: string; off_days: number[] | null; effective_from: string }[]);
  const dow = new Date(`${dateISO}T00:00:00`).getDay();
  if (offDaysOn(history, profileId, dateISO, p.off_days as number[] | null).includes(dow)) return done;
  if (!pto.error && (pto.data ?? []).length > 0) return done;
  const hrNote = (note.data as { hr_note?: string | null } | null)?.hr_note;
  if (!note.error && hrNote && LEAVE_HR_STATUSES.has(hrNote)) return done;
  if (!holiday.error && (holiday.data ?? []).length > 0) return done;

  return { ...base, show: true, doneForToday: false };
}
