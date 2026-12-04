import { describe, expect, it } from "vitest";
import {
  bucketFlashPayroll,
  buildFlashPayGroups,
  carIqEntryOn,
  carIqOnDate,
  flashTripsInMiles,
  flashAreaName,
  flashMileageAmount,
  flashPayrollKind,
  flashSpanKey,
  flashTicketBonus,
  flashTripCar,
  mergeFlashSheetRows,
  parseAmountCell,
  parseFlashBonusSheet,
  parseFlashMileageSheet,
  parsePeriodRange,
  payrollMatch,
  type FlashPayrollLine,
} from "./flashTechPay";

const TODAY = "2026-12-03";
const csv = (text: string) => text.trim().split("\n").map((l) => l.split(","));

describe("flashTicketBonus — tiers from the 11/21 pay period (weeks from 11/08)", () => {
  const wk = ["2026-11-08", "2026-11-14"] as const;
  it("pays nothing under 4 a day", () => {
    expect(flashTicketBonus(19, ...wk)).toMatchObject({ avg: 3.8, perTicket: 0, amount: 0 });
    expect(flashTicketBonus(0, ...wk)).toMatchObject({ perTicket: 0, amount: 0 });
  });
  it("4 – 4.9 a day pays $5 a ticket (exactly 4.0 counts)", () => {
    expect(flashTicketBonus(20, ...wk)).toMatchObject({ avg: 4, perTicket: 5, amount: 100 });
    expect(flashTicketBonus(22, ...wk)).toMatchObject({ avg: 4.4, perTicket: 5, amount: 110 });
    expect(flashTicketBonus(24, ...wk)).toMatchObject({ avg: 4.8, perTicket: 5, amount: 120 });
  });
  it("5 – 6.9 a day pays $10 a ticket", () => {
    expect(flashTicketBonus(25, ...wk)).toMatchObject({ avg: 5, perTicket: 10, amount: 250 });
    expect(flashTicketBonus(26, ...wk)).toMatchObject({ avg: 5.2, perTicket: 10, amount: 260 });
    expect(flashTicketBonus(34, ...wk)).toMatchObject({ avg: 6.8, perTicket: 10, amount: 340 });
  });
  it("7 or more a day pays $15 a ticket", () => {
    expect(flashTicketBonus(35, ...wk)).toMatchObject({ avg: 7, perTicket: 15, amount: 525 });
    expect(flashTicketBonus(40, ...wk)).toMatchObject({ avg: 8, perTicket: 15, amount: 600 });
  });
  it("weeks before 11/08 had no ticket bonus", () => {
    expect(flashTicketBonus(22, "2026-11-01", "2026-11-07")).toBeNull();
    expect(flashTicketBonus(28, "2026-09-27", "2026-10-03")).toBeNull();
  });
  it("a 2-week row averages over 10 days", () => {
    expect(flashTicketBonus(50, "2026-11-08", "2026-11-21")).toMatchObject({ avg: 5, perTicket: 10, amount: 500 });
  });
  it("no ticket count → no bonus figure", () => {
    expect(flashTicketBonus(null, ...wk)).toBeNull();
  });
});

describe("mileage", () => {
  it("miles × rate, to the cent (the sheet's own amounts)", () => {
    expect(flashMileageAmount(422.3, 0.2)).toBe(84.46);
    expect(flashMileageAmount(164.9, 0.5)).toBe(82.45);
    expect(flashMileageAmount(759.6, 0.5)).toBe(379.8);
    expect(flashMileageAmount(null, 0.2)).toBeNull();
  });
  it("Car IQ as of a date, from the effective-dated history", () => {
    const h = [
      { effectiveDate: "2026-09-01", hasCarIq: false },
      { effectiveDate: "2026-11-04", hasCarIq: true },
    ];
    expect(carIqOnDate(h, "2026-10-31")).toBe(false);
    expect(carIqOnDate(h, "2026-11-07")).toBe(true);
    expect(carIqOnDate(h, "2026-08-01")).toBeNull();
  });
  it("the Car IQ entry in effect (for 'since …')", () => {
    const h = [
      { effectiveDate: "2026-09-01", hasCarIq: false },
      { effectiveDate: "2026-11-04", hasCarIq: true },
    ];
    expect(carIqEntryOn(h, "2026-11-14")).toEqual({ effectiveDate: "2026-11-04", hasCarIq: true });
    expect(carIqEntryOn(h, "2026-08-01")).toBeNull();
  });
  it("drives home → branch in a week's miles", () => {
    expect(flashTripsInMiles(759.6, 379.8)).toBe(2);
    expect(flashTripsInMiles(397.6, 397.6)).toBe(1);
    expect(flashTripsInMiles(316.8, 320.1)).toBe(1);
    expect(flashTripsInMiles(null, 300)).toBeNull();
    expect(flashTripsInMiles(300, null)).toBeNull();
  });
  it("area codes", () => {
    expect(flashAreaName("SV")).toBe("Savannah");
    expect(flashAreaName("sv")).toBe("Savannah");
    expect(flashAreaName("st louis")).toBe("St. Louis");
    expect(flashAreaName("NV ct")).toBe("NV ct");
  });
});

