import { NextResponse } from "next/server";
import { listInvoices, stats } from "@/lib/db";
export const dynamic = "force-dynamic";
export async function GET() {
  try {
    const list = await listInvoices();
    console.log("API invoice rows:", list.length);
    return NextResponse.json({ invoices: list, stats: stats(list) });
  } catch (e: any) {
    return NextResponse.json({ error: "Database error: " + String(e?.message).slice(0, 150) }, { status: 500 });
  }
}
