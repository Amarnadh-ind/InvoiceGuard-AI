import { neon } from "@neondatabase/serverless";
import { Check, Extraction, HistoryRow, InvoiceRecord, Status } from "./types";
import { numberKey, vendorKey } from "./normalise";
import { toMinor } from "./money";

/**
 * Persistence. Production = Neon Postgres (DATABASE_URL).
 * Local without a Neon account = embedded Postgres (PGlite, a devDependency) stored in ./.data, so the
 * same SQL and the same unique indexes run in both. Tests use PGLITE_DIR=memory://.
 */
type Q = (text: string, params?: unknown[]) => Promise<any[]>;
const g = globalThis as unknown as { __q?: Promise<Q> };

async function connect(): Promise<Q> {
  let q: Q;
  console.log("Neon URL loaded:", Boolean(process.env.DATABASE_URL));
  console.log("Neon database host:", new URL(process.env.DATABASE_URL!).host);
  if (process.env.DATABASE_URL) {
    const sql = neon(process.env.DATABASE_URL);
    q = async (t, p) => (await sql.query(t, p ?? [])) as any[];
  } else if (process.env.VERCEL) {
    throw new Error("DATABASE_URL is not set. Add your Neon connection string in the Vercel project settings.");
  } else {
    const mod = await import(/* webpackIgnore: true */ "@electric-sql/pglite");
    const dir = process.env.PGLITE_DIR || "./.data/pglite";
    if (!dir.startsWith("memory://")) (await import("node:fs")).mkdirSync(dir, { recursive: true });
    const db = new mod.PGlite(dir);
    q = async (t, p) => (await db.query(t, p ?? [])).rows as any[];
  }
  console.log("Invoices seen by app:", await q("SELECT COUNT(*) AS total FROM public.invoices"));
  await q(`CREATE TABLE IF NOT EXISTS public.invoices (
    id SERIAL PRIMARY KEY,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    filename TEXT, file_hash TEXT,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
    traffic TEXT NOT NULL, extraction JSONB NOT NULL, checks JSONB NOT NULL, doc_text TEXT,
    vendor TEXT NOT NULL DEFAULT '', invoice_number TEXT NOT NULL DEFAULT '',
    vendor_key TEXT NOT NULL DEFAULT '', number_key TEXT NOT NULL DEFAULT '',
    currency TEXT, total_minor BIGINT, invoice_date TEXT,
    review_note TEXT, override_reason TEXT, decided_by TEXT, decided_at TIMESTAMPTZ)`);
  // Database-level duplicate guard: two concurrent approvals of the same invoice cannot both succeed.
  await q(`CREATE UNIQUE INDEX IF NOT EXISTS uq_approved_number ON public.invoices (vendor_key, number_key) WHERE status='approved' AND number_key <> '' AND vendor_key <> ''`);
  await q(`CREATE UNIQUE INDEX IF NOT EXISTS uq_approved_file ON public.invoices (file_hash) WHERE status='approved' AND file_hash IS NOT NULL`);
  await q(`CREATE INDEX IF NOT EXISTS ix_keys ON public.invoices (vendor_key, number_key)`);
  return q;
}
const db = () => (g.__q ??= connect().catch((e) => { g.__q = undefined; throw e; }));

export class AlreadyDecidedError extends Error { }
export class DuplicateApprovedError extends Error { }

const COLS = `id, created_at::text AS created_at, filename, file_hash, status, traffic, extraction, checks, vendor, invoice_number,
  vendor_key, number_key, currency, total_minor::float8 AS total_minor, invoice_date, review_note, override_reason, decided_by, decided_at::text AS decided_at`;
const row = (r: any, withText = false): InvoiceRecord => ({ ...r, id: Number(r.id), doc_text: withText ? r.doc_text ?? null : null });

export function derive(x: Extraction) {
  return {
    vendor: x.vendor_name.value ?? "",
    invoice_number: x.invoice_number.value ?? "",
    vendor_key: vendorKey(x.vendor_name.value),
    number_key: numberKey(x.invoice_number.value),
    currency: x.currency.value ? x.currency.value.toUpperCase() : null,
    total_minor: x.total.value === null ? null : toMinor(x.total.value),
    invoice_date: x.invoice_date.value,
  };
}