describe("parsePeriodRange", () => {
  it("reads every way the sheet writes a week", () => {
    expect(parsePeriodRange("9/27–10/3/2026", TODAY)).toEqual({ start: "2026-09-27", end: "2026-10-03" });
    expect(parsePeriodRange("9/13–9/26/2026", TODAY)).toEqual({ start: "2026-09-13", end: "2026-09-26" });
    expect(parsePeriodRange("10/11/26 - 10/17/26", TODAY)).toEqual({ start: "2026-10-11", end: "2026-10-17" });
    expect(parsePeriodRange("10/11 - 10/17", TODAY)).toEqual({ start: "2026-10-11", end: "2026-10-17" });
    expect(parsePeriodRange("11/29-12/05", TODAY)).toEqual({ start: "2026-11-29", end: "2026-12-05" });
    expect(parsePeriodRange("Daily Ticket Average & Bonus – 11/29–12/05 12/05 PP", TODAY)).toEqual({ start: "2026-11-29", end: "2026-12-05" });
  });
  it("Dec → Jan crosses the year", () => {
    expect(parsePeriodRange("12/27-1/2", "2027-01-05")).toEqual({ start: "2026-12-27", end: "2027-01-02" });
  });
  it("no year and well in the future → last year's", () => {
    expect(parsePeriodRange("11/1-11/7", "2027-01-10")).toEqual({ start: "2026-11-01", end: "2026-11-07" });
  });
  it("not a range", () => {
    expect(parsePeriodRange("Mikkel Brown", TODAY)).toBeNull();
    expect(parsePeriodRange("2/30-3/4", TODAY)).toBeNull();
  });
  it("amount cells", () => {
    expect(parseAmountCell("$1,234.50")).toBe(1234.5);
    expect(parseAmountCell("-$81.54")).toBe(-81.54);
    expect(parseAmountCell("–")).toBeNull();
    expect(parseAmountCell("")).toBeNull();
    expect(parseAmountCell(0.2)).toBe(0.2);
  });
});

const MILEAGE_CSV = `
Source Period,Technician,Area,Miles,Rate / Mile,Mileage Amount,Days,Per Day,Tickets,Ticket Rate,Other Amount,,,,,,,
9/27–10/3/2026,Andre Riddle,,407,$0.50,$203.50,4,$20.00,7,$5.00,$115.00,,,,,,,
9/27–10/3/2026,Michael Taylor,,178,$0.50,$89.00,5,$20.00,28,$5.00,$240.00,,,,,Flash Tech Mileage Calculation,,
9/27–10/3/2026,Bryeshhawn buttler,,,$0.50,–,,,,,,,,,,No Car IQ,$0.05 per mile,Total miles × $0.05
10/11 - 10/17,Matt Simmons,kv,276.2,$0.50,$138.10,,,,,,,,,,,,
11/8-11/14,Mikkel Brown,NO,164.9,$0.50,$82.45,,,22,,,,,,,,,
11/29-12/05,Daven Hodge,NF,393.7,$0.20,$78.74,,,,,,,,,,,,
`;

const BONUS_CSV = `
Technician,Total Tickets,Average/Day,Daily Bonus Rate
Daily Ticket Average & Bonus – 11/08–11/14,11/21 PP,,
Mikkel Brown,22,4.4,$220
Matt Simmons,16,3.2,$0
Daily Ticket Average & Bonus – 11/29–12/05 12/05 PP,,,
Alexxis Henry,,,
`;

