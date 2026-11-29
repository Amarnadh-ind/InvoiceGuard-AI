"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { approvalRule, validate } from "@/lib/validate";
import { fmt, toMinor } from "@/lib/money";
import type { Check, Extraction, InvoiceRecord, Status } from "@/lib/types";

const FIELDS: [keyof Extraction, string][] = [
  ["vendor_name", "Vendor"], ["invoice_number", "Invoice number"], ["invoice_date", "Invoice date"], ["due_date", "Due date"],
  ["po_number", "PO number"], ["currency", "Currency"], ["subtotal", "Subtotal"], ["tax", "Tax"], ["total", "Total"],
];
const NUMERIC = ["subtotal", "tax", "total"];
const HEAD: Record<Status, [string, string]> = {
  green: ["Safe to approve", "All automated checks passed and no duplicate was found. A person still has to approve."],
  yellow: ["Human review needed", "Compare the highlighted fields with the original before approving."],
  red: ["Do not approve", "At least one check failed. Fix the data if it was misread, or reject."],
};
const PILL: Record<Status, string> = { green: "Safe", yellow: "Review", red: "Do not approve" };
const FILTERS = ["all", "pending", "attention", "approved", "rejected", "duplicates"] as const;

type Stats = { total: number; pending: number; approved: number; rejected: number; duplicates: number; attention: number };
const isDup = (r: InvoiceRecord) => r.checks.some((c) => c.id.startsWith("dup_") && c.severity === "fail");

