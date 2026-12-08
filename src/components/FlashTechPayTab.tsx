/**
 * Accounting → Flash Tech → Flash Pay (migration 0496): each week's Flash
 * Tech mileage and ticket bonus, per technician, for one pay period —
 * replacing the FLASH TECH MILEAGE / FLASH TECH TICKET BONUS Google Sheet
 * tabs (which can be imported here).
 *
 * Everyone on a Flashtech trip that week is listed on their own; area comes
 * from the trip, the ticket count from payroll's "Week N Minor" line, and
 * miles carry over from an earlier week of the same trip — anything typed on
 * the row wins. Car (Has / No Car IQ) and Rate come only from Accounting →
 * Car IQ (the tech's status and the rates in effect that week) and can't be
 * changed here; the Car column links there. Rules: src/lib/flashTechPay.ts.
 *
 * Tracking only: Accounting still enters the pay lines on the Tech Activity
 * Report. The "On payroll" column shows whether they're there.
 */
import { Fragment, useEffect, useMemo, useState } from "react";
import { Link } from "@tanstack/react-router";
import { AlertTriangle, CheckCircle2, ChevronLeft, ChevronRight, Download, ExternalLink, Info, Loader2, RefreshCw, Route, Trash2, Upload } from "lucide-react";
import { toast } from "sonner";
import type { FlashTechTrip } from "@/lib/supabase/flashTechTrips";
import type { ProfileRow } from "@/lib/supabase/users";
import { AppModal } from "@/components/ui-kit/AppModal";
import {
  bucketFlashPayroll,
  buildFlashPayGroups,
  flashAreaName,
  flashTripsInMiles,
  FLASH_BONUS_STARTED,
  FLASH_BONUS_TIERS,
  FLASH_BONUS_TIERS_FROM,
  flashPersonKey,
  flashTripCar,
  mergeFlashSheetRows,
  parseFlashPaySheet,
  payrollMatch,
  round2,
  type FlashPayGroup,
  type FlashPayRow,
  type FlashPaySaved,
  type FlashPayTrip,
  type FlashPayrollLine,
  type FlashRowCar,
  type FlashTripCar,
  type FlashSheetParse,
} from "@/lib/flashTechPay";
import {
  deleteFlashTechPayRow,
  FLASH_PAY_MIGRATION_HINT,
  getFlashHomeAddress,
  getFlashPayrollLines,
  getFlashTechPayRows,
  importFlashTechPayRows,
  saveFlashTechPayRow,
  type FlashHomeAddress,
  type FlashPayFields,
} from "@/lib/supabase/flashTechPay";
import { normalizeLocationForRegionMatch } from "@/lib/locations";
import { carIqEntryEffectiveOn, getCompanyCarIqHistory, type CarIqHistoryEntry } from "@/lib/supabase/carIqHistory";
import { getCarIqFlags } from "@/lib/supabase/techDailyMileage";
import { carIqRatesOn, CAR_IQ_RATE_HISTORY_START, getCarIqMileageRateHistory, getCompanyMapProvider, type CarIqMileageRateEntry } from "@/lib/supabase/companySettings";
import { CAR_IQ_MILEAGE_RATE_WITH, CAR_IQ_MILEAGE_RATE_WITHOUT, paysAsTechnician } from "@/lib/roleLabels";
import { currentPayPeriod, listPayPeriods, type PayPeriod } from "@/lib/payPeriods";
import { addDaysISO, todayISO } from "@/lib/localDate";
import { matchTechnician } from "@/lib/dailyMileageImport";

