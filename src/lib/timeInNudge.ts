/**
 * Time In nudges for Technicians and Tech Managers (main role only) — never
 * blocks anything:
 *
 *  1. Reminders in the AHS bell, from the every-5-minute attendance check
 *     (server/attendanceAlerts.ts): 5 minutes before their required Time In,
 *     and 5 minutes after it if they still haven't clocked in. Not on days
 *     off, approved leave, leave HR marked, or company holidays — the same
 *     day rules as the late alert HR gets.
 *  2. A once-a-day pop-up the first time they change a ticket on a workday
 *     before clocking in ("Clock in now" / "Continue without clocking in") —
 *     TimeInNudgeHost (mounted at the app root) shows it. Every ticket write
 *     (supabase/tickets.ts, comments, reschedules, billing) first awaits
 *     beforeTicketChange(); with no host mounted (server, tests) it's a no-op.
 *
 * Server-safe: no browser client imports here.
 */
import { addMinutesToHHMM } from "./attendanceGrace";

/** Main roles that get the reminders and the pop-up. */
export const TIME_IN_NUDGE_ROLES: ReadonlySet<string> = new Set(["TECHNICIAN", "TECHNICIAN_MANAGER"]);

export const isTimeInNudgeRole = (role: string | null | undefined): boolean =>
  TIME_IN_NUDGE_ROLES.has(String(role ?? "").trim().toUpperCase().replace(/\s+/g, "_"));

/** "08:00" → "8:00 AM", "13:30" → "1:30 PM". */
export function formatTimeIn(hhmm: string | null | undefined): string {
  const [h, m] = String(hhmm ?? "").split(":").map(Number);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return String(hhmm ?? "");
  const hour = ((h + 11) % 12) + 1;
  return `${hour}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
}

export type TimeInReminderKind = "before" | "after";

/** attendance_alerts.alert_type for each reminder (once per person per day — migration 0534). */
export const TIME_IN_REMINDER_ALERT_TYPE: Record<TimeInReminderKind, string> = {
  before: "time_in_reminder_before",
  after: "time_in_reminder_after",
};

/** Minutes before / after the required Time In. */
export const TIME_IN_REMINDER_MINUTES = 5;
/** The "after" reminder isn't sent once this long has passed (e.g. the check was down) — it would only be noise by then. */
const AFTER_WINDOW_MINUTES = 60;

/**
 * Which reminder is due at `nowHHMM` (their local "HH:MM"), if any:
 * "before" from 5 minutes before the Time In until it, "after" from 5
 * minutes after it for the next hour. Not-clocked-in, workday and
 * once-a-day are the caller's job.
 */
export function timeInReminderDue(requiredCheckIn: string | null | undefined, nowHHMM: string): TimeInReminderKind | null {
  const req = String(requiredCheckIn ?? "").trim().slice(0, 5);
  if (!/^\d{2}:\d{2}$/.test(req)) return null;
  const before = addMinutesToHHMM(req, -TIME_IN_REMINDER_MINUTES);
  const after = addMinutesToHHMM(req, TIME_IN_REMINDER_MINUTES);
  const afterEnd = addMinutesToHHMM(req, TIME_IN_REMINDER_MINUTES + AFTER_WINDOW_MINUTES);
  // A Time In within an hour of midnight would wrap these windows — none exist; skip rather than misfire.
  if (before > req || afterEnd < after) return null;
  if (nowHHMM >= before && nowHHMM < req) return "before";
  if (nowHHMM >= after && nowHHMM < afterEnd) return "after";
  return null;
}

export function timeInReminderBody(kind: TimeInReminderKind, requiredCheckIn: string): string {
  const at = formatTimeIn(requiredCheckIn.slice(0, 5));
  return kind === "before"
    ? `⏰ Your Time In is at ${at} — remember to clock in.`
    : `⏰ You haven't clocked in yet — your Time In was ${at}.`;
}

/** Sender name on the reminders (Notification Organizer matches it). */
export const TIME_IN_REMINDER_SENDER = "Time In Reminder";
/** Where a reminder opens: My Timecard (the mobile app opens its Timecard screen). */
export const TIME_IN_REMINDER_LINK = "/timecard";

/** "Clock in now": the web header flashes its Time In button, the mobile app opens Timecard. */
export const OPEN_TIME_CLOCK_EVENT = "ahs:open-time-clock";

// ---------- The pop-up gate ----------

type Asker = () => Promise<void>;
let asker: Asker | null = null;

/** TimeInNudgeHost registers itself here (null on unmount). */
export function registerTimeInNudge(fn: Asker | null): void {
  asker = fn;
}

/**
 * Awaited first by every ticket change. Resolves right away unless this is
 * a Technician / Tech Manager's first ticket change of a workday with no
 * Time In — then once they've answered the pop-up. Never throws, and the
 * change always goes ahead.
 */
export async function beforeTicketChange(): Promise<void> {
  const ask = asker;
  if (!ask) return;
  try {
    await ask();
  } catch (err) {
    console.warn("[time-in nudge] skipped:", err);
  }
}
