export type Confidence = "high" | "medium" | "low";
export type Field<T> = { value: T | null; confidence: Confidence; source: string };
export type LineItem = {
  description: string;
  quantity: number | null;
  unit_price: number | null;
  amount: number | null;
};
export type Extraction = {
  document_type: "invoice" | "credit_note" | "other";
  legibility: "good" | "poor" | "unreadable";
  vendor_name: Field<string>;
  invoice_number: Field<string>;
  invoice_date: Field<string>; // ISO yyyy-mm-dd
  due_date: Field<string>;
  po_number: Field<string>;
  currency: Field<string>; // ISO 4217
  subtotal: Field<number>;
  tax: Field<number>;
  total: Field<number>;
  line_items: LineItem[];
  other_currencies_seen: string[];
  notes: string;
};
export type Severity = "fail" | "warn" | "pass";
// overridable=true means a clerk may approve despite this failure by giving a written reason. Everything else is a hard block.
export type Check = { id: string; severity: Severity; message: string; fields: string[]; overridable?: boolean };
export type Status = "green" | "yellow" | "red";
export type InvoiceStatus = "pending" | "approved" | "rejected";
/** A stored invoice as seen by the duplicate checker. */
export type HistoryRow = {
  id: number;
  vendor: string;
  invoice_number: string;
  vendor_key: string;
  number_key: string;
  total_minor: number | null;
  currency: string | null;
  invoice_date: string | null;
  file_hash: string | null;
  status: InvoiceStatus;
  decided_by: string | null;
  created_at: string;
};
/** A full stored invoice. */
export type InvoiceRecord = HistoryRow & {
  filename: string | null;
  traffic: Status;
  extraction: Extraction;
  checks: Check[];
  doc_text: string | null;
  review_note: string | null;
  override_reason: string | null;
  decided_at: string | null;
};
