/**
 * Flash Tech Pay (Accounting → Flash Tech → Flash Pay, migration 0496) —
 * the rules, the Google Sheet reader and the week rows. No database calls
 * here (that's src/lib/supabase/flashTechPay.ts), so it's all testable.
 *
 * Mileage: miles (the technician to the branch they're covering) × their
 * Car IQ rate, both from Accounting → Car IQ and never set on Flash Pay:
 * Has Car IQ / No Car IQ as of the week's last day (the Car IQ history, else
 * the current setting — same as Daily Mileage), priced at the rates in
 * effect that day (the dated rate changes, companySettings.ts's
 * carIqRatesOn). Not set on the Car IQ page = no rate.
 *
 * Ticket bonus (owner, 12-03): the week's tickets ÷ 5 is the average a day;
 * 4–4.9 pays $5 a ticket, 5–6.9 pays $10, 7 or more pays $15, under 4
 * nothing — every ticket that week at that rate. From the 11/21 pay period
 * (weeks from 11/08). Earlier weeks: $10 a ticket at 4 or more a day.
 *
 * Tracking only — Accounting still types the "Week N Flash Tech …" pay
 * lines on the Tech Activity Report; the page shows whether they're there.
 */
import { addDaysISO } from "@/lib/localDate";
import { nameMatchKey } from "@/lib/techNameMatch";

export const FLASH_BONUS_WORK_DAYS = 5;
/** The first week the ticket bonus was paid (payroll has no Flash Tech Ticket Bonus line before it); earlier weeks have none. */
export const FLASH_BONUS_STARTED = "2026-11-08";
/** Weeks starting on or after this use FLASH_BONUS_TIERS (the 11/21 pay period, 11/08–11/21, on); from FLASH_BONUS_STARTED until then, FLASH_BONUS_OLD_RULE. */
export const FLASH_BONUS_TIERS_FROM = "2026-11-08";
/** Highest first. minAvg = tickets a day (tickets ÷ 5). */
export const FLASH_BONUS_TIERS = [
  { minAvg: 7, perTicket: 15, label: "7 or more a day" },
  { minAvg: 5, perTicket: 10, label: "5 – 6.9 a day" },
  { minAvg: 4, perTicket: 5, label: "4 – 4.9 a day" },
] as const;
/** From FLASH_BONUS_STARTED until FLASH_BONUS_TIERS_FROM: $10 a ticket at 4 or more a day. */
export const FLASH_BONUS_OLD_RULE = { minAvg: 4, perTicket: 10 } as const;

export const round2 = (n: number) => Math.round(n * 100) / 100;

const DAY_MS = 86_400_000;
const dayNo = (iso: string) => Math.round(Date.parse(`${iso.slice(0, 10)}T00:00:00Z`) / DAY_MS);

/** Days the average is over: 5 for each week of the period (a 2-week sheet row counts 10). */
export function bonusWorkDays(periodStart: string, periodEnd: string): number {
  const days = dayNo(periodEnd) - dayNo(periodStart) + 1;
  return FLASH_BONUS_WORK_DAYS * Math.max(1, Math.round(days / 7));
}

export interface FlashBonus {
  /** Tickets a day, 1 decimal. */
  avg: number;
  perTicket: number;
  amount: number;
  /** True when the tiered rule applies (weeks from FLASH_BONUS_TIERS_FROM). */
  tiered: boolean;
}

/** null when there's no ticket count, or the week is before the bonus started. */
export function flashTicketBonus(tickets: number | null | undefined, periodStart: string, periodEnd: string): FlashBonus | null {
  if (tickets == null || !Number.isFinite(tickets)) return null;
  if (periodStart < FLASH_BONUS_STARTED) return null;
  const workDays = bonusWorkDays(periodStart, periodEnd);
  const tiered = periodStart >= FLASH_BONUS_TIERS_FROM;
  // Whole tickets against avg × days, so exactly 4.0 a day (20 tickets) isn't lost to floating point.
  const reaches = (minAvg: number) => tickets >= minAvg * workDays;
  let perTicket = 0;
  if (tiered) {
    for (const t of FLASH_BONUS_TIERS) {
      if (reaches(t.minAvg)) {
        perTicket = t.perTicket;
        break;
      }
    }
  } else if (reaches(FLASH_BONUS_OLD_RULE.minAvg)) {
    perTicket = FLASH_BONUS_OLD_RULE.perTicket;
  }
  return { avg: Math.round((tickets / workDays) * 10) / 10, perTicket, amount: round2(tickets * perTicket), tiered };
}

