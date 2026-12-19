import JSZip from "jszip";
import { NextResponse, type NextRequest } from "next/server";

import { getStudioPaymentJurisdiction } from "@/lib/billing/payment-jurisdiction-server";
import { loadQuickbooksExport } from "@/lib/finance/quickbooks-read";
import { buildAccountantExport } from "@/lib/practice-finance/accountant-export";
import { loadPracticeFinance } from "@/lib/practice-finance/repository";
import { buildProfitAndLoss } from "@/lib/practice-finance/profit-and-loss";
import { monthOfDate } from "@/lib/practice-finance/period";
import { IdentityRefusalError } from "@/lib/supabase/identity-refusal";
import { createClient } from "@/lib/supabase/server";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";
import { PAGE_STUDIO_PARAM } from "@/lib/studio/page-studio";

export const dynamic = "force-dynamic";
const NO_STORE = { "Cache-Control": "no-store, private" } as const;
const refuse = (status: number, error: string) => NextResponse.json({ error }, { status, headers: NO_STORE });
const DATE = /^\d{4}-\d{2}-\d{2}$/;

export async function GET(request: NextRequest) {
  let who: Awaited<ReturnType<typeof getCurrentPractitionerWithStudio>>;
  try {
    who = await getCurrentPractitionerWithStudio({ pageStudioId: request.nextUrl.searchParams.get(PAGE_STUDIO_PARAM) });
  } catch (error) {
    return error instanceof IdentityRefusalError ? refuse(403, "forbidden") : refuse(503, "unavailable");
  }
  if (who.practitioner.role !== "owner") return refuse(403, "forbidden");
  const from = request.nextUrl.searchParams.get("from") ?? "";
  const to = request.nextUrl.searchParams.get("to") ?? "";
  if (!DATE.test(from) || !DATE.test(to) || from > to) return refuse(400, "bad_request");
  const j = await getStudioPaymentJurisdiction(who.studio.id);
  if (!j.ok) return refuse(409, "currency_unknown");

  const supabase = await createClient();
  const read = await loadPracticeFinance(who, j.jurisdiction, 24, supabase);
  if (read.access !== "granted" || !read.ok) return refuse(503, "unavailable");
  const data = read.data;
  const expenses = data.expenses.filter((e) => e.incurredOn >= from && e.incurredOn <= to);
  const pnl = buildProfitAndLoss({ currency: data.studio.currency, fromMonth: monthOfDate(from), toMonth: monthOfDate(to), revenue: data.revenue, expenses });
  const qb = await loadQuickbooksExport(who.practitioner, who.studio, j.jurisdiction.currency, from, to, supabase);

  const zip = new JSZip();
  const receiptName = new Map<string, string>();
  const withReceipts = expenses.filter((e) => e.receiptId && e.voidedAt === null);
  if (withReceipts.length > 0) {
    const { data: rows, error: receiptsError } = await supabase.from("practice_expense_receipts").select("id, storage_path").eq("studio_id", who.studio.id).in("id", withReceipts.map((e) => e.receiptId as string));
    if (receiptsError) return refuse(503, "unavailable");
    for (const e of withReceipts) {
      const row = (rows ?? []).find((r) => r.id === e.receiptId);
      if (!row) continue;
      const file = await supabase.storage.from("practice-receipts").download(row.storage_path as string);
      if (file.error || !file.data) continue;
      const name = `receipts/${e.incurredOn}-${(e.vendor ?? "receipt").replace(/[^A-Za-z0-9]+/g, "-").slice(0, 40)}-${e.id.slice(0, 8)}.${String(row.storage_path).split(".").pop()}`;
      zip.file(name, new Uint8Array(await file.data.arrayBuffer()));
      receiptName.set(e.id, name);
    }
  }
  const files = buildAccountantExport({
    studioName: data.studio.name, currency: data.studio.currency, taxLabel: data.studio.taxLabel, fromLocal: from, toLocal: to, pnl, expenses,
    payments: qb.access === "granted" && qb.ok ? qb.rows : null,
    outstanding: null,
    receiptFileName: (e) => receiptName.get(e.id) ?? null,
  });
  for (const f of files) zip.file(f.name, f.name.endsWith(".csv") ? `\ufeff${f.text}` : f.text);
  const body = await zip.generateAsync({ type: "uint8array" });
  return new NextResponse(body as unknown as BodyInit, {
    headers: { ...NO_STORE, "Content-Type": "application/zip", "Content-Disposition": `attachment; filename="accountant-export-${from}-to-${to}.zip"` },
  });
}
