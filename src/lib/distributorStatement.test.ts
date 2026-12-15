import { describe, expect, it } from "vitest";
import { cleanStatementPo, closedSincePrevious, lineUpCredits, matchStatementLines, parseMarconeStatement, partInvoiceRows, statementChecks, statementLineKey, statementLineType, statementMoney, statementPo, statementRaNo, statementTotals, type StatementLine, type StatementLineMatch, type StatementPartRef } from "./distributorStatement";

// Rows as the page builds them from the PDF: one array of text cells per printed line.
const rows = (s: string) =>
  s
    .trim()
    .split("\n")
    .map((l) => l.split(" | "));

const SAMPLE = rows(`
November 2026 CUSTOMER STATEMENT
Account | *To Be Applied on 12/15/2026
162468 | ($365.19)
Marcone | Balance Due 12/20/2026
PO Box 88177
$90.00
Milwaukee, WI 53288-8177
OPEN CREDITS &PAYMENTS
Date | Document | Description | Due Date | Credit Amt. | Remaining Credit | Balance Due | Select
10/29/2026 | 78407507 | 7220516 | 10/29/2026 | ($266.64) | ($266.64) | $0.00
10/30/2026 | 78446421 | 1008499217-11-CB | 10/30/2026 | ($98.55) | ($98.55) | $0.00
($365.19) | ($365.19)
Apply to Oldest [_]
OPEN INVOICES
Date | Document | Description | Due Date | Invoice Amt. | Open | Balance Due | Select
09/30/2026 | 77610914 | 1008652324-12-SL | 10/30/2026 | $344.50 | $344.50 | $0.00
10/15/2026 | 78045283 | 1008515321-10-NV an | 11/14/2026 | $12.49 | $12.49 | $0.00
10/16/2026 | 78083933 | 1008841111-10-ATL | 11/15/2026 | $8.20 | $8.20 | $0.00
11/30/2026 | 79260849 | 1009751873-10-CB-2 | 12/30/2026 | $90.00 | $90.00 | $90.00
$455.19 | $455.19 | $90.00
Aged Summary by 11/30/2026 (by Posting Date)
30 Day | 60 Day | 90 Day | 120 Day | 120+ Days
USD | ($275.19) | $20.69 | $344.50 | $0.00 | $0.00
`);

describe("statementMoney", () => {
  it("reads printed amounts, brackets as negative", () => {
    expect(statementMoney("($266.64)")).toBe(-266.64);
    expect(statementMoney("$1,618.17")).toBe(1618.17);
    expect(statementMoney("$0.00")).toBe(0);
    expect(statementMoney("Select")).toBeNaN();
  });
});

describe("parseMarconeStatement", () => {
  const p = parseMarconeStatement(SAMPLE);

  it("reads the header", () => {
    expect(p.accountNo).toBe("162468");
    expect(p.statementMonth).toBe("2026-11-01");
    expect(p.title).toBe("November 2026 CUSTOMER STATEMENT");
    expect(p.creditsApplyDate).toBe("2026-12-15");
    expect(p.creditsTotal).toBe(-365.19);
    expect(p.balanceDueDate).toBe("2026-12-20");
    expect(p.balanceDue).toBe(90);
    expect(p.agedAsOf).toBe("2026-11-30");
    expect(p.aged).toEqual({ d30: -275.19, d60: 20.69, d90: 344.5, d120: 0, d120plus: 0 });
  });

  it("reads every line into its section, in order", () => {
    expect(p.lines.filter((l) => l.section === "credit").map((l) => l.documentNo)).toEqual(["78407507", "78446421"]);
    expect(p.lines.filter((l) => l.section === "invoice").map((l) => l.lineNo)).toEqual([1, 2, 3, 4]);
    const fee = p.lines.find((l) => l.documentNo === "78045283")!;
    expect(fee).toMatchObject({ description: "1008515321-10-NV an", docDate: "2026-10-15", dueDate: "2026-11-14", amount: 12.49, openAmount: 12.49, balanceDue: 0 });
    expect(p.skipped).toEqual([]);
  });

  it("checks the lines against the statement's own totals", () => {
    const checks = statementChecks(p);
    expect(checks.length).toBeGreaterThanOrEqual(6);
    expect(checks.filter((c) => !c.ok)).toEqual([]);
    expect(statementTotals(p.lines)).toMatchObject({ credits: -365.19, invoices: 455.19, balanceDue: 90, creditCount: 2, invoiceCount: 4 });
  });

  it("flags a line that doesn't add up", () => {
    const bad = parseMarconeStatement(SAMPLE.map((r) => (r[1] === "79260849" ? [...r.slice(0, 6), "$80.00"] : r)));
    expect(statementChecks(bad).find((c) => c.label.startsWith("Balance Due"))?.ok).toBe(false);
  });

  it("refuses a PDF that isn't a Marcone statement", () => {
    expect(() => parseMarconeStatement(rows("Invoice\nSomething | $1.00"))).toThrow(/customer statement/i);
    expect(() => parseMarconeStatement(rows("Acme November 2026 CUSTOMER STATEMENT\nx"))).toThrow(/Marcone/);
  });
});