export function flashMileageAmount(miles: number | null | undefined, rate: number | null | undefined): number | null {
  if (miles == null || rate == null || !Number.isFinite(miles) || !Number.isFinite(rate)) return null;
  return round2(miles * rate);
}

/** The Car IQ history entry in effect on `date` (the latest on or before it). null = nothing on file by then. */
export function carIqEntryOn<T extends { effectiveDate: string; hasCarIq: boolean }>(history: readonly T[], date: string): T | null {
  let best: T | null = null;
  for (const h of history) {
    if (h.effectiveDate <= date && (!best || h.effectiveDate >= best.effectiveDate)) best = h;
  }
  return best;
}

/** Car IQ on/off as of `date` from an effective-dated history (carIqHistory.ts). null = nothing on file by then. */
export function carIqOnDate(history: readonly { effectiveDate: string; hasCarIq: boolean }[], date: string): boolean | null {
  return carIqEntryOn(history, date)?.hasCarIq ?? null;
}

/** How many home → branch drives a week's miles make (1 decimal), e.g. 759.6 over a 379.8 one-way = 2. */
export function flashTripsInMiles(miles: number | null | undefined, oneWay: number | null | undefined): number | null {
  if (miles == null || !oneWay || oneWay <= 0) return null;
  return Math.round((miles / oneWay) * 10) / 10;
}

// ── Areas: the sheet writes branch codes ("SV", "st louis"); trips use names ──

/** Sheet codes confirmed against the Flash Tech trips (and the branch codes already in use). */
export const FLASH_AREA_CODES: Record<string, string> = {
  AV: "Asheville",
  BM: "Birmingham",
  CT: "Chattanooga",
  MB: "Mobile",
  MG: "Montgomery",
  NF: "Norfolk",
  NO: "New Orleans",
  NV: "Nashville",
  RD: "Richmond",
  STL: "St. Louis",
  SV: "Savannah",
  TL: "Tallahassee",
};

/** The branch an area means ("sv" → Savannah, "st louis" → St. Louis); anything else as typed. */
export function flashAreaName(area: string | null | undefined): string {
  const a = String(area ?? "").trim();
  if (!a) return "";
  const code = FLASH_AREA_CODES[a.toUpperCase()];
  if (code) return code;
  if (/^st\.?\s*louis$/i.test(a)) return "St. Louis";
  return a;
}

const areaKey = (area: string | null | undefined) => flashAreaName(area).toLowerCase().replace(/[^a-z]/g, "");

// ── Sheet reading ──

/** "$1,234.50" → 1234.5, "-$81.54" → -81.54, "–" / "" → null. */
export function parseAmountCell(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  const s = String(v ?? "").trim();
  if (!s) return null;
  const neg = /^\(.*\)$/.test(s) || /^-/.test(s.replace(/\s/g, ""));
  const digits = s.replace(/[^0-9.]/g, "");
  if (!digits || !/\d/.test(digits)) return null;
  const n = Number(digits);
  if (!Number.isFinite(n)) return null;
  return neg ? -n : n;
}

const pad2 = (n: number) => String(n).padStart(2, "0");
const validIso = (y: number, m: number, d: number): string | null => {
  if (m < 1 || m > 12 || d < 1 || d > 31) return null;
  const iso = `${y}-${pad2(m)}-${pad2(d)}`;
  const t = new Date(`${iso}T00:00:00Z`);
  return t.getUTCMonth() + 1 === m && t.getUTCDate() === d ? iso : null;
};

