/**
 * Sanity check for a part line's Qty before it's saved (ticket page → Parts).
 *
 * A Qty of 83,669,438 (the line's invoice number typed into Qty) once made
 * the Parts Order Dashboard count 83 million NSA parts, and 15.27 (a price)
 * is on another line. Nothing blocks the save — the caller asks "Save
 * anyway?" with this text — but an obvious slip gets a second look.
 */

/** Above this a Qty gets a "Save anyway?" (a part line is almost never more than a handful). */
export const PART_QTY_WARN_ABOVE = 100;

const digits = (s: string | null | undefined) => String(s ?? "").replace(/\D/g, "").replace(/^0+/, "");

/**
 * Why this Qty looks wrong, or null when it looks fine. `refs` are the
 * line's other numbers — a Qty that is one of them was typed in the wrong box.
 */
export function partQuantityWarning(
  raw: string | number | null | undefined,
  refs: { invoiceNo?: string; poNo?: string; orderNo?: string; partNo?: string; partPrice?: string | number } = {},
): string | null {
  const text = String(raw ?? "").trim().replace(/,/g, "");
  if (!text) return null;
  const n = Number(text);
  if (!Number.isFinite(n)) return `Qty "${String(raw).trim()}" isn't a number.`;

  const reasons: string[] = [];
  if (n < 0) reasons.push(`Qty ${n} is below zero.`);
  if (!Number.isInteger(n)) reasons.push(`Qty ${n} isn't a whole number.`);
  if (n > PART_QTY_WARN_ABOVE) reasons.push(`Qty ${n.toLocaleString("en-US")} is unusually high (over ${PART_QTY_WARN_ABOVE}).`);
  if (reasons.length === 0) return null;

  // Typed into the wrong box? Say which number it matches.
  const qtyDigits = digits(text.split(".")[0]);
  const fullDigits = digits(text);
  const named: [string, string | number | undefined][] = [
    ["Invoice No", refs.invoiceNo],
    ["PO No", refs.poNo],
    ["Order No", refs.orderNo],
    ["Part No", refs.partNo],
  ];
  for (const [label, v] of named) {
    const d = digits(v == null ? "" : String(v));
    if (d.length >= 3 && (d === fullDigits || d === qtyDigits)) {
      reasons.push(`It matches this line's ${label} — was the ${label} typed into Qty?`);
      break;
    }
  }
  const price = Number(String(refs.partPrice ?? "").replace(/[$,\s]/g, ""));
  if (!Number.isInteger(n) && Number.isFinite(price) && price > 0 && Math.abs(price - n) < 0.005) {
    reasons.push("It matches this line's Part Price — was the price typed into Qty?");
  }
  return reasons.join(" ");
}

/** One confirm text for one or more lines' warnings. */
export function partQuantityConfirmText(lines: { label: string; warning: string }[]): string {
  if (lines.length === 1) return `${lines[0].label}: ${lines[0].warning}\n\nSave anyway?`;
  return `${lines.map((l) => `• ${l.label}: ${l.warning}`).join("\n")}\n\nSave anyway?`;
}