describe("matchStatementLines", () => {
  const p = parseMarconeStatement(SAMPLE);
  const t = (id: string, ticketNo: string, location: string) => ({ id, ticketNo, location, status: "Completed" });
  const tickets = [t("t1", "1008652324-12", "St. Louis"), t("t2", "1009751873-10", "Columbus"), t("t3", "OTHER-1", "Memphis")];
  const byNo = new Map(tickets.map((x) => [x.ticketNo.toUpperCase(), x]));
  const byId = new Map(tickets.map((x) => [x.id, x]));
  const part = (id: string, ticketId: string, over: Partial<{ invoiceNo: string; creditNo: string; raNo: string }>) => ({ id, ticketId, partNo: "P" + id, status: "Used", invoiceNo: "", creditNo: "", raNo: "", ...over });
  const parts = [
    part("a", "t1", { invoiceNo: "77610914-1" }),
    part("b", "t1", { invoiceNo: "77610914-2" }),
    part("c", "t3", { creditNo: "78446421" }),
    part("d", "t3", { raNo: "7220516" }),
  ];
  const m = matchStatementLines(p.lines, parts, byNo, byId);
  const at = (doc: string) => m.get(`${p.lines.find((l) => l.documentNo === doc)!.section}:${p.lines.find((l) => l.documentNo === doc)!.lineNo}`)!;

  it("ties an invoice to the part lines with its invoice #", () => {
    expect(at("77610914")).toMatchObject({ partVia: "invoice", branch: "St. Louis" });
    expect(at("77610914").parts.map((x) => x.id)).toEqual(["a", "b"]);
    expect(at("77610914").tickets.map((x) => x.ticketNo)).toEqual(["1008652324-12"]);
  });

  it("ties a credit by Credit #, and an RA credit by RA #", () => {
    expect(at("78446421")).toMatchObject({ partVia: "credit", branch: "Memphis" });
    expect(at("78407507")).toMatchObject({ partVia: "ra" });
    expect(at("78407507").tickets[0].ticketNo).toBe("OTHER-1");
  });

  it("gives an REA# shipping charge the ticket / branch of the same RA #'s returned-part credit", () => {
    // The RA credit is tied through its Credit # (no part has RA 7300001); the shipping line only names the RA.
    const credit = { section: "credit" as const, lineNo: 50, docDate: "2026-11-02", documentNo: "78500001", description: "7300001", dueDate: "2026-11-02", amount: -40, openAmount: -40, balanceDue: 0 };
    const ship = { section: "invoice" as const, lineNo: 99, docDate: "2026-10-04", documentNo: "77711861", description: "REA#7300001", dueDate: "2026-11-03", amount: 12.49, openAmount: 12.49, balanceDue: 0 };
    const mm = matchStatementLines([credit, ship], [...parts, part("e", "t2", { creditNo: "78500001" })], byNo, byId);
    expect(mm.get("credit:50")).toMatchObject({ partVia: "credit", branch: "Columbus" });
    expect(mm.get("invoice:99")).toMatchObject({ branch: "Columbus", partVia: null, parts: [] });
    expect(mm.get("invoice:99")!.tickets[0].ticketNo).toBe("1009751873-10");
    // No line ties that RA # to a ticket → stays without a branch.
    const lone = { ...ship, lineNo: 98, description: "REA#7999999" };
    expect(matchStatementLines([lone], parts, byNo, byId).get("invoice:98")).toMatchObject({ branch: "", tickets: [] });
  });

  it("a ticket whose branch is \"Unknown\" takes the PO code's branch", () => {
    const unknown = t("t9", "SA-5093072", "Unknown");
    const line = { section: "invoice" as const, lineNo: 97, docDate: "2026-10-01", documentNo: "77644277", description: "SA-5093072-SA", dueDate: "2026-10-31", amount: 175.77, openAmount: 175.77, balanceDue: 0 };
    const mm = matchStatementLines([line], [], new Map([["SA-5093072", unknown]]), new Map([["t9", unknown]]));
    expect(mm.get("invoice:97")).toMatchObject({ branch: "San Antonio" });
    expect(mm.get("invoice:97")!.tickets[0].ticketNo).toBe("SA-5093072");
  });

  it("falls back to the PO #'s ticket, then to its branch code", () => {
    expect(at("79260849")).toMatchObject({ partVia: null, branch: "Columbus" });
    expect(at("79260849").tickets[0].ticketNo).toBe("1009751873-10");
    expect(at("78083933")).toMatchObject({ partVia: null, tickets: [], branch: "Atlanta" });
  });
});