/**
 * The first two m/d dates in `text`: "9/27–10/3/2026", "10/11/26 - 10/17/26",
 * "11/29-12/05", "Daily Ticket Average & Bonus – 11/08–11/14". A missing
 * year comes from the other date, else `today`'s year (a year back if that
 * would put it more than 60 days ahead of today).
 */
export function parsePeriodRange(text: string, today: string): { start: string; end: string } | null {
  const found = [...String(text ?? "").matchAll(/(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?/g)].slice(0, 2);
  if (found.length < 2) return null;
  const [a, b] = found.map((m) => ({ m: Number(m[1]), d: Number(m[2]), y: m[3] ? (m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3])) : null }));
  const crosses = a.m > b.m; // Dec → Jan
  let ya = a.y;
  let yb = b.y;
  if (ya == null && yb != null) ya = crosses ? yb - 1 : yb;
  if (yb == null && ya != null) yb = crosses ? ya + 1 : ya;
  if (ya == null || yb == null) {
    const y = Number(today.slice(0, 4));
    yb = y;
    ya = crosses ? y - 1 : y;
    const end = validIso(yb, b.m, b.d);
    if (end && dayNo(end) - dayNo(today) > 60) {
      ya -= 1;
      yb -= 1;
    }
  }
  const start = validIso(ya, a.m, a.d);
  const end = validIso(yb, b.m, b.d);
  if (!start || !end || end < start) return null;
  return { start, end };
}

export interface FlashSheetRow {
  name: string;
  periodStart: string;
  periodEnd: string;
  area: string | null;
  miles: number | null;
  rate: number | null;
  /** Old allowance weeks: days paid at the per-day rate. */
  days: number | null;
  tickets: number | null;
  /** Old allowance weeks: the sheet's Other Amount (days × per day + tickets × ticket rate). */
  allowance: number | null;
}

export interface FlashSheetParse {
  kind: "mileage" | "bonus";
  rows: FlashSheetRow[];
  /** Lines with a name that couldn't be read (shown, so nothing's lost silently). */
  unread: string[];
}

const cellText = (v: unknown) => String(v ?? "").trim();
const headKey = (v: unknown) => cellText(v).toLowerCase().replace(/\s+/g, " ");

/** The FLASH TECH MILEAGE tab: Source Period, Technician, Area, Miles, Rate / Mile, Mileage Amount, Days, Per Day, Tickets, Ticket Rate, Other Amount. */
export function parseFlashMileageSheet(grid: unknown[][], today: string): FlashSheetParse | null {
  const headerAt = grid.findIndex((r) => r.some((c) => headKey(c) === "technician") && r.some((c) => headKey(c) === "miles"));
  if (headerAt < 0) return null;
  const head = grid[headerAt].map(headKey);
  const col = (test: (h: string) => boolean) => head.findIndex(test);
  const cPeriod = col((h) => h.includes("period"));
  const cName = col((h) => h === "technician");
  const cArea = col((h) => h === "area");
  const cMiles = col((h) => h === "miles");
  const cRate = col((h) => h.includes("rate") && h.includes("mile"));
  const cDays = col((h) => h === "days");
  const cTickets = col((h) => h === "tickets");
  const cOther = col((h) => h.includes("other amount"));
  if (cPeriod < 0 || cName < 0) return null;
  const at = (r: unknown[], c: number) => (c >= 0 ? r[c] : undefined);
  const rows: FlashSheetRow[] = [];
  const unread: string[] = [];
  for (const r of grid.slice(headerAt + 1)) {
    const name = cellText(at(r, cName));
    if (!name) continue;
    const period = parsePeriodRange(cellText(at(r, cPeriod)), today);
    if (!period) {
      unread.push(`${cellText(at(r, cPeriod)) || "(no period)"} · ${name}`);
      continue;
    }
    const area = cellText(at(r, cArea)) || null;
    const days = parseAmountCell(at(r, cDays));
    const tickets = parseAmountCell(at(r, cTickets));
    rows.push({
      name,
      periodStart: period.start,
      periodEnd: period.end,
      area,
      miles: parseAmountCell(at(r, cMiles)),
      rate: parseAmountCell(at(r, cRate)),
      days: days == null ? null : Math.round(days),
      tickets: tickets == null ? null : Math.round(tickets),
      allowance: parseAmountCell(at(r, cOther)),
    });
  }
  return { kind: "mileage", rows, unread };
}