const money = (n: number) => n.toLocaleString("en-US", { style: "currency", currency: "USD" });
const day = (iso: string) => new Date(`${iso}T00:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric" });
const span = (a: string, b: string) => `${day(a)} – ${day(b)}`;
const rateText = (r: number) => `$${r.toFixed(2)}`;
/** One trip's car, in words (the Car column's hover text and the Excel). */
const carText = (c: FlashTripCar) =>
  c.kind === "rental"
    ? ["Rental", c.company, c.start ? `${day(c.start)} – ${c.end ? day(c.end) : "?"}` : null, c.rate != null ? money(c.rate) : c.expense != null ? `${money(c.expense)} expense` : null]
        .filter(Boolean)
        .join(" · ")
    : c.kind === "needed"
      ? "Rental needed — none booked on the trip yet"
      : c.kind === "company"
        ? "Company car"
        : "Own car (no rental on the trip)";
const CAR_LABEL = { rental: "Rental", needed: "Rental needed", company: "Company car", own: "Own car" } as const;
/** A tech's Car IQ on a date, as the Car IQ page has it: the history entry in effect, else the current setting (no start date). */
interface CarIqInfo {
  has: boolean;
  /** The status's start date; null = set before start dates were tracked. */
  since: string | null;
}
type CarFilter = "all" | "has" | "no" | "unset";
const carIqKey = (has: boolean | null): Exclude<CarFilter, "all"> => (has == null ? "unset" : has ? "has" : "no");
const CAR_IQ_LABEL = { has: "Car IQ", no: "No Car IQ", unset: "Not set" } as const;
const CAR_IQ_TONE = {
  has: "border-emerald-400/40 bg-emerald-500/15 text-emerald-200 hover:bg-emerald-500/25",
  no: "border-white/15 bg-white/5 text-slate-200 hover:bg-white/10",
  unset: "border-amber-400/40 bg-amber-500/15 text-amber-200 hover:bg-amber-500/25",
} as const;
/** Accounting → Accounting Dashboard → Car IQ tab, where the status and rates are set. */
function CarIqPageLink({ className, title, children }: { className?: string; title?: string; children: React.ReactNode }) {
  return (
    <Link to="/m/$module/$submodule" params={{ module: "accounting", submodule: "accounting-dashboard" }} search={{ tab: "carIq" } as any} className={className} title={title}>
      {children}
    </Link>
  );
}
/** Miles of history loaded before the period, so miles can carry into it. */
const LOOKBACK_DAYS = 84;

interface Props {
  trips: FlashTechTrip[];
  users: ProfileRow[];
  canEdit: boolean;
  displayName: string | null;
}

export function FlashTechPayTab({ trips, users, canEdit, displayName }: Props) {
  const periods = useMemo(() => listPayPeriods(), []);
  const [period, setPeriod] = useState<PayPeriod>(() => currentPayPeriod());
  const [saved, setSaved] = useState<FlashPaySaved[]>([]);
  const [payrollLines, setPayrollLines] = useState<FlashPayrollLine[]>([]);
  const [carIqHistory, setCarIqHistory] = useState<CarIqHistoryEntry[]>([]);
  /** employee_info.hasCarIq — the Car IQ page's toggle, for a status set before start dates were tracked. */
  const [carIqFlags, setCarIqFlags] = useState<Map<string, boolean>>(() => new Map());
  /** The Car IQ page's dated rate changes. */
  const [rateHistory, setRateHistory] = useState<CarIqMileageRateEntry[]>([
    { effectiveDate: CAR_IQ_RATE_HISTORY_START, with: CAR_IQ_MILEAGE_RATE_WITH, without: CAR_IQ_MILEAGE_RATE_WITHOUT, changedByName: null, changedAt: null },
  ]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [breakdown, setBreakdown] = useState<{ row: FlashPayRow; label: string } | null>(null);
  const [carFilter, setCarFilter] = useState<CarFilter>("all");

  // Car IQ page data (read each time this tab opens, so a change made there shows here).
  useEffect(() => {
    getCompanyCarIqHistory().then(setCarIqHistory).catch(() => {});
    getCarIqFlags().then(setCarIqFlags).catch(() => {});
    getCarIqMileageRateHistory({ with: CAR_IQ_MILEAGE_RATE_WITH, without: CAR_IQ_MILEAGE_RATE_WITHOUT })
      .then(setRateHistory)
      .catch(() => {});
  }, [reload]);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setLoadError(null);
    Promise.all([getFlashTechPayRows(addDaysISO(period.start, -LOOKBACK_DAYS), period.end), getFlashPayrollLines(period.start, period.end)])
      .then(([rows, lines]) => {
        if (!alive) return;
        setSaved(rows);
        setPayrollLines(lines);
      })
      .catch((e: Error) => {
        if (!alive) return;
        setSaved([]);
        setLoadError(e.message);
        getFlashPayrollLines(period.start, period.end).then((l) => alive && setPayrollLines(l));
      })
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, [period.start, period.end, reload]);

  const flashTrips = useMemo<FlashPayTrip[]>(
    () =>
      trips
        .filter((t) => t.tripType === "Flashtech" && t.status !== "Cancelled")
        .map((t) => ({
          id: t.id,
          profileId: t.technicianProfileId,
          name: t.technicianName,
          origin: t.originLocation,
          destination: t.destinationLocation,
          start: t.startDate,
          end: t.endDate,
          car: flashTripCar({
            carRentalNeeded: t.carRentalNeeded,
            rentalCar: t.rentalCar,
            rentalStartDate: t.rentalStartDate,
            rentalEndDate: t.rentalEndDate,
            rentalRate: t.rentalRate,
            // The trip's transportation line is its Car Rental expense (unless recategorized, e.g. Travel).
            rentalExpense: t.transportationExpense && /rental/i.test(t.transportationExpense.category ?? "") ? t.transportationExpense.amount : null,
          }),
        })),
    [trips],
  );
  const carIqByProfile = useMemo(() => {
    const m = new Map<string, CarIqHistoryEntry[]>();
    for (const h of carIqHistory) m.set(h.profileId, [...(m.get(h.profileId) ?? []), h]);
    return m;
  }, [carIqHistory]);
  /** Same rule as Daily Mileage / payroll: the Car IQ history on that date, else the Car IQ page's current setting. */
  const carIqInfo = useMemo(
    () =>
      (profileId: string | null, date: string): CarIqInfo | null => {
        if (!profileId) return null;
        const entry = carIqEntryEffectiveOn(carIqByProfile.get(profileId) ?? [], profileId, date);
        if (entry) return { has: entry.hasCarIq, since: entry.effectiveDate };
        const flag = carIqFlags.get(profileId);
        return flag == null ? null : { has: flag, since: null };
      },
    [carIqByProfile, carIqFlags],
  );
  const ratesOn = useMemo(() => (date: string) => carIqRatesOn(rateHistory, date), [rateHistory]);
  const groups = useMemo(
    () =>
      buildFlashPayGroups({
        periodStart: period.start,
        periodEnd: period.end,
        trips: flashTrips,
        saved,
        payroll: bucketFlashPayroll(payrollLines),
        carIq: (id, date) => carIqInfo(id, date)?.has ?? null,
        ratesOn,
      }),
    [period, flashTrips, saved, payrollLines, carIqInfo, ratesOn],
  );
  const carCounts = useMemo(() => {
    const all = groups.flatMap((g) => g.rows);
    return { has: all.filter((r) => r.carIq === true).length, no: all.filter((r) => r.carIq === false).length, unset: all.filter((r) => r.carIq == null).length };
  }, [groups]);
  /** The weeks with only the rows the Car IQ filter keeps. */
  const shownGroups = useMemo(
    () => (carFilter === "all" ? groups : groups.map((g) => ({ ...g, rows: g.rows.filter((r) => carIqKey(r.carIq) === carFilter) }))),
    [groups, carFilter],
  );
  const periodRates = ratesOn(period.end);
  const technicians = useMemo(
    () =>
      users
        // Main role only: an extra technician role is often just system access.
        .filter((u) => u.is_active && paysAsTechnician(u.role))
        .map((u) => ({ id: u.id, name: u.display_name || u.email || "" }))
        .filter((u) => u.name)
        .sort((a, b) => a.name.localeCompare(b.name)),
    [users],
  );
  const payrollRead = payrollLines.length > 0;
  const migrationMissing = loadError === FLASH_PAY_MIGRATION_HINT;

  const stepPeriod = (dir: -1 | 1) => {
    const i = periods.findIndex((p) => p.start === period.start);
    const next = periods[i - dir];
    if (next) setPeriod(next);
  };

  const upsertLocal = (row: FlashPaySaved) =>
    setSaved((cur) => {
      const i = cur.findIndex((r) => r.id === row.id);
      if (i < 0) return [...cur, row];
      const next = cur.slice();
      next[i] = row;
      return next;
    });

  const save = async (row: Pick<FlashPayRow, "key" | "profileId" | "name" | "periodStart" | "periodEnd">, fields: FlashPayFields) => {
    setBusyKey(row.key);
    try {
      const out = await saveFlashTechPayRow({ profileId: row.profileId, technicianName: row.name, periodStart: row.periodStart, periodEnd: row.periodEnd }, fields, displayName);
      upsertLocal(out);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusyKey(null);
    }
  };

  const clearRow = async (row: FlashPayRow) => {
    if (!row.saved) return;
    if (!window.confirm(row.trip ? `Clear what was typed for ${row.name} this week? They stay listed (Flash trip) with the filled-in values.` : `Remove ${row.name} from this week?`)) return;
    setBusyKey(row.key);
    try {
      await deleteFlashTechPayRow(row.saved.id);
      setSaved((cur) => cur.filter((r) => r.id !== row.saved!.id));
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusyKey(null);
    }
  };

  const addPerson = (g: FlashPayGroup, profileId: string) => {
    const t = technicians.find((x) => x.id === profileId);
    if (!t) return;
    void save({ key: `${flashPersonKey(t.id, t.name)}|${g.start}|${g.end}`, profileId: t.id, name: t.name, periodStart: g.start, periodEnd: g.end }, {});
  };

  const exportExcel = async () => {
    const XLSX = await import("xlsx");
    const wb = XLSX.utils.book_new();
    const rows = shownGroups.flatMap((g) => g.rows.map((r) => ({ g, r })));
    const status = (s: ReturnType<typeof payrollMatch>, amts: number[]) =>
      !payrollRead ? "" : s === "match" ? "Yes" : s === "missing" ? "Not on payroll" : s === "differs" ? `${money(round2(amts.reduce((a, b) => a + b, 0)))} on payroll` : "";
    const tripCarCell = (c: FlashRowCar) =>
      c.kind == null
        ? ""
        : c.trips.length > 1 && new Set(c.trips.map((x) => x.car.kind)).size > 1
          ? c.trips.map((x) => `${day(x.trip.start)}–${day(x.trip.end)}: ${carText(x.car)}`).join("; ")
          : carText(c.trips[0].car);
    const carIqCell = (r: FlashPayRow) => {
      const info = carIqInfo(r.profileId, r.periodEnd);
      return info == null ? "Not set" : `${info.has ? "Has Car IQ" : "No Car IQ"}${info.since ? ` since ${info.since}` : ""}`;
    };
    const mileage = [
      ["Period", "Technician", "Car IQ", "Trip car", "Area", "Miles", "Rate / Mile", "Mileage Amount", "Days", "Tickets", "Other Amount", "On payroll"],
      ...rows.map(({ g, r }) => [
        span(g.start, g.end),
        r.name,
        carIqCell(r),
        tripCarCell(r.car),
        r.area ?? "",
        r.miles ?? "",
        r.rate ?? "",
        r.mileage ?? "",
        r.days ?? "",
        r.tickets ?? "",
        r.allowance ?? "",
        status(payrollMatch(r.mileage, r.payrollMileage), r.payrollMileage),
      ]),
    ];
    const bonus = [
      ["Week", "Technician", "Total Tickets", "Average/Day", "Bonus per Ticket", "Bonus", "On payroll"],
      ...rows
        .filter(({ r }) => r.bonus)
        .map(({ g, r }) => [span(g.start, g.end), r.name, r.tickets ?? "", r.bonus!.avg, r.bonus!.perTicket, r.bonus!.amount, status(payrollMatch(r.bonus!.amount, r.payrollBonus), r.payrollBonus)]),
    ];
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(mileage), "Flash Tech Mileage");
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(bonus), "Flash Tech Ticket Bonus");
    XLSX.writeFile(wb, `flash-tech-pay_${period.start}_to_${period.end}.xlsx`);
  };

  const periodTotals = shownGroups.reduce(
    (t, g) => {
      for (const r of g.rows) {
        t.mileage += r.mileage ?? 0;
        t.bonus += r.bonus?.amount ?? 0;
      }
      return t;
    },
    { mileage: 0, bonus: 0 },
  );

  return (
    <div className="space-y-4">
      <div className="panel p-3 flex flex-wrap items-center gap-2">
        <button type="button" className="btn px-2 py-1.5" onClick={() => stepPeriod(-1)} disabled={periods[periods.length - 1]?.start === period.start} aria-label="Earlier pay period">
          <ChevronLeft className="h-4 w-4" />
        </button>
        <select
          className="ui-select w-auto text-sm"
          value={period.start}
          onChange={(e) => {
            const p = periods.find((x) => x.start === e.target.value);
            if (p) setPeriod(p);
          }}
          aria-label="Pay period"
        >
          {periods.map((p) => (
            <option key={p.start} value={p.start}>
              Pay period {span(p.start, p.end)}
            </option>
          ))}
        </select>
        <button type="button" className="btn px-2 py-1.5" onClick={() => stepPeriod(1)} disabled={periods[0]?.start === period.start} aria-label="Later pay period">
          <ChevronRight className="h-4 w-4" />
        </button>
        <div className="text-sm text-slate-300 ml-1">
          Mileage <span className="font-semibold text-white tabular-nums">{money(round2(periodTotals.mileage))}</span> · Bonus{" "}
          <span className="font-semibold text-white tabular-nums">{money(round2(periodTotals.bonus))}</span>
          {carFilter !== "all" && <span className="text-slate-500"> ({CAR_IQ_LABEL[carFilter]} only)</span>}
        </div>
        <div className="inline-flex overflow-hidden rounded-md border border-white/10 text-xs" role="group" aria-label="Car IQ">
          {(["all", "has", "no", "unset"] as const)
            .filter((f) => f !== "unset" || carCounts.unset > 0 || carFilter === "unset")
            .map((f) => (
              <button
                key={f}
                type="button"
                aria-pressed={carFilter === f}
                onClick={() => setCarFilter(f)}
                title={f === "unset" ? "No Car IQ status on the Car IQ page — no rate until it's set there" : f === "all" ? undefined : `${CAR_IQ_LABEL[f]} that week, per the Car IQ page`}
                className={`px-2.5 py-1.5 ${carFilter === f ? "bg-blue-500/25 text-white" : f === "unset" ? "text-amber-300/80 hover:text-amber-200" : "text-slate-400 hover:text-white"}`}
              >
                {f === "all" ? "All" : `${CAR_IQ_LABEL[f]} (${carCounts[f]})`}
              </button>
            ))}
        </div>
        <div className="ml-auto flex gap-2">
          {canEdit && (
            <button type="button" className="btn text-sm inline-flex items-center gap-1.5" onClick={() => setImportOpen(true)} disabled={migrationMissing}>
              <Upload className="h-3.5 w-3.5" /> Import sheet
            </button>
          )}
          <button type="button" className="btn text-sm inline-flex items-center gap-1.5" onClick={() => void exportExcel()} disabled={loading}>
            <Download className="h-3.5 w-3.5" /> Excel
          </button>
        </div>
      </div>

      <div className="panel p-3 text-xs text-slate-400 flex gap-2">
        <Info className="h-4 w-4 shrink-0 text-slate-500 mt-0.5" />
        <div className="space-y-1">
          <p>
            <span className="text-slate-200">Mileage:</span> miles from the technician to the Flash branch × their Car IQ rate ({rateText(periodRates.with)} a mile with Car IQ,{" "}
            {rateText(periodRates.without)} without, this pay period). Car and Rate come from{" "}
            <CarIqPageLink className="text-sky-300 hover:text-sky-200 underline decoration-sky-300/40">Accounting → Car IQ</CarIqPageLink> — the technician's Has / No Car IQ
            status as of the week's last day and the rates in effect then — and can only be changed there.
          </p>
          <p>
            <span className="text-slate-200">Ticket bonus:</span> the week's tickets ÷ 5 = average a day;{" "}
            {FLASH_BONUS_TIERS.slice()
              .reverse()
              .map((t) => `${t.label} pays $${t.perTicket} a ticket`)
              .join(", ")}
            , under 4 nothing{FLASH_BONUS_TIERS_FROM <= FLASH_BONUS_STARTED ? "" : ` (weeks from ${day(FLASH_BONUS_TIERS_FROM)})`}. No bonus before the week of {day(FLASH_BONUS_STARTED)}.
          </p>
          <p>
            <span className="text-slate-200">Car:</span> Car IQ / No Car IQ / Not set, from the Car IQ page (click it to open that page). Under it, what the Flash Tech trip says
            about a rental (Rental, Rental needed, Company car) — information only; hover for the details.
          </p>
          <p>Gray values are filled in (trip, payroll's "Week N Minor", an earlier week); type over any of them. This page doesn't add anything to payroll.</p>
        </div>
      </div>

      {loadError && (
        <div className="panel p-3 text-sm text-amber-200 border-amber-500/30 bg-amber-500/10 flex items-start gap-2">
          <AlertTriangle className="h-4 w-4 mt-0.5 shrink-0" /> {loadError}
        </div>
      )}
      {!payrollRead && !loading && (
        <p className="text-xs text-slate-500">No Flash Tech or Minor pay lines on payroll for this pay period yet, so "On payroll" and the payroll ticket counts are blank.</p>
      )}

      {loading ? (
        <div className="py-10 text-center text-slate-400 text-sm">
          <Loader2 className="h-4 w-4 inline animate-spin mr-2" /> Loading…
        </div>
      ) : (
        shownGroups.map((g, i) => (
          <WeekTable
            key={`${g.start}|${g.end}`}
            group={g}
            listed={new Set(groups[i].rows.map((r) => r.profileId).filter((x): x is string => !!x))}
            hidden={groups[i].rows.length - g.rows.length}
            canEdit={canEdit && !migrationMissing}
            busyKey={busyKey}
            payrollRead={payrollRead}
            carIqInfo={carIqInfo}
            ratesOn={ratesOn}
            technicians={technicians}
            onSave={save}
            onClear={clearRow}
            onAdd={addPerson}
            onBreakdown={(row, label) => setBreakdown({ row, label })}
          />
        ))
      )}

      {importOpen && <ImportModal users={users} displayName={displayName} onClose={() => setImportOpen(false)} onDone={() => setReload((n) => n + 1)} />}
      {breakdown && (
        <MilesBreakdownModal
          row={breakdown.row}
          label={breakdown.label}
          canEdit={canEdit && !migrationMissing}
          carIq={carIqInfo(breakdown.row.profileId, breakdown.row.periodEnd)}
          payrollRead={payrollRead}
          onUse={async (miles) => {
            await save(breakdown.row, { miles });
            setBreakdown(null);
          }}
          onClose={() => setBreakdown(null)}
        />
      )}
    </div>
  );
}

function PayrollCell({ amount, onPayroll, payrollRead }: { amount: number | null; onPayroll: number[]; payrollRead: boolean }) {
  if (!payrollRead) return <span className="text-slate-600">—</span>;
  const s = payrollMatch(amount, onPayroll);
  const sum = round2(onPayroll.reduce((a, b) => a + b, 0));
  if (s === "match")
    return (
      <span className="inline-flex items-center gap-1 text-emerald-300">
        <CheckCircle2 className="h-3.5 w-3.5" /> On payroll
      </span>
    );
  if (s === "missing") return <span className="text-red-300">Not on payroll</span>;
  if (s === "differs") return <span className="text-amber-300">{money(sum)} on payroll</span>;
  return <span className="text-slate-600">—</span>;
}

/**
 * The Car column: the technician's Car IQ status that week, straight from
 * the Car IQ page (a link there — it can't be changed on Flash Pay). Under
 * it, what the Flash Tech trip says about a rental, as information.
 */
function CarIqCell({ info, car, weekEnd }: { info: CarIqInfo | null; car: FlashRowCar; weekEnd: string }) {
  const key = carIqKey(info?.has ?? null);
  const status =
    info == null
      ? `No Car IQ status on the Car IQ page as of ${longDay(weekEnd)} — set it there to price the mileage.`
      : `${info.has ? "Has Car IQ" : "No Car IQ"} ${info.since ? `since ${longDay(info.since)}` : "(set before start dates were tracked)"} — Car IQ page.`;
  const tripLines = car.trips.map((x) => `${day(x.trip.start)} – ${day(x.trip.end)} · ${x.trip.destination}: ${carText(x.car)}`);
  const title = [status, "Click to open the Car IQ page.", ...(tripLines.length ? ["", "Flash Tech trip:", ...tripLines] : [])].join("\n");
  const main = car.trips.find((x) => x.car.kind === car.kind)?.car ?? null;
  const sub =
    car.kind && car.kind !== "own"
      ? [CAR_LABEL[car.kind], car.kind === "rental" && main ? main.company : null, new Set(car.trips.map((x) => x.car.kind)).size > 1 ? "part of the week" : null].filter(Boolean).join(" · ")
      : null;
  return (
    <div className="whitespace-nowrap">
      <CarIqPageLink title={title} className={`inline-block rounded border px-1.5 py-0.5 text-[11px] font-semibold ${CAR_IQ_TONE[key]}`}>
        {CAR_IQ_LABEL[key]}
      </CarIqPageLink>
      {sub && (
        <div className="text-[11px] text-slate-500" title={tripLines.join("\n")}>
          {sub}
        </div>
      )}
    </div>
  );
}

function WeekTable({
  group,
  listed,
  hidden,
  canEdit,
  busyKey,
  payrollRead,
  carIqInfo,
  ratesOn,
  technicians,
  onSave,
  onClear,
  onAdd,
  onBreakdown,
}: {
  group: FlashPayGroup;
  /** Everyone on the week (before the Car IQ filter), so they aren't offered under + Add technician. */
  listed: Set<string>;
  /** Rows the Car IQ filter hides this week. */
  hidden: number;
  canEdit: boolean;
  busyKey: string | null;
  payrollRead: boolean;
  carIqInfo: (profileId: string | null, date: string) => CarIqInfo | null;
  ratesOn: (date: string) => { with: number; without: number };
  technicians: { id: string; name: string }[];
  onSave: (row: FlashPayRow, fields: FlashPayFields) => Promise<void>;
  onClear: (row: FlashPayRow) => Promise<void>;
  onAdd: (g: FlashPayGroup, profileId: string) => void;
  onBreakdown: (row: FlashPayRow, label: string) => void;
}) {
  const weekLabel = `${group.week ? `Week ${group.week} · ` : ""}${span(group.start, group.end)}`;
  const showOld = group.rows.some((r) => r.allowance != null || r.days != null);
  const totals = group.rows.reduce((t, r) => ({ mileage: t.mileage + (r.mileage ?? 0), bonus: t.bonus + (r.bonus?.amount ?? 0), allowance: t.allowance + (r.allowance ?? 0) }), { mileage: 0, bonus: 0, allowance: 0 });
  const num = (v: string) => (v.trim() === "" ? null : Number(v.replace(/[$,\s]/g, "")));
  const auto = (on: boolean) => (on ? "text-slate-500" : "text-white");

  return (
    <div className="panel p-0 overflow-hidden">
      <div className="px-4 py-2.5 border-b border-white/10 flex flex-wrap items-center gap-x-3 gap-y-1">
        <h3 className="text-sm font-semibold text-white">
          {group.week ? `Week ${group.week} · ` : ""}
          {span(group.start, group.end)}
        </h3>
        <span className="text-xs text-slate-400">
          {group.rows.length} technician{group.rows.length === 1 ? "" : "s"} · Mileage {money(round2(totals.mileage))} · Bonus {money(round2(totals.bonus))}
          {showOld ? ` · Old allowance ${money(round2(totals.allowance))}` : ""}
          {hidden > 0 ? ` · ${hidden} hidden by the Car IQ filter` : ""}
        </span>
        {canEdit && (
          <select className="ui-select w-auto text-xs py-1 ml-auto" value="" onChange={(e) => e.target.value && onAdd(group, e.target.value)} aria-label="Add a technician to this week">
            <option value="">+ Add technician…</option>
            {technicians
              .filter((t) => !listed.has(t.id))
              .map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
          </select>
        )}
      </div>
      {group.rows.length === 0 ? (
        <div className="px-4 py-6 text-sm text-slate-500">{hidden > 0 ? "Nobody this week matches the Car IQ filter." : "Nobody on a Flash Tech trip this week."}</div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-white/[0.03] text-[11px] uppercase tracking-wide text-slate-400">
              <tr>
                <th className="text-left font-medium px-3 py-2">Technician</th>
                <th className="text-left font-medium px-2 py-2" title="Car IQ status from Accounting → Car IQ (as of the week's last day); under it, the Flash Tech trip's rental">Car</th>
                <th className="text-left font-medium px-2 py-2">Area</th>
                <th className="text-right font-medium px-2 py-2">Miles</th>
                <th className="text-left font-medium px-2 py-2" title="The Car IQ rate in effect that week (Accounting → Car IQ) — not set here">Rate</th>
                <th className="text-right font-medium px-2 py-2">Mileage</th>
                <th className="text-left font-medium px-2 py-2">On payroll</th>
                <th className="text-right font-medium px-2 py-2">Tickets</th>
                <th className="text-right font-medium px-2 py-2">Avg/day</th>
                <th className="text-right font-medium px-2 py-2">Bonus</th>
                <th className="text-left font-medium px-2 py-2">On payroll</th>
                {showOld && <th className="text-right font-medium px-2 py-2" title="Old Flash Tech allowance: days × per day + tickets × ticket rate (imported weeks)">Days / Allowance</th>}
                {canEdit && <th className="px-2 py-2" />}
              </tr>
            </thead>
            <tbody className="divide-y divide-white/5">
              {group.rows.map((r) => {
                const busy = busyKey === r.key;
                const info = carIqInfo(r.profileId, r.periodEnd);
                const weekRates = ratesOn(r.periodEnd);
                const rateTitle = `Car IQ rates in effect ${day(r.periodEnd)}: ${rateText(weekRates.with)} with Car IQ, ${rateText(weekRates.without)} without — set on the Car IQ page.`;
                return (
                  // Inputs use defaultValue: the key changes when a shown value does, so they pick it up.
                  <tr key={`${r.key}|${r.saved?.id ?? "-"}|${r.miles ?? ""}|${r.tickets ?? ""}|${r.area ?? ""}`} className={busy ? "opacity-60" : ""}>
                    <td className="px-3 py-1.5 whitespace-nowrap">
                      <div className="text-white">{r.name}</div>
                      <div className="text-[11px] text-slate-500">
                        {r.trip ? `Flash trip ${day(r.trip.start)} – ${day(r.trip.end)}` : r.profileId ? "Added by hand" : "Sheet name — no account"}
                      </div>
                    </td>
                    <td className="px-2 py-1.5">
                      <CarIqCell info={info} car={r.car} weekEnd={r.periodEnd} />
                    </td>
                    <td className="px-2 py-1.5">
                      {canEdit ? (
                        <input
                          className={`glass-input text-sm py-1 w-32 ${auto(r.areaAuto)}`}
                          defaultValue={r.area ?? ""}
                          placeholder="Area"
                          onBlur={(e) => {
                            const v = e.target.value.trim();
                            if (v === (r.area ?? "")) return;
                            void onSave(r, { area: v || null });
                          }}
                        />
                      ) : (
                        <span className={auto(r.areaAuto)}>{r.area ?? "—"}</span>
                      )}
                    </td>
                    <td className="px-2 py-1.5 text-right whitespace-nowrap">
                      {canEdit ? (
                        <input
                          className={`glass-input text-sm py-1 w-24 text-right tabular-nums ${auto(r.milesAuto)}`}
                          inputMode="decimal"
                          defaultValue={r.miles ?? ""}
                          placeholder="Miles"
                          title={r.milesAuto ? "Carried from an earlier week on the same route — type to change" : undefined}
                          onBlur={(e) => {
                            const v = num(e.target.value);
                            if (v != null && (!Number.isFinite(v) || v < 0)) {
                              toast.error("Miles must be a number.");
                              return;
                            }
                            if (v === r.miles) return;
                            void onSave(r, { miles: v });
                          }}
                        />
                      ) : (
                        <span className={`tabular-nums ${auto(r.milesAuto)}`}>{r.miles ?? "—"}</span>
                      )}
                      <button
                        type="button"
                        className="ml-1 align-middle text-slate-500 hover:text-sky-300"
                        onClick={() => onBreakdown(r, weekLabel)}
                        title="Miles breakdown: home → Flash branch"
                        aria-label={`Miles breakdown for ${r.name}`}
                      >
                        <Route className="h-3.5 w-3.5" />
                      </button>
                    </td>
                    <td className="px-2 py-1.5 whitespace-nowrap" title={rateTitle}>
                      {r.rate != null ? (
                        <span className="tabular-nums text-slate-200">{rateText(r.rate)}</span>
                      ) : (
                        <CarIqPageLink className="text-xs text-amber-300 hover:text-amber-200 underline decoration-amber-300/40" title="No Car IQ status — set it on the Car IQ page">
                          Set Car IQ
                        </CarIqPageLink>
                      )}
                    </td>
                    <td className="px-2 py-1.5 text-right tabular-nums text-white">{r.mileage != null ? money(r.mileage) : "—"}</td>
                    <td className="px-2 py-1.5 text-xs whitespace-nowrap">
                      <PayrollCell amount={r.mileage} onPayroll={r.payrollMileage} payrollRead={payrollRead} />
                    </td>
                    <td className="px-2 py-1.5 text-right">
                      {canEdit ? (
                        <input
                          className={`glass-input text-sm py-1 w-20 text-right tabular-nums ${auto(r.ticketsAuto)}`}
                          inputMode="numeric"
                          defaultValue={r.tickets ?? ""}
                          placeholder="—"
                          title={r.ticketsAuto ? "From payroll's Minor line — type to change" : undefined}
                          onBlur={(e) => {
                            const v = num(e.target.value);
                            if (v != null && (!Number.isInteger(v) || v < 0)) {
                              toast.error("Tickets must be a whole number.");
                              return;
                            }
                            if (v === r.tickets) return;
                            void onSave(r, { tickets: v });
                          }}
                        />
                      ) : (
                        <span className={`tabular-nums ${auto(r.ticketsAuto)}`}>{r.tickets ?? "—"}</span>
                      )}
                    </td>
                    <td className="px-2 py-1.5 text-right tabular-nums text-slate-300">{r.bonus ? r.bonus.avg.toFixed(1) : "—"}</td>
                    <td className="px-2 py-1.5 text-right tabular-nums text-white whitespace-nowrap" title={r.bonus ? `${r.tickets} × $${r.bonus.perTicket}` : undefined}>
                      {r.bonus ? (
                        <Fragment>
                          {money(r.bonus.amount)}
                          {r.bonus.perTicket > 0 && <span className="text-[11px] text-slate-500"> (${r.bonus.perTicket}/ticket)</span>}
                        </Fragment>
                      ) : (
                        "—"
                      )}
                    </td>
                    <td className="px-2 py-1.5 text-xs whitespace-nowrap">
                      <PayrollCell amount={r.bonus?.amount ?? null} onPayroll={r.payrollBonus} payrollRead={payrollRead} />
                    </td>
                    {showOld && (
                      <td className="px-2 py-1.5 text-right tabular-nums text-slate-300 whitespace-nowrap">
                        {r.days ?? "—"} / {r.allowance != null ? money(r.allowance) : "—"}
                      </td>
                    )}
                    {canEdit && (
                      <td className="px-2 py-1.5 text-right">
                        {busy ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin text-slate-400 inline" />
                        ) : r.saved ? (
                          <button type="button" className="text-slate-500 hover:text-red-300" onClick={() => void onClear(r)} title={r.trip ? "Clear what was typed" : "Remove from this week"}>
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        ) : null}
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

const longDay = (iso: string) => new Date(`${iso.slice(0, 10)}T00:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });

