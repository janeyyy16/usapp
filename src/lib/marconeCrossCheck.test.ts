import { describe, expect, it } from "vitest";
import {
  branchLabel,
  invoiceCrossCheck,
  invoiceFromApi,
  isRaLine,
  isReturnLabel,
  raBranchChecker,
  raFromApi,
  raLookupRange,
  raNotFound,
  type MarconeInvoiceInfo,
  type MarconeRa,
  type RaCheckContext,
} from "./marconeCrossCheck";
import type { StatementLine, StatementLineMatch, StatementPartRef, StatementTicketRef } from "./distributorStatement";

const line = (over: Partial<StatementLine>): StatementLine => ({
  section: "invoice",
  lineNo: 1,
  docDate: "2026-10-01",
  documentNo: "77000001",
  description: "1008000001-12-MP",
  dueDate: "2026-10-31",
  amount: 100,
  openAmount: 100,
  balanceDue: 0,
  ...over,
});

const part = (over: Partial<StatementPartRef>): StatementPartRef => ({ id: "p", ticketId: null, partNo: "", status: "", invoiceNo: "", creditNo: "", raNo: "", ...over });
const ticket = (id: string, ticketNo: string, location: string): StatementTicketRef => ({ id, ticketNo, location, status: "" });

const ra = (raNo: string, items: Array<{ invoiceNo: string; partNo?: string; creditMemo?: string }>): MarconeRa => ({
  raNo,
  found: true,
  enteredDate: "2026-09-30",
  status: "Complete",
  trackingNo: "",
  referenceNo: "",
  items: items.map((it, i) => ({ invoiceNo: it.invoiceNo, lineNo: i + 1, make: "", partNo: it.partNo ?? "", description: "", returned: 1, reason: "Not Needed-Part Return", price: 10, creditMemo: it.creditMemo ?? "", creditMemoDate: "", approved: true, rejectReason: "" })),
});

const inv = (invoiceNo: string, poNumber: string, over: Partial<MarconeInvoiceInfo> = {}): MarconeInvoiceInfo => ({
  invoiceNo,
  found: true,
  error: "",
  poNumber,
  shipToCity: "",
  shipToState: "",
  deliveryCharge: 11.3,
  salesTax: 0,
  totalCharge: 100,
  shippingMethod: "FEDEX-GND",
  warehouse: "PEORIA",
  orderDate: "",
  invoiceDate: "",
  status: "",
  items: [],
  ...over,
});

const ctx = (over: Partial<RaCheckContext>): RaCheckContext => ({ ras: new Map(), invoices: new Map(), statementPos: new Map(), parts: [], ticketsById: new Map(), ...over });

describe("reading Marcone's answers", () => {
  it("reads an RA: the original invoice # as text, the credit memo trimmed, dates as YYYY-MM-DD", () => {
    const r = raFromApi({
      returnAuthorizationId: 7197253,
      enteredDate: "2026-09-30T00:00:00",
      status: "Complete",
      returnAuthorizationItems: [{ invoiceNumber: 77285757, creditMemo: " 77947286", invoiceDate: "2026-09-18T00:00:00", lineNumber: 2, partNumber: "5304534515", returned: 1, returnReason: "Not Needed-Part Return", price: 168.19, isApproved: true }],
    });
    expect(r).toMatchObject({ raNo: "7197253", found: true, enteredDate: "2026-09-30", status: "Complete" });
    expect(r?.items[0]).toMatchObject({ invoiceNo: "77285757", creditMemo: "77947286", partNo: "5304534515", lineNo: 2, price: 168.19, approved: true });
    expect(raFromApi({})).toBeNull();
  });

  it("reads an invoice: the order with that invoice #, its delivery charge, tax, total, PO # and ship-to city", () => {
    const i = invoiceFromApi("77644406", [
      { invoiceNumber: "77000000", poNumber: "OTHER-MP" },
      { invoiceNumber: "77644406", poNumber: "SA-5296040-JB", deliveryCharge: 11.3, salesTax: 0, totalCharge: 47.64, shippingMethod: "FEDEX-GND", shipTo: { city: "JONESBORO", state: "AR" }, warehouse: { name: "APPLIANCE LENEXA" }, orderItems: [{ partNumber: "W1", shipped: 1, billedPrice: 36.34 }] },
    ]);
    expect(i).toMatchObject({ invoiceNo: "77644406", found: true, poNumber: "SA-5296040-JB", deliveryCharge: 11.3, salesTax: 0, totalCharge: 47.64, shipToCity: "JONESBORO", shipToState: "AR", warehouse: "APPLIANCE LENEXA" });
    expect(i.items[0]).toMatchObject({ partNo: "W1", shipped: 1, billedPrice: 36.34 });
    expect(invoiceFromApi("1", [])).toMatchObject({ found: false, error: "Order not found." });
  });
});