/** The FLASH TECH TICKET BONUS tab: a "Daily Ticket Average & Bonus – 11/08–11/14" line per week, then Technician, Total Tickets, … */
export function parseFlashBonusSheet(grid: unknown[][], today: string): FlashSheetParse | null {
  const isBonus = grid.some((r) => r.some((c) => /daily ticket average|total tickets/i.test(cellText(c))));
  if (!isBonus) return null;
  const rows: FlashSheetRow[] = [];
  const unread: string[] = [];
  let period: { start: string; end: string } | null = null;
  for (const r of grid) {
    const first = cellText(r[0]);
    if (!first) continue;
    if (/^technician$/i.test(first)) continue;
    const range = /\d{1,2}\/\d{1,2}/.test(first) ? parsePeriodRange(r.map(cellText).join(" "), today) : null;
    if (range) {
      period = range;
      continue;
    }
    if (!period) {
      unread.push(first);
      continue;
    }
    const tickets = parseAmountCell(r[1]);
    rows.push({ name: first, periodStart: period.start, periodEnd: period.end, area: null, miles: null, rate: null, days: null, tickets: tickets == null ? null : Math.round(tickets), allowance: null });
  }
  return { kind: "bonus", rows, unread };
}

/** One sheet (a CSV, or one tab of the workbook) — whichever of the two it is. */
export function parseFlashPaySheet(grid: unknown[][], today: string): FlashSheetParse | null {
  return parseFlashMileageSheet(grid, today) ?? parseFlashBonusSheet(grid, today);
}

/** Both tabs' rows as one row per person per period (the bonus tab's ticket count wins). */
export function mergeFlashSheetRows(parses: readonly FlashSheetParse[]): FlashSheetRow[] {
  const out = new Map<string, FlashSheetRow>();
  const ordered = [...parses].sort((a, b) => (a.kind === b.kind ? 0 : a.kind === "mileage" ? -1 : 1));
  for (const p of ordered) {
    for (const r of p.rows) {
      const key = `${nameMatchKey(r.name)}|${r.periodStart}|${r.periodEnd}`;
      const had = out.get(key);
      if (!had) {
        out.set(key, { ...r });
        continue;
      }
      out.set(key, {
        ...had,
        area: had.area ?? r.area,
        miles: had.miles ?? r.miles,
        rate: had.rate ?? r.rate,
        days: had.days ?? r.days,
        allowance: had.allowance ?? r.allowance,
        tickets: p.kind === "bonus" && r.tickets != null ? r.tickets : had.tickets ?? r.tickets,
      });
    }
  }
  return [...out.values()];
}

// ── Payroll lines (tech_custom_pay_items) — what's already on payroll ──

export interface FlashPayrollLine {
  profileId: string;
  periodStart: string;
  periodEnd: string;
  label: string;
  value: number;
  rate: number;
  workWeekStart: string | null;
}

export type FlashPayrollKind = "mileage" | "bonus" | "minor";

/** "Week 1 Flash Tech Mileage CarIQ" / "FT Mileage" → mileage, "Week 2 Flash Tech Ticket Bonus" → bonus, "Week 1 Minor" → minor (the week's ticket count). */
export function flashPayrollKind(label: string): FlashPayrollKind | null {
  const body = String(label ?? "").trim().replace(/^week\s*\d+\s*/i, "");
  if (/^minor$/i.test(body)) return "minor";
  if (!/flash/i.test(body) && !/^ft\b/i.test(body)) return null;
  if (/bonus/i.test(body)) return "bonus";
  if (/mile/i.test(body)) return "mileage";
  return null;
}

