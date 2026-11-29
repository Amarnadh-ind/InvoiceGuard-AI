import { Check, Extraction, HistoryRow, Status } from "./types";
import { daysBetween, numberKey, vendorKey } from "./normalise";
import { fmt, toMinor } from "./money";

const TOL = 2; // minor units (2p) of rounding tolerance
const DAY = 86400000;

/** Real calendar date check: rejects 2026-02-30, 2026-13-01 etc. (Date.parse alone silently rolls these over). */
export function isRealDate(s: string | null | undefined): boolean {
  if (!s) return false;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return false;
  const [y, mo, d] = [+m[1], +m[2], +m[3]];
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d;
}
const ts = (s: string) => Date.parse(s + "T00:00:00Z");
const squash = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

export type Ctx = {
  fileHash?: string | null;
  docText?: string | null; // text layer of the PDF, if any (used to check the model's quoted source text really exists)
  selfId?: number | null; // id of the invoice being validated, so it never matches itself
  today?: Date;
};

/**
 * All trust decisions live here, in plain code, NOT in the model.
 * The model reads; this function decides what is safe.
 */
export function validate(x: Extraction, others: HistoryRow[], ctx: Ctx = {}): { checks: Check[]; status: Status } {
  const c: Check[] = [];
  const add = (id: string, severity: Check["severity"], message: string, fields: string[] = [], overridable = false) =>
    c.push({ id, severity, message, fields, ...(overridable ? { overridable } : {}) });
  const today = ctx.today ?? new Date();

  // 1. Legibility and document type
  if (x.legibility === "unreadable") add("legibility", "fail", "Document could not be read reliably. Read it manually.");
  else if (x.legibility === "poor") add("legibility", "warn", "Poor scan quality. Check every field against the original.");
  if (x.document_type === "other") add("doctype", "fail", "This does not look like an invoice or credit note.");
  if (x.document_type === "credit_note") add("doctype", "warn", "Credit note. Route to credit handling, do not pay.", ["total"]);

  // 2. Required fields. Missing vendor/total = cannot pay. Missing number = human review (duplicate check is blind).
  const req: [keyof Extraction, string, Check["severity"], string][] = [
    ["vendor_name", "Vendor", "fail", ""],
    ["total", "Total", "fail", ""],
    ["invoice_number", "Invoice number", "warn", " Duplicate detection cannot run without it. Find it on the original and type it in."],
    ["invoice_date", "Invoice date", "warn", ""],
  ];
  for (const [k, label, sev, extra] of req) {
    const f = x[k] as { value: unknown };
    if (f.value === null || f.value === "" || f.value === undefined) add(`missing_${k}`, sev, `${label} is missing.${extra}`, [k as string]);
  }

  // 3. Per-field confidence
  const names: (keyof Extraction)[] = ["vendor_name", "invoice_number", "invoice_date", "due_date", "currency", "subtotal", "tax", "total"];
  for (const k of names) {
    const f = x[k] as { value: unknown; confidence: string };
    if (f.value === null) continue;
    const money = ["subtotal", "tax", "total"].includes(k as string);
    const label = (k as string).replace("_", " ");
    if (f.confidence === "low") add(`conf_${k}`, "warn", `Low confidence reading ${label}.`, [k as string]);
    else if (f.confidence === "medium" && (money || k === "invoice_number"))
      add(`conf_${k}`, "warn", `Medium confidence on ${label} (it matters for payment).`, [k as string]);
  }

  // 4. Maths, in integer minor units
  const items = x.line_items.filter((l) => l.amount !== null);
  const lineSum = items.reduce((s, l) => s + toMinor(l.amount as number), 0);
  const sub = x.subtotal.value === null ? null : toMinor(x.subtotal.value);
  const tax = x.tax.value === null ? null : toMinor(x.tax.value);
  const total = x.total.value === null ? null : toMinor(x.total.value);
  if (items.length === 0) add("no_lines", "warn", "No line items found.", ["line_items"]);
  for (const l of x.line_items) {
    if (l.quantity !== null && l.unit_price !== null && l.amount !== null) {
      const calc = Math.round(l.quantity * toMinor(l.unit_price));
      if (Math.abs(calc - toMinor(l.amount)) > TOL)
        add("line_math", "fail", `Line "${l.description.slice(0, 40)}": ${l.quantity} x ${l.unit_price} is ${fmt(calc)}, invoice says ${l.amount}.`, ["line_items"]);
    }
  }
  if (sub !== null && items.length && Math.abs(lineSum - sub) > TOL)
    add("lines_vs_subtotal", "fail", `Line items add up to ${fmt(lineSum)} but subtotal is ${fmt(sub)}.`, ["subtotal", "line_items"]);
  if (sub !== null && tax !== null && total !== null) {
    if (Math.abs(sub + tax - total) > TOL) add("total_math", "fail", `Subtotal ${fmt(sub)} + tax ${fmt(tax)} = ${fmt(sub + tax)}, but total is ${fmt(total)}.`, ["subtotal", "tax", "total"]);
  } else if (sub === null && tax !== null && total !== null && items.length) {
    if (Math.abs(lineSum + tax - total) > TOL) add("total_math", "fail", `Lines ${fmt(lineSum)} + tax ${fmt(tax)} = ${fmt(lineSum + tax)}, but total is ${fmt(total)}.`, ["tax", "total"]);
  } else if (sub === null && tax === null && total !== null && items.length) {
    if (Math.abs(lineSum - total) > TOL) add("total_math", "warn", `Line items add up to ${fmt(lineSum)} but total is ${fmt(total)}. Tax may be missing.`, ["total"]);
  } else if (total !== null && (sub === null || tax === null) && sub !== null && tax === null && Math.abs(sub - total) > TOL)
    add("total_math", "warn", `Subtotal ${fmt(sub)} differs from total ${fmt(total)} and no tax was found.`, ["subtotal", "total"]);

  // 5. Dates (real calendar dates only)
  const inv = x.invoice_date.value, due = x.due_date.value;
  if (inv !== null && !isRealDate(inv)) add("bad_date", "fail", `Invoice date "${inv}" is not a real calendar date.`, ["invoice_date"]);
  if (due !== null && !isRealDate(due)) add("bad_date", "fail", `Due date "${due}" is not a real calendar date.`, ["due_date"]);
  if (isRealDate(inv) && isRealDate(due) && ts(due!) < ts(inv!)) add("due_before_inv", "fail", "Due date is before the invoice date.", ["invoice_date", "due_date"]);
  if (isRealDate(inv)) {
    if (ts(inv!) > today.getTime() + DAY) add("future_date", "warn", "Invoice date is in the future.", ["invoice_date"]);
    if (today.getTime() - ts(inv!) > 365 * DAY) add("old_date", "warn", "Invoice is more than a year old.", ["invoice_date"]);
  }

  // 6. Currency and sign
  const cur = x.currency.value?.toUpperCase() ?? null;
  if (cur === null) add("no_currency", "warn", "Currency not found. Do not assume GBP.", ["currency"]);
  else if (!/^[A-Z]{3}$/.test(cur)) add("currency", "warn", `Currency "${cur}" is not a 3-letter code.`, ["currency"]);
  else if (cur !== "GBP") add("currency", "warn", `Currency is ${cur}, not GBP. Needs finance review.`, ["currency"]);
  const mixed = (x.other_currencies_seen ?? []).map((s) => s.toUpperCase()).filter((s) => s !== cur);
  if (mixed.length) add("mixed_currency", "warn", `More than one currency appears on the document (${[cur, ...mixed].join(", ")}).`, ["currency"]);
  if (total !== null && total < 0 && x.document_type === "invoice") add("neg_total", "warn", "Negative total on an invoice. Is this a credit note?", ["total"]);
  if (total === 0) add("zero_total", "warn", "Total is zero.", ["total"]);

  // 7. Grounding: where the PDF has a text layer, the text the model says it read must actually be in it.
  const doc = ctx.docText ? squash(ctx.docText) : "";
  if (doc.length > 40) {
    for (const k of ["vendor_name", "invoice_number", "subtotal", "tax", "total"] as const) {
      const f = x[k] as { value: unknown; source: string };
      if (f.value === null || !f.source || f.source.startsWith("(edited")) continue;
      const s = squash(f.source);
      if (s.length >= 2 && !doc.includes(s)) add(`ungrounded_${k}`, "warn", `The text the tool quoted for ${k.replace("_", " ")} was not found in the PDF. It may be misread.`, [k]);
    }
  }

  // 8. Duplicates against approved AND earlier pending invoices (never against rejected ones).
  // A pending invoice only counts if it was uploaded earlier, so two copies can never block each other.
  const vk = vendorKey(x.vendor_name.value), nk = numberKey(x.invoice_number.value);
  const pool = others.filter((h) => h.id !== ctx.selfId && (h.status === "approved" || (h.status === "pending" && (ctx.selfId == null || h.id < ctx.selfId))));
  const seen = new Set<number>();
  const dup = (id: string, msg: string, h: HistoryRow, overridable = false) => {
    if (seen.has(h.id)) return;
    seen.add(h.id);
    const where = h.status === "approved" ? `already approved${h.decided_by ? ` by ${h.decided_by}` : ""}` : "already waiting for review";
    add(id, "fail", `${msg} (#${h.id}, ${where}).`, ["invoice_number"], overridable);
  };
  for (const h of pool) {
    if (ctx.fileHash && h.file_hash && h.file_hash === ctx.fileHash) dup("dup_file", `This exact file was uploaded before as ${h.invoice_number || "an invoice"}`, h);
    else if (vk && nk && h.vendor_key === vk && h.number_key === nk) dup("dup_number", `Duplicate: ${h.vendor} invoice ${h.invoice_number}`, h);
    else if (vk && total !== null && h.vendor_key === vk && h.total_minor === total && (h.currency ?? "") === (cur ?? "") && inv && h.invoice_date && isRealDate(inv) && isRealDate(h.invoice_date) && daysBetween(inv, h.invoice_date) <= 14)
      dup("dup_amount", `Possible duplicate: same vendor, same total ${fmt(total)} ${cur ?? ""}, dates within 14 days of ${h.invoice_number || "an earlier invoice"}`, h, true);
  }

  const status: Status = c.some((k) => k.severity === "fail") ? "red" : c.some((k) => k.severity === "warn") ? "yellow" : "green";
  if (status === "green") add("all_ok", "pass", "All automated checks passed and no duplicate was found.");
  return { checks: c, status };
}

/** Can this be approved, and if red, is an override permitted? */
export function approvalRule(
  checks: Check[],
  status: Status
): { allowed: boolean; needsReason: boolean; blockers: string[] } {
  const confirmed = checks.filter(
    c => ["dup_file", "dup_number"].includes(c.id) && c.severity === "fail"
  );

  if (confirmed.length) {
    return {
      allowed: false,
      needsReason: false,
      blockers: confirmed.map(c => c.message)
    };
  }

  const possible = checks.filter(
    c => c.id === "dup_amount" && c.severity === "fail"
  );

  const hard = checks.filter(
    c => c.severity === "fail" && !c.overridable
  );

  if (hard.length) {
    return {
      allowed: false,
      needsReason: false,
      blockers: hard.map(c => c.message)
    };
  }

  if (possible.length) {
    return { allowed: true, needsReason: true, blockers: [] };
  }

  return {
    allowed: status !== "red",
    needsReason: false,
    blockers: []
  };
}
