/**
 * BizOps → Warranty Company Branches → Ticket Statistics: the picked
 * company's tickets per day or per month, one line per branch plus TOTAL
 * (lib/warrantyBranches.ts's warrantyTicketStats). Tickets count on their
 * Posting date, like Ticket List and Overall Status. Same branch access as
 * the page. Daily uses the page's last-60-days read when it covers the
 * range; longer ranges read the tickets once.
 */
import { useEffect, useMemo, useState } from "react";
import { CartesianGrid, LabelList, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { useAuth } from "@/lib/auth";
import { branchMatchKey, sameBranch } from "@/lib/branchName";
import { BRANCH_DONUT_HEX, branchDonutHex } from "@/lib/branchDisplay";
import { addDaysISO, todayISO } from "@/lib/localDate";
import { getWarrantyRecentTickets } from "@/lib/supabase/warrantyBranches";
import { warrantyTicketStats, WARRANTY_STATS_NO_BRANCH, WARRANTY_STATS_OTHER, type WarrantyStatMode, type WarrantyTicketRow } from "@/lib/warrantyBranches";

const DAILY_RANGES = [14, 30, 60, 90];
const MONTHLY_RANGES = [6, 12, 24];
const TOTAL_COLOR = "#e2e8f0";

const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
const monthStart = (today: string, monthsBack: number) => {
  const [y, m] = today.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1 - monthsBack, 1));
  return d.toISOString().slice(0, 10);
};

function StatsTooltip({ active, payload, label }: { active?: boolean; payload?: Array<{ dataKey: string; name: string; value: number; color: string; hide?: boolean }>; label?: string }) {
  if (!active || !payload?.length) return null;
  const shown = payload.filter((p) => !p.hide && Number(p.value) > 0).sort((a, b) => (a.dataKey === "TOTAL" ? -1 : b.dataKey === "TOTAL" ? 1 : Number(b.value) - Number(a.value)));
  return (
    <div className="max-h-56 overflow-y-auto rounded-lg border border-white/10 bg-slate-900/95 px-2.5 py-2 text-[11px] text-white shadow-xl">
      <p className="mb-1 font-semibold">{label}</p>
      {shown.length === 0 ? (
        <p className="text-slate-400">No tickets.</p>
      ) : (
        shown.map((p) => (
          <p key={p.dataKey} className="flex items-center justify-between gap-4">
            <span className="inline-flex items-center gap-1.5 text-slate-300">
              <span className="h-2 w-2 rounded-full" style={{ background: p.color }} />
              {p.name}
            </span>
            <span className="font-semibold tabular-nums">{p.value}</span>
          </p>
        ))
      )}
    </div>
  );
}

