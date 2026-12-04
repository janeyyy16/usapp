/**
 * Flash Tech Pay (migration 0496) — Accounting → Flash Tech → Flash Pay.
 * The rules and the week rows are in src/lib/flashTechPay.ts; this is the
 * saving / loading, plus a read of the Flash Tech and Minor pay lines
 * already on payroll (tech_custom_pay_items) so the page can show whether
 * each week's mileage and bonus were entered. Nothing here writes payroll.
 */
import { supabase } from "./client";
import type { FlashPaySaved, FlashPayrollLine, FlashSheetRow } from "@/lib/flashTechPay";
import { flashPersonKey } from "@/lib/flashTechPay";

const PAGE = 1000;
const COLUMNS_0496 = "id, profile_id, technician_name, period_start, period_end, area, miles, mileage_rate, tickets, days, allowance, notes, updated_by_name, updated_at";
/** False once a read shows migration 0497 (the Car choice) isn't in yet — the page then works without it. */
let hasCar = true;
const cols = () => (hasCar ? `${COLUMNS_0496}, car` : COLUMNS_0496);
const carMissing = (m: string) => /\bcar\b/.test(m) && /(does not exist|schema cache|could not find)/i.test(m);

export const FLASH_PAY_MIGRATION_HINT = "Run migration 0496_flash_tech_pay.sql in Supabase first — Flash Pay has nowhere to save until then.";
export const FLASH_CAR_MIGRATION_HINT = "Run migration 0497_flash_tech_pay_car.sql in Supabase first — the Car choice has nowhere to save until then.";
const friendly = (m: string) =>
  carMissing(m) ? FLASH_CAR_MIGRATION_HINT : /flash_tech_pay/.test(m) && /(does not exist|schema cache|could not find)/i.test(m) ? FLASH_PAY_MIGRATION_HINT : m;
const CAR_VALUES = new Set(["rental", "company", "own"]);

const num = (v: unknown): number | null => (v == null || v === "" ? null : Number.isFinite(Number(v)) ? Number(v) : null);

function mapRow(r: any): FlashPaySaved {
  return {
    id: r.id,
    profileId: r.profile_id ?? null,
    technicianName: r.technician_name ?? "",
    periodStart: r.period_start,
    periodEnd: r.period_end,
    area: r.area ?? null,
    miles: num(r.miles),
    mileageRate: num(r.mileage_rate),
    tickets: num(r.tickets),
    days: num(r.days),
    allowance: num(r.allowance),
    notes: r.notes ?? null,
    car: CAR_VALUES.has(r.car) ? (r.car as FlashPaySaved["car"]) : null,
    updatedByName: r.updated_by_name ?? null,
    updatedAt: r.updated_at ?? null,
  };
}

export interface FlashHomeAddress {
  address1: string;
  address2: string;
  city: string;
  state: string;
  zip: string;
  /** One line, for display and the map link. Empty when nothing's on file. */
  line: string;
}

/**
 * A technician's home address (Employee Info) — only the address fields, not
 * the rest of employee_info. null when it can't be read; line "" when
 * nothing's on file.
 */
export async function getFlashHomeAddress(profileId: string): Promise<FlashHomeAddress | null> {
  const { data, error } = await supabase
    .from("profiles")
    .select("a1:employee_info->>address1, a2:employee_info->>address2, city:employee_info->>city, state:employee_info->>state, zip:employee_info->>zipCode")
    .eq("id", profileId)
    .maybeSingle();
  if (error || !data) {
    if (error) console.warn("getFlashHomeAddress:", error.message);
    return null;
  }
  const d = data as Record<string, string | null>;
  const t = (v: string | null | undefined) => String(v ?? "").trim();
  const out = { address1: t(d.a1), address2: t(d.a2), city: t(d.city), state: t(d.state), zip: t(d.zip) };
  const line = [out.address1, out.address2, [out.city, [out.state, out.zip].filter(Boolean).join(" ")].filter(Boolean).join(", ")].filter(Boolean).join(", ");
  return { ...out, line };
}

/** Every row whose period overlaps [from, to]. */
export async function getFlashTechPayRows(from: string, to: string): Promise<FlashPaySaved[]> {
  const all: FlashPaySaved[] = [];
  for (let at = 0; ; at += PAGE) {
    const { data, error } = await supabase
      .from("flash_tech_pay")
      .select(cols())
      .lte("period_start", to)
      .gte("period_end", from)
      .order("period_start", { ascending: true })
      .order("id", { ascending: true })
      .range(at, at + PAGE - 1);
    if (error && hasCar && carMissing(error.message)) {
      hasCar = false;
      return getFlashTechPayRows(from, to);
    }
    if (error) throw new Error(friendly(error.message));
    all.push(...(data ?? []).map(mapRow));
    if (!data || data.length < PAGE) break;
  }
  return all;
}

