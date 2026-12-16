/**
 * Master List → Current Technicians → "By Branch" board. One box per
 * branch so a "how many do we have in Huntsville / Jackson / …" question
 * is answered at a glance instead of filtering branch by branch. Reads the
 * same rows the Master List table shows (tab, search and column filters
 * already applied), so it never disagrees with the table.
 *
 *   Name · Tier 2 · Seal            (regular tech)
 *   Name · Branch Manager · Seal    (leadership)
 *   Name · Trainee · day 12         (days since training start)
 */
import { useMemo } from "react";
import type { SealStatus } from "@/lib/supabase/users";

export interface BranchBoardPerson {
  id: string;
  name: string;
  branch: string;
  /** Leadership title (Branch Manager, Tech Manager, …) or null for a plain technician. */
  roleLabel: string | null;
  tierLevel: string | null;
  sealStatus: SealStatus;
  isTrainee: boolean;
  /** YYYY-MM-DD the person started training (trainees only). */
  trainingStart: string | null;
}

const NO_BRANCH = "No branch assigned";

/** Calendar days from start to today, counting the start day as day 1. Null if the start is missing or in the future. */
export function trainingDayNumber(start: string | null, today: string): number | null {
  if (!start || !/^\d{4}-\d{2}-\d{2}/.test(start)) return null;
  const a = Date.UTC(+start.slice(0, 4), +start.slice(5, 7) - 1, +start.slice(8, 10));
  const b = Date.UTC(+today.slice(0, 4), +today.slice(5, 7) - 1, +today.slice(8, 10));
  const days = Math.round((b - a) / 86_400_000) + 1;
  return days >= 1 ? days : null;
}

/** Leadership first, then regular techs by tier (1 → 3, unset last), then trainees by longest in training. */
function personOrder(p: BranchBoardPerson, today: string): [number, number, string] {
  if (p.roleLabel) return [0, 0, p.name];
  if (p.isTrainee) return [2, -(trainingDayNumber(p.trainingStart, today) ?? 0), p.name];
  const m = /tier\s*(\d)/i.exec(p.tierLevel || "");
  return [1, m ? Number(m[1]) : 9, p.name];
}

export function groupBranchBoard(people: BranchBoardPerson[], today: string) {
  const byBranch = new Map<string, BranchBoardPerson[]>();
  for (const p of people) {
    const key = p.branch.trim() || NO_BRANCH;
    if (!byBranch.has(key)) byBranch.set(key, []);
    byBranch.get(key)!.push(p);
  }
  return [...byBranch.entries()]
    .map(([branch, list]) => ({
      branch,
      people: [...list].sort((a, b) => {
        const x = personOrder(a, today);
        const y = personOrder(b, today);
        return x[0] - y[0] || x[1] - y[1] || x[2].localeCompare(y[2]);
      }),
      techs: list.filter((p) => !p.isTrainee).length,
      trainees: list.filter((p) => p.isTrainee).length,
      seal: list.filter((p) => p.sealStatus === "certified").length,
    }))
    .sort((a, b) => (a.branch === NO_BRANCH ? 1 : b.branch === NO_BRANCH ? -1 : a.branch.localeCompare(b.branch)));
}

function Chip({ children, className, title }: { children: React.ReactNode; className: string; title?: string }) {
  return <span title={title} className={`px-1.5 py-px rounded text-[10px] font-semibold whitespace-nowrap ${className}`}>{children}</span>;
}

export function TechBranchBoard({ people, today }: { people: BranchBoardPerson[]; today: string }) {
  const groups = useMemo(() => groupBranchBoard(people, today), [people, today]);
  const totals = useMemo(
    () => ({
      techs: people.filter((p) => !p.isTrainee).length,
      trainees: people.filter((p) => p.isTrainee).length,
      seal: people.filter((p) => p.sealStatus === "certified").length,
      sealTrainee: people.filter((p) => p.sealStatus === "trainee").length,
    }),
    [people],
  );

  if (people.length === 0) {
    return <div className="px-4 py-8 text-center text-xs text-muted-foreground">No active technicians match this view.</div>;
  }

  return (
    <div className="p-4 space-y-3">
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
        <span><b className="text-foreground">{groups.filter((g) => g.branch !== NO_BRANCH).length}</b> branches</span>
        <span><b className="text-foreground">{totals.techs}</b> techs</span>
        <span><b className="text-foreground">{totals.trainees}</b> trainees</span>
        <span><b className="text-foreground">{totals.seal}</b> seal certified</span>
        {totals.sealTrainee > 0 && <span><b className="text-foreground">{totals.sealTrainee}</b> seal trainees</span>}
      </div>
      <div className="grid gap-3 grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5">
        {groups.map((g) => (
          <div key={g.branch} className="rounded-lg border border-white/10 bg-white/[0.03] overflow-hidden">
            <div className="px-3 py-2 border-b border-white/10 bg-white/5">
              <div className="text-sm font-semibold truncate" title={g.branch}>{g.branch}</div>
              <div className="text-[11px] text-muted-foreground">
                {g.techs} tech{g.techs === 1 ? "" : "s"}
                {g.trainees > 0 && <> · {g.trainees} trainee{g.trainees === 1 ? "" : "s"}</>}
                {g.seal > 0 ? <> · {g.seal} seal</> : <span className="text-amber-300/80"> · no seal tech</span>}
              </div>
            </div>
            <ul className="divide-y divide-white/5">
              {g.people.map((p) => {
                const day = p.isTrainee ? trainingDayNumber(p.trainingStart, today) : null;
                return (
                  <li key={p.id} className="px-3 py-1.5 text-xs flex flex-wrap items-center gap-1.5">
                    <span className="font-medium mr-auto">{p.name}</span>
                    {p.isTrainee ? (
                      <Chip className="bg-sky-500/15 text-sky-300" title={p.trainingStart ? `Training since ${p.trainingStart}` : "No training start date on file"}>
                        Trainee{day != null ? ` · day ${day}` : ""}
                      </Chip>
                    ) : p.roleLabel ? (
                      <Chip className="bg-violet-500/15 text-violet-300">{p.roleLabel}</Chip>
                    ) : (
                      <Chip className={p.tierLevel ? "bg-slate-500/25 text-slate-200" : "bg-white/5 text-muted-foreground"} title={p.tierLevel ? undefined : "No Tier Level set"}>
                        {p.tierLevel || "No tier"}
                      </Chip>
                    )}
                    {p.sealStatus === "certified" && <Chip className="bg-emerald-500/15 text-emerald-300" title="Seal System Certified">Seal</Chip>}
                    {p.sealStatus === "trainee" && <Chip className="bg-amber-500/15 text-amber-300" title="Seal System Trainee">Seal trainee</Chip>}
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </div>
    </div>
  );
}
