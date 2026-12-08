/**
 * Sick / days-off alerts (migration 0509) — Home's "People with 5 sick days
 * or 3+ days off" chip and Absent List → Exceeded → Sick & Days Off.
 *
 * Two alerts per person:
 *   sick-year  5 or more sick days in their current sick-leave year (the
 *              same tenure year and 5-day allowance as Sick Leave balance:
 *              approved + pending sick requests, plus days HR marked "Sick"
 *              on Absent List that no sick request covers).
 *   days-off   3 or more working days in a row that are sick (a sick
 *              request, or HR marked "Sick") or a no-show (HR marked
 *              "Unnoticed" — "Absent" before it was renamed). Rest days and
 *              company holidays in between neither count nor break the run;
 *              any other working day ends it. Runs that touch the last
 *              DAYS_OFF_LOOKBACK days are checked.
 * An alert stays until HR / Admin marks it Reviewed (shared, keyed below):
 *   sick-year:<profileId>:<sick year start>   once per sick-leave year
 *   days-off:<profileId>:<first day of the run>   once per run
 * Planned leave (vacation, personal, unpaid, bereavement) never triggers it.
 *
 * Who sees it: HR / Admin / Super Admin for everyone; the Technical
 * Assistant Director for technicians (isTechScopeSubject).
 * Pure — the loading is in lib/supabase/attendanceAlerts.ts.
 */
import { isRestDayOn, type RestDayHistory } from "./restDays";
import { addDaysISO } from "./localDate";

export const SICK_ALERT_DAYS = 5;
export const DAYS_OFF_RUN = 3;
export const DAYS_OFF_LOOKBACK = 60;
/** Sick requests already filed for coming days count too, this far ahead. */
export const DAYS_OFF_LOOKAHEAD = 14;

/** HR Status values (Absent List) that count as a day off: sick, or a no-show. */
export const HR_SICK_STATUSES = new Set(["sick"]);
export const HR_NO_SHOW_STATUSES = new Set(["unnoticed", "absent"]);

export type AttendanceAlertKind = "sick-year" | "days-off";
export type DayOffReason = "sick" | "sick-hr" | "no-show";

export interface AttendanceAlert {
  key: string;
  kind: AttendanceAlertKind;
  profileId: string;
  /** sick-year: days used this sick-leave year; days-off: days in the run. */
  days: number;
  /** sick-year: the sick-leave year; days-off: the run's first and last day. */
  from: string;
  to: string;
  /** days-off: each day of the run and why. */
  dates: { date: string; reason: DayOffReason }[];
}

export interface AlertPerson {
  id: string;
  role: string | null;
  is_active?: boolean | null;
  off_days?: number[] | null;
}

export interface AlertSickRequest {
  profileId: string;
  ptoType: string;
  status: string;
  startDate: string;
  endDate: string;
}

export interface AlertHrNote {
  profileId: string;
  noteDate: string;
  hrNote: string;
}

export interface AttendanceAlertInput {
  people: AlertPerson[];
  /** Sick days already counted from requests in each person's current sick-leave year (pto.ts's sickDaysUsed + sickDaysPending), with that year. */
  sickYear: Map<string, { start: string; end: string; requestDays: number }>;
  /** Sick Leave requests (any status — denied / cancelled are skipped here). */
  sickRequests: AlertSickRequest[];
  /** Absent List HR Status per (person, day). */
  hrNotes: AlertHrNote[];
  holidays: Set<string>;
  restHistory: RestDayHistory | null;
  today: string;
}

const live = (r: AlertSickRequest) => r.ptoType === "sick" && r.status !== "denied" && r.status !== "cancelled";

