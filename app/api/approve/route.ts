import { NextRequest, NextResponse } from "next/server";
import { AlreadyDecidedError, DuplicateApprovedError, decide, getInvoice, listInvoices, updatePending } from "@/lib/db";
import { sanitiseExtraction } from "@/lib/extract";
import { approvalRule, validate } from "@/lib/validate";

export const dynamic = "force-dynamic";

// PUT = save edits and re-run validation. POST = approve or reject.
// In both cases the SERVER re-validates; the browser's traffic light is never trusted.
async function load(b: any) {
  const id = Number(b?.id);
  if (!Number.isInteger(id)) return { err: NextResponse.json({ error: "Bad invoice id." }, { status: 400 }) };
  const inv = await getInvoice(id);
  if (!inv) return { err: NextResponse.json({ error: "Invoice not found." }, { status: 404 }) };
  if (inv.status !== "pending") return { err: NextResponse.json({ error: `Invoice #${id} was already ${inv.status}.` }, { status: 409 }) };
  let extraction = inv.extraction;
  if (b.extraction) {
    try { extraction = sanitiseExtraction(b.extraction); } catch { return { err: NextResponse.json({ error: "Invalid invoice data." }, { status: 400 }) }; }
    // Fields the clerk changed are marked as clerk-edited and treated as high confidence.
    for (const k of ["vendor_name", "invoice_number", "invoice_date", "due_date", "po_number", "currency", "subtotal", "tax", "total"] as const) {
      const e = extraction as any, o = inv.extraction as any;
      if (JSON.stringify(e[k].value) !== JSON.stringify(o[k].value)) e[k] = { value: e[k].value, confidence: "high", source: "(edited by clerk)" };
      else e[k] = o[k];
    }
    extraction.legibility = inv.extraction.legibility; // a clerk cannot edit away a legibility problem
    extraction.document_type = inv.extraction.document_type;
  }
  const { checks, status } = validate(extraction, await listInvoices(), { selfId: id, fileHash: inv.file_hash, docText: inv.doc_text });
  return { id, inv, extraction, checks, status };
}

const dbFail = (e: any) => { console.error(e); return NextResponse.json({ error: "Database error. Nothing was saved. " + String(e?.message ?? "").slice(0, 100) }, { status: 500 }); };

export async function PUT(req: NextRequest) {
  try { return await put(req); } catch (e) { return dbFail(e); }
}
export async function POST(req: NextRequest) {
  try { return await post(req); } catch (e) { return dbFail(e); }
}

async function put(req: NextRequest) {
  const r = await load(await req.json().catch(() => null));
  if (r.err) return r.err;
  await updatePending(r.id!, r.extraction!, r.checks!, r.status!);
  return NextResponse.json({ invoice: await getInvoice(r.id!), others: await listInvoices() });
}

async function post(req: NextRequest) {
  const b = await req.json().catch(() => null);
  const by = String(b?.approver ?? "").trim();
  if (by.length < 2) return NextResponse.json({ error: "Enter your name to record the decision." }, { status: 400 });
  if (!["approved", "rejected"].includes(b?.decision)) return NextResponse.json({ error: "Bad decision." }, { status: 400 });
  const r = await load(b);
  if (r.err) return r.err;
  const note = String(b.note ?? "").trim().slice(0, 1000) || null;
  const reason = String(b.overrideReason ?? "").trim().slice(0, 1000) || null;
  let override: string | null = null;
  if (b.decision === "approved") {
    const rule = approvalRule(r.checks!, r.status!);
    if (!rule.allowed) return NextResponse.json({ error: "This invoice cannot be approved: " + rule.blockers.join(" "), checks: r.checks, status: r.status }, { status: 409 });
    if (rule.needsReason) {
      if (!reason || reason.length < 10) return NextResponse.json({ error: "A possible duplicate was flagged. Give a written reason (10+ characters) to approve anyway.", checks: r.checks, status: r.status }, { status: 409 });
      override = reason;
    }
  }
  try {
    await decide(r.id!, { decision: b.decision, by, note, overrideReason: override, extraction: r.extraction!, checks: r.checks!, traffic: r.status! });
  } catch (e: any) {
    if (e instanceof AlreadyDecidedError || e instanceof DuplicateApprovedError) return NextResponse.json({ error: e.message }, { status: 409 });
    console.error(e);
    return NextResponse.json({ error: "Database error. Nothing was saved." }, { status: 500 });
  }
  return NextResponse.json({ ok: true, invoice: await getInvoice(r.id!), others: await listInvoices() });
}
