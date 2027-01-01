import { localDateString } from "@/lib/booking/tz";
import JSZip from "jszip";
import { NextResponse, type NextRequest } from "next/server";

import { getStudioPaymentJurisdiction } from "@/lib/billing/payment-jurisdiction-server";
import { QuickbooksReconciliationError } from "@/lib/finance/quickbooks-export";
import { loadQuickbooksExport } from "@/lib/finance/quickbooks-read";
import { buildAccountantExport } from "@/lib/practice-finance/accountant-export";
import type { PracticeExpense } from "@/lib/practice-finance/expense";
import { monthSegments } from "@/lib/practice-finance/period";
import { buildProfitAndLoss } from "@/lib/practice-finance/profit-and-loss";
import { checkCurrency, mismatchSummary } from "@/lib/practice-finance/currency";
import { hasUnpostedExpenses } from "@/lib/practice-finance/recurring";
import { checkFeesForOwner, exportCheckProblem } from "@/lib/practice-finance/owner-fee-check";
import { booksStripeFeesOn, loadStripeFees } from "@/lib/practice-finance/stripe-records";
import { readRecurring, readCategories, readExpenses, readIncome, readRevenueBook } from "@/lib/practice-finance/repository";
import { IdentityRefusalError } from "@/lib/supabase/identity-refusal";
import { createClient } from "@/lib/supabase/server";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";
import { PAGE_STUDIO_PARAM } from "@/lib/studio/page-studio";

export const dynamic = "force-dynamic";
export const maxDuration = 60;
const NO_STORE = { "Cache-Control": "no-store, private" } as const;
const refuse = (status: number, error: string, problems: string[] = []) => NextResponse.json({ error, problems }, { status, headers: NO_STORE });
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_DAYS = 366;
const MAX_RECEIPTS_PER_BATCH = 2;
const MAX_BATCH_BYTES = 512 * 1024;

type ReceiptRow = { id: string; storage_path: string; byte_size: number };

function receiptEntries(expenses: readonly PracticeExpense[], rows: readonly ReceiptRow[]) {
  const byId = new Map(rows.map(row => [row.id, row]));
  const names = new Map<string, string>();
  const entries = expenses.flatMap(e => {
    const row = e.receiptId && byId.get(e.receiptId);
    if (!row) return [];
    const ext = row.storage_path.split(".").pop();
    const prefix = `receipts/${e.incurredOn}-${(e.vendor ?? "receipt").replace(/[^A-Za-z0-9]+/g, "-").slice(0, 40)}-`;
    const name = `${prefix}${e.id.slice(0, 8)}.${ext}`;
    names.set(name, row.storage_path);
    return [{ expense: e, row, name, prefix, ext }];
  });

  // Constraint: keep the last file at the original ZIP name without linking an earlier expense to the wrong receipt.
  const savedAs = new Map(Array.from(names, ([name, path]) => [path, name]));
  return entries.map(({ expense, row, name, prefix, ext }) => {
    const path = row.storage_path;
    if (names.get(name) === path) return { expense, path, row, name, include: true };
    const shared = savedAs.get(path);
    if (shared) return { expense, path, row, name: shared, include: false };
    const distinct = `${prefix}${expense.id}.${ext}`;
    savedAs.set(path, distinct);
    return { expense, path, row, name: distinct, include: true };
  });
}

