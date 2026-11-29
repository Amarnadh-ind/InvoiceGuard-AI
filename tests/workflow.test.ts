// Database + approval workflow against REAL Postgres semantics (PGlite in memory), including the unique-index concurrency guard.
process.env.PGLITE_DIR = "memory://";
delete process.env.DATABASE_URL;
import assert from "node:assert/strict";
import { NextRequest } from "next/server";

const F = (value: any, confidence = "high") => ({ value, confidence, source: value === null ? "" : String(value) });
const mk = (num: string, total: number, vendor = "Acme Supplies Ltd", date = "2026-10-01"): any => ({
  document_type: "invoice", legibility: "good", vendor_name: F(vendor), invoice_number: F(num), invoice_date: F(date), due_date: F("2026-12-30"), po_number: F(null),
  currency: F("GBP"), subtotal: F(total), tax: F(0), total: F(total), line_items: [{ description: "Item", quantity: 1, unit_price: total, amount: total }], other_currencies_seen: [], notes: "" });
const post = (url: string, method: string, body: any) => new NextRequest("http://x" + url, { method, body: JSON.stringify(body), headers: { "content-type": "application/json" } });

(async () => {
  const { insertInvoice, listInvoices, getInvoice, decide, stats, AlreadyDecidedError, DuplicateApprovedError } = await import("../lib/db");
  const { validate } = await import("../lib/validate");
  const { POST, PUT } = await import("../app/api/approve/route");
  let n = 0; const ok = (m: string) => { n++; console.log("ok -", m); };
  const add = async (x: any, hash: string) => { const { checks, status } = validate(x, await listInvoices(), { fileHash: hash }); return insertInvoice({ filename: hash + ".pdf", file_hash: hash, extraction: x, checks, traffic: status, doc_text: "" }); };

  // 1. approve a clean invoice through the route
  const a = await add(mk("INV-0042", 100), "h1");
  assert.equal((await getInvoice(a))!.traffic, "green"); ok("clean invoice stored as pending + green");
  let r: Response = await POST(post("/api/approve", "POST", { id: a, decision: "approved", approver: "" })); assert.equal(r.status, 400); ok("approval without a name is refused");
  r = await POST(post("/api/approve", "POST", { id: a, decision: "approved", approver: "Priya", note: "matches PO" })); assert.equal(r.status, 200);
  let rec = (await getInvoice(a))!; assert.equal(rec.status, "approved"); assert.equal(rec.decided_by, "Priya"); assert.equal(rec.review_note, "matches PO"); assert.ok(rec.decided_at); ok("approve persists decision, name, note, timestamp");
  r = await POST(post("/api/approve", "POST", { id: a, decision: "rejected", approver: "Sam" })); assert.equal(r.status, 409); ok("an already-decided invoice cannot be decided again");

  // 2. reformatted resubmission is red, hard-blocked
  const b = await add(mk("inv 42", 100, "ACME Supplies Limited", "2026-10-04"), "h2");
  const rb = (await getInvoice(b))!; assert.equal(rb.traffic, "red"); assert.ok(rb.checks.some((c) => c.id === "dup_number")); ok("reformatted resubmission is stored as red duplicate");
  r = await POST(post("/api/approve", "POST", { id: b, decision: "approved", approver: "Priya", overrideReason: "I just want to approve it anyway please" }));
  assert.equal(r.status, 409); assert.equal((await getInvoice(b))!.status, "pending"); ok("duplicate cannot be approved, even with an override reason");
  r = await POST(post("/api/approve", "POST", { id: b, decision: "rejected", approver: "Priya", note: "duplicate of #" + a })); assert.equal(r.status, 200); ok("duplicate can be rejected");

  // 3. editing a misread field re-runs validation server-side
  const wrong = mk("INV-0100", 90, "Acme Supplies Ltd", "2026-10-20"); wrong.total = F(150); // misread total
  const c = await add(wrong, "h3"); assert.equal((await getInvoice(c))!.traffic, "red");
  r = await POST(post("/api/approve", "POST", { id: c, decision: "approved", approver: "Priya" })); assert.equal(r.status, 409); ok("maths mismatch blocks approval");
  const fixed = mk("INV-0100", 90, "Acme Supplies Ltd", "2026-10-20");
  r = await PUT(post("/api/approve", "PUT", { id: c, extraction: fixed })); assert.equal(r.status, 200);
  rec = (await getInvoice(c))!; assert.equal(rec.traffic, "green"); assert.equal(rec.extraction.total.source, "(edited by clerk)"); ok("clerk fix is saved, marked as edited, and validation re-runs to green");

  // 4. amount-duplicate (different number) needs a written reason
  const d = await add(mk("INV-0200", 500, "Kestrel Highways Ltd", "2026-10-10"), "h4"); await POST(post("/api/approve", "POST", { id: d, decision: "approved", approver: "Priya" }));
  const e = await add(mk("INV-0201", 500, "Kestrel Highways Ltd", "2026-10-12"), "h5"); assert.ok((await getInvoice(e))!.checks.some((k) => k.id === "dup_amount"));
  r = await POST(post("/api/approve", "POST", { id: e, decision: "approved", approver: "Priya" })); assert.equal(r.status, 409); ok("possible amount-duplicate refuses approval without a reason");
  r = await POST(post("/api/approve", "POST", { id: e, decision: "approved", approver: "Priya", overrideReason: "Second monthly hire, different PO" })); assert.equal(r.status, 200);
  assert.equal((await getInvoice(e))!.override_reason, "Second monthly hire, different PO"); ok("override with reason is allowed and recorded");

  // 5. pending-vs-pending: later upload is flagged against the earlier pending one, earlier is not blocked
  const p1 = await add(mk("INV-0300", 77, "Brightway Lighting Ltd"), "h6"); const p2 = await add(mk("INV 300", 77, "Brightway Lighting Ltd"), "h7");
  assert.equal((await getInvoice(p1))!.traffic, "green"); assert.equal((await getInvoice(p2))!.traffic, "red"); ok("duplicate detected against a PENDING invoice");
  r = await POST(post("/api/approve", "POST", { id: p1, decision: "approved", approver: "Priya" })); assert.equal(r.status, 200); ok("earlier pending copy can still be approved");

  // 6. concurrency: two pending rows the checker did not link, approved at the same instant. The DB index lets exactly one through.
  const x1 = mk("INV-0400", 10, "Race Ltd"), x2 = mk("INV-0400", 10, "Race Ltd");
  const mkRow = async (x: any, h: string) => insertInvoice({ filename: h, file_hash: h, extraction: x, checks: [], traffic: "green", doc_text: "" });
  const [i1, i2] = [await mkRow(x1, "r1"), await mkRow(x2, "r2")];
  const res = await Promise.allSettled([i1, i2].map((id, k) => decide(id, { decision: "approved", by: "u" + k, note: null, overrideReason: null, extraction: x1, checks: [], traffic: "green" })));
  assert.equal(res.filter((s) => s.status === "fulfilled").length, 1); assert.ok(res.some((s) => s.status === "rejected" && (s as any).reason instanceof DuplicateApprovedError)); ok("concurrent approvals of the same invoice: exactly one succeeds");
  await assert.rejects(decide(i1, { decision: "approved", by: "u", note: null, overrideReason: null, extraction: x1, checks: [], traffic: "green" }), AlreadyDecidedError); ok("double-click / replay is rejected");

  // 7. dashboard stats
  const s = stats(await listInvoices()); assert.equal(s.total, (await listInvoices()).length); assert.ok(s.approved >= 4 && s.rejected === 1 && s.duplicates >= 2); ok("dashboard counts are consistent: " + JSON.stringify(s));
  console.log(`\n${n} workflow tests passed`);
  process.exit(0);
})().catch((e) => { console.error("FAILED:", e); process.exit(1); });
