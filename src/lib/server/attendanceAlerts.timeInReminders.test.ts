// Time In reminders (0534) inside the every-5-minute attendance check — fake data, fake clock, no network.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runAttendanceAlertCheck } from "./attendanceAlerts";

const CO = "c0000000-0000-0000-0000-000000000001";
const prof = (id: string, over: Record<string, unknown> = {}) => ({
  id, company_id: CO, display_name: id, email: `${id}@x.com`, phone_number: null, employee_info: { hireDate: "2026-01-01" },
  role: "TECHNICIAN", extra_roles: [], manager_name: null, assigned_branch: "Memphis",
  required_check_in: "08:00", required_check_out: "17:00", off_days: [0, 6], schedule_timezone: "CST", employment_type: "regular", ...over,
});

let notifications: { recipient_id: string; body: string; sender_name: string; link_to: string }[] = [];
let alertInserts: { profile_id: string; alert_type: string }[] = [];
let existingAlerts: { profile_id: string; alert_type: string }[] = [];

function mockFetch(profiles: unknown[], extra: Record<string, unknown[]> = {}) {
  vi.stubGlobal("fetch", vi.fn(async (input: string, init?: { method?: string; body?: string }) => {
    const url = String(input);
    const ok = (rows: unknown) => new Response(JSON.stringify(rows), { status: 200 });
    if (init?.method === "POST") {
      const body = JSON.parse(init.body ?? "{}");
      if (url.includes("/attendance_alerts")) { alertInserts.push(body); return ok([body]); }
      if (url.includes("/notifications")) { notifications.push(body); return ok([body]); }
      return ok([]);
    }
    if (url.includes("/profiles?select=id,company_id,display_name")) return ok(profiles);
    if (url.includes("/attendance_alerts?select=profile_id,alert_type&")) return ok(existingAlerts);
    for (const [key, rows] of Object.entries(extra)) if (url.includes(key)) return ok(rows);
    return ok([]);
  }));
}

const reminders = () => notifications.filter((n) => n.sender_name === "Time In Reminder");

describe("Time In reminders", () => {
  beforeEach(() => {
    notifications = []; alertInserts = []; existingAlerts = [];
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-18T13:56:00Z")); // Fri 7:56 AM Central = 8:56 AM Eastern
  });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

  it("reminds only Technicians / Tech Managers who haven't clocked in, on a workday, by their own clock", async () => {
    mockFetch(
      [
        prof("techCentral"),                                                   // 7:56 → "before"
        prof("tmEastern", { role: "TECHNICIAN_MANAGER", schedule_timezone: "EST", assigned_branch: "Atlanta" }), // 8:56 → "after"
        prof("clockedIn"),
        prof("traineeIn", { employment_type: "trainee" }),
        prof("branchManager", { role: "BRANCH_MANAGER" }),
        prof("csr", { role: "CSR" }),
        prof("restDay", { off_days: [5] }),                                    // Friday off
        prof("onLeave"),
        prof("notStarted", { employee_info: { hireDate: "2027-01-05" } }),
        prof("noTimeIn", { required_check_in: null }),
      ],
      {
        "timecard_entries?select=profile_id,check_in,check_out": [{ profile_id: "clockedIn", check_in: "07:40:00", check_out: null }],
        "trainee_timecard_entries": [{ profile_id: "traineeIn", check_in: "07:45:00" }],
        "pto_requests": [{ profile_id: "onLeave" }],
      }
    );
    const result = await runAttendanceAlertCheck({ VITE_SUPABASE_URL: "https://x.supabase.co", SUPABASE_SERVICE_KEY: "k" });

    expect(reminders().map((n) => [n.recipient_id, n.body])).toEqual([
      ["techCentral", "⏰ Your Time In is at 8:00 AM — remember to clock in."],
      ["tmEastern", "⏰ You haven't clocked in yet — your Time In was 8:00 AM."],
    ]);
    expect(reminders().every((n) => n.link_to === "/timecard")).toBe(true);
    expect(result.timeInRemindersSent).toBe(2);
    expect(alertInserts.filter((a) => a.alert_type.startsWith("time_in_reminder")).map((a) => `${a.profile_id}|${a.alert_type}`).sort()).toEqual([
      "tmEastern|time_in_reminder_after",
      "techCentral|time_in_reminder_before",
    ].sort());
  });

  it("once a day: an already-recorded reminder isn't sent again", async () => {
    existingAlerts = [{ profile_id: "techCentral", alert_type: "time_in_reminder_before" }];
    mockFetch([prof("techCentral")]);
    await runAttendanceAlertCheck({ VITE_SUPABASE_URL: "https://x.supabase.co", SUPABASE_SERVICE_KEY: "k" });
    expect(reminders()).toEqual([]);
  });

  it("a dry run counts but sends and records nothing", async () => {
    mockFetch([prof("techCentral")]);
    const result = await runAttendanceAlertCheck({ VITE_SUPABASE_URL: "https://x.supabase.co", SUPABASE_SERVICE_KEY: "k" }, { dryRun: true });
    expect(result.timeInRemindersSent).toBe(1);
    expect(notifications).toEqual([]);
    expect(alertInserts).toEqual([]);
  });

  it("nothing outside the windows (8:02 Central)", async () => {
    vi.setSystemTime(new Date("2026-12-18T14:02:00Z"));
    mockFetch([prof("techCentral")]);
    await runAttendanceAlertCheck({ VITE_SUPABASE_URL: "https://x.supabase.co", SUPABASE_SERVICE_KEY: "k" });
    expect(reminders()).toEqual([]);
  });
});