export interface FlashPayrollBucket {
  /** Amounts (value × rate) of each mileage line. */
  mileage: number[];
  bonus: number[];
  /** Ticket counts (the Minor lines' value). */
  minor: number[];
}

export const flashSpanKey = (profileId: string, start: string, end: string) => `${profileId}|${start}|${end}`;

/**
 * Sorts payroll lines into week buckets (and a whole-period bucket for each
 * pay period). "Week N …" → that week; else its work week; else — for
 * mileage / bonus typed once per week without "Week N" — the period's weeks
 * in order (first line week 1, second week 2). A Minor line with no week only
 * counts for the whole period.
 */
export function bucketFlashPayroll(lines: readonly FlashPayrollLine[]): Map<string, FlashPayrollBucket> {
  const out = new Map<string, FlashPayrollBucket>();
  const bucket = (key: string) => {
    let b = out.get(key);
    if (!b) out.set(key, (b = { mileage: [], bonus: [], minor: [] }));
    return b;
  };
  const value = (l: FlashPayrollLine, kind: FlashPayrollKind) => (kind === "minor" ? Number(l.value) || 0 : round2((Number(l.value) || 0) * (Number(l.rate) || 0)));
  const weekStarts = (l: FlashPayrollLine) => {
    const starts: string[] = [];
    for (let d = l.periodStart; d <= l.periodEnd; d = addDaysISO(d, 7)) starts.push(d);
    return starts;
  };
  const weekKey = (l: FlashPayrollLine, start: string) => {
    const end = addDaysISO(start, 6);
    return flashSpanKey(l.profileId, start, end > l.periodEnd ? l.periodEnd : end);
  };
  const unweeked = new Map<string, { line: FlashPayrollLine; kind: FlashPayrollKind }[]>();
  const taken = new Set<string>();
  for (const l of lines) {
    const kind = flashPayrollKind(l.label);
    if (!kind) continue;
    bucket(flashSpanKey(l.profileId, l.periodStart, l.periodEnd))[kind].push(value(l, kind));
    const n = /^\s*week\s*(\d+)/i.exec(l.label)?.[1];
    const start = n ? addDaysISO(l.periodStart, (Number(n) - 1) * 7) : l.workWeekStart && l.workWeekStart >= l.periodStart && l.workWeekStart <= l.periodEnd ? l.workWeekStart : null;
    if (start) {
      const key = weekKey(l, start);
      bucket(key)[kind].push(value(l, kind));
      taken.add(`${key}|${kind}`);
    } else if (kind !== "minor") {
      const k = `${l.profileId}|${l.periodStart}|${l.periodEnd}|${kind}`;
      unweeked.set(k, [...(unweeked.get(k) ?? []), { line: l, kind }]);
    }
  }
  for (const list of unweeked.values()) {
    const { line, kind } = list[0];
    const free = weekStarts(line).filter((s) => !taken.has(`${weekKey(line, s)}|${kind}`));
    const weeks = free.length ? free : weekStarts(line);
    list.forEach((x, i) => bucket(weekKey(x.line, weeks[Math.min(i, weeks.length - 1)]))[kind].push(value(x.line, kind)));
  }
  return out;
}

// ── The page's rows ──

export interface FlashPaySaved {
  id: string;
  profileId: string | null;
  technicianName: string;
  periodStart: string;
  periodEnd: string;
  area: string | null;
  miles: number | null;
  mileageRate: number | null;
  tickets: number | null;
  days: number | null;
  allowance: number | null;
  notes: string | null;
  /** The Car dropdown (migration 0497) — wins over what the trip says; null/undefined = the trip's. */
  car?: "rental" | "company" | "own" | null;
  /** Who last saved the row (typed or imported) and when. */
  updatedByName?: string | null;
  updatedAt?: string | null;
}