export interface FlashPayKey {
  profileId: string | null;
  technicianName: string;
  periodStart: string;
  periodEnd: string;
}

/** A field left out is left alone; null clears it (back to the page's own fill-in). */
export interface FlashPayFields {
  area?: string | null;
  miles?: number | null;
  mileageRate?: number | null;
  tickets?: number | null;
  days?: number | null;
  allowance?: number | null;
  notes?: string | null;
  /** The Car dropdown: null = back to what the trip says. */
  car?: "rental" | "company" | "own" | null;
}

function toDb(f: FlashPayFields): Record<string, unknown> {
  const o: Record<string, unknown> = {};
  if (f.car !== undefined) {
    if (!hasCar) throw new Error(FLASH_CAR_MIGRATION_HINT);
    o.car = f.car;
  }
  if (f.area !== undefined) o.area = f.area?.trim() || null;
  if (f.miles !== undefined) o.miles = f.miles;
  if (f.mileageRate !== undefined) o.mileage_rate = f.mileageRate;
  if (f.tickets !== undefined) o.tickets = f.tickets == null ? null : Math.round(f.tickets);
  if (f.days !== undefined) o.days = f.days == null ? null : Math.round(f.days);
  if (f.allowance !== undefined) o.allowance = f.allowance;
  if (f.notes !== undefined) o.notes = f.notes?.trim() || null;
  return o;
}

async function findRow(key: FlashPayKey): Promise<FlashPaySaved | null> {
  let q = supabase.from("flash_tech_pay").select(cols()).eq("period_start", key.periodStart).eq("period_end", key.periodEnd);
  q = key.profileId ? q.eq("profile_id", key.profileId) : q.is("profile_id", null);
  const { data, error } = await q.limit(50);
  if (error && hasCar && carMissing(error.message)) {
    hasCar = false;
    return findRow(key);
  }
  if (error) throw new Error(friendly(error.message));
  const rows = (data ?? []).map(mapRow);
  const want = flashPersonKey(key.profileId, key.technicianName);
  return rows.find((r) => flashPersonKey(r.profileId, r.technicianName) === want) ?? null;
}

/** Save one person's week: updates their row for that period, or adds it. */
export async function saveFlashTechPayRow(key: FlashPayKey, fields: FlashPayFields, updatedByName: string | null): Promise<FlashPaySaved> {
  const patch = { ...toDb(fields), updated_by_name: updatedByName };
  const update = async (id: string) => {
    const { data, error } = await supabase.from("flash_tech_pay").update(patch).eq("id", id).select(cols()).maybeSingle();
    if (error) throw new Error(friendly(error.message));
    if (!data) throw new Error("Not allowed to change Flash Pay (Accounting, Admin or Super Admin only).");
    return mapRow(data);
  };
  const existing = await findRow(key);
  if (existing) return update(existing.id);
  const { data, error } = await supabase
    .from("flash_tech_pay")
    .insert({
      profile_id: key.profileId,
      technician_name: key.technicianName.trim(),
      period_start: key.periodStart,
      period_end: key.periodEnd,
      ...patch,
    })
    .select(cols())
    .single();
  if (error) {
    // Someone else added the same person + week a moment ago — update theirs.
    if ((error as { code?: string }).code === "23505") {
      const again = await findRow(key);
      if (again) return update(again.id);
    }
    throw new Error(friendly(error.message));
  }
  return mapRow(data);
}

export async function deleteFlashTechPayRow(id: string): Promise<void> {
  const { data, error } = await supabase.from("flash_tech_pay").delete().eq("id", id).select("id");
  if (error) throw new Error(friendly(error.message));
  if (!data?.length) throw new Error("Not allowed to remove Flash Pay rows (Accounting, Admin or Super Admin only).");
}

export interface FlashImportRow {
  profileId: string | null;
  technicianName: string;
  row: FlashSheetRow;
}

/**
 * The Google Sheet's rows: adds new ones, and on rows already saved fills in
 * whatever the sheet has (a blank cell never clears a saved value).
 */