export function WarrantyTicketStatsChart({ companyKey, companyLabel, seedRows, seedDays }: {
  companyKey: string;
  companyLabel: string;
  /** The page's own read of the last `seedDays` days (used when it covers the range). */
  seedRows: WarrantyTicketRow[] | null;
  seedDays: number;
}) {
  const { allowedLocations } = useAuth();
  const [mode, setMode] = useState<WarrantyStatMode>("daily");
  const [days, setDays] = useState(30);
  const [months, setMonths] = useState(12);
  const [own, setOwn] = useState<{ days: number; rows: WarrantyTicketRow[] } | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [onlyLine, setOnlyLine] = useState<string | null>(null);

  const end = todayISO();
  const start = mode === "daily" ? addDaysISO(end, -(days - 1)) : monthStart(end, months - 1);
  const needDays = daysBetween(start, end) + 2;

  // Read longer ranges once (the biggest read so far serves every shorter one).
  const useSeed = !!seedRows && needDays <= seedDays;
  useEffect(() => {
    if (useSeed || (own && own.days >= needDays)) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    getWarrantyRecentTickets(needDays)
      .then((rows) => !cancelled && setOwn({ days: needDays, rows }))
      .catch((e) => !cancelled && setError(e instanceof Error ? e.message : String(e)))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [needDays, useSeed]);

  const rows = useSeed ? seedRows! : own && own.days >= needDays ? own.rows : null;
  const stats = useMemo(() => {
    if (!rows) return null;
    const allowed = (r: WarrantyTicketRow) => allowedLocations === null || (!!branchMatchKey(r.location) && allowedLocations.some((a) => sameBranch(a, r.location)));
    return warrantyTicketStats(rows.filter(allowed), companyKey, mode, start, end);
  }, [rows, allowedLocations, companyKey, mode, start, end]);

  // A line that leaves the range (company / range change) shows everything again.
  useEffect(() => {
    if (onlyLine && onlyLine !== "TOTAL" && !stats?.lines.some((l) => l.key === onlyLine)) setOnlyLine(null);
  }, [stats, onlyLine]);

  // Branch colors follow the branch (same as the app's branch charts). Two branches
  // sharing a color: the second takes a free one; dashed only when none is left.
  const styled = useMemo(() => {
    const used = new Set<string>([TOTAL_COLOR]);
    return (stats?.lines ?? []).map((l) => {
      if (l.key === WARRANTY_STATS_OTHER) return { ...l, color: "#94a3b8", dash: "5 4" };
      if (l.key === WARRANTY_STATS_NO_BRANCH) return { ...l, color: "#64748b", dash: "2 3" };
      let color = branchDonutHex(l.label);
      let dash: string | undefined;
      if (used.has(color)) {
        const free = BRANCH_DONUT_HEX.find((c) => !used.has(c));
        if (free) color = free;
        else dash = "6 3";
      }
      used.add(color);
      return { ...l, color, dash };
    });
  }, [stats]);

  const shownName = onlyLine === "TOTAL" ? "TOTAL" : styled.find((l) => l.key === onlyLine)?.label;
  const range = mode === "daily" ? `last ${days} days` : `last ${months} months`;
  const labelTotals = !!stats && stats.points.length <= 31;
  const toggleLine = (key: string) => setOnlyLine((cur) => (cur === key ? null : key));

  const pill = (active: boolean) =>
    `rounded-md border px-2 py-0.5 text-xs font-semibold ${active ? "border-blue-400/40 bg-blue-600/30 text-blue-200" : "border-white/15 bg-slate-800/70 text-slate-300 hover:bg-slate-700"}`;

  return (
    <section className="mb-3 rounded-xl border border-white/10 bg-white/5 p-3">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold">
            Ticket Statistics ({mode === "daily" ? "Daily" : "Monthly"}) — {companyLabel}
            {shownName && (
              <>
                <span className="ml-2 text-xs font-normal text-slate-300">{shownName} only</span>
                <button type="button" onClick={() => setOnlyLine(null)} className="ml-2 rounded-md border border-white/15 bg-slate-800/70 px-1.5 py-0.5 text-[10px] font-semibold text-slate-200 hover:bg-slate-700">
                  Show all
                </button>
              </>
            )}
          </h2>
          <p className="text-[11px] text-slate-400">
            {stats ? `${stats.total.toLocaleString()} ticket${stats.total === 1 ? "" : "s"} in the ${range}, by branch` : `Tickets in the ${range}, by branch`} · counted on their Posting date · click a name under the chart to show only that line
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <button type="button" className={pill(mode === "daily")} onClick={() => setMode("daily")}>Daily</button>
          <button type="button" className={pill(mode === "monthly")} onClick={() => setMode("monthly")}>Monthly</button>
          {mode === "daily" ? (
            <select value={days} onChange={(e) => setDays(Number(e.target.value))} aria-label="Days" className="rounded-md border border-white/15 bg-slate-950 px-1.5 py-0.5 text-xs text-white focus:border-blue-500 focus:outline-none">
              {DAILY_RANGES.map((n) => <option key={n} value={n}>Last {n} days</option>)}
            </select>
          ) : (
            <select value={months} onChange={(e) => setMonths(Number(e.target.value))} aria-label="Months" className="rounded-md border border-white/15 bg-slate-950 px-1.5 py-0.5 text-xs text-white focus:border-blue-500 focus:outline-none">
              {MONTHLY_RANGES.map((n) => <option key={n} value={n}>Last {n} months</option>)}
            </select>
          )}
        </div>
      </div>

      {error ? (
        <p className="py-6 text-center text-xs text-rose-300">Couldn&apos;t load the tickets: {error}</p>
      ) : !stats ? (
        <p className="py-6 text-center text-xs text-slate-400">{loading || !rows ? "Loading tickets…" : ""}</p>
      ) : stats.total === 0 ? (
        <p className="py-6 text-center text-xs text-slate-400">No {companyLabel} tickets in the {range}.</p>
      ) : (
        <ResponsiveContainer width="100%" height={240} debounce={200}>
          <LineChart data={stats.points} margin={{ top: 16, right: 16, bottom: 4, left: -12 }}>
            <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.08)" vertical={false} />
            <XAxis dataKey="label" tick={{ fontSize: 10, fill: "#cbd5e1" }} tickLine={false} axisLine={{ stroke: "rgba(255,255,255,0.15)" }} minTickGap={8} />
            <YAxis allowDecimals={false} tick={{ fontSize: 10, fill: "#cbd5e1" }} tickLine={false} axisLine={false} width={40} />
            <Tooltip content={<StatsTooltip />} cursor={{ stroke: "rgba(255,255,255,0.25)", strokeWidth: 1 }} />
            <Legend
              wrapperStyle={{ fontSize: 10, cursor: "pointer", paddingTop: 4 }}
              onClick={(entry) => {
                const key = String((entry as { dataKey?: unknown }).dataKey ?? "");
                if (key) toggleLine(key);
              }}
            />
            <Line type="monotone" dataKey="TOTAL" name="TOTAL" stroke={TOTAL_COLOR} strokeWidth={2.5} dot={{ r: 2 }} activeDot={{ r: 4 }} hide={!!onlyLine && onlyLine !== "TOTAL"} isAnimationActive={false}>
              {labelTotals && (!onlyLine || onlyLine === "TOTAL") && <LabelList dataKey="TOTAL" position="top" style={{ fontSize: 9, fill: "#cbd5e1" }} formatter={(v: unknown) => (Number(v) > 0 ? String(v) : "")} />}
            </Line>
            {styled.map((l) => (
              <Line
                key={l.key}
                type="monotone"
                dataKey={l.key}
                name={`${l.label} (${l.total})`}
                stroke={l.color}
                strokeWidth={1.5}
                strokeDasharray={l.dash}
                dot={{ r: 1.5 }}
                activeDot={{ r: 4 }}
                hide={!!onlyLine && onlyLine !== l.key}
                isAnimationActive={false}
              />
            ))}
          </LineChart>
        </ResponsiveContainer>
      )}
    </section>
  );
}