export default function Home() {
  const [list, setList] = useState<InvoiceRecord[]>([]);
  const [stats, setStats] = useState<Stats | null>(null);
  const [filter, setFilter] = useState<(typeof FILTERS)[number]>("all");
  const [inv, setInv] = useState<InvoiceRecord | null>(null);
  const [draft, setDraft] = useState<Extraction | null>(null);
  const [dirty, setDirty] = useState<Set<string>>(new Set());
  const [urls, setUrls] = useState<Record<number, { url: string; pdf: boolean }>>({});
  const [busy, setBusy] = useState("");
  const [err, setErr] = useState("");
  const [msg, setMsg] = useState("");
  const [name, setName] = useState("");
  const [note, setNote] = useState("");
  const [reason, setReason] = useState("");
  const pending = useRef<File | null>(null);
  const inp = useRef<HTMLInputElement>(null);

  const refresh = useCallback(async () => {
    try {
      const r = await fetch("/api/invoices"); const d = await r.json();
      if (!r.ok) throw new Error(d.error);
      setList(d.invoices); setStats(d.stats);
    } catch (e: any) { setErr(e.message || "Could not load invoices."); }
  }, []);
  useEffect(() => { refresh(); setName(localStorage.getItem("clerk") ?? ""); }, [refresh]);

  const open = (i: InvoiceRecord) => { setInv(i); setDraft(structuredClone(i.extraction)); setDirty(new Set()); setNote(i.review_note ?? ""); setReason(""); setErr(""); setMsg(""); };
  const close = () => { setInv(null); setDraft(null); refresh(); };
  const decided = !!inv && inv.status !== "pending";

  // Same deterministic checks as the server, re-run on every edit. The server re-checks again on save/approve.
  const { checks, status } = useMemo(() => {
    if (!inv || !draft) return { checks: [] as Check[], status: "green" as Status };
    if (decided) return { checks: inv.checks, status: inv.traffic };
    return validate(draft, list, { selfId: inv.id, fileHash: inv.file_hash, docText: inv.doc_text });
  }, [inv, draft, list, decided]);
  const rule = approvalRule(checks, status);

  async function upload(file: File) {
    setErr(""); setMsg("");
    if (!/^(application\/pdf|image\/(png|jpeg))$/.test(file.type)) return setErr("Unsupported file type. Upload a PDF, JPG, JPEG or PNG.");
    if (file.size > 4 * 1024 * 1024) return setErr("File is over 4 MB. Compress it or split it.");
    setBusy("Reading the invoice. This takes 5 to 20 seconds.");
    const fd = new FormData(); fd.append("file", file);
    try {
      const r = await fetch("/api/extract", { method: "POST", body: fd }); const d = await r.json();
      if (!r.ok) throw new Error(d.error);
      setUrls((u) => ({ ...u, [d.invoice.id]: { url: URL.createObjectURL(file), pdf: file.type === "application/pdf" } }));
      setList(d.others); open(d.invoice);
    } catch (e: any) { setErr(e.message || "Something went wrong. Treat this invoice as manual."); }
    setBusy("");
  }

  const edit = (k: keyof Extraction, v: string) => {
    if (!draft) return;
    const f = draft[k] as any;
    const val = v === "" ? null : NUMERIC.includes(k as string) ? (isNaN(Number(v)) ? f.value : Number(v)) : v;
    setDraft({ ...draft, [k]: { value: val, confidence: "high", source: "(edited by clerk)" } });
    setDirty(new Set(dirty).add(k as string));
  };

  async function send(method: "PUT" | "POST", extra: object = {}) {
    setErr(""); setMsg(""); setBusy("Saving...");
    try {
      const r = await fetch("/api/approve", { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: inv!.id, extraction: draft, ...extra }) });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error);
      setList(d.others); setInv(d.invoice); setDraft(structuredClone(d.invoice.extraction)); setDirty(new Set());
      setMsg(method === "PUT" ? "Changes saved and checks re-run." : d.invoice.status === "approved" ? "Approved and recorded. This tool does not pay anything." : "Rejected and recorded.");
    } catch (e: any) { setErr(e.message); }
    setBusy("");
  }
  const decide = (decision: "approved" | "rejected") => { localStorage.setItem("clerk", name); send("POST", { decision, approver: name, note, overrideReason: reason }); };

  const flag = (k: string) => checks.some((c) => c.severity === "fail" && c.fields.includes(k)) ? "flag-fail" : checks.some((c) => c.severity === "warn" && c.fields.includes(k)) ? "flag-warn" : "";
  const shown = list.filter((r) => filter === "all" ? true : filter === "attention" ? r.status === "pending" && r.traffic !== "green" : filter === "duplicates" ? isDup(r) : r.status === filter);
  const lineSum = draft ? draft.line_items.reduce((s, l) => s + (l.amount === null ? 0 : toMinor(l.amount)), 0) : 0;
  const view = urls[inv?.id ?? -1];

  return (
    <>
      <header><h1>InvoiceGuard AI</h1><span className="sub">Upload an invoice, check what was read, then approve or reject. Nothing is paid from here.</span></header>
      <main>
        {busy && <div className="panel" role="status">{busy}</div>}
        {err && <div className="err" role="alert">{err}</div>}
        {msg && <div className="ok" role="status">{msg}</div>}

        {!inv && (<>
          {stats && <div className="stats">
            <div className="stat"><b>{stats.total}</b><span>Total invoices</span></div>
            <div className="stat"><b>{stats.pending}</b><span>Pending review</span></div>
            <div className={`stat ${stats.attention ? "warm" : ""}`}><b>{stats.attention}</b><span>Need attention</span></div>
            <div className="stat"><b>{stats.approved}</b><span>Approved</span></div>
            <div className="stat"><b>{stats.rejected}</b><span>Rejected</span></div>
            <div className={`stat ${stats.duplicates ? "hot" : ""}`}><b>{stats.duplicates}</b><span>Flagged duplicates</span></div>
          </div>}
          <div className="drop" tabIndex={0} role="button" onClick={() => inp.current?.click()} onKeyDown={(e) => e.key === "Enter" && inp.current?.click()}
            onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); const f = e.dataTransfer.files[0]; if (f) upload(f); }}>
            <strong>Drop an invoice here, or select a file</strong>
            <div className="sub">PDF, JPG, JPEG or PNG, up to 4 MB</div>
            <input ref={inp} type="file" hidden accept="application/pdf,image/png,image/jpeg" onChange={(e) => { const f = e.target.files?.[0]; if (f) upload(f); e.target.value = ""; }} />
          </div>
          <div className="panel" style={{ marginTop: 16 }}>
            <div className="bar"><h2 style={{ margin: 0 }}>Invoices</h2>
              <label className="sub">Show <select value={filter} onChange={(e) => setFilter(e.target.value as any)}>{FILTERS.map((f) => <option key={f} value={f}>{f === "attention" ? "needs attention" : f}</option>)}</select></label></div>
            {shown.length === 0 ? <div className="sub">{list.length ? "Nothing matches this filter." : "No invoices yet. Upload one above."}</div> :
              <div style={{ overflowX: "auto" }}><table className="hist"><thead><tr><th>#</th><th>Uploaded</th><th>File</th><th>Vendor</th><th>Invoice</th><th className="n">Total</th><th>Checks</th><th>Decision</th><th>By</th></tr></thead>
                <tbody>{shown.map((r) => (
                  <tr key={r.id} className="click" tabIndex={0} onClick={() => open(r)} onKeyDown={(e) => e.key === "Enter" && open(r)}>
                    <td>{r.id}</td><td>{r.created_at.slice(0, 16).replace("T", " ")}</td><td>{r.filename}</td><td>{r.vendor}</td><td>{r.invoice_number}</td>
                    <td className="n">{r.total_minor === null ? "" : `${r.currency ?? ""} ${fmt(r.total_minor)}`}</td>
                    <td><span className={`pill ${r.traffic}`}>{PILL[r.traffic]}</span>{isDup(r) && <span className="pill red" style={{ marginLeft: 4 }}>Duplicate</span>}</td>
                    <td><span className={`pill ${r.status === "pending" ? "grey" : r.status === "approved" ? "green" : "red"}`}>{r.status}</span></td><td>{r.decided_by}</td></tr>))}</tbody></table></div>}
          </div>
        </>)}

        {inv && draft && (<>
          <div className="bar"><button className="sec" onClick={close}>Back to dashboard</button><span className="sub">Invoice #{inv.id}: {inv.filename}</span></div>
          <div className="grid">
            <div className="panel"><h2>Original</h2>
              {view ? (view.pdf ? <iframe className="viewer" src={view.url} title="Original invoice" /> : <img className="viewer-img" src={view.url} alt="Original invoice" />)
                : <div className="sub">The original file is not stored (to keep data minimal). Re-upload it to view it next to the extracted data.</div>}
            </div>
            <div>
              <div className={`banner ${status}`} role="status">{HEAD[status][0]}<small>{HEAD[status][1]}</small></div>
              <div className="panel">
                <h2>Why this status</h2>
                <ul className="checks">{[...checks].sort((a, b) => "fail warn pass".indexOf(a.severity) - "fail warn pass".indexOf(b.severity)).map((c, i) =>
                  <li key={i} className={c.severity}><b>{c.severity === "fail" ? "Failed: " : c.severity === "warn" ? "Check: " : "Passed: "}</b>{c.message}</li>)}</ul>

                <h2>Extracted fields {!decided && <span className="sub">(edit anything that is wrong)</span>}</h2>
                <div className="sub" style={{ marginBottom: 6 }}>Document: {draft.document_type.replace("_", " ")}. Scan quality: {draft.legibility}. {inv.doc_text ? "Text layer found in PDF." : "No PDF text layer (read by OCR)."}</div>
                {FIELDS.map(([k, label]) => {
                  const f = draft[k] as { value: string | number | null; confidence: string; source: string };
                  return (<div key={k} className={`f ${flag(k as string)}`}>
                    <label htmlFor={k as string}>{label}<span className="badge">{dirty.has(k as string) ? "edited" : f.confidence}</span></label>
                    <input id={k as string} value={f.value ?? ""} disabled={decided} onChange={(e) => edit(k, e.target.value)} placeholder="(not found)" />
                    {f.source && <div className="src"><b>Read from:</b> {f.source}</div>}</div>);
                })}

                <h2 style={{ marginTop: 14 }}>Line items</h2>
                <div style={{ overflowX: "auto" }}><table><thead><tr><th>Description</th><th className="n">Qty</th><th className="n">Unit</th><th className="n">Amount</th></tr></thead>
                  <tbody>{draft.line_items.map((l, i) => <tr key={i}><td>{l.description}</td><td className="n">{l.quantity ?? "-"}</td><td className="n">{l.unit_price ?? "-"}</td><td className="n">{l.amount ?? "-"}</td></tr>)}</tbody></table></div>
                <h2 style={{ marginTop: 14 }}>Financial summary</h2>
                <div className="fin"><div>Line items add up to</div><div>{fmt(lineSum)}</div>
                  <div>Subtotal (printed)</div><div>{draft.subtotal.value ?? "-"}</div><div>Tax (printed)</div><div>{draft.tax.value ?? "-"}</div>
                  <div className="big">Total (printed) {draft.currency.value ?? ""}</div><div className="big">{draft.total.value ?? "-"}</div></div>
                {draft.notes && <p className="sub">Model notes: {draft.notes}</p>}

                <h2 style={{ marginTop: 14 }}>Decision</h2>
                {decided ? (
                  <div className="decided"><b>{inv.status === "approved" ? "Approved" : "Rejected"}</b> by {inv.decided_by} at {inv.decided_at?.slice(0, 16).replace("T", " ")}
                    {inv.review_note && <div>Note: {inv.review_note}</div>}{inv.override_reason && <div>Override reason: {inv.override_reason}</div>}</div>
                ) : (<>
                  <label htmlFor="who" className="sub">Your name (recorded in the audit log)</label>
                  <input id="who" value={name} onChange={(e) => setName(e.target.value)} />
                  <label htmlFor="note" className="sub" style={{ display: "block", marginTop: 8 }}>Review note (optional)</label>
                  <textarea id="note" rows={2} value={note} onChange={(e) => setNote(e.target.value)} />
                  {rule.needsReason && <><label htmlFor="why" className="sub" style={{ display: "block", marginTop: 8 }}>This was flagged as a possible duplicate. To approve anyway, explain why it is a different invoice (10+ characters)</label>
                    <textarea id="why" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} /></>}
                  {!rule.allowed && <div className="sub" style={{ marginTop: 8, color: "var(--r)" }}>Approval is blocked. Correct any misread field above, or reject.</div>}
                  <div className="actions">
                    <button onClick={() => decide("approved")} disabled={!!busy || name.trim().length < 2 || !rule.allowed || (rule.needsReason && reason.trim().length < 10)}>{rule.needsReason ? "Approve with override" : "Approve"}</button>
                    <button className="danger" onClick={() => decide("rejected")} disabled={!!busy || name.trim().length < 2}>Reject</button>
                    <button className="sec" onClick={() => send("PUT")} disabled={!!busy || dirty.size === 0}>Save edits</button>
                  </div></>)}
              </div>
            </div>
          </div>
        </>)}
      </main>
    </>
  );
}