describe("reading the Google Sheet tabs", () => {
  it("FLASH TECH MILEAGE", () => {
    const p = parseFlashMileageSheet(csv(MILEAGE_CSV), TODAY)!;
    expect(p.kind).toBe("mileage");
    expect(p.unread).toEqual([]);
    expect(p.rows).toHaveLength(6);
    expect(p.rows[0]).toEqual({ name: "Andre Riddle", periodStart: "2026-09-27", periodEnd: "2026-10-03", area: null, miles: 407, rate: 0.5, days: 4, tickets: 7, allowance: 115 });
    expect(p.rows[2]).toMatchObject({ name: "Bryeshhawn buttler", miles: null, rate: 0.5 });
    expect(p.rows[3]).toMatchObject({ name: "Matt Simmons", periodStart: "2026-10-11", periodEnd: "2026-10-17", area: "kv", miles: 276.2 });
    expect(p.rows[4]).toMatchObject({ name: "Mikkel Brown", area: "NO", miles: 164.9, rate: 0.5, tickets: 22 });
  });
  it("FLASH TECH TICKET BONUS", () => {
    const p = parseFlashBonusSheet(csv(BONUS_CSV), TODAY)!;
    expect(p.kind).toBe("bonus");
    expect(p.rows).toEqual([
      { name: "Mikkel Brown", periodStart: "2026-11-08", periodEnd: "2026-11-14", area: null, miles: null, rate: null, days: null, tickets: 22, allowance: null },
      { name: "Matt Simmons", periodStart: "2026-11-08", periodEnd: "2026-11-14", area: null, miles: null, rate: null, days: null, tickets: 16, allowance: null },
      { name: "Alexxis Henry", periodStart: "2026-11-29", periodEnd: "2026-12-05", area: null, miles: null, rate: null, days: null, tickets: null, allowance: null },
    ]);
    expect(parseFlashMileageSheet(csv(BONUS_CSV), TODAY)).toBeNull();
    expect(parseFlashBonusSheet(csv(MILEAGE_CSV), TODAY)).toBeNull();
  });
  it("one row per person per week; the bonus tab's tickets win", () => {
    const merged = mergeFlashSheetRows([parseFlashBonusSheet(csv(BONUS_CSV), TODAY)!, parseFlashMileageSheet(csv(MILEAGE_CSV), TODAY)!]);
    const mikkel = merged.filter((r) => r.name === "Mikkel Brown");
    expect(mikkel).toHaveLength(1);
    expect(mikkel[0]).toMatchObject({ area: "NO", miles: 164.9, rate: 0.5, tickets: 22 });
    expect(merged.find((r) => r.name === "Matt Simmons" && r.periodStart === "2026-11-08")).toMatchObject({ tickets: 16, miles: null });
  });
});

const line = (profileId: string, label: string, value: number, rate: number, periodStart = "2026-11-08", periodEnd = "2026-11-21"): FlashPayrollLine => ({
  profileId,
  periodStart,
  periodEnd,
  label,
  value,
  rate,
  workWeekStart: null,
});