describe("statementPo", () => {
  it("splits our PO # into ticket # and branch", () => {
    expect(statementPo("1008652324-12-SL")).toEqual({ ticketCandidates: ["1008652324-12"], branchCode: "SL", branch: "St. Louis" });
    expect(statementPo("26001511734DF-NV-3")).toMatchObject({ ticketCandidates: ["26001511734DF"], branch: "Nashville" });
    expect(statementPo("SA-4927270-RL-2")).toMatchObject({ ticketCandidates: ["SA-4927270"], branchCode: "RL" });
    expect(statementPo("1008841111-10-ATL-4").branch).toBe("Atlanta");
  });

  it("cleans the text Marcone cuts or adds", () => {
    expect(cleanStatementPo("1008515321-10-NV an")).toBe("1008515321-10-NV");
    expect(cleanStatementPo("26001175133DF-SV, 2")).toBe("26001175133DF-SV");
    expect(cleanStatementPo("O-3343398915BL -MG")).toBe("O-3343398915BL-MG");
    expect(statementPo("SA-5135936-1117-MB-").ticketCandidates).toEqual(["SA-5135936-1117", "SA-5135936"]);
    expect(statementPo("26001274446DFB-MP").ticketCandidates).toEqual(["26001274446DFB", "26001274446DF"]);
  });

  it("tells a returned part (RA #) from a PO credit, and a shipping charge (REA#) from a PO invoice", () => {
    expect(statementLineType({ section: "credit", description: "7220516" })).toBe("return");
    expect(statementLineType({ section: "credit", description: "SA-5497662-NV" })).toBe("po-credit");
    expect(statementLineType({ section: "invoice", description: "REA#7197253" })).toBe("shipping");
    expect(statementLineType({ section: "invoice", description: "1008652324-12-SL" })).toBe("po-invoice");
  });

  it("has no ticket for an RA # or a code-less description", () => {
    expect(statementPo("7220516").ticketCandidates).toEqual([]);
    expect(statementPo("REA#7197253").branch).toBe("");
    expect(statementRaNo("7220516")).toBe("7220516");
    expect(statementRaNo("REA#7197253")).toBe("7197253");
    expect(statementRaNo("1008652324-12-SL")).toBeNull();
  });
});

