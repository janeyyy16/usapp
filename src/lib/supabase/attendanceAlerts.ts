/**
 * Sick / days-off alerts (migration 0509): loads what lib/attendanceAlerts.ts
 * needs, and the shared Reviewed marks. Used by Home's attention strip
 * (lib/attention.ts) and Absent List → Exceeded → Sick & Days Off.
 */
import { supabase } from "./client";
import { getCompanyUsers, getHireDatesByProfileIds, type ProfileRow } from "./users";
import { getCompanyPtoRequests, sickDaysPending, sickDaysUsed, sickYearWindow } from "./pto";
import { getAttendanceNotes } from "./attendanceNotes";
import { getCompanyHolidaysInRange } from "./companyHolidays";
import { getRestDayHistory } from "./restDayHistory";
import { addDaysISO, todayISO } from "@/lib/localDate";
import { isTechScopeSubject } from "@/lib/roleLabels";
import { computeAttendanceAlerts, DAYS_OFF_LOOKAHEAD, DAYS_OFF_LOOKBACK, type AttendanceAlert } from "@/lib/attendanceAlerts";

export interface AttendanceAlertReview {
  alertKey: string;
  profileId: string | null;
  note: string;
  reviewedByName: string;
  reviewedAt: string;
}

export function isAlertReviewsMigrationMissing(msg: string): boolean {
  return /attendance_alert_reviews/.test(msg) && /does not exist|schema cache|not find/i.test(msg);
}

/** Reviewed marks by alert key. Throws when migration 0509 hasn't been run. */
export async function getAttendanceAlertReviews(): Promise<Map<string, AttendanceAlertReview>> {
  const out = new Map<string, AttendanceAlertReview>();
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase
      .from("attendance_alert_reviews")
      .select("alert_key, profile_id, note, reviewed_by_name, reviewed_at")
      .order("reviewed_at", { ascending: true })
      .range(from, from + 999);
    if (error) throw new Error(isAlertReviewsMigrationMissing(error.message) ? "Sick & Days Off alerts need migration 0509 — run it in the Supabase SQL Editor first." : error.message);
    for (const r of data ?? []) {
      out.set(r.alert_key, { alertKey: r.alert_key, profileId: r.profile_id ?? null, note: r.note ?? "", reviewedByName: r.reviewed_by_name ?? "", reviewedAt: r.reviewed_at ?? "" });
    }
    if (!data || data.length < 1000) break;
  }
  return out;
}

export async function markAttendanceAlertReviewed(alert: Pick<AttendanceAlert, "key" | "profileId">, note = ""): Promise<void> {
  const { error } = await supabase.from("attendance_alert_reviews").insert({ alert_key: alert.key, profile_id: alert.profileId, note: note.trim() });
  // Someone else marked it a moment ago — that's the same outcome.
  if (error && !/duplicate key|unique/i.test(error.message)) throw new Error(error.message);
}

export async function undoAttendanceAlertReview(alertKey: string): Promise<void> {
  const { data, error } = await supabase.from("attendance_alert_reviews").delete().eq("alert_key", alertKey).select("id");
  if (error) throw new Error(error.message);
  if (!data?.length) throw new Error("Not undone — it was already undone, or you don't have access.");
}

export interface LoadedAttendanceAlerts {
  alerts: AttendanceAlert[];
  /** null when migration 0509 isn't run yet (alerts still work, nothing can be marked Reviewed). */
  reviews: Map<string, AttendanceAlertReview> | null;
  reviewsError: string | null;
  people: ProfileRow[];
}

/**
 * Every current alert for the people this viewer covers — everyone, or only
 * technicians (techOnly: the Technical Assistant Director) — with the
 * Reviewed marks. Pass `profiles` when already loaded.
 */
export async function loadAttendanceAlerts(opts: { techOnly: boolean; profiles?: ProfileRow[] }): Promise<LoadedAttendanceAlerts> {
  const today = todayISO();
  const yearAgo = addDaysISO(today, -366);
  const ahead = addDaysISO(today, DAYS_OFF_LOOKAHEAD);
  const all = opts.profiles?.length ? opts.profiles : await getCompanyUsers();
  const people = all.filter((p) => p.is_active !== false && (!opts.techOnly || isTechScopeSubject(p.role)));
  const [hireDates, sickRequests, notes, holidays, restHistory, reviewsResult] = await Promise.all([
    getHireDatesByProfileIds(people.map((p) => p.id)),
    getCompanyPtoRequests({ ptoType: "sick", endOnOrAfter: yearAgo }),
    getAttendanceNotes(yearAgo, ahead),
    getCompanyHolidaysInRange(addDaysISO(today, -(DAYS_OFF_LOOKBACK + 30)), ahead).catch(() => []),
    getRestDayHistory().catch(() => null),
    getAttendanceAlertReviews().then((r) => ({ r, e: null as string | null }), (e) => ({ r: null, e: e instanceof Error ? e.message : String(e) })),
  ]);

  const sickYear = new Map<string, { start: string; end: string; requestDays: number }>();
  for (const p of people) {
    const window = sickYearWindow(hireDates.get(p.id) || null, p.created_at || null, today);
    if (!window) continue;
    const mine = sickRequests.filter((r) => r.profileId === p.id);
    sickYear.set(p.id, { start: window.start, end: window.end, requestDays: sickDaysUsed(mine, window) + sickDaysPending(mine, window) });
  }

  const ids = new Set(people.map((p) => p.id));
  const alerts = computeAttendanceAlerts({
    people,
    sickYear,
    sickRequests: sickRequests.filter((r) => ids.has(r.profileId)),
    hrNotes: notes.filter((n) => ids.has(n.profileId) && n.hrNote).map((n) => ({ profileId: n.profileId, noteDate: n.noteDate, hrNote: n.hrNote })),
    holidays: new Set(holidays.map((h) => h.date)),
    restHistory,
    today,
  });
  return { alerts, reviews: reviewsResult.r, reviewsError: reviewsResult.e, people };
}