describe("payroll lines", () => {
  it("which lines count", () => {
    expect(flashPayrollKind("Week 1 Flash Tech Mileage CarIQ")).toBe("mileage");
    expect(flashPayrollKind("Flash Tech Mileage Reimbursement")).toBe("mileage");
    expect(flashPayrollKind("FT Mileage")).toBe("mileage");
    expect(flashPayrollKind("Week 2 FT Mileage")).toBe("mileage");
    expect(flashPayrollKind("Week 1 Flash Tech Ticket Bonus")).toBe("bonus");
    expect(flashPayrollKind("Week 2 Minor")).toBe("minor");
    expect(flashPayrollKind("Minor x")).toBeNull();
    expect(flashPayrollKind("Week 1 Mileage Compensation")).toBeNull();
    expect(flashPayrollKind("Mileage >200")).toBeNull();
  });
  it("Week N lines go to that week; amounts are value × rate", () => {
    const b = bucketFlashPayroll([
      line("alexxis", "Week 1 Flash Tech Mileage CarIQ", 316.8, 0.2),
      line("alexxis", "Week 2 Flash Tech Mileage CarIQ", 316.8, 0.2),
      line("alexxis", "Week 1 Flash Tech Ticket Bonus", 22, 10),
      line("alexxis", "Week 1 Minor", 22, 30),
      line("alexxis", "Week 2 Minor", 18, 30),
      line("alexxis", "Week 1 Mileage Compensation", 437, 0.2),
    ]);
    expect(b.get(flashSpanKey("alexxis", "2026-11-08", "2026-11-14"))).toEqual({ mileage: [63.36], bonus: [220], minor: [22] });
    expect(b.get(flashSpanKey("alexxis", "2026-11-15", "2026-11-21"))).toEqual({ mileage: [63.36], bonus: [], minor: [18] });
    expect(b.get(flashSpanKey("alexxis", "2026-11-08", "2026-11-21"))).toEqual({ mileage: [63.36, 63.36], bonus: [220], minor: [22, 18] });
  });
  it("lines without a week go to the period's weeks in order", () => {
    const b = bucketFlashPayroll([
      line("mt", "Flash Tech Mileage CarIQ", 178, 0.2, "2026-09-27", "2026-10-10"),
      line("mt", "Flash Tech Mileage CarIQ", 178, 0.2, "2026-09-27", "2026-10-10"),
      line("ar", "Flash Tech Mileage Reimbursement", 407, 0.5, "2026-09-27", "2026-10-10"),
    ]);
    expect(b.get(flashSpanKey("mt", "2026-09-27", "2026-10-03"))?.mileage).toEqual([35.6]);
    expect(b.get(flashSpanKey("mt", "2026-10-04", "2026-10-10"))?.mileage).toEqual([35.6]);
    expect(b.get(flashSpanKey("ar", "2026-09-27", "2026-10-03"))?.mileage).toEqual([203.5]);
    expect(b.get(flashSpanKey("ar", "2026-10-04", "2026-10-10"))).toBeUndefined();
  });
  it("match / differs / missing", () => {
    expect(payrollMatch(63.36, [63.36])).toBe("match");
    expect(payrollMatch(110, [220])).toBe("differs");
    expect(payrollMatch(78.3, [])).toBe("missing");
    expect(payrollMatch(0, [])).toBe("none");
    expect(payrollMatch(null, [])).toBe("none");
  });
});

