import { extractText } from "unpdf";

/** Text layer of a PDF. Empty string for scans/images (those are read by the model's OCR). Never throws. */
export async function pdfTextLayer(buf: Buffer): Promise<string> {
  try {
    const r = await extractText(new Uint8Array(buf), { mergePages: true });
    return (r.text as string).slice(0, 30000);
  } catch {
    return "";
  }
}