export async function listInvoices(limit = 500): Promise<InvoiceRecord[]> {
  const q = await db();

  const result = await q(
    `SELECT current_database() AS db,
            current_user AS db_user,
            ${COLS}
     FROM public.invoices
     ORDER BY id DESC
     LIMIT ${Math.min(limit, 1000)}`
  );

  console.log("SINGLE QUERY RESULT:", result.map(r => ({
    id: r.id,
    status: r.status,
    decided_by: r.decided_by,
    db: r.db
  })));

  return result.map((r) => row(r));
}
export async function getInvoice(id: number): Promise<InvoiceRecord | null> {
  const q = await db();
  const result = await q(
    `SELECT ${COLS}, doc_text
     FROM public.invoices
     WHERE id = $1
     LIMIT 1`,
    [id]
  );
  return result.length > 0 ? row(result[0], true) : null;
}

export async function insertInvoice(a: {
  filename: string;
  file_hash: string;
  extraction: Extraction;
  checks: Check[];
  traffic: Status;
  doc_text: string;
}): Promise<number> {
  const q = await db(), d = derive(a.extraction);
  const r = await q(
    `INSERT INTO public.invoices (filename, file_hash, traffic, extraction, checks, doc_text, vendor, invoice_number, vendor_key, number_key, currency, total_minor, invoice_date)
     VALUES ($1,$2,$3,$4::jsonb,$5::jsonb,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING id`,
    [a.filename, a.file_hash, a.traffic, JSON.stringify(a.extraction), JSON.stringify(a.checks), a.doc_text, d.vendor, d.invoice_number, d.vendor_key, d.number_key, d.currency, d.total_minor, d.invoice_date]
  );
  return Number(r[0].id);
}

/** Save clerk edits to a still-pending invoice. */
export async function updatePending(id: number, x: Extraction, checks: Check[], traffic: Status): Promise<boolean> {
  const q = await db(), d = derive(x);
  const r = await q(
    `UPDATE public.invoices SET extraction=$2::jsonb, checks=$3::jsonb, traffic=$4, vendor=$5, invoice_number=$6, vendor_key=$7, number_key=$8,
     currency=$9, total_minor=$10, invoice_date=$11 WHERE id=$1 AND status='pending' RETURNING id`,
    [id, JSON.stringify(x), JSON.stringify(checks), traffic, d.vendor, d.invoice_number, d.vendor_key, d.number_key, d.currency, d.total_minor, d.invoice_date]
  );
  return r.length > 0;
}

/** Atomic decision: only a still-pending row can be decided, and the unique indexes stop duplicate approvals. */
export async function decide(id: number, a: { decision: "approved" | "rejected"; by: string; note: string | null; overrideReason: string | null; extraction: Extraction; checks: Check[]; traffic: Status }) {
  const q = await db(), d = derive(a.extraction);
  try {
    const r = await q(
      `UPDATE public.invoices SET status=$2, decided_by=$3, decided_at=now(), review_note=$4, override_reason=$5, extraction=$6::jsonb, checks=$7::jsonb, traffic=$8,
       vendor=$9, invoice_number=$10, vendor_key=$11, number_key=$12, currency=$13, total_minor=$14, invoice_date=$15
       WHERE id=$1 AND status='pending' RETURNING id`,
      [id, a.decision, a.by, a.note, a.overrideReason, JSON.stringify(a.extraction), JSON.stringify(a.checks), a.traffic, d.vendor, d.invoice_number, d.vendor_key, d.number_key, d.currency, d.total_minor, d.invoice_date]
    );
    if (r.length === 0) throw new AlreadyDecidedError("This invoice has already been decided.");
  } catch (e: any) {
    if (e?.code === "23505") throw new DuplicateApprovedError("An invoice with the same vendor and number (or the same file) is already approved.");
    throw e;
  }
}

export function stats(list: InvoiceRecord[]) {
  const isDup = (r: InvoiceRecord) => r.checks.some((c) => c.id.startsWith("dup_") && c.severity === "fail");
  return {
    total: list.length,
    pending: list.filter((r) => r.status === "pending").length,
    approved: list.filter((r) => r.status === "approved").length,
    rejected: list.filter((r) => r.status === "rejected").length,
    duplicates: list.filter(isDup).length,
    attention: list.filter((r) => r.status === "pending" && r.traffic !== "green").length,
  };
}