describe("buildFlashPayGroups", () => {
  const ratesOn = () => ({ with: 0.2, without: 0.5 });
  const carIq = (id: string) => (id === "mikkel" ? false : true);
  const trips = [
    { id: "t1", profileId: "jordan", name: "Jordan Koetsier", origin: "Asheville", destination: "Norfolk", start: "2026-11-04", end: "2026-11-25" },
    { id: "t2", profileId: "matt", name: "Matt Simmons", origin: "Columbus", destination: "New Orleans", start: "2026-11-07", end: "2026-11-14" },
    { id: "t3", profileId: "matt", name: "Matt Simmons", origin: "New Orleans", destination: "Mobile", start: "2026-11-14", end: "2026-11-21" },
    { id: "t4", profileId: "mikkel", name: "Mikkel Brown", origin: "Jackson, MS", destination: "New Orleans", start: "2026-10-25", end: "2026-11-25" },
  ];
  const saved = [
    // typed for week 1 only — week 2 carries it (same trip)
    { id: "s1", profileId: "jordan", technicianName: "Jordan Koetsier", periodStart: "2026-11-08", periodEnd: "2026-11-14", area: "NF", miles: 391.5, mileageRate: null, tickets: null, days: null, allowance: null, notes: null },
    // imported earlier week, area code — carries by area to the trip's "New Orleans"
    { id: "s2", profileId: "mikkel", technicianName: "Mikkel Brown", periodStart: "2026-11-01", periodEnd: "2026-11-07", area: "NO", miles: 164.9, mileageRate: 0.5, tickets: null, days: null, allowance: null, notes: null },
  ];
  const payroll = bucketFlashPayroll([line("jordan", "Week 1 Minor", 26, 30), line("jordan", "Week 1 Flash Tech Ticket Bonus", 26, 10), line("mikkel", "Week 1 Minor", 22, 30)]);
  const groups = buildFlashPayGroups({ periodStart: "2026-11-08", periodEnd: "2026-11-21", trips, saved, payroll, carIq, ratesOn });

  it("two weeks, everyone on a trip listed", () => {
    expect(groups.map((g) => [g.start, g.end, g.week])).toEqual([
      ["2026-11-08", "2026-11-14", 1],
      ["2026-11-15", "2026-11-21", 2],
    ]);
    expect(groups[0].rows.map((r) => r.name)).toEqual(["Jordan Koetsier", "Matt Simmons", "Mikkel Brown"]);
  });
  it("fills area from the trip with the most days that week", () => {
    const matt1 = groups[0].rows.find((r) => r.name === "Matt Simmons")!;
    const matt2 = groups[1].rows.find((r) => r.name === "Matt Simmons")!;
    expect([matt1.area, matt1.areaAuto]).toEqual(["New Orleans", true]);
    expect(matt2.area).toBe("Mobile");
    expect(matt1.miles).toBeNull();
  });
  it("rate from Car IQ, tickets from payroll's Minor line, bonus on the new tiers", () => {
    const j1 = groups[0].rows.find((r) => r.name === "Jordan Koetsier")!;
    expect(j1).toMatchObject({ area: "NF", areaAuto: false, miles: 391.5, milesAuto: false, rate: 0.2, tickets: 26, ticketsAuto: true, mileage: 78.3 });
    expect(j1.bonus).toMatchObject({ perTicket: 10, amount: 260 });
    expect(j1.payrollBonus).toEqual([260]);
    expect(j1.payrollMileage).toEqual([]);
    const m1 = groups[0].rows.find((r) => r.name === "Mikkel Brown")!;
    expect(m1).toMatchObject({ rate: 0.5, tickets: 22 });
    expect(m1.bonus).toMatchObject({ perTicket: 5, amount: 110 });
  });
  it("carries miles from an earlier week on the same route (an imported area code counts)", () => {
    const j2 = groups[1].rows.find((r) => r.name === "Jordan Koetsier")!;
    expect([j2.miles, j2.milesAuto, j2.mileage]).toEqual([391.5, true, 78.3]);
    expect(j2.milesFrom).toEqual({ start: "2026-11-08", end: "2026-11-14" });
    const m1 = groups[0].rows.find((r) => r.name === "Mikkel Brown")!;
    expect([m1.miles, m1.milesAuto, m1.mileage]).toEqual([164.9, true, 82.45]);
    expect(m1.milesFrom).toEqual({ start: "2026-11-01", end: "2026-11-07" });
    const j1 = groups[0].rows.find((r) => r.name === "Jordan Koetsier")!;
    expect(j1.milesFrom).toBeNull(); // typed on the row
  });
  it("doesn't carry miles to another route — not to the next branch, not from another origin", () => {
    const knox = (id: string, start: string, end: string) => ({ id, profileId: "knox", name: "Jonathan Knox", origin: "Little Rock", destination: "St. Louis", start, end });
    const g = buildFlashPayGroups({
      periodStart: "2026-11-22",
      periodEnd: "2026-12-05",
      trips: [
        knox("k1", "2026-11-08", "2026-11-25"),
        knox("k2", "2026-11-29", "2026-12-12"),
        { id: "m1", profileId: "matt", name: "Matt Simmons", origin: "New Orleans", destination: "Mobile", start: "2026-11-14", end: "2026-11-21" },
        { id: "m2", profileId: "matt", name: "Matt Simmons", origin: "Mobile", destination: "Tallahassee", start: "2026-11-21", end: "2026-11-23" },
        { id: "m3", profileId: "matt", name: "Matt Simmons", origin: "Columbus", destination: "Mobile", start: "2026-11-29", end: "2026-12-10" },
      ],
      saved: [
        { id: "a", profileId: "knox", technicianName: "Jonathan Knox", periodStart: "2026-11-15", periodEnd: "2026-11-21", area: "STL", miles: 397.6, mileageRate: null, tickets: null, days: null, allowance: null, notes: null },
        { id: "b", profileId: "matt", technicianName: "Matt Simmons", periodStart: "2026-11-15", periodEnd: "2026-11-21", area: "MB", miles: 380.7, mileageRate: null, tickets: null, days: null, allowance: null, notes: null },
      ],
      payroll: new Map(),
      carIq,
      ratesOn,
    });
    const row = (w: number, n: string) => g[w].rows.find((r) => r.name === n)!;
    expect([row(0, "Jonathan Knox").miles, row(1, "Jonathan Knox").miles]).toEqual([397.6, 397.6]); // same route, later trip too
    expect([row(0, "Matt Simmons").area, row(0, "Matt Simmons").miles]).toEqual(["Tallahassee", null]);
    expect([row(1, "Matt Simmons").area, row(1, "Matt Simmons").miles]).toEqual(["Mobile", null]); // Columbus → Mobile ≠ New Orleans → Mobile
  });
  it("doesn't carry miles older than 4 weeks", () => {
    const trip = (id: string, start: string, end: string) => ({ id, profileId: "mt", name: "Michael Taylor", origin: "Raleigh", destination: "Richmond", start, end });
    const g = buildFlashPayGroups({
      periodStart: "2026-11-22",
      periodEnd: "2026-12-05",
      trips: [trip("old", "2026-09-27", "2026-10-03"), trip("new", "2026-11-22", "2026-11-25")],
      saved: [{ id: "a", profileId: "mt", technicianName: "Michael Taylor", periodStart: "2026-09-27", periodEnd: "2026-10-03", area: null, miles: 178, mileageRate: null, tickets: null, days: null, allowance: null, notes: null }],
      payroll: new Map(),
      carIq,
      ratesOn,
    });
    expect(g[0].rows[0].miles).toBeNull();
  });
  it("a saved 2-week row gets its own group", () => {
    const g = buildFlashPayGroups({
      periodStart: "2026-09-13",
      periodEnd: "2026-09-26",
      trips: [],
      saved: [{ id: "x", profileId: null, technicianName: "Justin alvarez", periodStart: "2026-09-13", periodEnd: "2026-09-26", area: null, miles: 315, mileageRate: 0.5, tickets: 43, days: 10, allowance: 415, notes: null }],
      payroll: new Map(),
      carIq,
      ratesOn,
    });
    expect(g.map((x) => x.week)).toEqual([1, null, 2]);
    // No account, so no Car IQ status — the 0.5 typed on the row isn't used.
    expect(g[1].rows[0]).toMatchObject({ name: "Justin alvarez", rate: null, carIq: null, mileage: null, allowance: 415, days: 10, bonus: null });
  });
  it("the rate comes only from Car IQ: a rate saved on the row is ignored", () => {
    const g = buildFlashPayGroups({
      periodStart: "2026-11-08",
      periodEnd: "2026-11-21",
      trips: [],
      saved: [
        { id: "j", profileId: "jordan", technicianName: "Jordan Koetsier", periodStart: "2026-11-08", periodEnd: "2026-11-14", area: "NF", miles: 100, mileageRate: 0.5, tickets: null, days: null, allowance: null, notes: null },
        { id: "m", profileId: "mikkel", technicianName: "Mikkel Brown", periodStart: "2026-11-08", periodEnd: "2026-11-14", area: "NO", miles: 100, mileageRate: 0.2, tickets: null, days: null, allowance: null, notes: null },
        { id: "n", profileId: "newbie", technicianName: "New Tech", periodStart: "2026-11-08", periodEnd: "2026-11-14", area: "NO", miles: 100, mileageRate: 0.2, tickets: null, days: null, allowance: null, notes: null },
      ],
      payroll: new Map(),
      carIq: (id) => (id === "newbie" ? null : id !== "mikkel"),
      ratesOn,
    });
    const row = (n: string) => g[0].rows.find((r) => r.name === n)!;
    expect(row("Jordan Koetsier")).toMatchObject({ carIq: true, rate: 0.2, mileage: 20 });
    expect(row("Mikkel Brown")).toMatchObject({ carIq: false, rate: 0.5, mileage: 50 });
    expect(row("New Tech")).toMatchObject({ carIq: null, rate: null, mileage: null }); // not set on the Car IQ page
  });
  it("uses the Car IQ status and the rates in effect on the week's last day", () => {
    const seen: string[] = [];
    const g = buildFlashPayGroups({
      periodStart: "2026-11-08",
      periodEnd: "2026-11-21",
      trips: [{ id: "t", profileId: "jordan", name: "Jordan Koetsier", origin: "Asheville", destination: "Norfolk", start: "2026-11-08", end: "2026-11-21" }],
      saved: [{ id: "s", profileId: "jordan", technicianName: "Jordan Koetsier", periodStart: "2026-11-08", periodEnd: "2026-11-14", area: "NF", miles: 100, mileageRate: null, tickets: null, days: null, allowance: null, notes: null }],
      payroll: new Map(),
      carIq: (_id, date) => {
        seen.push(date);
        return date < "2026-11-20"; // Car IQ removed 11/20
      },
      ratesOn: (date) => (date >= "2026-11-15" ? { with: 0.25, without: 0.55 } : { with: 0.2, without: 0.5 }), // new rates from 11/15
    });
    expect(seen).toEqual(["2026-11-14", "2026-11-21"]);
    expect([g[0].rows[0].rate, g[1].rows[0].rate]).toEqual([0.2, 0.55]);
  });
});

