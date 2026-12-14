import { describe, expect, it } from "vitest";
import { checkDeductionsAgainstStateMin, companyBenefitDeductions, isDeductionLine } from "./deductionStateMin";
import type { TechWeeklyOt } from "./techWeeklyOvertime";

// Two Sunday weeks: 11/22–11/28 and 11/29–12/05 (2026). Florida: $15.00 from 2026-09-30.
const week = (weekStart: string, hours: number, straightPay: number, includablePay = 0): TechWeeklyOt =>
  ({ weekStart, hours, premiumHours: 0, straightPay, includablePay, regularRate: 0, premium: 0 });
const fiveDays = (from: string[], hrs = 8) => from.map((date) => ({ date, regular: hrs, overtime: 0, state: "Florida" }));
const wk1 = ["2026-11-23", "2026-11-24", "2026-11-25", "2026-11-26", "2026-11-27"];
const wk2 = ["2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04"];
const base = { periodStart: "2026-11-22", periodEnd: "2026-12-05", extraPay: 0 };

describe("checkDeductionsAgainstStateMin", () => {
  it("flags a week whose company-benefit deduction takes pay below the floor", () => {
    const r = checkDeductionsAgainstStateMin({
      ...base,
      days: [...fiveDays(wk1), ...fiveDays(wk2)],
      weeklyOt: [week("2026-11-22", 40, 600), week("2026-11-29", 40, 600, 136)],
      deductions: [{ id: "d1", label: "Damaged board", amount: 150, weekStart: "2026-11-22" }],
    });
    expect(r.below).toBe(true);
    const [w1, w2] = r.weeks;
    expect(w1.floor).toBeCloseTo(600);
    expect(w1.after).toBeCloseTo(450);
    expect(w1.rateAfter).toBeCloseTo(11.25);
    expect(w1.short).toBeCloseTo(150);
    expect(w1.maxDeduction).toBe(0);
    expect(w2.below).toBe(false);
    expect(w2.maxDeduction).toBeCloseTo(136);
    expect([...r.belowLineIds]).toEqual(["d1"]);
  });

  it("puts a whole-period line on the week with the least room", () => {
    const r = checkDeductionsAgainstStateMin({
      ...base,
      days: [...fiveDays(wk1), ...fiveDays(wk2)],
      weeklyOt: [week("2026-11-22", 40, 640), week("2026-11-29", 40, 900)],
      deductions: [{ id: "d1", label: "Parts shortage", amount: 60, weekStart: null }],
    });
    expect(r.assignedWeek.get("d1")).toBe("2026-11-22");
    expect(r.weeks[0].short).toBeCloseTo(20);
    expect(r.below).toBe(true);
  });

  it("raises pay to the floor (State match) and spreads period top-ups by hours", () => {
    const r = checkDeductionsAgainstStateMin({
      ...base,
      extraPay: 200,
      days: [...fiveDays(wk1), ...fiveDays(wk2)],
      // Company rate $7.25 — below Florida's $15, so the State match pays the floor.
      weeklyOt: [week("2026-11-22", 40, 290), week("2026-11-29", 40, 290)],
      deductions: [{ id: "d1", label: "Uniform", amount: 50, weekStart: "2026-11-29" }],
    });
    // 290 + 100 top-up < 600 floor → pay is the floor, no room for a deduction.
    expect(r.weeks[1].pay).toBeCloseTo(600);
    expect(r.weeks[1].short).toBeCloseTo(50);
  });

  it("ignores a line tagged to a week with no hours", () => {
    const r = checkDeductionsAgainstStateMin({
      ...base,
      days: fiveDays(wk1),
      weeklyOt: [week("2026-11-22", 40, 600)],
      deductions: [{ id: "d1", label: "Tools", amount: 100, weekStart: "2026-11-29" }],
    });
    expect(r.below).toBe(false);
  });
});

describe("companyBenefitDeductions", () => {
  const line = (over: Partial<{ id: string; label: string; value: number; rate: number; isWageIncludable: boolean; companyBenefit: boolean; workWeekStart: string | null }>) =>
    ({ id: "x", label: "Lost part", value: 1, rate: -100, isWageIncludable: false, workWeekStart: null, ...over });

  it("keeps negative reimbursement-type lines, skipping insurance, unchecked, includable and positive lines", () => {
    const out = companyBenefitDeductions([
      line({ id: "a" }),
      line({ id: "b", label: "Health insurance" }),
      line({ id: "c", companyBenefit: false }),
      line({ id: "d", isWageIncludable: true }),
      line({ id: "e", rate: 100 }),
    ]);
    expect(out.map((d) => d.id)).toEqual(["a"]);
    expect(out[0].amount).toBe(100);
  });

  it("isDeductionLine matches the lines the checkbox shows on", () => {
    expect(isDeductionLine(line({}))).toBe(true);
    expect(isDeductionLine(line({ label: "Pre-tax insurance" }))).toBe(false);
    expect(isDeductionLine(line({ rate: 50 }))).toBe(false);
  });
});