/** Every alert for these people, oldest first per person. */
export function computeAttendanceAlerts(input: AttendanceAlertInput): AttendanceAlert[] {
  const { people, sickYear, sickRequests, hrNotes, holidays, restHistory, today } = input;
  const windowStart = addDaysISO(today, -DAYS_OFF_LOOKBACK);
  const windowEnd = addDaysISO(today, DAYS_OFF_LOOKAHEAD);
  // Read a little before the window so a run already going at its start is found whole (same key).
  const scanStart = addDaysISO(windowStart, -14);

  const requestsBy = new Map<string, AlertSickRequest[]>();
  for (const r of sickRequests) {
    if (!live(r)) continue;
    const list = requestsBy.get(r.profileId);
    if (list) list.push(r);
    else requestsBy.set(r.profileId, [r]);
  }
  const notesBy = new Map<string, AlertHrNote[]>();
  for (const n of hrNotes) {
    const s = (n.hrNote || "").trim().toLowerCase();
    if (!HR_SICK_STATUSES.has(s) && !HR_NO_SHOW_STATUSES.has(s)) continue;
    const list = notesBy.get(n.profileId);
    if (list) list.push(n);
    else notesBy.set(n.profileId, [n]);
  }
  const coveredBySick = (reqs: AlertSickRequest[], d: string) => reqs.some((r) => r.startDate <= d && d <= r.endDate);

  const out: AttendanceAlert[] = [];
  for (const p of people) {
    if (p.is_active === false) continue;
    const reqs = requestsBy.get(p.id) ?? [];
    const notes = notesBy.get(p.id) ?? [];

    // ── 5 sick days this sick-leave year ──
    const year = sickYear.get(p.id);
    if (year) {
      const hrSickDays = new Set(
        notes
          .filter((n) => HR_SICK_STATUSES.has(n.hrNote.trim().toLowerCase()) && n.noteDate >= year.start && n.noteDate < year.end && !coveredBySick(reqs, n.noteDate))
          .map((n) => n.noteDate),
      ).size;
      const days = Math.round((year.requestDays + hrSickDays) * 100) / 100;
      if (days >= SICK_ALERT_DAYS) {
        out.push({ key: `sick-year:${p.id}:${year.start}`, kind: "sick-year", profileId: p.id, days, from: year.start, to: addDaysISO(year.end, -1), dates: [] });
      }
    }

    // ── 3+ working days off in a row ──
    const off = new Map<string, DayOffReason>();
    for (const r of reqs) {
      const s = r.startDate < scanStart ? scanStart : r.startDate;
      const e = r.endDate > windowEnd ? windowEnd : r.endDate;
      for (let d = s; d <= e; d = addDaysISO(d, 1)) off.set(d, "sick");
    }
    for (const n of notes) {
      if (n.noteDate < scanStart || n.noteDate > windowEnd || off.has(n.noteDate)) continue;
      off.set(n.noteDate, HR_SICK_STATUSES.has(n.hrNote.trim().toLowerCase()) ? "sick-hr" : "no-show");
    }
    if (off.size < DAYS_OFF_RUN) continue;
    const last = [...off.keys()].sort().pop()!;
    let run: { date: string; reason: DayOffReason }[] = [];
    const close = () => {
      if (run.length >= DAYS_OFF_RUN && run[run.length - 1].date >= windowStart) {
        out.push({ key: `days-off:${p.id}:${run[0].date}`, kind: "days-off", profileId: p.id, days: run.length, from: run[0].date, to: run[run.length - 1].date, dates: run });
      }
      run = [];
    };
    for (let d = scanStart; d <= last; d = addDaysISO(d, 1)) {
      // Rest days and company holidays neither count nor break the run — even inside a sick request.
      if (holidays.has(d) || isRestDayOn(restHistory, p.id, d, p.off_days)) continue;
      const reason = off.get(d);
      if (reason) run.push({ date: d, reason });
      else close();
    }
    close();
  }
  return out;
}

/** How each day of a days-off run is shown. */
export const DAY_OFF_REASON_LABEL: Record<DayOffReason, string> = {
  sick: "Sick leave",
  "sick-hr": "Sick (HR status)",
  "no-show": "Unnoticed",
};