describe("flashTripCar — rental or not, from the trip's fields", () => {
  it("Rental Car naming a company, dates, a rate or a Car Rental expense = rental", () => {
    expect(flashTripCar({ rentalCar: "Enterprise" })).toMatchObject({ kind: "rental", company: "Enterprise" });
    expect(flashTripCar({ rentalCar: "Enterprise/ PENDING", carRentalNeeded: true })).toMatchObject({ kind: "rental", company: "Enterprise/ PENDING" });
    expect(flashTripCar({ rentalCar: "N/A", rentalRate: 542.28 })).toMatchObject({ kind: "rental", company: null, rate: 542.28 });
    expect(flashTripCar({ rentalStartDate: "2026-11-08", rentalEndDate: "2026-11-21" })).toMatchObject({ kind: "rental", start: "2026-11-08", end: "2026-11-21" });
    expect(flashTripCar({ rentalExpense: 186.62 })).toMatchObject({ kind: "rental", expense: 186.62 });
  });
  it("company car / vehicle", () => {
    expect(flashTripCar({ rentalCar: "COMPANY VEHICLE" }).kind).toBe("company");
    expect(flashTripCar({ rentalCar: "COMPANY CAR", carRentalNeeded: true }).kind).toBe("company");
  });
  it("needed but nothing booked; N/A, blank, $0 = own car", () => {
    expect(flashTripCar({ carRentalNeeded: true, rentalCar: "N/A", rentalRate: 0, rentalExpense: 0 }).kind).toBe("needed");
    expect(flashTripCar({ rentalCar: "N/A" }).kind).toBe("own");
    expect(flashTripCar({ rentalCar: "NA", rentalExpense: 0 }).kind).toBe("own");
    expect(flashTripCar({}).kind).toBe("own");
  });
});

