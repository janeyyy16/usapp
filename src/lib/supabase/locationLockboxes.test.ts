import { describe, expect, it } from "vitest";
import {
  describeLockboxLogEntry,
  formatFileSize,
  isLockboxMigrationMissing,
  lockboxChanges,
  lockboxPreviewKind,
  parseUnlockResult,
} from "./locationLockboxes";
import { cleanLockboxFileName, lockboxStorageName } from "@/lib/server/lockboxFilesBridge";

describe("lockboxChanges", () => {
  const before = { locationId: "loc-1", name: "Front door", notes: "" };

  it("sends nothing when nothing changed (a trimmed name counts as the same)", () => {
    expect(lockboxChanges(before, { locationId: "loc-1", name: " Front door ", notes: "" })).toEqual({});
  });

  it("sends only the changed fields, trimmed", () => {
    expect(lockboxChanges(before, { locationId: "loc-2", name: "Back door", notes: "Behind the shed" })).toEqual({
      location_id: "loc-2",
      name: "Back door",
      notes: "Behind the shed",
    });
  });
});

describe("parseUnlockResult", () => {
  it("reads each answer from the database", () => {
    expect(parseUnlockResult({ ok: true, expires_at: "2026-12-14T16:00:00Z" })).toEqual({ ok: true, manager: false, expiresAt: "2026-12-14T16:00:00Z" });
    expect(parseUnlockResult({ ok: true, manager: true })).toEqual({ ok: true, manager: true, expiresAt: null });
    expect(parseUnlockResult({ ok: false, reason: "wrong_code", tries_left: 3 })).toEqual({ ok: false, reason: "wrong_code", triesLeft: 3 });
    expect(parseUnlockResult({ ok: false, reason: "too_many", retry_at: "2026-12-14T16:15:00Z" })).toEqual({ ok: false, reason: "too_many", retryAt: "2026-12-14T16:15:00Z" });
    expect(parseUnlockResult({ ok: false, reason: "no_code" })).toEqual({ ok: false, reason: "no_code" });
  });
});

describe("describeLockboxLogEntry", () => {
  it("words each kind of change", () => {
    expect(describeLockboxLogEntry({ action: "created", oldValue: null, newValue: null })).toBe("Lock box added");
    expect(describeLockboxLogEntry({ action: "code_changed", oldValue: null, newValue: "4321" })).toBe("Code set: 4321");
    expect(describeLockboxLogEntry({ action: "code_changed", oldValue: "4321", newValue: "5555" })).toBe("Code changed: 4321 → 5555");
    expect(describeLockboxLogEntry({ action: "unlocked", oldValue: null, newValue: null })).toBe("Opened with the code");
    expect(describeLockboxLogEntry({ action: "wrong_code", oldValue: null, newValue: null })).toBe("Wrong code entered");
    expect(describeLockboxLogEntry({ action: "moved", oldValue: "Atlanta", newValue: "Birmingham" })).toBe("Moved to another branch: Atlanta → Birmingham");
    expect(describeLockboxLogEntry({ action: "file_added", oldValue: null, newValue: "Lease.pdf" })).toBe("File added: Lease.pdf");
    expect(describeLockboxLogEntry({ action: "file_viewed", oldValue: null, newValue: "Lease.pdf" })).toBe("File viewed: Lease.pdf");
    expect(describeLockboxLogEntry({ action: "file_downloaded", oldValue: null, newValue: "Lease.pdf" })).toBe("File downloaded: Lease.pdf");
    expect(describeLockboxLogEntry({ action: "file_removed", oldValue: "Lease.pdf", newValue: null })).toBe("File removed: Lease.pdf");
  });
});

describe("lockboxPreviewKind", () => {
  it("picks how the pop-up shows a file", () => {
    expect(lockboxPreviewKind("Lease.PDF", null)).toBe("pdf");
    expect(lockboxPreviewKind("scan", "application/pdf")).toBe("pdf");
    expect(lockboxPreviewKind("photo.jpeg", "image/jpeg")).toBe("image");
    expect(lockboxPreviewKind("Inventory.xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")).toBe("sheet");
    expect(lockboxPreviewKind("old.xls", "")).toBe("sheet");
    expect(lockboxPreviewKind("list.csv", "text/csv")).toBe("sheet");
    expect(lockboxPreviewKind("readme.txt", "text/plain")).toBe("text");
    expect(lockboxPreviewKind("walkthrough.mp4", "video/mp4")).toBe("video");
    expect(lockboxPreviewKind("Agreement.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document")).toBe("none");
    expect(lockboxPreviewKind("photo.heic", "image/heic")).toBe("none");
    expect(lockboxPreviewKind("archive.zip", "application/zip")).toBe("none");
  });
});

describe("file names on the server", () => {
  it("cleans the shown name", () => {
    expect(cleanLockboxFileName("  Lease\u0000 2026.pdf ")).toBe("Lease 2026.pdf");
    expect(cleanLockboxFileName("../../etc/passwd")).toBe(".. .. etc passwd");
    expect(cleanLockboxFileName("   ")).toBeNull();
  });

  it("makes a safe stored name that keeps the extension", () => {
    expect(lockboxStorageName("Lease agreement (signed).pdf")).toBe("Lease_agreement_signed_.pdf");
    expect(lockboxStorageName("..hidden")).toBe("hidden");
    const long = lockboxStorageName(`${"a".repeat(150)}.xlsx`);
    expect(long.length).toBe(100);
    expect(long.endsWith(".xlsx")).toBe(true);
  });
});

describe("formatFileSize", () => {
  it("formats bytes, KB and MB", () => {
    expect(formatFileSize(null)).toBe("");
    expect(formatFileSize(512)).toBe("512 B");
    expect(formatFileSize(350 * 1024)).toBe("350 KB");
    expect(formatFileSize(1.25 * 1024 * 1024)).toBe("1.3 MB");
  });
});

describe("isLockboxMigrationMissing", () => {
  it("spots a missing table, not other errors", () => {
    expect(isLockboxMigrationMissing({ code: "42P01", message: 'relation "location_lockboxes" does not exist' })).toBe(true);
    expect(isLockboxMigrationMissing({ code: "PGRST205", message: "Could not find the table 'public.location_lockboxes' in the schema cache" })).toBe(true);
    expect(isLockboxMigrationMissing({ code: "42501", message: 'new row violates row-level security policy for table "location_lockboxes"' })).toBe(false);
    expect(isLockboxMigrationMissing(null)).toBe(false);
  });
});