// ── Credits lined up with invoices / closed / sitting parts ──
const sl = (section: "credit" | "invoice", lineNo: number, documentNo: string, description: string, amount: number, docDate = "2026-11-01"): StatementLine => ({
  section, lineNo, docDate, documentNo, description, dueDate: docDate, amount, openAmount: amount, balanceDue: 0,
});
const pref = (over: Partial<StatementPartRef>): StatementPartRef => ({ id: "p", ticketId: null, partNo: "W1", status: "Part Ready", invoiceNo: "", creditNo: "", raNo: "", ...over });

describe("lineUpCredits", () => {
  it("lines up a credit with the invoice on the same PO, and says what is still owed", () => {
    const ls = [sl("invoice", 1, "79000001", "1009000001-10-CB", 100), sl("credit", 1, "78000001", "1009000001-10-CB", -40)];
    const lu = lineUpCredits(ls, new Map()).invoices.get("invoice:1")!;
    expect(lu.credits.map((c) => [c.credit.documentNo, c.amount, c.via])).toEqual([["78000001", 40, "po"]]);
    expect([lu.credited, lu.remaining, lu.state]).toEqual([40, 60, "partly"]);
  });

  it("never uses a credit twice: two invoices on one PO share one credit, oldest invoice first", () => {
    const ls = [
      sl("invoice", 1, "79000001", "1009000001-10-CB", 30, "2026-11-02"),
      sl("invoice", 2, "79000002", "1009000001-10-CB", 50, "2026-11-01"),
      sl("credit", 1, "78000001", "1009000001-10-CB", -60),
    ];
    const r = lineUpCredits(ls, new Map());
    expect(r.invoices.get("invoice:2")).toMatchObject({ credited: 50, remaining: 0, state: "credited" });
    expect(r.invoices.get("invoice:1")).toMatchObject({ credited: 10, remaining: 20, state: "partly" });
    expect(r.creditLeft.get("credit:1")).toBe(0);
  });

  it("an invoice with no credit is Not credited; a credit with no invoice is left over", () => {
    const ls = [sl("invoice", 1, "79000001", "1009000001-10-CB", 25), sl("credit", 1, "78000009", "1009999999-10-SL", -15)];
    const r = lineUpCredits(ls, new Map());
    expect(r.invoices.get("invoice:1")).toMatchObject({ credited: 0, remaining: 25, state: "none" });
    expect(r.creditLeft.get("credit:1")).toBe(15);
  });

  it("uses the AHS part first: its Credit #, then the RA # a returned-part credit is for", () => {
    const inv = sl("invoice", 1, "79000001", "1009000001-10-CB", 80);
    const byPart = sl("credit", 1, "78000005", "1008888888-10-SL", -30);
    const byRa = sl("credit", 2, "78000006", "7300001", -50);
    const part = pref({ invoiceNo: "79000001-1", creditNo: "78000005", raNo: "7300001" });
    const matches = new Map<string, StatementLineMatch>([[statementLineKey(inv), { tickets: [], parts: [part], partVia: "invoice", branch: "" }]]);
    const lu = lineUpCredits([inv, byPart, byRa], matches).invoices.get("invoice:1")!;
    expect(lu.credits.map((c) => c.via)).toEqual(["part", "ra"]);
    expect(lu.state).toBe("credited");
  });

  it("does not line up shipping charges (REA#)", () => {
    const ls = [sl("invoice", 1, "79000001", "REA#7300001", 12.49), sl("credit", 1, "78000006", "7300001", -50)];
    expect(lineUpCredits(ls, new Map()).invoices.size).toBe(0);
  });
});

