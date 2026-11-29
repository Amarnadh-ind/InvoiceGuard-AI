import { createHash } from "crypto";
import { NextRequest, NextResponse } from "next/server";
import { extractInvoice, friendlyError } from "@/lib/extract";
import { getInvoice, insertInvoice, listInvoices } from "@/lib/db";
import { pdfTextLayer } from "@/lib/pdftext";
import { validate } from "@/lib/validate";

export const maxDuration = 60;
export const dynamic = "force-dynamic";
const OK: Record<string, string> = { "application/pdf": "pdf", "image/png": "png", "image/jpeg": "jpg" };
const MAX = 4 * 1024 * 1024; // Vercel serverless request body limit is about 4.5 MB

// Upload -> extract -> validate -> save as PENDING. Nothing is approved here.
export async function POST(req: NextRequest) {
  let file: File | null = null;
  try {
    file = (await req.formData()).get("file") as File | null;
  } catch {
    return NextResponse.json({ error: "Could not read the upload. Send one file as form data." }, { status: 400 });
  }
  if (!file || typeof file === "string") return NextResponse.json({ error: "No file uploaded." }, { status: 400 });
  if (!OK[file.type]) return NextResponse.json({ error: "Unsupported file type. Upload a PDF, JPG, JPEG or PNG." }, { status: 400 });
  if (file.size === 0) return NextResponse.json({ error: "The file is empty." }, { status: 400 });
  if (file.size > MAX) return NextResponse.json({ error: "File is over 4 MB. Compress it or split it." }, { status: 413 });
  try {
    const buf = Buffer.from(await file.arrayBuffer());
    const fileHash = createHash("sha256").update(buf).digest("hex");
    const docText = file.type === "application/pdf" ? await pdfTextLayer(buf) : "";
    const extraction = await extractInvoice(buf, file.type);
    const others = await listInvoices();
    const { checks, status } = validate(extraction, others, { fileHash, docText });
    const id = await insertInvoice({
      filename: file.name.slice(0, 200),
      file_hash: fileHash,
      extraction,
      checks,
      traffic: status,
      doc_text: docText,
    });

    const savedInvoice = await getInvoice(id);
    const allInvoices = await listInvoices();

    return NextResponse.json({
      success: true,
      invoice: savedInvoice,
      others: allInvoices,
    });

  } catch (e: any) {
    console.error("extract failed:", e?.message);
    return NextResponse.json(
      { error: friendlyError(e) },
      { status: 502 }
    );
  }
}