function BreakdownLine({ label, value, note, strong }: { label: string; value: React.ReactNode; note?: React.ReactNode; strong?: boolean }) {
  return (
    <div className="flex items-start justify-between gap-3 px-3 py-2">
      <div className="min-w-0">
        <div className="text-slate-300">{label}</div>
        {note && <div className="text-[11px] text-slate-500">{note}</div>}
      </div>
      <div className={`shrink-0 text-right tabular-nums ${strong ? "font-semibold text-white" : "text-slate-100"}`}>{value}</div>
    </div>
  );
}

/**
 * Where a week's Flash miles come from: the technician's home (Employee
 * Info address) → the Flash branch, the one-way driving distance (the same
 * office-to-address calculator as ticket mileage, mapEngine.ts — loaded
 * only when this opens), and how the row's miles compare (one drive or
 * two that week). "Use" puts the distance (× 1 or × 2) on the row.
 */
function MilesBreakdownModal({
  row,
  label,
  canEdit,
  carIq,
  payrollRead,
  onUse,
  onClose,
}: {
  row: FlashPayRow;
  label: string;
  canEdit: boolean;
  carIq: CarIqInfo | null;
  payrollRead: boolean;
  onUse: (miles: number) => Promise<void>;
  onClose: () => void;
}) {
  const branchName = flashAreaName(row.area) || row.trip?.destination || "";
  const [home, setHome] = useState<FlashHomeAddress | null | undefined>(undefined);
  const [branch, setBranch] = useState<{ location: string; line: string } | null | undefined>(undefined);
  const [oneWay, setOneWay] = useState<number | null>(null);
  const [calc, setCalc] = useState<"idle" | "running" | "failed">("idle");
  const [using, setUsing] = useState(false);

  useEffect(() => {
    let alive = true;
    Promise.all([row.profileId ? getFlashHomeAddress(row.profileId) : Promise.resolve(null), import("@/lib/zipCoverage")])
      .then(([h, { LOCATIONS_DATA }]) => {
        if (!alive) return;
        const want = normalizeLocationForRegionMatch(branchName).toLowerCase();
        const loc = want ? LOCATIONS_DATA.find((l) => normalizeLocationForRegionMatch(l.location).toLowerCase() === want) : undefined;
        setHome(h);
        setBranch(
          loc
            ? { location: loc.location, line: [loc.address1, loc.address2, [loc.city, [loc.state, loc.zipCode].filter(Boolean).join(" ")].filter(Boolean).join(", ")].filter(Boolean).join(", ") }
            : null,
        );
      })
      .catch(() => {
        if (!alive) return;
        setHome(null);
        setBranch(null);
      });
    return () => {
      alive = false;
    };
  }, [row.profileId, branchName]);

  const calculate = async () => {
    if (!home?.line || !branch) return;
    setCalc("running");
    try {
      const { computeOfficeDistanceMiles } = await import("@/lib/mapEngine");
      // Most people's whole address is typed into Address 1 ("… , 27610") with City / ZIP blank —
      // split the ending ZIP off so the lookup has it as a field (and a fallback) too.
      const trailingZip = /(\d{5})(?:-\d{4})?\s*$/.exec(home.address1)?.[1] ?? "";
      const zip = home.zip || trailingZip;
      const street = home.zip || !trailingZip ? home.address1 : home.address1.replace(/[,\s]*\d{5}(?:-\d{4})?\s*$/, "");
      const miles = await computeOfficeDistanceMiles(
        { location: branch.location, address: [street, home.address2].filter(Boolean).join(" "), city: home.city, state: home.state, zip },
        await getCompanyMapProvider(),
      );
      if (miles == null || !Number.isFinite(miles)) {
        setCalc("failed");
        return;
      }
      setOneWay(Math.round(miles * 10) / 10);
      setCalc("idle");
    } catch {
      setCalc("failed");
    }
  };
  // Work the distance out as soon as both addresses are in (once; Recalculate for again).
  useEffect(() => {
    if (home?.line && branch && oneWay == null && calc === "idle") void calculate();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [home, branch]);

  const use = async (miles: number) => {
    setUsing(true);
    try {
      await onUse(miles);
    } finally {
      setUsing(false);
    }
  };

  const trips = flashTripsInMiles(row.miles, oneWay);
  const milesNote =
    row.saved?.miles != null
      ? `Typed or imported${row.saved.updatedByName ? ` by ${row.saved.updatedByName}` : ""}${row.saved.updatedAt ? ` on ${longDay(row.saved.updatedAt)}` : ""}`
      : row.milesFrom
        ? `Carried from the week of ${span(row.milesFrom.start, row.milesFrom.end)} (same route)`
        : "Not set yet";
  const rateNote = carIq
    ? `Car IQ page: ${carIq.has ? "Has Car IQ" : "No Car IQ"}${carIq.since ? ` since ${longDay(carIq.since)}` : ""}`
    : "No Car IQ status on the Car IQ page — set it there";
  const mapsUrl =
    home?.line && branch ? `https://www.google.com/maps/dir/?api=1&origin=${encodeURIComponent(home.line)}&destination=${encodeURIComponent(branch.line)}&travelmode=driving` : null;
  const twice = oneWay != null ? Math.round(oneWay * 20) / 10 : null;

  return (
    <AppModal
      title={`Miles · ${row.name}`}
      description={label}
      icon={<Route className="h-5 w-5" />}
      onClose={onClose}
      busy={using}
      footer={
        <div className="flex flex-wrap justify-end gap-2">
          {canEdit && oneWay != null && (
            <>
              <button type="button" className="btn inline-flex items-center gap-1.5" disabled={using} onClick={() => void use(oneWay)}>
                Use {oneWay} mi (1 drive)
              </button>
              <button type="button" className="btn inline-flex items-center gap-1.5" disabled={using} onClick={() => void use(twice!)}>
                Use {twice} mi (2 drives)
              </button>
            </>
          )}
          <button type="button" className="btn btn-primary" onClick={onClose} disabled={using}>
            Close
          </button>
        </div>
      }
    >
      <div className="space-y-3 text-sm">
        <div className="space-y-1.5">
          <div className="flex gap-2">
            <span className="w-12 shrink-0 text-slate-500">From</span>
            <span className="text-slate-100">
              {home === undefined ? (
                "Loading…"
              ) : home?.line ? (
                <>Home · {home.line}</>
              ) : (
                <span className="text-amber-300">{row.profileId ? "No home address on file — add it under their Employee Info." : "No account linked to this row, so no home address."}</span>
              )}
            </span>
          </div>
          <div className="flex gap-2">
            <span className="w-12 shrink-0 text-slate-500">To</span>
            <span className="text-slate-100">
              {branch === undefined ? (
                "Loading…"
              ) : branch ? (
                <>
                  {branch.location} branch · {branch.line}
                </>
              ) : (
                <span className="text-amber-300">No branch address for “{row.area || "—"}” — type the area as the branch name (e.g. Savannah).</span>
              )}
            </span>
          </div>
        </div>

        <div className="rounded-md border border-white/10 divide-y divide-white/5">
          <BreakdownLine
            label="Driving distance, one way"
            note={
              home?.line && branch ? (
                <button type="button" className="inline-flex items-center gap-1 text-sky-300 hover:text-sky-200 disabled:opacity-50" onClick={() => void calculate()} disabled={calc === "running"}>
                  <RefreshCw className="h-3 w-3" /> Recalculate
                </button>
              ) : undefined
            }
            value={calc === "running" ? <Loader2 className="h-4 w-4 animate-spin inline" /> : oneWay != null ? `${oneWay} mi` : calc === "failed" ? <span className="text-amber-300">Couldn't get a route</span> : "—"}
          />
          <BreakdownLine
            label="This week's miles"
            note={
              <>
                {milesNote}
                {trips != null && <> · ≈ {trips} drive{trips === 1 ? "" : "s"} home → branch</>}
              </>
            }
            value={row.miles != null ? `${row.miles} mi` : "—"}
          />
          <BreakdownLine label="Rate" note={rateNote} value={row.rate != null ? `× ${rateText(row.rate)}` : "—"} />
          <BreakdownLine label="Mileage" value={row.mileage != null ? money(row.mileage) : "—"} strong />
          <BreakdownLine label="On payroll" value={<PayrollCell amount={row.mileage} onPayroll={row.payrollMileage} payrollRead={payrollRead} />} />
        </div>

        {mapsUrl && (
          <a href={mapsUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 text-xs text-sky-300 hover:text-sky-200">
            <ExternalLink className="h-3.5 w-3.5" /> Open the route in Google Maps
          </a>
        )}
        <p className="text-[11px] text-slate-500">
          Flash mileage is the drive from home to the Flash branch, counted for each time they made it that week — so a pay period can have more than one. The distance comes from
          the same map service as ticket mileage and can differ a little from a figure worked out elsewhere.
        </p>
      </div>
    </AppModal>
  );
}

function ImportModal({ users, displayName, onClose, onDone }: { users: ProfileRow[]; displayName: string | null; onClose: () => void; onDone: () => void }) {
  const [parses, setParses] = useState<FlashSheetParse[] | null>(null);
  const [fileName, setFileName] = useState("");
  const [reading, setReading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [picked, setPicked] = useState<Record<string, string>>({});
  const people = useMemo(() => users.filter((u) => u.display_name).map((u) => ({ id: u.id, name: u.display_name as string })), [users]);

  const rows = useMemo(() => (parses ? mergeFlashSheetRows(parses) : []), [parses]);
  const names = useMemo(() => {
    const m = new Map<string, { name: string; match: { id: string; name: string } | null; count: number }>();
    for (const r of rows) {
      const had = m.get(r.name);
      if (had) had.count++;
      else m.set(r.name, { name: r.name, match: matchTechnician(r.name, people), count: 1 });
    }
    return [...m.values()].sort((a, b) => Number(!!a.match) - Number(!!b.match) || a.name.localeCompare(b.name));
  }, [rows, people]);
  const unread = parses?.flatMap((p) => p.unread) ?? [];
  const range = rows.length ? `${day(rows.reduce((m, r) => (r.periodStart < m ? r.periodStart : m), rows[0].periodStart))} – ${day(rows.reduce((m, r) => (r.periodEnd > m ? r.periodEnd : m), rows[0].periodEnd))}` : "";

  const read = async (f: File) => {
    setReading(true);
    setFileName(f.name);
    try {
      const XLSX = await import("xlsx");
      const wb = XLSX.read(await f.arrayBuffer(), { type: "array" });
      const found: FlashSheetParse[] = [];
      for (const name of wb.SheetNames) {
        const grid = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[name], { header: 1, defval: "", raw: false });
        const p = parseFlashPaySheet(grid, todayISO());
        if (p) found.push(p);
      }
      if (!found.length) throw new Error("Couldn't find the FLASH TECH MILEAGE or FLASH TECH TICKET BONUS columns in this file.");
      setParses(found);
      setPicked({});
    } catch (e) {
      setParses(null);
      toast.error((e as Error).message);
    } finally {
      setReading(false);
    }
  };

  const run = async () => {
    setSaving(true);
    try {
      const byName = new Map(names.map((n) => [n.name, n]));
      const res = await importFlashTechPayRows(
        rows.map((r) => {
          const n = byName.get(r.name);
          const id = picked[r.name] ?? n?.match?.id ?? "";
          const person = id ? people.find((p) => p.id === id) : null;
          return { profileId: person?.id ?? null, technicianName: person?.name ?? r.name, row: r };
        }),
        displayName,
      );
      toast.success(`Imported: ${res.added} added, ${res.updated} updated, ${res.unchanged} already the same.`);
      onDone();
      onClose();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const kinds = parses?.map((p) => `${p.kind === "mileage" ? "Mileage" : "Ticket bonus"} tab: ${p.rows.length} row${p.rows.length === 1 ? "" : "s"}`).join(" · ");
  return (
    <AppModal
      title="Import the Flash Tech sheet"
      description="The FLASH TECH MILEAGE and FLASH TECH TICKET BONUS tabs — the whole workbook (.xlsx) or each tab as a .csv. A blank cell never clears what's already saved."
      onClose={onClose}
      busy={saving}
      size="lg"
      footer={
        <div className="flex justify-end gap-2">
          <button type="button" className="btn" onClick={onClose} disabled={saving}>
            Cancel
          </button>
          <button type="button" className="btn btn-primary inline-flex items-center gap-2" onClick={() => void run()} disabled={saving || !rows.length}>
            {saving && <Loader2 className="h-4 w-4 animate-spin" />} Import {rows.length || ""} row{rows.length === 1 ? "" : "s"}
          </button>
        </div>
      }
    >
      <div className="space-y-3 text-sm">
        <label className="btn inline-flex items-center gap-2 cursor-pointer">
          {reading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />}
          {fileName || "Choose file…"}
          <input type="file" accept=".xlsx,.xls,.csv" className="hidden" onChange={(e) => e.target.files?.[0] && void read(e.target.files[0])} />
        </label>
        {parses && (
          <>
            <p className="text-slate-300">
              {kinds} → {rows.length} person-week{rows.length === 1 ? "" : "s"}, {range}.
            </p>
            {unread.length > 0 && (
              <p className="rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
                {unread.length} line{unread.length === 1 ? "" : "s"} without a readable week, left out: {unread.slice(0, 4).join(" · ")}
                {unread.length > 4 ? " …" : ""}
              </p>
            )}
            <div className="max-h-72 overflow-y-auto rounded-md border border-white/10 divide-y divide-white/5">
              {names.map((n) => (
                <div key={n.name} className="flex items-center gap-2 px-3 py-1.5">
                  <span className="flex-1 min-w-0 truncate text-slate-200" title={n.name}>
                    {n.name} <span className="text-[11px] text-slate-500">({n.count})</span>
                  </span>
                  {n.match && !picked[n.name] ? (
                    <span className="text-xs text-emerald-300 truncate">→ {n.match.name}</span>
                  ) : (
                    <select
                      className="ui-select w-56 text-xs py-1"
                      value={picked[n.name] ?? n.match?.id ?? ""}
                      onChange={(e) => setPicked((cur) => ({ ...cur, [n.name]: e.target.value }))}
                      aria-label={`Account for ${n.name}`}
                    >
                      <option value="">Not matched — keep the sheet's name</option>
                      {people
                        .slice()
                        .sort((a, b) => a.name.localeCompare(b.name))
                        .map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name}
                          </option>
                        ))}
                    </select>
                  )}
                </div>
              ))}
            </div>
          </>
        )}
      </div>
    </AppModal>
  );
}