export async function importFlashTechPayRows(rows: readonly FlashImportRow[], updatedByName: string | null): Promise<{ added: number; updated: number; unchanged: number }> {
  if (!rows.length) return { added: 0, updated: 0, unchanged: 0 };
  const from = rows.reduce((m, r) => (r.row.periodStart < m ? r.row.periodStart : m), rows[0].row.periodStart);
  const to = rows.reduce((m, r) => (r.row.periodEnd > m ? r.row.periodEnd : m), rows[0].row.periodEnd);
  const existing = new Map<string, FlashPaySaved>();
  for (const r of await getFlashTechPayRows(from, to)) existing.set(`${flashPersonKey(r.profileId, r.technicianName)}|${r.periodStart}|${r.periodEnd}`, r);

  const fieldsOf = (s: FlashSheetRow): FlashPayFields => {
    const f: FlashPayFields = {};
    if (s.area) f.area = s.area;
    if (s.miles != null) f.miles = s.miles;
    if (s.rate != null) f.mileageRate = s.rate;
    if (s.tickets != null) f.tickets = s.tickets;
    if (s.days != null) f.days = s.days;
    if (s.allowance != null) f.allowance = s.allowance;
    return f;
  };
  const inserts: Record<string, unknown>[] = [];
  const seen = new Set<string>();
  let updated = 0;
  let unchanged = 0;
  for (const r of rows) {
    const key = `${flashPersonKey(r.profileId, r.technicianName)}|${r.row.periodStart}|${r.row.periodEnd}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const fields = fieldsOf(r.row);
    const had = existing.get(key);
    if (!had) {
      inserts.push({
        profile_id: r.profileId,
        technician_name: r.technicianName.trim(),
        period_start: r.row.periodStart,
        period_end: r.row.periodEnd,
        ...toDb(fields),
        updated_by_name: updatedByName,
      });
      continue;
    }
    const same =
      (fields.area === undefined || fields.area === had.area) &&
      (fields.miles === undefined || fields.miles === had.miles) &&
      (fields.mileageRate === undefined || fields.mileageRate === had.mileageRate) &&
      (fields.tickets === undefined || fields.tickets === had.tickets) &&
      (fields.days === undefined || fields.days === had.days) &&
      (fields.allowance === undefined || fields.allowance === had.allowance);
    if (same) {
      unchanged++;
      continue;
    }
    const { error } = await supabase
      .from("flash_tech_pay")
      .update({ ...toDb(fields), updated_by_name: updatedByName })
      .eq("id", had.id);
    if (error) throw new Error(friendly(error.message));
    updated++;
  }
  for (let i = 0; i < inserts.length; i += 200) {
    const { error } = await supabase.from("flash_tech_pay").insert(inserts.slice(i, i + 200));
    if (error) throw new Error(friendly(error.message));
  }
  return { added: inserts.length, updated, unchanged };
}

/**
 * The Flash Tech mileage / ticket bonus lines and the "Minor" ticket-count
 * lines on payroll for pay periods overlapping [from, to]. Empty (not an
 * error) when this person can't read payroll lines.
 */
export async function getFlashPayrollLines(from: string, to: string): Promise<FlashPayrollLine[]> {
  const read = async (columns: string) => {
    const rows: any[] = [];
    for (let at = 0; ; at += PAGE) {
      const { data, error } = await supabase
        .from("tech_custom_pay_items")
        .select(columns)
        .lte("period_start", to)
        .gte("period_end", from)
        .or("label.ilike.*flash*,label.ilike.*ft mileage*,label.ilike.*minor*")
        .order("id", { ascending: true })
        .range(at, at + PAGE - 1);
      if (error) return { rows, error };
      rows.push(...(data ?? []));
      if (!data || data.length < PAGE) break;
    }
    return { rows, error: null };
  };
  let res = await read("id, profile_id, period_start, period_end, label, value, rate, work_week_start");
  if (res.error && /work_week_start/.test(res.error.message)) res = await read("id, profile_id, period_start, period_end, label, value, rate");
  if (res.error) {
    console.warn("getFlashPayrollLines skipped:", res.error.message);
    return [];
  }
  return res.rows.map((r) => ({
    profileId: r.profile_id,
    periodStart: r.period_start,
    periodEnd: r.period_end,
    label: r.label ?? "",
    value: Number(r.value) || 0,
    rate: Number(r.rate) || 0,
    workWeekStart: r.work_week_start ?? null,
  }));
}