describe("branchLabel", () => {
  it("spells a branch one way", () => {
    expect(branchLabel("Jackson,TN")).toBe("Jackson, TN");
    expect(branchLabel("st louis")).toBe("St. Louis");
    expect(branchLabel(" Foo ,Bar ")).toBe("Foo, Bar");
    expect(branchLabel("")).toBe("");
  });
});

describe("an RA's branch from AHS and Marcone", () => {
  const tMemphis = ticket("t1", "1008000001", "Memphis");
  const tAtlanta = ticket("t2", "1008000002", "Atlanta");
  const tickets = new Map([tMemphis, tAtlanta].map((t) => [t.id, t]));

  it("confirmed: the AHS part on the original invoice and Marcone's PO # name the same branch", () => {
    const c = raBranchChecker(
      ctx({
        ras: new Map([["7197253", ra("7197253", [{ invoiceNo: "77285757", partNo: "5304534515" }])]]),
        invoices: new Map([["77285757", inv("77285757", "1008000001-12-MP")]]),
        parts: [part({ id: "a", ticketId: "t1", partNo: "5304534515", invoiceNo: "77285757-2" })],
        ticketsById: tickets,
      }),
    )("7197253");
    expect(c).toMatchObject({ state: "confirmed", branch: "Memphis", ahsBranches: ["Memphis"], marconeBranches: ["Memphis"], invoicesToLookUp: [] });
    expect(c.evidence.map((e) => e.source)).toEqual(["ahs", "marcone"]);
  });

  it("marcone only, from the lookup or else the PO # printed on a saved statement", () => {
    const viaLookup = raBranchChecker(ctx({ ras: new Map([["7000001", ra("7000001", [{ invoiceNo: "1" }])]]), invoices: new Map([["1", inv("1", "26001351649DF-NO")]]) }))("7000001");
    expect(viaLookup).toMatchObject({ state: "marcone", branch: "New Orleans" });
    const viaStatement = raBranchChecker(ctx({ ras: new Map([["7000001", ra("7000001", [{ invoiceNo: "1" }])]]), statementPos: new Map([["1", "1008305891-12-JV"]]) }))("7000001");
    expect(viaStatement).toMatchObject({ state: "marcone", branch: "Jacksonville", invoicesToLookUp: [] });
    expect(viaStatement.evidence[0].how).toContain("Marcone statement");
  });

  it("ahs only: the AHS part with the RA #, before Marcone is asked", () => {
    const c = raBranchChecker(ctx({ parts: [part({ ticketId: "t2", partNo: "X", raNo: "7000002" })], ticketsById: tickets }))("7000002");
    expect(c).toMatchObject({ state: "ahs", branch: "Atlanta", ra: null });
  });

  it("ahs: the line's own ticket (tied through the same RA's credit) counts too", () => {
    const match: StatementLineMatch = { tickets: [tAtlanta], parts: [], partVia: null, branch: "Atlanta" };
    expect(raBranchChecker(ctx({}))("7000009", match)).toMatchObject({ state: "ahs", branch: "Atlanta" });
  });

  it("conflict: AHS and Marcone name different branches — no branch counted", () => {
    const c = raBranchChecker(
      ctx({
        ras: new Map([["7000003", ra("7000003", [{ invoiceNo: "2" }])]]),
        invoices: new Map([["2", inv("2", "1008000001-12-MP")]]),
        parts: [part({ ticketId: "t2", raNo: "7000003" })],
        ticketsById: tickets,
      }),
    )("7000003");
    expect(c).toMatchObject({ state: "conflict", branch: "", ahsBranches: ["Atlanta"], marconeBranches: ["Memphis"] });
  });

  it("split: the RA's parts were bought for two branches", () => {
    const c = raBranchChecker(
      ctx({
        ras: new Map([["7000004", ra("7000004", [{ invoiceNo: "3" }, { invoiceNo: "4" }])]]),
        invoices: new Map([["3", inv("3", "1-12-MP")], ["4", inv("4", "2-12-NV")]]),
      }),
    )("7000004");
    expect(c).toMatchObject({ state: "split", branch: "" });
  });

  it("unchecked until Marcone is asked; then the invoices still to look up", () => {
    expect(raBranchChecker(ctx({}))("7000005")).toMatchObject({ state: "unchecked", invoicesToLookUp: [] });
    expect(raBranchChecker(ctx({ ras: new Map([["7000005", ra("7000005", [{ invoiceNo: "5" }])]]) }))("7000005")).toMatchObject({ state: "unchecked", invoicesToLookUp: ["5"] });
  });

  it("none: Marcone has no such RA, or its invoice has no branch code, and AHS has nothing", () => {
    expect(raBranchChecker(ctx({ ras: new Map([["7000006", raNotFound("7000006")]]) }))("7000006")).toMatchObject({ state: "none", branch: "" });
    const noCode = raBranchChecker(ctx({ ras: new Map([["7000006", ra("7000006", [{ invoiceNo: "6" }])]]), invoices: new Map([["6", inv("6", "PTA20260937838528-J")]]) }))("7000006");
    expect(noCode).toMatchObject({ state: "none", invoicesToLookUp: [] });
    const notFound = raBranchChecker(ctx({ ras: new Map([["7000006", ra("7000006", [{ invoiceNo: "6" }])]]), invoices: new Map([["6", { ...inv("6", ""), found: false }]]) }))("7000006");
    expect(notFound).toMatchObject({ state: "none", invoicesToLookUp: [] });
  });

  it("uses the returned part # on the original invoice when AHS has it there", () => {
    const c = raBranchChecker(
      ctx({
        ras: new Map([["7000007", ra("7000007", [{ invoiceNo: "7", partNo: "WR-55X" }])]]),
        invoices: new Map([["7", inv("7", "1-12-MP")]]),
        parts: [part({ id: "a", ticketId: "t1", partNo: "wr55x", invoiceNo: "7-1" }), part({ id: "b", ticketId: "t2", partNo: "OTHER", invoiceNo: "7-2" })],
        ticketsById: tickets,
      }),
    )("7000007");
    expect(c).toMatchObject({ state: "confirmed", branch: "Memphis" });
  });

  it("the AHS part with the RA's credit memo as its Credit #", () => {
    const c = raBranchChecker(ctx({ ras: new Map([["7000008", ra("7000008", [{ invoiceNo: "", creditMemo: "78000001" }])]]), parts: [part({ ticketId: "t2", creditNo: "78000001" })], ticketsById: tickets }))("7000008");
    expect(c).toMatchObject({ state: "ahs", branch: "Atlanta" });
  });

  it("an AHS ticket with branch \"Unknown\" names no branch — Marcone's PO decides", () => {
    const c = raBranchChecker(
      ctx({
        ras: new Map([["7000011", ra("7000011", [{ invoiceNo: "11" }])]]),
        invoices: new Map([["11", inv("11", "SA-5093072-SA")]]),
        parts: [part({ ticketId: "u", raNo: "7000011" })],
        ticketsById: new Map([["u", ticket("u", "SA-5093072", "Unknown")]]),
      }),
    )("7000011");
    expect(c).toMatchObject({ state: "marcone", branch: "San Antonio", ahsBranches: [] });
  });

  it("the same branch spelled two ways still agrees", () => {
    const c = raBranchChecker(
      ctx({
        ras: new Map([["7000010", ra("7000010", [{ invoiceNo: "10" }])]]),
        invoices: new Map([["10", inv("10", "1008-10-JT")]]),
        parts: [part({ ticketId: "t9", raNo: "7000010" })],
        ticketsById: new Map([["t9", ticket("t9", "9", "Jackson,TN")]]),
      }),
    )("7000010");
    expect(c).toMatchObject({ state: "confirmed", branch: "Jackson, TN" });
  });
});

