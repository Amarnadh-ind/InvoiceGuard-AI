// Model-free check: does each test PDF have a text layer, and does it contain the ground-truth values? Run: npx tsx scripts/check_text_layers.ts
import fs from "node:fs";
import path from "node:path";
import { pdfTextLayer } from "../lib/pdftext";
const dir = path.join(__dirname, "..", "test-invoices");
const truth = JSON.parse(fs.readFileSync(path.join(dir, "ground_truth.json"), "utf8"));
const sq = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
(async () => {
  for (const f of Object.keys(truth)) {
    if (!f.endsWith(".pdf")) { console.log(`${f}: image, no text layer (relies on model OCR)`); continue; }
    const t = sq(await pdfTextLayer(fs.readFileSync(path.join(dir, f)))); const g = truth[f];
    const probes: [string, string | undefined][] = [["vendor", g.vendor], ["number", g.number], ["total", g.total !== undefined ? Math.abs(g.total).toFixed(2) : g.printed_total !== undefined ? g.printed_total.toFixed(2) : undefined]];
    console.log(`${f}: text layer ${t.length} chars; ` + probes.filter(([, v]) => v).map(([k, v]) => `${k} ${t.includes(sq(v!)) ? "found" : "MISSING"}`).join(", "));
  }
})();
