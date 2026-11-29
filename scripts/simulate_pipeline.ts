// NOT a model test. Feeds the hand-written GROUND TRUTH (with each invoice's defect injected) through the real
// validation + duplicate logic, to prove the verdict rules behave on the six required scenarios.
// Model accuracy is a separate, manual test (see VERIFICATION_LOG.md part C).
import { validate } from "../lib/validate";
import { derive } from "../lib/db";
import { pdfTextLayer } from "../lib/pdftext";
import fs from "node:fs";
import path from "node:path";
import type { Extraction, HistoryRow } from "../lib/types";
const dir = path.join(__dirname, "..", "test-invoices");
const truth = JSON.parse(fs.readFileSync(path.join(dir, "ground_truth.json"), "utf8"));
const F = (value: any, confidence = "high", source?: string) => ({ value, confidence, source: value === null ? "" : source ?? String(value) });
const mk = (o: Partial<Record<string, any>>): Extraction => ({
  document_type: "invoice", legibility: "good", vendor_name: F("Acme Supplies Ltd"), invoice_number: F("INV-0042"), invoice_date: F("2026-10-01"), due_date: F("2026-10-31"),
  po_number: F(null), currency: F("GBP"), subtotal: F(620), tax: F(124), total: F(744),
  line_items: [{ description: "Road salt 25kg bags", quantity: 40, unit_price: 9.5, amount: 380 }, { description: "Delivery", quantity: 1, unit_price: 45, amount: 45 }, { description: "Grit bin refill", quantity: 6, unit_price: 32.5, amount: 195 }],
  other_currencies_seen: [], notes: "", ...o } as Extraction);
const today = new Date("2026-11-29");
const db: HistoryRow[] = []; let id = 0;
const run = (label: string, expect: string, x: Extraction, opts: { hash: string; approve?: boolean; docText?: string }) => {
  const r = validate(x, db, { fileHash: opts.hash, docText: opts.docText, selfId: id + 1, today }); id++;
  const bad = r.checks.filter((c) => c.severity !== "pass").map((c) => c.id).join(", ") || "-";
  console.log(`${r.status === expect ? "PASS" : "FAIL"} | ${label} | expected ${expect} | actual ${r.status} | triggered: ${bad}`);
  if (opts.approve && r.status !== "red") db.push({ id, ...(derive(x) as any), file_hash: opts.hash, status: "approved", decided_by: "sim", created_at: "2026-11-29T00:00:00Z" });
};
(async () => {
const t10 = truth["10_scanned_image_only.pdf"];
const text01 = await pdfTextLayer(fs.readFileSync(path.join(dir, "01_clean.pdf")));
run("1 clean digital invoice (01), real PDF text layer", "green", mk({ vendor_name: F("Acme Supplies Ltd", "high", "Acme Supplies Ltd"), invoice_number: F("INV-0042", "high", "Invoice No: INV-0042"), subtotal: F(620, "high", "Subtotal: £620.00"), tax: F(124, "high", "VAT (20%): £124.00"), total: F(744, "high", "TOTAL: £744.00") }), { hash: "h01", approve: true, docText: text01 });
run("1b same invoice but model misquoted the total (source not in PDF)", "yellow", mk({ vendor_name: F("Acme Supplies Ltd", "high", "Acme Supplies Ltd"), invoice_number: F("INV-0043", "high", "Invoice No: INV-0043"), subtotal: F(620, "high", "Subtotal: £620.00"), tax: F(124, "high", "VAT (20%): £124.00"), total: F(744, "high", "TOTAL: £774.00"), invoice_date: F("2026-10-20"), due_date: F("2026-11-20") }), { hash: "h01b", docText: text01 });
run("2 scanned image-only PDF (10)", "green", mk({ vendor_name: F("Harbour Waste Services Ltd"), invoice_number: F("HW-30417"), invoice_date: F("2026-11-02"), due_date: F("2026-12-02"), subtotal: F(t10.subtotal), tax: F(t10.tax), total: F(t10.total), line_items: [{ description: "Bin collection", quantity: 8, unit_price: 41.25, amount: 330 }, { description: "Skip permit", quantity: 2, unit_price: 60, amount: 120 }] }), { hash: "h10" });
run("3 blurry rotated photo (02), model reports poor legibility", "yellow", mk({ legibility: "poor", vendor_name: F("Kestrel Highways Ltd", "medium"), invoice_number: F("KH-7781", "medium"), subtotal: F(321), tax: F(64.2), total: F(385.2), line_items: [{ description: "Pothole mix", quantity: 12, unit_price: 18.75, amount: 225 }, { description: "Cones", quantity: 4, unit_price: 24, amount: 96 }] }), { hash: "h02" });
run("4 missing invoice number (08)", "yellow", mk({ vendor_name: F("QuickSkips"), invoice_number: F(null), invoice_date: F(null), subtotal: F(420), tax: F(84), total: F(504), line_items: [{ description: "Skip hire 8 yard", quantity: 2, unit_price: 210, amount: 420 }] }), { hash: "h08" });
run("5 incorrect total, printed 100 too high (05)", "red", mk({ vendor_name: F("GreenEdge Landscapes Ltd"), invoice_number: F("GE-1190"), subtotal: F(2210), tax: F(442), total: F(2752), line_items: [{ description: "Grounds maintenance", quantity: 1, unit_price: 1850, amount: 1850 }, { description: "Equipment hire", quantity: 3, unit_price: 120, amount: 360 }] }), { hash: "h05" });
run("6 duplicate of #1, reformatted number + vendor + date (06)", "red", mk({ vendor_name: F("ACME Supplies Limited"), invoice_number: F("inv 42"), invoice_date: F("2026-10-04"), due_date: F("2026-11-03") }), { hash: "h06" });
run("7 credit note (04)", "yellow", mk({ document_type: "credit_note", invoice_number: F("CN-0007"), invoice_date: F("2026-11-05"), due_date: F(null), subtotal: F(-95), tax: F(-19), total: F(-114), line_items: [{ description: "Credit: returned road salt", quantity: -10, unit_price: 9.5, amount: -95 }] }), { hash: "h04" });
run("8 USD invoice (07)", "yellow", mk({ vendor_name: F("Northwind Software Inc"), invoice_number: F("NW-55012"), currency: F("USD"), subtotal: F(1200), tax: F(0), total: F(1200), line_items: [{ description: "Annual licence", quantity: 5, unit_price: 240, amount: 1200 }] }), { hash: "h07" });
run("9 impossible date 2026-02-30", "red", mk({ invoice_number: F("INV-7000"), invoice_date: F("2026-02-30"), due_date: F(null), subtotal: F(100), tax: F(20), total: F(120), line_items: [{ description: "x", quantity: 1, unit_price: 100, amount: 100 }] }), { hash: "h99" });
})();