describe("RA lines and the lookup range", () => {
  it("REA# charges and RA credits are RA lines; PO lines aren't", () => {
    expect(isRaLine({ section: "invoice", description: "REA#7197253" })).toBe(true);
    expect(isRaLine({ section: "credit", description: "7220516" })).toBe(true);
    expect(isRaLine({ section: "invoice", description: "1008-12-MP" })).toBe(false);
    expect(isRaLine({ section: "credit", description: "1008-12-MP" })).toBe(false);
  });

  it("covers REA# dates as they are and RA credits 90 days back", () => {
    expect(
      raLookupRange([
        line({ section: "invoice", description: "REA#7000001", docDate: "2026-10-05" }),
        line({ section: "credit", description: "7000002", docDate: "2026-11-20" }),
        line({ description: "1-12-MP", docDate: "2026-01-01" }),
      ]),
    ).toEqual({ startDate: "2026-08-22", endDate: "2026-11-20" });
    expect(raLookupRange([line({})])).toBeNull();
  });
});

describe("an invoice line against Marcone and AHS", () => {
  const match = (location: string): StatementLineMatch => ({ tickets: [ticket("t", "1008000001", location)], parts: [], partVia: null, branch: location });

  it("no flags when Marcone's total and PO # match and the ticket's branch is the PO code's", () => {
    expect(invoiceCrossCheck(line({ amount: 100 }), match("Memphis"), inv("77000001", "1008000001-12-MP")).flags).toEqual([]);
  });

  it("a PO # cut short on the statement is the same PO", () => {
    expect(invoiceCrossCheck(line({ description: "1008515321-10-NV an" }), undefined, inv("x", "1008515321-10-NV-AN")).flags).toEqual([]);
  });

  it("flags a different total, a different PO # and a different branch", () => {
    const c = invoiceCrossCheck(line({ amount: 100 }), match("Atlanta"), inv("x", "1009999999-12-SL", { totalCharge: 111.3 }));
    expect(c.flags.map((f) => f.kind).sort()).toEqual(["branch", "po", "total"]);
  });

  it("a ticket whose branch is \"Unknown\" isn't a different branch", () => {
    expect(invoiceCrossCheck(line({ description: "SA-5093072-SA" }), match("Unknown"), undefined).flags).toEqual([]);
  });

  it("not looked up yet: no Marcone flags, info null", () => {
    expect(invoiceCrossCheck(line({}), undefined, undefined)).toEqual({ info: null, returnLabel: false, flags: [] });
  });

  it("an invoice whose only line is REAReturn is a return label, not delivery", () => {
    const label = inv("78045283", "1008515321-10-NV and 26001425295DF-NV", { deliveryCharge: 12.49, totalCharge: 12.49, items: [{ partNo: "REAReturn", description: "", ordered: 1, shipped: 1, returned: 0, price: 0, billedPrice: 0, status: "OK" }] });
    expect(isReturnLabel(label)).toBe(true);
    expect(invoiceCrossCheck(line({ amount: 12.49, description: "1008515321-10-NV an" }), undefined, label)).toMatchObject({ returnLabel: true, flags: [] });
    // Parts on it too, nothing on it, or not found: not a return label.
    expect(isReturnLabel({ ...label, items: [...label.items, { ...label.items[0], partNo: "WR55X10942" }] })).toBe(false);
    expect(isReturnLabel({ ...label, items: [] })).toBe(false);
    expect(isReturnLabel({ ...label, found: false })).toBe(false);
    expect(isReturnLabel(null)).toBe(false);
  });
});
