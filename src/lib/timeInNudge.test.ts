import { afterEach, describe, expect, it } from "vitest";
import { beforeTicketChange, formatTimeIn, isTimeInNudgeRole, registerTimeInNudge, timeInReminderBody, timeInReminderDue } from "./timeInNudge";

describe("isTimeInNudgeRole", () => {
  it("is Technicians and Tech Managers only", () => {
    expect(isTimeInNudgeRole("TECHNICIAN")).toBe(true);
    expect(isTimeInNudgeRole("technician manager")).toBe(true);
    for (const r of ["BRANCH_MANAGER", "SENIOR_BRANCH_MANAGER", "TECHNICAL_DIRECTOR", "CSR", "HR", null, ""]) expect(isTimeInNudgeRole(r)).toBe(false);
  });
});

describe("formatTimeIn", () => {
  it("12-hour clock", () => {
    expect(formatTimeIn("08:00")).toBe("8:00 AM");
    expect(formatTimeIn("13:30")).toBe("1:30 PM");
    expect(formatTimeIn("00:15")).toBe("12:15 AM");
    expect(formatTimeIn("12:00")).toBe("12:00 PM");
  });
});

describe("timeInReminderDue (Time In 08:00)", () => {
  const at = (now: string) => timeInReminderDue("08:00", now);
  it("before: 7:55 up to 8:00", () => {
    expect(at("07:54")).toBeNull();
    expect(at("07:55")).toBe("before");
    expect(at("07:59")).toBe("before");
  });
  it("nothing between 8:00 and 8:05", () => {
    expect(at("08:00")).toBeNull();
    expect(at("08:04")).toBeNull();
  });
  it("after: 8:05 for an hour", () => {
    expect(at("08:05")).toBe("after");
    expect(at("09:04")).toBe("after");
    expect(at("09:05")).toBeNull();
    expect(at("15:00")).toBeNull();
  });
  it("accepts HH:MM:SS and ignores a blank or odd Time In", () => {
    expect(timeInReminderDue("08:00:00", "07:56")).toBe("before");
    expect(timeInReminderDue("", "07:56")).toBeNull();
    expect(timeInReminderDue(null, "07:56")).toBeNull();
    expect(timeInReminderDue("00:02", "23:58")).toBeNull(); // would wrap midnight — skipped
  });
});

describe("timeInReminderBody", () => {
  it("says the Time In", () => {
    expect(timeInReminderBody("before", "08:00")).toBe("⏰ Your Time In is at 8:00 AM — remember to clock in.");
    expect(timeInReminderBody("after", "08:00")).toBe("⏰ You haven't clocked in yet — your Time In was 8:00 AM.");
  });
});

describe("beforeTicketChange", () => {
  afterEach(() => registerTimeInNudge(null));
  it("is a no-op with no pop-up host", async () => {
    await expect(beforeTicketChange()).resolves.toBeUndefined();
  });
  it("waits for the host", async () => {
    let answered = false;
    registerTimeInNudge(() => new Promise<void>((resolve) => setTimeout(() => { answered = true; resolve(); }, 5)));
    await beforeTicketChange();
    expect(answered).toBe(true);
  });
  it("never throws — the ticket change still goes ahead", async () => {
    registerTimeInNudge(async () => { throw new Error("boom"); });
    await expect(beforeTicketChange()).resolves.toBeUndefined();
  });
});
