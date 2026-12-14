/**
 * Deductions below the state minimum (FLSA "free and clear", 29 CFR 531.35):
 * a deduction that is for the company's benefit (tools, equipment, damage,
 * shortages, chargebacks) can't take a workweek's pay below the minimum wage
 * for the hours worked that week. Taxes, insurance, garnishments, 401(k) and
 * loan / advance paybacks aren't counted.
 *
 * Checked per Sunday workweek. A week's pay is its straight-time pay (hours
 * at the rate in effect) + its includable pay (commission, tickets, bonuses)
 * + its hours-share of period-wide top-ups (salary match, holiday premium,
 * trainee match), raised to the state floor when it's below (the State match
 * pays that). The OT premium is left out — a deduction can't take it either
 * (29 CFR 531.37), so only pay above the floor is room for deductions.
 *
 * A warning only: nothing here changes pay or blocks a save.
 */
import { FEDERAL_MIN_WAGE, stateMinWageOn } from "@/lib/stateMinWage";
import { isPretaxInsurancePayLine } from "@/lib/payRounding";
import { addDaysISO, startOfWeekSunday } from "@/lib/supabase/timecards";
import type { TechWeeklyOt } from "@/lib/techWeeklyOvertime";

export interface DeductionMinDay {
  date: string;
  regular: number;
  overtime: number;
  state?: string | null;
}

export interface DeductionMinLine {
  id: string;
  label: string;
  /** Positive amount taken out. */
  amount: number;
  /** Sunday of its workweek, or null for the whole period. */
  weekStart: string | null;
}

export interface DeductionMinWeek {
  weekStart: string;
  /** The week's days inside the pay period. */
  from: string;
  to: string;
  states: string[];
  hours: number;
  /** Straight-time + includable + top-ups, at least the floor. */
  pay: number;
  /** Minimum wage × hours, each day at its own state's minimum. */
  floor: number;
  /** Company-benefit deductions taken from this week. */
  deductions: number;
  after: number;
  rateAfter: number;
  short: number;
  /** The most that could be deducted this week. */
  maxDeduction: number;
  lineIds: string[];
  below: boolean;
}

export interface DeductionMinResult {
  weeks: DeductionMinWeek[];
  below: boolean;
  /** Lines in a week that's below the floor. */
  belowLineIds: Set<string>;
  /** Untagged lines → the week they were checked against. */
  assignedWeek: Map<string, string>;
}

/** Custom lines that are company-benefit deductions: not includable, negative, not pre-tax insurance, not unchecked. */
export function companyBenefitDeductions(
  items: { id: string; label: string; value: number; rate: number; isWageIncludable: boolean; workWeekStart?: string | null; companyBenefit?: boolean }[],
): DeductionMinLine[] {
  return items
    .filter((i) => !i.isWageIncludable && i.value * i.rate < -0.0005 && !isPretaxInsurancePayLine(i.label) && i.companyBenefit !== false)
    .map((i) => ({ id: i.id, label: i.label, amount: -(i.value * i.rate), weekStart: i.workWeekStart ?? null }));
}

/** A custom line that the Company-benefit checkbox applies to. */
export function isDeductionLine(item: { label: string; value: number; rate: number; isWageIncludable: boolean }): boolean {
  return !item.isWageIncludable && item.value * item.rate < -0.0005 && !isPretaxInsurancePayLine(item.label);
}

export function checkDeductionsAgainstStateMin(input: {
  days: DeductionMinDay[];
  periodStart: string;
  periodEnd: string;
  weeklyOt: TechWeeklyOt[];
  /** Period-wide pay not tied to a week, spread by hours: salary match, holiday premium, trainee match. */
  extraPay: number;
  deductions: DeductionMinLine[];
}): DeductionMinResult {
  const { periodStart, periodEnd } = input;
  const days = input.days.filter((d) => d.date >= periodStart && d.date <= periodEnd && d.regular + d.overtime > 0.0005);
  const weekMap = new Map<string, DeductionMinWeek>();
  for (const d of days) {
    const weekStart = startOfWeekSunday(d.date);
    const w = weekMap.get(weekStart) ?? {
      weekStart,
      from: weekStart < periodStart ? periodStart : weekStart,
      to: addDaysISO(weekStart, 6) > periodEnd ? periodEnd : addDaysISO(weekStart, 6),
      states: [], hours: 0, pay: 0, floor: 0, deductions: 0, after: 0, rateAfter: 0, short: 0, maxDeduction: 0, lineIds: [], below: false,
    };
    const hours = d.regular + d.overtime;
    w.hours += hours;
    w.floor += hours * (stateMinWageOn(d.state ?? undefined, d.date) ?? FEDERAL_MIN_WAGE);
    if (d.state && !w.states.includes(d.state)) w.states.push(d.state);
    weekMap.set(weekStart, w);
  }
  const weeks = [...weekMap.values()].sort((a, b) => a.weekStart.localeCompare(b.weekStart));
  const totalHours = weeks.reduce((s, w) => s + w.hours, 0);
  const ot = new Map(input.weeklyOt.map((w) => [w.weekStart, w]));
  for (const w of weeks) {
    const o = ot.get(w.weekStart);
    const earned = (o ? o.straightPay + o.includablePay : 0) + (totalHours > 0 ? input.extraPay * (w.hours / totalHours) : 0);
    w.pay = Math.max(earned, w.floor);
  }

  const assignedWeek = new Map<string, string>();
  // Lines with a week first; a week with no hours here has no floor to check.
  for (const line of input.deductions) {
    if (!line.weekStart) continue;
    const w = weekMap.get(line.weekStart);
    if (!w) continue;
    w.deductions += line.amount;
    w.lineIds.push(line.id);
  }
  // Whole-period lines: each to the week with the least room left.
  for (const line of input.deductions) {
    if (line.weekStart || weeks.length === 0) continue;
    let pick = weeks[0];
    for (const w of weeks) if (w.pay - w.deductions - w.floor < pick.pay - pick.deductions - pick.floor) pick = w;
    pick.deductions += line.amount;
    pick.lineIds.push(line.id);
    assignedWeek.set(line.id, pick.weekStart);
  }

  const belowLineIds = new Set<string>();
  for (const w of weeks) {
    w.after = w.pay - w.deductions;
    w.rateAfter = w.hours > 0 ? w.after / w.hours : 0;
    w.maxDeduction = Math.max(w.pay - w.floor, 0);
    w.short = Math.max(w.floor - w.after, 0);
    w.below = w.short > 0.005;
    if (w.below) w.lineIds.forEach((id) => belowLineIds.add(id));
  }
  return { weeks, below: weeks.some((w) => w.below), belowLineIds, assignedWeek };
}

/** "Week of 11/23: $450.00 after deductions = $11.25/hr, min $15.00/hr. Short $150.00." — one line per week below. */
export function deductionMinSummary(result: DeductionMinResult): string {
  const md = (d: string) => `${d.slice(5, 7)}/${d.slice(8, 10)}`;
  const usd = (n: number) => `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  return result.weeks
    .filter((w) => w.below)
    .map((w) => `Week of ${md(w.from)}: ${usd(w.after)} after deductions = ${usd(w.rateAfter)}/hr for ${w.hours.toFixed(2)} hrs, below the minimum (${usd(w.hours > 0 ? w.floor / w.hours : 0)}/hr${w.states.length ? `, ${w.states.join(", ")}` : ""}). Short ${usd(w.short)}; max deduction that week ${usd(w.maxDeduction)}.`)
    .join("\n");
}
