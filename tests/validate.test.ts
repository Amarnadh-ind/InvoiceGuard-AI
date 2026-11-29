import assert from "node:assert/strict";
import { approvalRule, isRealDate, validate } from "../lib/validate";
import { numberKey, vendorKey } from "../lib/normalise";
import { toMinor } from "../lib/money";
import { num, sanitiseExtraction } from "../lib/extract";
import type { Extraction, HistoryRow } from "../lib/types";

const F = <T,>(value: T | null, confidence: any = "high") => ({ value, confidence, source: value === null ? "" : String(value) });
const base = (): Extraction => ({
  document_type: "invoice", legibility: "good",
  vendor_name: F("Acme Supplies Ltd"), invoice_number: F("INV-0042"), invoice_date: F("2026-10-01"), due_date: F("2026-10-31"),
  po_number: F(null), currency: F("GBP"), subtotal: F(100), tax: F(20), total: F(120),
  line_items: [{ description: "Widgets", quantity: 10, unit_price: 10, amount: 100 }], other_currencies_seen: [], notes: "",
});
const today = new Date("2026-11-01");
const row = (o: Partial<HistoryRow> = {}): HistoryRow => ({ id: 1, vendor: "ACME Supplies Limited", invoice_number: "INV-0042", vendor_key: vendorKey("ACME Supplies Limited"),
  number_key: numberKey("INV-0042"), total_minor: 12000, currency: "GBP", invoice_date: "2026-10-01", file_hash: "abc", status: "approved", decided_by: "T", created_at: "2026-10-02T10:00:00Z", ...o });
const hist = [row()];
const V = (x: Extraction, others: HistoryRow[] = [], ctx: any = {}) => validate(x, others, { today, ...ctx });
const ids = (r: ReturnType<typeof validate>) => r.checks.map((c) => c.id);

let n = 0; const t = (name: string, fn: () => void) => { fn(); n++; console.log("ok -", name); };

// ---- original tests (adapted to the new signature) ----
t("number keys collapse formatting", () => {
  assert.equal(numberKey("INV-0042"), "42"); assert.equal(numberKey("inv 42"), "42"); assert.equal(numberKey("Invoice No. 00042"), "42");
  assert.notEqual(numberKey("INV-0042"), numberKey("INV-0043"));
});
t("vendor keys collapse suffixes", () => assert.equal(vendorKey("ACME Supplies Limited"), vendorKey("Acme Supplies Ltd.")));
t("clean invoice is green", () => assert.equal(V(base()).status, "green"));
t("subtotal+tax mismatch is red", () => { const x = base(); x.total = F(125); const r = V(x); assert.equal(r.status, "red"); assert.ok(ids(r).includes("total_math")); });
t("lines vs subtotal mismatch is red", () => { const x = base(); x.line_items[0].amount = 90; assert.equal(V(x).status, "red"); });
t("line qty*price mismatch is red", () => { const x = base(); x.line_items[0].quantity = 11; assert.equal(V(x).status, "red"); });
t("penny rounding tolerated", () => { const x = base(); x.total = F(120.01); assert.equal(V(x).status, "green"); });
t("low confidence total is yellow", () => { const x = base(); x.total = F(120, "low"); assert.equal(V(x).status, "yellow"); });
t("due before invoice is red", () => { const x = base(); x.due_date = F("2026-09-01"); assert.equal(V(x).status, "red"); });
t("non-GBP is yellow", () => { const x = base(); x.currency = F("USD"); assert.equal(V(x).status, "yellow"); });
t("credit note is yellow", () => { const x = base(); x.document_type = "credit_note"; assert.equal(V(x).status, "yellow"); });
t("unreadable is red", () => { const x = base(); x.legibility = "unreadable"; assert.equal(V(x).status, "red"); });
t("reformatted number + vendor name is caught as duplicate", () => {
  const x = base(); x.invoice_number = F("inv 42"); x.vendor_name = F("Acme Supplies Limited");
  const r = V(x, hist); assert.equal(r.status, "red"); assert.ok(ids(r).includes("dup_number"));
});
t("same vendor, amount, near date, different number is caught", () => {
  const x = base(); x.invoice_number = F("9999"); x.invoice_date = F("2026-10-05"); assert.ok(ids(V(x, hist)).includes("dup_amount"));
});
t("identical file hash is caught", () => assert.ok(ids(V({ ...base(), invoice_number: F("ZZ1"), total: F(1), subtotal: F(1), tax: F(0), line_items: [{ description: "x", quantity: 1, unit_price: 1, amount: 1 }] }, hist, { fileHash: "abc" })).includes("dup_file")));
t("different invoice from same vendor is NOT a duplicate", () => {
  const x = base(); x.invoice_number = F("INV-0043"); x.invoice_date = F("2026-10-25"); x.subtotal = F(200); x.tax = F(40); x.total = F(240); x.line_items[0].amount = 200; x.line_items[0].unit_price = 20;
  assert.equal(V(x, hist).status, "green");
});
t("rejected invoices do not block resubmission", () => assert.equal(V(base(), [row({ status: "rejected" })]).status, "green"));