export interface FlashPayTrip {
  id: string;
  profileId: string | null;
  name: string;
  /** Where they came from (their branch) — with the destination, the route miles carry along. */
  origin: string;
  destination: string;
  start: string;
  end: string;
  /** What they drove on this trip (flashTripCar). */
  car?: FlashTripCar;
}

/**
 * rental: a rental is on the trip (a rental company other than N/A, rental
 *   dates, a rate, or a Car Rental expense with an amount).
 * needed: the trip says a rental is needed, but none of that is filled in.
 * company: Rental Car says Company car / vehicle.
 * own: nothing about a rental — their own car.
 */
export type FlashCarKind = "rental" | "needed" | "company" | "own";
export interface FlashTripCar {
  kind: FlashCarKind;
  /** The Rental Car field as typed ("Enterprise"), when it names one. */
  company: string | null;
  start: string | null;
  end: string | null;
  rate: number | null;
  /** The trip's Car Rental expense amount, when above 0. */
  expense: number | null;
}

export function flashTripCar(t: {
  carRentalNeeded?: boolean | null;
  rentalCar?: string | null;
  rentalStartDate?: string | null;
  rentalEndDate?: string | null;
  rentalRate?: number | null;
  /** The trip's transportation expense, when it's a Car Rental one. */
  rentalExpense?: number | null;
}): FlashTripCar {
  const typed = (t.rentalCar ?? "").trim();
  const none = !typed || /^(n\/?a|none|no|-+)$/i.test(typed);
  const rate = t.rentalRate != null && t.rentalRate > 0 ? t.rentalRate : null;
  const expense = t.rentalExpense != null && t.rentalExpense > 0 ? t.rentalExpense : null;
  const base = { company: none ? null : typed, start: t.rentalStartDate || null, end: t.rentalEndDate || null, rate, expense };
  if (/company/i.test(typed)) return { kind: "company", ...base };
  if (!none || base.start || rate != null || expense != null) return { kind: "rental", ...base };
  return { kind: t.carRentalNeeded ? "needed" : "own", ...base };
}

/**
 * What a person's Flash Tech trips that week say about the car (every trip
 * of theirs that week, the most rental-like one deciding) — shown under the
 * Car IQ status, never picked on Flash Pay. null = no trip that week.
 */
export interface FlashRowCar {
  kind: FlashCarKind | null;
  trips: { trip: FlashPayTrip; car: FlashTripCar }[];
}
const CAR_RANK: Record<FlashCarKind, number> = { own: 0, needed: 1, company: 2, rental: 3 };

export interface FlashPayRow {
  /** Person + period, stable across reloads. */
  key: string;
  saved: FlashPaySaved | null;
  profileId: string | null;
  name: string;
  periodStart: string;
  periodEnd: string;
  /** Listed because of a Flash Tech trip that week. */
  trip: FlashPayTrip | null;
  /** Rental or not, from their trips this week (information only). */
  car: FlashRowCar;
  area: string | null;
  areaAuto: boolean;
  miles: number | null;
  /** Miles carried from an earlier week on the same route (not typed for this week). */
  milesAuto: boolean;
  /** The week the carried miles came from. */
  milesFrom: { start: string; end: string } | null;
  /** The Car IQ rate for the week (the Car IQ page's status and rates); null when Car IQ isn't set. */
  rate: number | null;
  /** Has Car IQ / No Car IQ as of the week's last day; null = not set on the Car IQ page. */
  carIq: boolean | null;
  tickets: number | null;
  /** From payroll's "Week N Minor" line. */
  ticketsAuto: boolean;
  days: number | null;
  allowance: number | null;
  mileage: number | null;
  bonus: FlashBonus | null;
  payrollMileage: number[];
  payrollBonus: number[];
}

export interface FlashPayGroup {
  start: string;
  end: string;
  /** "Week 1" / "Week 2" for the pay period's weeks; null for any other span (e.g. a 2-week sheet row). */
  week: number | null;
  rows: FlashPayRow[];
}

