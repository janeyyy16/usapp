import { describe, expect, it } from "vitest";
import { computeAttendanceAlerts, type AttendanceAlertInput } from "./attendanceAlerts";

// 2026-12-08 is a Tuesday. Off days: Saturday (6) and Sunday (0).
const TODAY = "2026-12-08";
const person = (id: string, over: Partial<{ is_active: boolean; off_days: number[] }> = {}) => ({ id, role: "TECHNICIAN", off_days: [0, 6], ...over });
const sick = (profileId: string, startDate: string, endDate: string, status = "approved") => ({ profileId, ptoType: "sick", status, startDate, endDate });
const note = (profileId: string, noteDate: string, hrNote: string) => ({ profileId, noteDate, hrNote });

const run = (over: Partial<AttendanceAlertInput>) =>
  computeAttendanceAlerts({ people: [], sickYear: new Map(), sickRequests: [], hrNotes: [], holidays: new Set(), restHistory: null, today: TODAY, ...over });

describe("sick-year alert", () => {
  it("fires at 5 sick days in the sick-leave year, not at 4", () => {
    const year = { start: "2026-03-01", end: "2027-03-01" };
    const out = run({ people: [person("a"), person("b")], sickYear: new Map([["a", { ...year, requestDays: 5 }], ["b", { ...year, requestDays: 4 }]]) });
    expect(out.filter((x) => x.kind === "sick-year").map((x) => [x.profileId, x.days, x.key])).toEqual([["a", 5, "sick-year:a:2026-03-01"]]);
  });

  it("adds days HR marked Sick that no sick request covers", () => {
    const year = { start: "2026-03-01", end: "2027-03-01" };
    const out = run({
      people: [person("a")],
      sickYear: new Map([["a", { ...year, requestDays: 3 }]]),
      sickRequests: [sick("a", "2026-06-01", "2026-06-01")],
      hrNotes: [note("a", "2026-06-01", "Sick"), note("a", "2026-07-06", "Sick"), note("a", "2026-08-03", "sick"), note("a", "2026-02-01", "Sick")],
    });
    // 06-01 is already a request day; 02-01 is before this sick year → 3 + 2.
    expect(out.find((x) => x.kind === "sick-year")?.days).toBe(5);
  });

  it("skips people who are no longer active", () => {
    const out = run({ people: [person("a", { is_active: false })], sickYear: new Map([["a", { start: "2026-03-01", end: "2027-03-01", requestDays: 9 }]]) });
    expect(out).toEqual([]);
  });
});

describe("days-off alert", () => {
  it("fires on 3 working days in a row, with a weekend in between not breaking it", () => {
    // Thu 12/03 sick, Fri 12/04 Unnoticed, (Sat/Sun rest), Mon 12/07 sick.
    const out = run({ people: [person("a")], sickRequests: [sick("a", "2026-12-03", "2026-12-03"), sick("a", "2026-12-07", "2026-12-07", "pending")], hrNotes: [note("a", "2026-12-04", "Unnoticed")] });
    const a = out.find((x) => x.kind === "days-off")!;
    expect(a).toMatchObject({ key: "days-off:a:2026-12-03", days: 3, from: "2026-12-03", to: "2026-12-07" });
    expect(a.dates.map((d) => d.reason)).toEqual(["sick", "no-show", "sick"]);
  });

  it("does not fire on 2 days, or when a worked day breaks the run", () => {
    expect(run({ people: [person("a")], sickRequests: [sick("a", "2026-12-01", "2026-12-02")] })).toEqual([]);
    // Tue–Wed sick, Thu worked, Fri sick → no run of 3.
    expect(run({ people: [person("a")], sickRequests: [sick("a", "2026-12-01", "2026-12-02"), sick("a", "2026-12-04", "2026-12-04")] })).toEqual([]);
  });

  it("a company holiday neither counts nor breaks the run", () => {
    const out = run({ people: [person("a")], sickRequests: [sick("a", "2026-11-24", "2026-11-25"), sick("a", "2026-11-27", "2026-11-27")], holidays: new Set(["2026-11-26"]) });
    expect(out.find((x) => x.kind === "days-off")).toMatchObject({ days: 3, from: "2026-11-24", to: "2026-11-27" });
  });

  it("ignores planned leave, denied / cancelled sick requests and other HR statuses", () => {
    const out = run({
      people: [person("a")],
      sickRequests: [
        { profileId: "a", ptoType: "vacation", status: "approved", startDate: "2026-12-01", endDate: "2026-12-04" },
        sick("a", "2026-11-16", "2026-11-18", "denied"),
        sick("a", "2026-11-09", "2026-11-11", "cancelled"),
      ],
      hrNotes: [note("a", "2026-11-02", "Vacation"), note("a", "2026-11-03", "Present (No Clock-In)"), note("a", "2026-11-04", "Personal")],
    });
    expect(out).toEqual([]);
  });

  it("counts the old \"Absent\" HR status like Unnoticed", () => {
    const out = run({ people: [person("a")], hrNotes: ["2026-11-30", "2026-12-01", "2026-12-02"].map((d) => note("a", d, "Absent")) });
    expect(out.find((x) => x.kind === "days-off")?.days).toBe(3);
  });

  it("keeps the same key while a run grows, and finds a run that started before the window whole", () => {
    const three = run({ people: [person("a")], sickRequests: [sick("a", "2026-12-01", "2026-12-03")] });
    const four = run({ people: [person("a")], sickRequests: [sick("a", "2026-12-01", "2026-12-04")] });
    expect(four[0].key).toBe(three[0].key);
    // Window starts 2026-10-09 (60 days back); a run 10/06–10/12 still overlaps it.
    const edge = run({ people: [person("a")], sickRequests: [sick("a", "2026-10-06", "2026-10-12")] });
    expect(edge[0]).toMatchObject({ from: "2026-10-06", to: "2026-10-12", days: 5 });
    // A run that ended before the window is old news.
    expect(run({ people: [person("a")], sickRequests: [sick("a", "2026-09-01", "2026-09-04")] })).toEqual([]);
  });
});
