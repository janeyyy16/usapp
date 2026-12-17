/**
 * Master List status ↔ Termination Date rules (employee_info.employmentStatus,
 * employmentStatusDate, terminateDate), shared by the Master List
 * (ReportHRDaily.tsx) and Training List → Quit/Stopped (TrainingListPage.tsx).
 *
 * Training List drops a trainee from Current Trainee and Field Starts only once
 * terminateDate is set, and lists them under Quit/Stopped by that date. The
 * Master List's Terminated / Resigned used to save only the status and its
 * date, so a terminated trainee stayed on Training List until someone pressed
 * Quit/Stopped — which then replaced the real status with "Inactive" and the
 * day it was pressed (Jose Walss and Ronald Rivera, 12/16/2026).
 */

export type EmploymentStatus = "active" | "inactive" | "terminated" | "resigned" | "cancelled" | "withdrawn";

export interface SeparationFields {
  employmentStatus?: EmploymentStatus;
  employmentStatusDate?: string;
  terminateDate?: string;
}

/** Every Master List status but Active means the person has left. No status = never set = still working. */
export const isSeparated = (status: string | null | undefined): boolean => {
  const s = String(status ?? "").trim().toLowerCase();
  return s !== "" && s !== "active";
};

/** "resigned" → "Resigned". */
export const employmentStatusLabel = (status: string | null | undefined): string => {
  const s = String(status ?? "").trim();
  return s ? s.charAt(0).toUpperCase() + s.slice(1).toLowerCase() : "";
};

/**
 * The Master List setting a status with its effective date. Leaving
 * (Inactive / Terminated / Resigned / Cancelled / Withdrawn) stamps the
 * Termination Date with the same date; Active clears it.
 */
export function withMasterListStatus<T extends SeparationFields>(info: T, status: EmploymentStatus, effectiveDate: string): T & SeparationFields {
  return {
    ...info,
    employmentStatus: status,
    employmentStatusDate: effectiveDate,
    terminateDate: status === "active" ? undefined : effectiveDate,
  };
}

/** The Master List's Separation Date column: for someone who has left, the Termination Date follows the corrected date. */
export function withSeparationDate<T extends SeparationFields>(info: T, date: string): T & SeparationFields {
  return {
    ...info,
    employmentStatusDate: date,
    ...(date && isSeparated(info.employmentStatus) ? { terminateDate: date } : {}),
  };
}

export interface QuitStoppedResult<T> {
  info: T & SeparationFields;
  /** The status they already had and keep (e.g. "resigned"); null when Quit/Stopped set them Inactive. */
  keptStatus: EmploymentStatus | null;
  /** Their status before (null = none set). */
  previousStatus: EmploymentStatus | null;
}

/**
 * Training List → Quit/Stopped. Someone still working (Active or no status)
 * becomes Inactive as of the date left. Someone the Master List already shows
 * as gone keeps that status and its date — only a missing Termination Date is
 * filled in (with their status date, else the date left), which is what takes
 * them off Current Trainee.
 */
export function withQuitStopped<T extends SeparationFields>(info: T, dateLeft: string): QuitStoppedResult<T> {
  const previousStatus = info.employmentStatus ?? null;
  if (isSeparated(previousStatus)) {
    return {
      info: { ...info, terminateDate: info.terminateDate || info.employmentStatusDate || dateLeft },
      keptStatus: previousStatus,
      previousStatus,
    };
  }
  return {
    info: { ...info, employmentStatus: "inactive", employmentStatusDate: dateLeft, terminateDate: dateLeft },
    keptStatus: null,
    previousStatus,
  };
}

/** A new reason goes first; an earlier, different note is kept after it instead of being replaced. */
export function withEarlierNote(reason: string, earlier: string | null | undefined): string {
  const r = reason.trim();
  const e = String(earlier ?? "").trim();
  if (!e || e === r) return r;
  if (!r) return e;
  return `${r} (earlier note: ${e})`;
}
