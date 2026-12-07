import { describe, expect, it } from "vitest";
import { partQuantityConfirmText, partQuantityWarning, PART_QTY_WARN_ABOVE } from "./partQuantity";

describe("partQuantityWarning", () => {
  it("passes normal quantities", () => {
    for (const q of ["1", "2", " 3 ", 10, String(PART_QTY_WARN_ABOVE), "0", ""]) expect(partQuantityWarning(q)).toBeNull();
  });

  it("flags the invoice number typed into Qty and says so", () => {
    const w = partQuantityWarning("83669438", { invoiceNo: "0083669438", poNo: "HAP20260837792921_3", orderNo: "0156713376" });
    expect(w).toContain("83,669,438");
    expect(w).toContain("over 100");
    expect(w).toContain("Invoice No");
  });

  it("flags a price typed into Qty", () => {
    const w = partQuantityWarning("15.27", { partPrice: "15.27" });
    expect(w).toContain("isn't a whole number");
    expect(w).toContain("Part Price");
  });

  it("flags high, negative, fractional and non-numbers", () => {
    expect(partQuantityWarning("101")).toContain("over 100");
    expect(partQuantityWarning("-1")).toContain("below zero");
    expect(partQuantityWarning("1.5")).toContain("whole number");
    expect(partQuantityWarning("abc")).toContain("isn't a number");
    expect(partQuantityWarning("1,000")).toContain("1,000");
  });

  it("doesn't claim a match on short or unrelated numbers", () => {
    expect(partQuantityWarning("150", { invoiceNo: "0083669438" })).not.toContain("Invoice No");
    expect(partQuantityWarning("150", { orderNo: "15" })).not.toContain("Order No");
  });

  it("builds one confirm for several lines", () => {
    expect(partQuantityConfirmText([{ label: "K2483001", warning: "x" }])).toBe("K2483001: x\n\nSave anyway?");
    expect(partQuantityConfirmText([{ label: "A", warning: "x" }, { label: "B", warning: "y" }])).toBe("• A: x\n• B: y\n\nSave anyway?");
  });
});
