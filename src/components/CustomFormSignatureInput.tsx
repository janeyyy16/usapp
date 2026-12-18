/**
 * A custom form's Signature field, signed the same way as every other HR
 * form — useSignaturePad + SignaturePadControls: Type (the name in a cursive
 * font, the default) or Draw, plus the "my electronic signature is legally
 * binding" checkbox. Rendered by CustomFormRenderer in place of the Signature
 * element's own FillInput (which is in src/lib and can't import components).
 *
 * The answer is a PNG File (what the form already uploads for a signature),
 * or null until there's a signature AND the box is checked — so the field's
 * "required" check doubles as the consent check, as on the other forms.
 *
 * The typed signature always starts blank and is never filled in for the
 * signer (2026-12-18 — a pre-filled one let someone at the boss's computer
 * sign a candidate's offer with one checkbox). signerName is the form's
 * printed-name line for this signature (see CustomFormRenderer): when it's
 * shown on the form, the typed signature has to be that name
 * (src/lib/signatureName.ts). Drawing works as before. The saved image is
 * cropped to the ink (src/lib/signatureInk.ts) so it lands on its line.
 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { SIGNATURE_FONTS, useSignaturePad } from "@/hooks/useSignaturePad";
import { SignaturePadControls } from "@/components/SignaturePad";
import type { CustomFormField } from "@/lib/formElements";
import { signatureNameMatches } from "@/lib/signatureName";
import { trimSignatureDataUrl } from "@/lib/signatureInk";

export function CustomFormSignatureInput({
  field,
  onChange,
  signerName,
  signerNameShown,
  belowCanvas,
  controlsFirst,
}: {
  field: CustomFormField;
  onChange: (v: File | null) => void;
  /** The printed name for this signature, if the form has one. */
  signerName?: string;
  /** That name is on the form for the signer to see — then the typed signature must match it. */
  signerNameShown?: boolean;
  /** Rendered right under the signature — paper view puts the signing line and label here. */
  belowCanvas?: ReactNode;
  /** Controls above the signature instead of below (paper view: the signing line stays at the bottom, level with a Date beside it). */
  controlsFirst?: boolean;
}) {
  const width = field.config?.canvasWidth ?? 360;
  const height = field.config?.canvasHeight ?? 120;
  const pad = useSignaturePad({ defaultName: "", width, height });
  const [strokes, setStrokes] = useState(0);

  const mustMatch = signerNameShown && signerName?.trim() ? signerName.trim() : "";
  const typedOk = pad.mode !== "type" || signatureNameMatches(pad.typedName, mustMatch);

  // Report the signature as a File whenever it changes. Type mode redraws
  // the canvas once its cursive font has loaded, so wait for that (and a
  // frame) before reading it; a newer change supersedes an older read.
  const seq = useRef(0);
  const report = useCallback(async () => {
    const mine = ++seq.current;
    if (!typedOk) { onChange(null); return; }
    if (pad.mode === "type") {
      const font = SIGNATURE_FONTS.find((f) => f.id === pad.fontId) ?? SIGNATURE_FONTS[0];
      await document.fonts?.load(`40px ${font.family}`).catch(() => undefined);
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    }
    if (mine !== seq.current) return;
    const url = pad.toDataURL();
    if (!url) { onChange(null); return; }
    // Saved cropped to the ink, so it sits on its signing line on the finished document (src/lib/signatureInk.ts).
    const trimmed = await trimSignatureDataUrl(url);
    if (mine !== seq.current) return;
    const blob = await (await fetch(trimmed)).blob();
    if (mine === seq.current) onChange(new File([blob], `${field.id}-signature.png`, { type: "image/png" }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pad.mode, pad.fontId, pad.toDataURL, field.id, typedOk]);
  useEffect(() => { void report(); }, [report, pad.typedName, pad.consentGiven, strokes]);

  const endStroke = () => { pad.canvasProps.onPointerUp(); if (pad.mode === "draw") setStrokes((n) => n + 1); };

  const controls = (
    <div className="sig-controls flex flex-col items-center gap-1.5">
      <SignaturePadControls pad={pad} />
      {pad.mode === "type" && mustMatch && (
        typedOk ? (
          <p className="text-[11px] text-muted-foreground text-center max-w-sm">Type your full name to sign: <b>{mustMatch}</b></p>
        ) : (
          <p className={`text-[11px] text-center max-w-sm ${pad.typedName.trim() ? "text-red-300" : "text-muted-foreground"}`}>
            {pad.typedName.trim() ? "That doesn't match the name on this form. " : ""}Type your full name to sign: <b>{mustMatch}</b>
          </p>
        )
      )}
    </div>
  );
  return (
    <div className="flex flex-col gap-2 w-full">
      {controlsFirst && controls}
      <div>
        <canvas
          {...pad.canvasProps}
          onPointerUp={endStroke}
          onPointerLeave={endStroke}
          className={`${pad.canvasProps.className} rounded-md border border-white/20`}
          style={{ backgroundColor: field.config?.backgroundColor || "#ffffff", width: "100%", maxWidth: `${width}px`, height: "auto", aspectRatio: `${width} / ${height}` }}
        />
        {belowCanvas}
      </div>
      {!controlsFirst && controls}
    </div>
  );
}