describe("buildFlashPayGroups — car per week", () => {
  const rates = () => ({ with: 0.2, without: 0.5 });
  const trips = [
    { id: "a", profileId: "matt", name: "Matt Simmons", origin: "Columbus", destination: "New Orleans", start: "2026-11-07", end: "2026-11-14", car: flashTripCar({}) },
    { id: "b", profileId: "matt", name: "Matt Simmons", origin: "New Orleans", destination: "Mobile", start: "2026-11-14", end: "2026-11-21", car: flashTripCar({ rentalCar: "Enterprise" }) },
    { id: "c", profileId: "jeff", name: "Jeff Hale", origin: "Mobile", destination: "Norfolk", start: "2026-11-08", end: "2026-11-21", car: flashTripCar({ rentalCar: "COMPANY CAR" }) },
  ];
  const saved = [{ id: "s", profileId: "dan", technicianName: "Dan Ruiz", periodStart: "2026-11-08", periodEnd: "2026-11-14", area: "NO", miles: 10, mileageRate: null, tickets: null, days: null, allowance: null, notes: null }];
  const g = buildFlashPayGroups({ periodStart: "2026-11-08", periodEnd: "2026-11-21", trips, saved, payroll: new Map(), carIq: () => null, ratesOn: rates });
  const car = (w: number, name: string) => g[w].rows.find((r) => r.name === name)!.car;
  it("the most rental-like trip that week decides; every trip is listed", () => {
    expect(car(0, "Matt Simmons").kind).toBe("rental"); // own-car trip + rental trip starting 11/14
    expect(car(0, "Matt Simmons").trips.map((x) => x.trip.id)).toEqual(["a", "b"]);
    expect(car(1, "Matt Simmons").kind).toBe("rental");
    expect(car(0, "Jeff Hale").kind).toBe("company");
  });
  it("no trip that week → unknown", () => {
    expect(car(0, "Dan Ruiz")).toEqual({ kind: null, trips: [] });
  });
  it("a Car pick saved on the row (old Car dropdown) is ignored — the trip's stays", () => {
    const picked = [
      { ...saved[0], profileId: "matt", technicianName: "Matt Simmons", car: "own" as const },
      { ...saved[0], id: "s2", car: "rental" as const },
    ];
    const g2 = buildFlashPayGroups({ periodStart: "2026-11-08", periodEnd: "2026-11-21", trips, saved: picked, payroll: new Map(), carIq: () => null, ratesOn: rates });
    const row = (name: string) => g2[0].rows.find((r) => r.name === name)!.car;
    expect(row("Matt Simmons").kind).toBe("rental");
    expect(row("Dan Ruiz").kind).toBeNull();
  });
});