function* receiptBatches(expenses: readonly PracticeExpense[], rows: readonly ReceiptRow[]) {
  const entries = receiptEntries(expenses, rows);
  let batch: typeof entries = [];
  let bytes = 0;
  for (const entry of entries) {
    const { row } = entry;
    const size = Number.isSafeInteger(row.byte_size) && row.byte_size > 0 ? row.byte_size : Infinity;
    if (batch.length > 0 && (batch.length === MAX_RECEIPTS_PER_BATCH || bytes + size > MAX_BATCH_BYTES)) {
      yield batch;
      batch = [];
      bytes = 0;
    }
    batch.push(entry);
    bytes += size;
  }
  if (batch.length) yield batch;
}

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
  if ((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000 + 1 > MAX_DAYS) return refuse(422, "range_too_large", ["Export up to one year at a time."]);
  const j = await getStudioPaymentJurisdiction(who.studio.id);
  if (!j.ok) return refuse(409, "currency_unknown", ["Set the studio's country and currency first."]);
  const currency = j.jurisdiction.currency.toUpperCase();
  const period = { start: from, end: to };

  const supabase = await createClient();
  const recurring = await readRecurring(supabase, who.studio.id);
  const today = localDateString(new Date(), who.studio.timezone);
  if (!recurring || hasUnpostedExpenses(recurring, to < today ? to : today)) {
    return refuse(503, "incomplete", ["Recurring expenses are incomplete. Refresh Books before exporting."]);
  }
  const [expenses, categories, incomeAll] = await Promise.all([readExpenses(supabase, who.studio.id, from, to), readCategories(supabase, who.studio.id), readIncome(supabase, who.studio.id, from)]);
  if (!expenses) return refuse(503, "incomplete", ["Expenses couldn't be read."]);
  if (!categories) return refuse(503, "incomplete", ["Categories couldn't be read."]);
  if (!incomeAll) return refuse(503, "incomplete", ["Income recorded outside Hone couldn't be read."]);
  const income = incomeAll.filter((x) => x.receivedOn <= to);
  const check = checkCurrency({ currency, expenses, income });
  if (check.status !== "ok") return refuse(409, "currency_mismatch", [mismatchSummary(check) ?? "Currencies don't match."]);
  const revenue = await readRevenueBook(who, j.jurisdiction.currency, monthSegments(period).map((s) => s.month), supabase);
  let stripeFees = null;
  let unread: string | null = null;
  if (booksStripeFeesOn()) {
    unread = exportCheckProblem(await checkFeesForOwner(who.studio, Date.now() + 20_000));
    const loaded = await loadStripeFees(supabase, who.studio);
    if (!loaded) return refuse(503, "incomplete", ["Stripe's fee records couldn't be read."]);
    stripeFees = loaded.book;
  }
  const pnl = buildProfitAndLoss({ currency, period, revenue, expenses, categories, income, stripeFees });
  if (!pnl.ok) {
    return refuse(409, "incomplete", [pnl.reason === "revenue_unavailable"
      ? `Treatment revenue couldn't be read for ${pnl.months.join(", ")}.`
      : `Revenue for ${pnl.months.join(", ")} can only be exported for whole months.`]);
  }
  if (unread && pnl.total.paymentFees) return refuse(503, "incomplete", [unread]);

  let payments;
  try {
    payments = await loadQuickbooksExport(who.practitioner, who.studio, j.jurisdiction.currency, from, to, supabase);
  } catch (error) {
    if (error instanceof QuickbooksReconciliationError) return refuse(409, "incomplete", ["Payments don't reconcile with Statements for this period."]);
    throw error;
  }
  if (payments.access !== "granted") return refuse(403, "forbidden");
  if (!payments.ok) return refuse(409, "incomplete", [payments.reason === "too_many_appointments" ? "Too many visits in this period. Export a shorter period." : "Payments couldn't be read."]);

  const zip = new JSZip();
  const receiptFiles = new Map<string, string>();
  const withReceipts = expenses.filter((e) => e.receiptId && e.voidedAt === null);
  if (withReceipts.length > 0) {
    const { data: rows, error: receiptsError } = await supabase.from("practice_expense_receipts").select("id, storage_path, byte_size").eq("studio_id", who.studio.id).in("id", withReceipts.map((e) => e.receiptId as string));
    if (receiptsError) return refuse(503, "incomplete", ["Receipt records couldn't be read."]);
    const download = async (path: string) => {
      try {
        return await supabase.storage.from("practice-receipts").download(path);
      } catch (error) {
        return { thrown: error };
      }
    };
    let serializeNextBatch = false;
    for (const batch of receiptBatches(withReceipts, rows ?? [])) {
      const downloads = serializeNextBatch ? [] : batch.map(({ path }) => download(path));
      serializeNextBatch = false;
      for (const { expense: e, path, name, include } of batch) {
        const file = await (downloads.shift() ?? download(path));
        if ("thrown" in file) throw file.thrown;
        if (file.error?.status === 429) serializeNextBatch = true;
        if (file.error || !file.data) continue;
        const bytes = new Uint8Array(await file.data.arrayBuffer());
        if (include) zip.file(name, bytes);
        receiptFiles.set(e.id, name);
      }
    }
  }
  const built = buildAccountantExport({
    studioName: who.studio.name, currency, taxLabel: j.jurisdiction.country === "CA" ? "GST/HST" : "Sales tax", pnl, expenses,
    payments: payments.rows,
    receiptFiles, categories, income, stripeFees: stripeFees ? { book: stripeFees, todayLocal: today } : null,
    outstanding: { status: "not_available", reason: "The Outstanding list (#2399) is not on Hone main yet." },
  });
  if (!built.ok) return refuse(409, "incomplete", built.problems);
  for (const f of built.files) zip.file(f.name, f.name.endsWith(".csv") ? `\ufeff${f.text}` : f.text);
  const body = await zip.generateAsync({ type: "uint8array" });
  return new NextResponse(body as unknown as BodyInit, {
    headers: { ...NO_STORE, "Content-Type": "application/zip", "Content-Disposition": `attachment; filename="accountant-export-${from}-to-${to}.zip"` },
  });
}