describe("closedSincePrevious", () => {
  it("an invoice gone from this month's statement is closed — credited when its lined-up credit is gone too, else paid", () => {
    const prev = [
      sl("invoice", 1, "79000001", "1009000001-10-CB", 40),
      sl("invoice", 2, "79000002", "1009000002-10-CB", 70),
      sl("invoice", 3, "79000003", "1009000003-10-CB", 15),
      sl("credit", 1, "78000001", "1009000001-10-CB", -40),
    ];
    const now = [sl("invoice", 1, "79000003", "1009000003-10-CB", 15)];
    expect(closedSincePrevious(prev, now).map((c) => [c.invoice.documentNo, c.how])).toEqual([["79000001", "credited"], ["79000002", "paid"]]);
  });
});

describe("partInvoiceRows", () => {
  const isUsed = (st: string) => ["used", "claimed", "paid"].includes(st.trim().toLowerCase());
  const isReturned = (st: string) => /^ra\s*-/i.test(st.trim()) || st.trim().toLowerCase() === "defective";
  it("each part's own invoice: sitting, returned or credited back; used and not credited isn't listed", () => {
    const parts = [
      pref({ id: "a", partNo: "A", status: "Not Used & Stocked", invoiceNo: "79000001-1", invoiceDate: "2026-10-01", price: 20, qty: 2 }),
      pref({ id: "b", partNo: "B", status: "RA - PNN", invoiceNo: "79000002-1", invoiceDate: "2026-11-01", raNo: "7300009" }),
      pref({ id: "c", partNo: "C", status: "Used", invoiceNo: "79000003-1" }),
      pref({ id: "d", partNo: "D", status: "Part Ready", invoiceNo: "79000004-1", invoiceDate: "2026-09-01", creditedAt: "2026-11-20T00:00:00Z", creditSource: "Marcone" }),
      pref({ id: "e", partNo: "E", status: "Claimed", invoiceNo: "79000005-1", creditNo: "78000099" }),
      pref({ id: "f", partNo: "F", status: "Part Ready", invoiceNo: "" }),
      pref({ id: "g", partNo: "G", status: "Defective", invoiceNo: "79000007-1", creditAmount: 12.5 }),
    ];
    const lines = [sl("invoice", 1, "79000001", "1009000001-10-CB", 40)];
    const out = partInvoiceRows(parts, lines, "2026-12-01", isUsed, isReturned);
    expect(out.every((r) => r.statementCredit === null)).toBe(true);
    expect(out.map((r) => [r.part.partNo, r.state, r.days, r.value, r.invoiceOpen])).toEqual([
      ["A", "sitting", 61, 40, true],
      ["B", "returned", 30, 0, false],
      ["D", "credited", 91, 0, false],
      ["E", "credited", null, 0, false],
      ["G", "credited", null, 0, false],
    ]);
  });
});

describe("partInvoiceRows — credited on the Marcone statement", () => {
  const isUsed = (st: string) => ["used", "claimed", "paid"].includes(st.trim().toLowerCase());
  const isReturned = (st: string) => /^ra\s*-/i.test(st.trim());
  it("a returned-part credit for its RA #, or a credit document = its Credit #, counts as credited back", () => {
    const parts = [
      pref({ id: "r", partNo: "R", status: "RA - PNN", invoiceNo: "79000001-1", raNo: "7300001" }),
      pref({ id: "s", partNo: "S", status: "Part Ready", invoiceNo: "79000002-1", raNo: "7399999" }),
      pref({ id: "c", partNo: "C", status: "Claimed", invoiceNo: "79000003-1", creditNo: "78000005-1" }),
    ];
    const lines = [sl("credit", 1, "78000006", "7300001", -50), sl("credit", 2, "78000005", "1009000003-10-CB", -20)];
    const out = partInvoiceRows(parts, lines, "2026-12-01", isUsed, isReturned);
    const by = Object.fromEntries(out.map((r) => [r.part.partNo, r]));
    expect([by.R.state, by.R.statementCredit?.documentNo]).toEqual(["credited", "78000006"]);
    expect([by.S.state, by.S.statementCredit]).toEqual(["sitting", null]);
    expect([by.C.state, by.C.statementCredit?.documentNo]).toEqual(["credited", "78000005"]);
  });
});
