/**
 * A custom form's typed signature starts blank — the signer types it
 * themselves, it's never filled in from the form's printed-name line
 * (2026-12-18: a pre-filled typed signature let someone at the boss's
 * computer "sign" a candidate's offer with one checkbox). When the form
 * prints the signer's name, the typed signature has to be that name.
 */

import type { CustomFormField } from "@/lib/formElements/types";

/** A "Name" / "Printed Name" / "Full Name" field — the kind printed under a signature. */
function isPrintedNameField(g: CustomFormField): boolean {
  return (g.type === "shortText" || g.type === "fullName") && /^(full |printed )?name$|printed name|full name/i.test((g.label || "").trim());
}

/**
 * Each Signature's printed name — its config.nameField, else the nearest
 * Name field in its own signing block (looking down, then up, stopping at a
 * heading, another signature or a page break). Hidden ones count (e.g. the
 * CEO's preset name on the company part). Keyed by the signature's field id.
 * Used on screen (CustomFormRenderer) and on the finished document, where
 * the name is printed on the signing line with the signature over it.
 */
export function printedNameFields(fields: CustomFormField[]): Map<string, CustomFormField> {
  const map = new Map<string, CustomFormField>();
  fields.forEach((f, i) => {
    if (f.type !== "signature") return;
    const named = f.config?.nameField ? fields.find((g) => g.name === f.config.nameField) : undefined;
    if (named) { map.set(f.id, named); return; }
    for (const step of [1, -1]) {
      for (let j = i + step; j >= 0 && j < fields.length; j += step) {
        const g = fields[j];
        if (g.type === "heading" || g.type === "signature" || g.type === "pageBreak") break;
        if (isPrintedNameField(g)) { map.set(f.id, g); return; }
      }
    }
  });
  return map;
}

/** The printed name's text: the answer, else the field's preset (a hidden signer name is never sent back, so its preset is what prints). */
export function printedNameText(field: CustomFormField, value: unknown): string {
  const v = value ?? field.defaultValue;
  if (typeof v === "string") return v.trim();
  if (v && typeof v === "object" && ("first" in v || "last" in v)) {
    const n = v as { first?: string; last?: string };
    return [n.first, n.last].filter(Boolean).join(" ").trim();
  }
  return "";
}

/** "Signature over Printed Name" — "<label> over Printed Name" for a signature with its own label (e.g. "Employee Signature"). */
export function signatureOverNameCaption(label: string | undefined): string {
  const l = (label || "").trim();
  return `${!l || /^signature$/i.test(l) ? "Signature" : l} over Printed Name`;
}

/** Case, accents, extra spaces and punctuation ignored: "José  M. Pérez" = "jose m perez". */
export function normalizeSignatureName(name: string): string {
  return name
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/** The typed signature matches the printed name — always true when there's no printed name to match. */
export function signatureNameMatches(typed: string, printed: string | undefined | null): boolean {
  const want = normalizeSignatureName(printed ?? "");
  if (!want) return true;
  return normalizeSignatureName(typed) === want;
}