// ---- new: calendar, money, pending duplicates, overrides, grounding, sanitising ----
t("impossible calendar dates are rejected", () => {
  assert.equal(isRealDate("2026-02-30"), false); assert.equal(isRealDate("2026-13-01"), false); assert.equal(isRealDate("2026-02-28"), true); assert.equal(isRealDate("2028-02-29"), true); assert.equal(isRealDate("2026-02-29"), false);
  const x = base(); x.invoice_date = F("2026-02-30"); x.due_date = F(null); const r = V(x); assert.equal(r.status, "red"); assert.ok(ids(r).includes("bad_date"));
});
t("money maths uses integer minor units (0.1 + 0.2)", () => {
  assert.equal(toMinor(0.1) + toMinor(0.2), toMinor(0.3)); assert.equal(toMinor(1.005), 101); assert.equal(toMinor(-12.34), -1234);
  const x = base(); x.line_items = [{ description: "a", quantity: 1, unit_price: 0.1, amount: 0.1 }, { description: "b", quantity: 1, unit_price: 0.2, amount: 0.2 }]; x.subtotal = F(0.3); x.tax = F(0.06); x.total = F(0.36);
  assert.equal(V(x).status, "green");
});
t("fractional quantities handled", () => { const x = base(); x.line_items = [{ description: "hours", quantity: 7.5, unit_price: 33.33, amount: 249.98 }]; x.subtotal = F(249.98); x.tax = F(50); x.total = F(299.98); assert.equal(V(x).status, "green"); });
t("missing invoice number is yellow (human review) and explains why", () => {
  const x = base(); x.invoice_number = F(null); const r = V(x); assert.equal(r.status, "yellow"); assert.match(r.checks.find((c) => c.id === "missing_invoice_number")!.message, /Duplicate detection/);
});
t("missing vendor or total is red", () => { const a = base(); a.total = F(null); const b = base(); b.vendor_name = F(null); assert.equal(V(a).status, "red"); assert.equal(V(b).status, "red"); });
t("a PENDING earlier invoice is a duplicate", () => {
  const x = base(); x.invoice_number = F("inv 42"); const r = V(x, [row({ id: 5, status: "pending" })], { selfId: 9 });
  assert.equal(r.status, "red"); assert.match(r.checks.find((c) => c.id === "dup_number")!.message, /waiting for review/);
});
t("an earlier pending copy is not blocked by a later pending copy", () => assert.equal(V(base(), [row({ id: 9, status: "pending" })], { selfId: 5 }).status, "green"));
t("an invoice never matches itself", () => assert.equal(V(base(), [row({ id: 7, status: "pending" })], { selfId: 7 }).status, "green"));
t("same invoice number from a DIFFERENT vendor is not a duplicate", () => { const x = base(); x.vendor_name = F("Brightway Lighting Ltd"); assert.equal(V(x, hist).status, "green"); });
t("same vendor alone is never a duplicate", () => { const x = base(); x.invoice_number = F("INV-0900"); x.invoice_date = F("2026-06-01"); x.due_date = F("2026-07-01"); x.total = F(240); x.subtotal = F(200); x.tax = F(40); x.line_items[0].amount = 200; x.line_items[0].unit_price = 20; assert.equal(V(x, hist).status, "green"); });
t("same amount but different currency is not an amount-duplicate", () => { const x = base(); x.invoice_number = F("9999"); x.currency = F("EUR"); assert.ok(!ids(V(x, hist)).includes("dup_amount")); });
t("approval rule: number/file duplicates are hard blocks, amount duplicates are overridable with a reason", () => {
  const a = base(); a.invoice_number = F("inv 42"); const ra = V(a, hist); assert.equal(approvalRule(ra.checks, ra.status).allowed, false);
  const b = base(); b.invoice_number = F("9999"); b.invoice_date = F("2026-10-05"); const rb = V(b, hist); const rule = approvalRule(rb.checks, rb.status);
  assert.equal(rule.allowed, true); assert.equal(rule.needsReason, true);
  const c = base(); c.total = F(125); const rc = V(c); assert.equal(approvalRule(rc.checks, rc.status).allowed, false);
  assert.deepEqual(approvalRule(V(base()).checks, "green"), { allowed: true, needsReason: false, blockers: [] });
});
t("grounding: quoted source text must exist in the PDF text layer", () => {
  const text = "Acme Supplies Ltd INVOICE Invoice No: INV-0042 Subtotal £100.00 VAT £20.00 TOTAL: £120.00";
  const x = base(); x.invoice_number.source = "Invoice No: INV-0042"; x.total.source = "TOTAL: £120.00"; x.vendor_name.source = "Acme Supplies Ltd"; x.subtotal.source = "Subtotal £100.00"; x.tax.source = "VAT £20.00";
  assert.equal(V(x, [], { docText: text }).status, "green");
  x.total.source = "TOTAL: £210.00"; const r = V(x, [], { docText: text }); assert.equal(r.status, "yellow"); assert.ok(ids(r).includes("ungrounded_total"));
});
t("multiple currencies on a document is yellow", () => { const x = base(); x.other_currencies_seen = ["USD"]; assert.ok(ids(V(x)).includes("mixed_currency")); });
t("sanitise: garbage and missing fields become safe nulls and low confidence", () => {
  const x = sanitiseExtraction({ total: { value: "£1,234.50", confidence: "banana", source: "x" }, line_items: [null, { description: 5, amount: "10" }], document_type: "weird" });
  assert.equal(x.total.value, 1234.5); assert.equal(x.total.confidence, "low"); assert.equal(x.document_type, "other"); assert.equal(x.vendor_name.value, null);
  assert.equal(x.line_items.length, 1); assert.equal(x.line_items[0].amount, 10); assert.equal(x.legibility, "poor");
  assert.throws(() => sanitiseExtraction("nope")); assert.throws(() => sanitiseExtraction(null)); assert.equal(num("(45.00)"), -45);
});
t("sanitise: dd/mm/yyyy dates become ISO with reduced confidence", () => {
  const x = sanitiseExtraction({ invoice_date: { value: "03/04/2026", confidence: "high", source: "03/04/2026" } });
  assert.equal(x.invoice_date.value, "2026-04-03"); assert.equal(x.invoice_date.confidence, "medium");
});
console.log(`\n${n} tests passed`);