/** Miles only carry from a week that ended within this many days — older figures aren't filled in. */
export const FLASH_MILES_CARRY_DAYS = 28;

export const flashPersonKey = (profileId: string | null, name: string) => (profileId ? `p:${profileId}` : `n:${nameMatchKey(name)}`);

/** The days of a trip that fall in [start, end]. */
const overlapDays = (t: { start: string; end: string }, start: string, end: string) => {
  const a = t.start > start ? t.start : start;
  const b = t.end < end ? t.end : end;
  return b < a ? 0 : dayNo(b) - dayNo(a) + 1;
};

/**
 * The pay period's rows, a group per week (plus any other saved span inside
 * it): everyone saved for that week, and everyone on a Flashtech trip that
 * week. The rate always comes from Car IQ (`carIq` status × `ratesOn` that
 * day — a rate saved on the row is ignored). A blank field is filled from the
 * trip (area), payroll's Minor line (tickets) and — for miles — the latest earlier week
 * on the same route (same origin and destination, e.g. Little Rock → St.
 * Louis on a later trip too); a different origin to the same branch is a
 * different distance, so it isn't carried. `saved` may include earlier
 * weeks — they're only used to carry miles.
 */
export function buildFlashPayGroups(args: {
  periodStart: string;
  periodEnd: string;
  trips: readonly FlashPayTrip[];
  saved: readonly FlashPaySaved[];
  payroll: ReadonlyMap<string, FlashPayrollBucket>;
  /** Has Car IQ on `date` (Car IQ page); null = not set. */
  carIq: (profileId: string, date: string) => boolean | null;
  /** The Car IQ rates in effect on `date` (Car IQ page's dated rate changes). */
  ratesOn: (date: string) => { with: number; without: number };
}): FlashPayGroup[] {
  const { periodStart, periodEnd, trips, saved, payroll, carIq, ratesOn } = args;
  const spans: { start: string; end: string; week: number | null }[] = [];
  for (let s = periodStart, n = 1; s <= periodEnd; s = addDaysISO(s, 7), n++) {
    const e = addDaysISO(s, 6);
    spans.push({ start: s, end: e > periodEnd ? periodEnd : e, week: n });
  }
  for (const r of saved) {
    if (r.periodStart < periodStart || r.periodEnd > periodEnd) continue;
    if (!spans.some((s) => s.start === r.periodStart && s.end === r.periodEnd)) spans.push({ start: r.periodStart, end: r.periodEnd, week: null });
  }
  spans.sort((a, b) => (a.start === b.start ? a.end.localeCompare(b.end) : a.start.localeCompare(b.start)));

  // The trip with the most days in [start, end] for a person.
  const bestTrip = (person: string, start: string, end: string): FlashPayTrip | null => {
    let best: { trip: FlashPayTrip; days: number } | null = null;
    for (const t of trips) {
      if (flashPersonKey(t.profileId, t.name) !== person) continue;
      const days = overlapDays(t, start, end);
      if (days > 0 && (!best || days > best.days || (days === best.days && t.start > best.trip.start))) best = { trip: t, days };
    }
    return best?.trip ?? null;
  };
  const routeKey = (t: FlashPayTrip) => `${areaKey(t.origin)}>${areaKey(t.destination)}`;
  // Saved rows with miles, newest first, with the route they were on — to carry miles forward.
  const withMiles = saved
    .filter((r) => r.miles != null)
    .sort((a, b) => b.periodStart.localeCompare(a.periodStart))
    .map((r) => {
      const person = flashPersonKey(r.profileId, r.technicianName);
      const trip = bestTrip(person, r.periodStart, r.periodEnd);
      return { r, person, route: trip ? routeKey(trip) : null, area: areaKey(r.area ?? trip?.destination) };
    });

  return spans.map((span) => {
    const people = new Map<string, { saved: FlashPaySaved | null; trip: FlashPayTrip | null; profileId: string | null; name: string }>();
    for (const r of saved) {
      if (r.periodStart !== span.start || r.periodEnd !== span.end) continue;
      people.set(flashPersonKey(r.profileId, r.technicianName), { saved: r, trip: null, profileId: r.profileId, name: r.technicianName });
    }
    if (span.week != null) {
      // Everyone on a trip this week, with the trip that has the most days in it.
      const onTrip = new Set(trips.filter((t) => overlapDays(t, span.start, span.end) > 0).map((t) => flashPersonKey(t.profileId, t.name)));
      for (const k of onTrip) {
        const trip = bestTrip(k, span.start, span.end)!;
        const had = people.get(k);
        if (had) had.trip = trip;
        else people.set(k, { saved: null, trip, profileId: trip.profileId, name: trip.name });
      }
    }
    const rows = [...people.entries()].map(([key, p]): FlashPayRow => {
      const s = p.saved;
      const area = s?.area ?? (p.trip ? p.trip.destination : null);
      let miles = s?.miles ?? null;
      let milesAuto = false;
      let milesFrom: { start: string; end: string } | null = null;
      if (miles == null && p.trip) {
        const person = flashPersonKey(p.profileId, p.name);
        const route = routeKey(p.trip);
        const want = areaKey(area);
        const notBefore = addDaysISO(span.start, -FLASH_MILES_CARRY_DAYS);
        const from = withMiles.find((x) => x.person === person && x.r.periodStart < span.start && x.r.periodEnd >= notBefore && x.route === route && (!want || x.area === want));
        if (from) {
          miles = from.r.miles;
          milesAuto = true;
          milesFrom = { start: from.r.periodStart, end: from.r.periodEnd };
        }
      }
      const car = p.profileId ? carIq(p.profileId, span.end) : null;
      const weekRates = ratesOn(span.end);
      const rate = car == null ? null : car ? weekRates.with : weekRates.without;
      const bucket = p.profileId ? payroll.get(flashSpanKey(p.profileId, span.start, span.end)) : undefined;
      const payrollTickets = bucket && bucket.minor.length ? bucket.minor.reduce((a, b) => a + b, 0) : null;
      const tickets = s?.tickets ?? payrollTickets;
      const carTrips = trips
        .filter((t) => flashPersonKey(t.profileId, t.name) === key && overlapDays(t, span.start, span.end) > 0)
        .sort((a, b) => a.start.localeCompare(b.start))
        .map((t) => ({ trip: t, car: t.car ?? flashTripCar({}) }));
      const carKind = carTrips.reduce<FlashCarKind | null>((k, x) => (k == null || CAR_RANK[x.car.kind] > CAR_RANK[k] ? x.car.kind : k), null);
      return {
        key: `${key}|${span.start}|${span.end}`,
        saved: s,
        profileId: p.profileId,
        name: p.name,
        periodStart: span.start,
        periodEnd: span.end,
        trip: p.trip,
        car: { kind: carKind, trips: carTrips },
        area,
        areaAuto: s?.area == null && area != null,
        miles,
        milesAuto,
        milesFrom,
        rate,
        carIq: car,
        tickets,
        ticketsAuto: s?.tickets == null && tickets != null,
        days: s?.days ?? null,
        allowance: s?.allowance ?? null,
        mileage: flashMileageAmount(miles, rate),
        bonus: flashTicketBonus(tickets, span.start, span.end),
        payrollMileage: bucket?.mileage ?? [],
        payrollBonus: bucket?.bonus ?? [],
      };
    });
    rows.sort((a, b) => a.name.localeCompare(b.name));
    return { start: span.start, end: span.end, week: span.week, rows };
  });
}

/** How an amount compares with what's on payroll. */
export function payrollMatch(amount: number | null, onPayroll: readonly number[]): "match" | "differs" | "missing" | "none" {
  const sum = round2(onPayroll.reduce((a, b) => a + b, 0));
  if (!amount) return onPayroll.length ? "differs" : "none";
  if (!onPayroll.length) return "missing";
  return Math.abs(sum - amount) < 0.01 ? "match" : "differs";
}
