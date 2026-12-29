"use server";

import { revalidatePath } from "next/cache";

import type { Done, FeesResult, ImportInput, SaveExpenseResult, SaveRecurringInput, UploadReceiptResult } from "@/components/practice-finance/api";
import type { BudgetPlan } from "@/lib/practice-finance/budgets";
import { categorySetProblem, isCategoryKey, type CategorySet } from "@/lib/practice-finance/categories";
import type { ImportBatch } from "@/lib/practice-finance/data";
import { validateIncome, type ExternalIncome, type ExternalIncomeInput } from "@/lib/practice-finance/income";
import { getStudioPaymentJurisdiction } from "@/lib/billing/payment-jurisdiction-server";
import { localDateString } from "@/lib/booking/tz";
import { realDate, validateExpense, type ExpenseFormInput, type FeeOverlap, type PracticeExpense, type TaxPolicy } from "@/lib/practice-finance/expense";
import { parseMoneyText } from "@/lib/practice-finance/money-text";
import { checkReceiptUpload, disabledReceiptReader, receiptStorageKey, sha256Hex } from "@/lib/practice-finance/receipt-capture";
import { recurringDatesValid, finishNewSchedule, recurringFrequencyValid, type RecurringExpense } from "@/lib/practice-finance/recurring";
import { parseSourceDate } from "@/lib/practice-finance/notion-import";
import { expenseColumns, expenseFromRow, insertExpense, materializeRecurring, readRecurring, readCategories, readExpenses, readIncome, readTaxPeriods, updateExpense, voidExpense } from "@/lib/practice-finance/repository";
import { checkFeesForOwner, FEES_UNFINISHED, type OwnerFeeCheck } from "@/lib/practice-finance/owner-fee-check";
import { booksStripeFeesOn, loadStripeFees } from "@/lib/practice-finance/stripe-records";
import { createClient } from "@/lib/supabase/server";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const REFUSED = { ok: false as const, message: "Only the studio owner can change the books." };

async function studioBooks(who: Awaited<ReturnType<typeof getCurrentPractitionerWithStudio>>) {
  const j = await getStudioPaymentJurisdiction(who.studio.id);
  if (!j.ok) return null;
  const periods = await readTaxPeriods(await createClient(), who.studio.id, who.studio.timezone);
  if (!periods) return null;
  const registered = periods.find((p) => p.starts <= localDateString(new Date(), who.studio.timezone))?.registered ?? null;
  const taxPolicy: TaxPolicy = { country: j.jurisdiction.country, registered, periods };
  return { ...who, currency: j.jurisdiction.currency.toUpperCase(), taxPolicy, today: localDateString(new Date(), who.studio.timezone) };
}

export async function saveExpenseAction(input: { id?: string; clientRequestId: string; form: ExpenseFormInput }): Promise<SaveExpenseResult> {
  const signedIn = await getCurrentPractitionerWithStudio();
  if (signedIn.practitioner.role !== "owner") return REFUSED;
  const who = await studioBooks(signedIn);
  if (!who) return REFUSED;
  if (!UUID.test(input.clientRequestId) || (input.id !== undefined && !UUID.test(input.id))) return { ok: false, message: "That request wasn't valid. Refresh and try again." };
  const supabase = await createClient();
  const set = await readCategories(supabase, who.studio.id);
  if (!set) return { ok: false, message: "The expense couldn't be saved. Try again." };
  if (input.id) {
    const cur = await supabase.from("practice_expenses").select("currency").eq("studio_id", who.studio.id).eq("id", input.id).maybeSingle();
    if (cur.error || !cur.data) return { ok: false, message: "The expense couldn't be saved. Try again." };
    if ((cur.data.currency as string).toUpperCase() !== who.currency) return { ok: false, message: `This expense is recorded in ${cur.data.currency as string}. Enter its ${who.currency} amount in the notice at the top of Books first.` };
  }
  const v = validateExpense(input.form, who.currency, who.today, set, who.taxPolicy);
  if (!v.ok) return { ok: false, errors: v.errors, ...(v.lineErrors ? { lineErrors: v.lineErrors } : {}) };
  const saved = input.id ? await updateExpense(supabase, who, input.id, v.draft) : await insertExpense(supabase, who, v.draft, input.clientRequestId);
  if (!saved) return { ok: false, message: "The expense couldn't be saved. Try again." };
  revalidatePath("/financials/books");
  return { ok: true, expense: saved };
}

export async function voidExpenseAction(id: string): Promise<{ ok: boolean }> {
  const signedIn = await getCurrentPractitionerWithStudio();
  if (signedIn.practitioner.role !== "owner") return { ok: false };
  const who = await studioBooks(signedIn);
  if (!who || !UUID.test(id)) return { ok: false };
  const ok = await voidExpense(await createClient(), who, id);
  if (ok) revalidatePath("/financials/books");
  return { ok };
}

export async function saveRecurringAction(input: SaveRecurringInput): Promise<{ ok: false; saved: true; message: string } | { ok: true; recurring: RecurringExpense; created: PracticeExpense[] } | { ok: false; message: string }> {
  const signedIn = await getCurrentPractitionerWithStudio();
  if (signedIn.practitioner.role !== "owner") return REFUSED;
  const who = await studioBooks(signedIn);
  if (!who) return REFUSED;
  if (!UUID.test(input.clientRequestId)) return REFUSED;
  if (!recurringFrequencyValid(input.frequency)) return { ok: false, message: "Choose how often it repeats." };
  const categories = await readCategories(await createClient(), who.studio.id);
  if (!categories) return REFUSED;
  const v = validateExpense(input.form, who.currency, who.today, categories, who.taxPolicy);
  if (!v.ok) return { ok: false, message: Object.values(v.errors)[0] ?? "Check the expense." };
  if (!recurringDatesValid(v.draft.incurredOn, input.firstDate, input.endDate)) {
    return { ok: false, message: "Check the first expense date and choose a last date on or after it." };
  }
  if (v.draft.lines) return { ok: false, message: "A repeating expense can't be split. Save it with one category." };
  if (v.draft.originalCurrency || v.draft.totalCents < 0) return { ok: false, message: "A repeating expense is in your studio's currency and can't be a refund." };
  const d = v.draft;
  const supabase = await createClient();
  const schedule = {
    id: input.clientRequestId, studio_id: who.studio.id, first_receipt_id: d.receiptId, frequency: input.frequency, next_date: input.firstDate, anchor_day: Number(input.firstDate.slice(8, 10)),
    end_date: input.endDate, vendor: d.vendor, category_key: d.categoryKey, total_cents: d.totalCents, tax_cents: d.taxCents,
    tax_recoverable: d.taxRecoverable, business_use_percent: d.businessUsePercent, currency: d.currency, payment_method: d.paymentMethod,
    notes: d.notes, created_by: who.practitioner.id,
  };
  let { data, error } = await supabase.from("practice_recurring_expenses").insert(schedule).select("id").single();
  const incomplete = { ok: false, saved: true, message: "Schedule saved. Refresh Books to finish loading recurring expenses." } as const;
  if (error?.code === "23505") {
    const prior = await supabase.from("practice_recurring_expenses").select("*")
      .eq("studio_id", who.studio.id).eq("created_by", who.practitioner.id).eq("id", input.clientRequestId).maybeSingle();
    if (prior.error || !prior.data) return REFUSED;
    const original = { ...prior.data };
    // Posting advances next_date and clears first_receipt_id. Recover the initial values from the first charge.
    if (original.occurrences > 0) {
      const first = await supabase.from("practice_expenses").select("recurring_date, receipt_id")
        .eq("studio_id", who.studio.id).eq("recurring_template_id", schedule.id).order("recurring_date").limit(1).maybeSingle();
      if (first.error || !first.data) return REFUSED;
      original.next_date = first.data.recurring_date;
      original.first_receipt_id = first.data.receipt_id;
    }
    if (Object.entries(schedule).some(([field, value]) => original[field] !== value)) {
      return { ok: false, message: "This request was already used for a different schedule. Refresh Books." };
    }
    data = { id: schedule.id };
    error = null;
  }
  if (error || !data) return { ok: false, message: "The repeating expense couldn't be saved. Try again." };
  try {
    const recurring = await finishNewSchedule(data.id, who.today,
      () => materializeRecurring(supabase, who, who.today, who.currency, who.taxPolicy, data.id),
      () => readRecurring(supabase, who.studio.id));
    if (!recurring) return incomplete;
    const all = await readExpenses(supabase, who.studio.id, input.firstDate, who.today);
    const created = all?.filter((e) => e.recurringTemplateId === data.id);
    if (!created || created.length !== recurring.occurrences) return incomplete;
    return { ok: true, recurring, created };
  } catch {
    return incomplete;
  } finally {
    revalidatePath("/financials/books");
  }
}

export async function uploadReceiptAction(fd: FormData): Promise<UploadReceiptResult> {
  const signedIn = await getCurrentPractitionerWithStudio();
  if (signedIn.practitioner.role !== "owner") return REFUSED;
  const who = await studioBooks(signedIn);
  if (!who) return REFUSED;
  const file = fd.get("file");
  if (!(file instanceof File)) return { ok: false, message: "Choose a photo or PDF." };
  const bytes = new Uint8Array(await file.arrayBuffer());
  const check = checkReceiptUpload(bytes, file.name);
  if (!check.ok) return { ok: false, message: check.reason === "too_large" ? "That file is over 10 MB." : "Use a photo (JPEG, PNG, HEIC) or a PDF." };
  const sha256 = await sha256Hex(bytes);
  const key = fd.get("clientRequestId");
  if (key !== null && (typeof key !== "string" || !UUID.test(key))) return REFUSED;
  // Older forms have no submission ID. Keep their retries stable across devices.
  const id = await requestUuid(JSON.stringify(["receipt", who.studio.id, who.practitioner.id, key ?? [sha256, check.fileName]]));
  const supabase = await createClient();
  const path = receiptStorageKey(who.studio.id, id, check.extension);
  const up = await supabase.storage.from("practice-receipts").upload(path, bytes, { contentType: check.mediaType, upsert: false });
  const failed = { ok: false, message: "The receipt couldn't be saved. Try again." } as const;
  if (up.error) {
    // A prior worker can have stored the bytes but crashed before inserting metadata.
    const stored = await supabase.storage.from("practice-receipts").download(path);
    if (stored.error || !stored.data || stored.data.size !== bytes.byteLength ||
      await sha256Hex(new Uint8Array(await stored.data.arrayBuffer())) !== sha256) return failed;
  }
  const { error } = await supabase.from("practice_expense_receipts").insert({ id, studio_id: who.studio.id, storage_path: path, media_type: check.mediaType, byte_size: bytes.byteLength, sha256, original_name: check.fileName, uploaded_by: who.practitioner.id });
  if (error) {
    if (error.code !== "23505") return failed;
    const prior = await supabase.from("practice_expense_receipts").select("storage_path, sha256, original_name, discarded_at")
      .eq("studio_id", who.studio.id).eq("uploaded_by", who.practitioner.id).eq("id", id).maybeSingle();
    if (prior.error || !prior.data) return failed;
    if (prior.data.discarded_at || prior.data.storage_path !== path) {
      if (!up.error) await supabase.storage.from("practice-receipts").remove([path]);
      return failed;
    }
    if (prior.data.sha256 !== sha256 || prior.data.original_name !== check.fileName) return failed;
  }
  // Security: only the disabled reader is wired; no receipt bytes leave Hone.
  const read = await disabledReceiptReader.read({ bytes, mediaType: check.mediaType });
  return { ok: true, receiptId: id, sha256, read };
}

type Owner = NonNullable<Awaited<ReturnType<typeof studioBooks>>>;

async function audit(supabase: Awaited<ReturnType<typeof createClient>>, who: Owner, entity: string, entityId: string | null, action: string, detail: Record<string, unknown>) {
  await supabase.from("practice_finance_audit").insert({ studio_id: who.studio.id, actor_id: who.practitioner.id, entity, entity_id: entityId, action, detail });
}

export async function bulkCategorizeAction(ids: string[], categoryKey: string): Promise<{ ok: true; updated: PracticeExpense[] } | { ok: false; message: string }> {
  const signedIn = await getCurrentPractitionerWithStudio();
  if (signedIn.practitioner.role !== "owner") return REFUSED;
  const who = await studioBooks(signedIn);
  if (!who) return REFUSED;
  if (!Array.isArray(ids) || ids.length === 0 || ids.length > 500 || !ids.every((x) => typeof x === "string" && UUID.test(x))) return { ok: false, message: "Choose up to 500 expenses." };
  const supabase = await createClient();
  const set = await readCategories(supabase, who.studio.id);
  if (!set || !isCategoryKey(categoryKey, set)) return { ok: false, message: "Choose a current category." };
  const { data, error } = await supabase.from("practice_expenses").update({ category_key: categoryKey }).eq("studio_id", who.studio.id).in("id", ids).is("voided_at", null).is("lines", null).neq("category_key", categoryKey).select("id");
  if (error) return { ok: false, message: "The expenses couldn't be updated. Try again." };
  if (data?.length) await audit(supabase, who, "expense", null, "bulk_categorize", { ids: (data ?? []).map((r: { id: string }) => r.id), categoryKey });
  const all = (await readExpenses(supabase, who.studio.id, "2000-01-01", who.today)) ?? [];
  const changed = new Set((data ?? []).map((r: { id: string }) => r.id));
  revalidatePath("/financials/books");
  return { ok: true, updated: all.filter((e) => changed.has(e.id)) };
}

export async function saveCategoriesAction(next: CategorySet): Promise<{ ok: true; set: CategorySet } | { ok: false; message: string }> {
  const signedIn = await getCurrentPractitionerWithStudio();
  if (signedIn.practitioner.role !== "owner") return REFUSED;
  const who = await studioBooks(signedIn);
  if (!who) return REFUSED;
  const supabase = await createClient();
  const prev = await readCategories(supabase, who.studio.id);
  if (!prev) return { ok: false, message: "Categories couldn't be read. Try again." };
  const problem = categorySetProblem(next, prev);
  if (problem) return { ok: false, message: problem };
  const now = new Date().toISOString();
  const rows = next.map((c, i) => ({ studio_id: who.studio.id, key: c.key, revision: c.revision ?? crypto.randomUUID(), label: c.label, kind: c.kind, consumable: c.consumable, sort_order: i, archived_at: c.archived ? now : null, merged_into: c.mergedInto }));
  const { error } = await supabase.from("practice_expense_categories").upsert(rows, { onConflict: "studio_id,key" });
  if (error?.code === "40001") return { ok: false, message: "Categories changed in another tab. Reload before saving." };
  if (error) return { ok: false, message: "Categories couldn't be saved. Try again." };
  const saved = await readCategories(supabase, who.studio.id);
  revalidatePath("/financials/books");
  return saved ? { ok: true, set: saved } : { ok: false, message: "Saved, but couldn't be read back. Refresh." };
}

export async function saveBudgetsAction(plan: BudgetPlan): Promise<Done> {
  const signedIn = await getCurrentPractitionerWithStudio();
  if (signedIn.practitioner.role !== "owner") return REFUSED;
  const who = await studioBooks(signedIn);
  if (!who) return REFUSED;
  const okAmount = (n: unknown) => Number.isSafeInteger(n) && (n as number) > 0 && (n as number) < 100_000_000_00;
  if (!Array.isArray(plan?.monthly) || plan.monthly.length > 300 || !plan.monthly.every((b) => typeof b?.categoryKey === "string" && okAmount(b.cents)) || (plan.revenueTargetMonthlyCents !== null && !okAmount(plan.revenueTargetMonthlyCents))) return { ok: false, message: "Check the budget amounts." };
  const supabase = await createClient();
  const set = await readCategories(supabase, who.studio.id);
  if (!set || !plan.monthly.every((b) => set.some((c) => c.key === b.categoryKey && c.kind === "operating"))) return { ok: false, message: "A budget names a category that doesn't exist." };
  const { error } = await supabase.rpc("replace_practice_budget", {
    p_studio_id: who.studio.id,
    p_plan: {
      currency: who.currency,
      monthly: plan.monthly.map(({ categoryKey, cents }) => ({ categoryKey, cents })),
      revenueTargetMonthlyCents: plan.revenueTargetMonthlyCents,
    },
  });
  if (error) return { ok: false, message: "Budgets couldn't be saved. Check the plan and try again." };
  revalidatePath("/financials/books");
  return { ok: true };
}

const INCOME_COLS = "id, received_on, category_key, amount_cents, tax_cents, currency, original_currency, original_amount_cents, description, import_batch_id, voided_at";
const incomeFrom = (r: Record<string, unknown>): ExternalIncome => ({
  id: r.id as string, receivedOn: r.received_on as string, categoryKey: r.category_key as string, amountCents: Number(r.amount_cents), taxCents: Number(r.tax_cents),
  currency: r.currency as string, originalCurrency: (r.original_currency as string | null) ?? null, originalAmountCents: r.original_amount_cents === null || r.original_amount_cents === undefined ? null : Number(r.original_amount_cents),
  description: (r.description as string | null) ?? null, importBatchId: (r.import_batch_id as string | null) ?? null, voidedAt: (r.voided_at as string | null) ?? null,
});

async function honeFrom(supabase: Awaited<ReturnType<typeof createClient>>, who: Owner): Promise<string | null | "error"> {
  const { data, error } = await supabase.from("studios").select("created_at").eq("id", who.studio.id).maybeSingle();
  if (error) return "error";
  return data?.created_at ? localDateString(new Date(data.created_at as string), who.studio.timezone) : null;
}

export async function saveIncomeAction(input: { clientRequestId: string; form: ExternalIncomeInput }): Promise<{ ok: true; income: ExternalIncome } | { ok: false; errors?: Partial<Record<keyof ExternalIncomeInput, string>>; message?: string }> {
  const signedIn = await getCurrentPractitionerWithStudio();
  if (signedIn.practitioner.role !== "owner") return REFUSED;
  const who = await studioBooks(signedIn);
  if (!who) return REFUSED;
  if (!UUID.test(input.clientRequestId)) return { ok: false, message: "That request wasn't valid. Refresh and try again." };
  const supabase = await createClient();
  const from = await honeFrom(supabase, who);
  if (from === "error") return { ok: false, message: "Try again." };
  const categories = await readCategories(supabase, who.studio.id);
  if (!categories) return REFUSED;
  const v = validateIncome(input.form, who.currency, who.today, from, categories);
  if (!v.ok) return { ok: false, errors: v.errors };
  const row = { studio_id: who.studio.id, client_request_id: input.clientRequestId, received_on: v.draft.receivedOn, category_key: v.draft.categoryKey, amount_cents: v.draft.amountCents, tax_cents: v.draft.taxCents, currency: v.draft.currency, original_currency: v.draft.originalCurrency ?? null, original_amount_cents: v.draft.originalAmountCents ?? null, description: v.draft.description, created_by: who.practitioner.id };
  const cols = INCOME_COLS;
  let { data, error } = await supabase.from("practice_external_income").insert(row).select(cols).single();
  if (error?.code === "23505") {
    const prior = await supabase.from("practice_external_income").select(cols).eq("studio_id", who.studio.id)
      .eq("created_by", who.practitioner.id).eq("client_request_id", input.clientRequestId).is("voided_at", null).is("import_batch_id", null).single();
    if (prior.error || !prior.data || Object.entries(prior.data).some(([field, value]) => field in row && row[field as keyof typeof row] !== value)) {
      return { ok: false, message: "This request could not be matched to the income. Refresh Books." };
    }
    data = prior.data;
    error = null;
  }
  if (error || !data) return { ok: false, message: "The income couldn't be saved. Try again." };
  revalidatePath("/financials/books");
  return { ok: true, income: incomeFrom(data as Record<string, unknown>) };
}

export async function voidIncomeAction(id: string): Promise<Done> {
  const signedIn = await getCurrentPractitionerWithStudio();
  if (signedIn.practitioner.role !== "owner") return REFUSED;
  const who = await studioBooks(signedIn);
  if (!who || !UUID.test(id)) return REFUSED;
  const supabase = await createClient();
  const { error } = await supabase.from("practice_external_income").update({ voided_at: new Date().toISOString(), voided_by: who.practitioner.id }).eq("studio_id", who.studio.id).eq("id", id).is("voided_at", null);
  if (error) return { ok: false, message: "It couldn't be removed. Try again." };
  revalidatePath("/financials/books");
  return { ok: true };
}

export async function discardReceiptAction(id: string): Promise<Done> {
  const signedIn = await getCurrentPractitionerWithStudio();
  if (signedIn.practitioner.role !== "owner") return REFUSED;
  const who = await studioBooks(signedIn);
  if (!who || !UUID.test(id)) return REFUSED;
  const supabase = await createClient();
  const used = await supabase.from("practice_expenses").select("id", { count: "exact", head: true }).eq("studio_id", who.studio.id).eq("receipt_id", id);
  if (used.error || (used.count ?? 0) > 0) return { ok: false, message: "This receipt belongs to an expense, so it stays with it." };
  const { data, error } = await supabase.from("practice_expense_receipts").update({ discarded_at: new Date().toISOString(), discarded_by: who.practitioner.id }).eq("studio_id", who.studio.id).eq("id", id).is("discarded_at", null).select("storage_path").single();
  if (error || !data) return { ok: false, message: "The receipt couldn't be removed. Try again." };
  const rm = await supabase.storage.from("practice-receipts").remove([data.storage_path as string]);
  if (rm.error) return { ok: false, message: "The receipt was hidden, but its file couldn't be deleted yet. It will be retried." };
  revalidatePath("/financials/books");
  return { ok: true };
}

async function requestUuid(seed: string): Promise<string> {
  const h = await sha256Hex(new TextEncoder().encode(seed));
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

// Constraint: use paginated owner-scoped reads for the entire CSV interval, independent of dashboard history.
export async function importHistoryAction(studioId: string, start: string, end: string) {
  const signedIn = await getCurrentPractitionerWithStudio();
  if (signedIn.practitioner.role !== "owner" || studioId !== signedIn.studio.id) return null;
  const who = await studioBooks(signedIn);
  if (!who || typeof start !== "string" || typeof end !== "string" || parseSourceDate(start) !== start || parseSourceDate(end) !== end || start > end || end > who.today) return null;
  const db = await createClient();
  const [expenses, income] = await Promise.all([
    readExpenses(db, who.studio.id, start, end),
    readIncome(db, who.studio.id, start, end),
  ]);
  if (!expenses || !income) return null;
  return {
    expenses: expenses.map(({ voidedAt, incurredOn, totalCents, vendor, receiptReference, categoryKey }) => ({ voidedAt, incurredOn, totalCents, vendor, receiptReference, categoryKey })),
    income: income.map(({ voidedAt, receivedOn, amountCents, categoryKey }) => ({ voidedAt, receivedOn, amountCents, categoryKey })),
  };
}

export async function importBatchAction(input: ImportInput): Promise<{ ok: true; batch: ImportBatch; expenses: PracticeExpense[]; income: ExternalIncome[] } | { ok: false; incomplete?: true; message: string }> {
  const signedIn = await getCurrentPractitionerWithStudio();
  if (signedIn.practitioner.role !== "owner") return REFUSED;
  const who = await studioBooks(signedIn);
  if (!who) return REFUSED;
  if (!UUID.test(input.clientRequestId) || !Array.isArray(input.expenses) || !Array.isArray(input.income) || input.expenses.length + input.income.length === 0 || input.expenses.length + input.income.length > 5000) return { ok: false, message: "Import between 1 and 5,000 rows at a time." };
  const supabase = await createClient();
  const [set, from] = await Promise.all([readCategories(supabase, who.studio.id), honeFrom(supabase, who)]);
  if (!set || from === "error") return { ok: false, message: "Try again." };
  const drafts = [];
  for (const [i, f] of input.expenses.entries()) {
    const v = validateExpense({ ...f, receiptId: null, receiptSha256: null }, who.currency, who.today, set, who.taxPolicy);
    if (!v.ok) return { ok: false, message: `Expense ${i + 1}: ${Object.values(v.errors)[0]}` };
    drafts.push(v.draft);
  }
  const incomes = [];
  for (const [i, f] of input.income.entries()) {
    const v = validateIncome(f, who.currency, who.today, from, set);
    if (!v.ok) return { ok: false, message: `Income ${i + 1}: ${Object.values(v.errors)[0]}` };
    incomes.push(v.draft);
  }
  const source = String(input.source ?? "").slice(0, 120) || "CSV import";
  const fingerprint = await sha256Hex(new TextEncoder().encode(JSON.stringify({ currency: who.currency, drafts, incomes })));
  const batchCols = "id, created_at, source, expense_count, income_count, reversed_at, fingerprint";
  let batch = await supabase.from("practice_import_batches").insert({ id: input.clientRequestId, studio_id: who.studio.id, source, expense_count: drafts.length, income_count: incomes.length, fingerprint, created_by: who.practitioner.id }).select(batchCols).single();
  if (batch.error?.code === "23505") batch = await supabase.from("practice_import_batches").select(batchCols).eq("studio_id", who.studio.id).eq("id", input.clientRequestId).eq("created_by", who.practitioner.id).single();
  if (batch.error || !batch.data) return { ok: false, message: "The import couldn't start. Try again." };
  if (batch.data.reversed_at) return { ok: false, message: "This import was already undone. Choose the file again to start a new import." };
  if (batch.data.fingerprint !== fingerprint || batch.data.source !== source) return { ok: false, message: "This import was started with different rows. Undo it under Past imports, then choose the file again." };
  const created: PracticeExpense[] = [];
  for (const [i, d] of drafts.entries()) {
    const e = await insertExpense(supabase, who, d, await requestUuid(`${input.clientRequestId}:e:${i}:${fingerprint}`), input.clientRequestId);
    if (!e) return { ok: false, incomplete: true, message: "Some rows may have been saved. Reload Books and review Past imports before retrying." };
    created.push(e);
  }
  const cols = INCOME_COLS;
  const createdIncome: ExternalIncome[] = [];
  for (const [i, d] of incomes.entries()) {
    const crid = await requestUuid(`${input.clientRequestId}:i:${i}:${fingerprint}`);
    let r = await supabase.from("practice_external_income").insert({ studio_id: who.studio.id, client_request_id: crid, import_batch_id: input.clientRequestId, received_on: d.receivedOn, category_key: d.categoryKey, amount_cents: d.amountCents, tax_cents: d.taxCents, currency: d.currency, original_currency: d.originalCurrency ?? null, original_amount_cents: d.originalAmountCents ?? null, description: d.description, created_by: who.practitioner.id }).select(cols).single();
    if (r.error?.code === "23505") r = await supabase.from("practice_external_income").select(cols).eq("studio_id", who.studio.id).eq("client_request_id", crid).eq("created_by", who.practitioner.id).eq("import_batch_id", input.clientRequestId).single();
    if (r.error || !r.data) return { ok: false, incomplete: true, message: "Some rows may have been saved. Reload Books and review Past imports before retrying." };
    createdIncome.push(incomeFrom(r.data as Record<string, unknown>));
  }
  await audit(supabase, who, "import_batch", input.clientRequestId, "import", { expenses: created.length, income: createdIncome.length, source });
  revalidatePath("/financials/books");
  const b = batch.data;
  return { ok: true, batch: { id: b.id as string, createdAt: b.created_at as string, source: b.source as string, expenseCount: b.expense_count as number, incomeCount: b.income_count as number, reversedAt: null }, expenses: created, income: createdIncome };
}

export async function reverseBatchAction(batchId: string): Promise<Done> {
  const signedIn = await getCurrentPractitionerWithStudio();
  if (signedIn.practitioner.role !== "owner") return REFUSED;
  const who = await studioBooks(signedIn);
  if (!who || !UUID.test(batchId)) return REFUSED;
  const supabase = await createClient();
  const now = new Date().toISOString();
  // Constraint: The batch update holds the same row used by inserts and voids both books atomically.
  const b = await supabase.from("practice_import_batches").update({ reversed_at: now, reversed_by: who.practitioner.id }).eq("studio_id", who.studio.id).eq("id", batchId).is("reversed_at", null).select("id").single();
  if (b.error) return { ok: false, message: "Couldn't undo this import. Refresh to check its current status." };
  revalidatePath("/financials/books");
  return { ok: true };
}

export async function reconcileCurrencyAction(input: { kind: "expense" | "income" | "recurring"; id: string; amount: string }): Promise<{ ok: true; expense?: PracticeExpense; income?: ExternalIncome } | { ok: false; message: string }> {
  const signedIn = await getCurrentPractitionerWithStudio();
  if (signedIn.practitioner.role !== "owner") return REFUSED;
  const who = await studioBooks(signedIn);
  if (!who || !UUID.test(input.id) || !["expense", "income", "recurring"].includes(input.kind)) return REFUSED;
  const money = parseMoneyText(String(input.amount ?? ""), who.currency);
  if (!money.ok || money.currency !== who.currency || money.cents <= 0) return { ok: false, message: `Enter the amount in ${who.currency}, for example 97.61.` };
  const supabase = await createClient();
  if (input.kind === "recurring") {
    const { data, error } = await supabase.from("practice_recurring_expenses").update({ currency: who.currency, total_cents: money.cents, tax_cents: 0, tax_recoverable: false }).eq("studio_id", who.studio.id).eq("id", input.id).neq("currency", who.currency).select("id").maybeSingle();
    if (error || !data) return { ok: false, message: "It couldn't be updated. Refresh and try again." };
    await audit(supabase, who, "expense", input.id, "reconcile_recurring_currency", { currency: who.currency, totalCents: money.cents });
    revalidatePath("/financials/books");
    return { ok: true };
  }
  const isExpense = input.kind === "expense";
  const before = isExpense
    ? await supabase.from("practice_expenses").select("currency, total_cents, lines").eq("studio_id", who.studio.id).eq("id", input.id).is("voided_at", null).maybeSingle()
    : await supabase.from("practice_external_income").select("currency, amount_cents").eq("studio_id", who.studio.id).eq("id", input.id).is("voided_at", null).maybeSingle();
  if (before.error || !before.data) return { ok: false, message: "It couldn't be found. Refresh and try again." };
  const row = before.data as unknown as Record<string, unknown>;
  const oldCurrency = (row.currency as string).toUpperCase();
  const oldCents = Number(isExpense ? row.total_cents : row.amount_cents);
  if (oldCurrency === who.currency) return { ok: false, message: `This is already in ${who.currency}.` };
  const cents = Math.sign(oldCents) * money.cents;
  const kept = { currency: who.currency, original_currency: oldCurrency, original_amount_cents: oldCents, tax_cents: 0 };
  const saved = isExpense
    ? await supabase.from("practice_expenses").update({ ...kept, total_cents: cents, tax_recoverable: false, lines: scaleLines(row.lines, oldCents, cents) }).eq("studio_id", who.studio.id).eq("id", input.id).eq("currency", oldCurrency).select(expenseColumns()).maybeSingle()
    : await supabase.from("practice_external_income").update({ ...kept, amount_cents: cents }).eq("studio_id", who.studio.id).eq("id", input.id).eq("currency", oldCurrency).select(INCOME_COLS).maybeSingle();
  const { data, error } = saved;
  if (error || !data) return { ok: false, message: "It couldn't be updated. Refresh and try again." };
  await audit(supabase, who, input.kind, input.id, "reconcile_currency", { from: { currency: oldCurrency, cents: oldCents }, to: { currency: who.currency, cents } });
  revalidatePath("/financials/books");
  return input.kind === "expense" ? { ok: true, expense: expenseFromRow(data as never) } : { ok: true, income: incomeFrom(data as unknown as Record<string, unknown>) };
}

// Constraint: split parts keep their shares of the new total; nothing is converted at a rate.
function scaleLines(raw: unknown, oldTotal: number, newTotal: number): unknown {
  if (!Array.isArray(raw) || raw.length < 2 || oldTotal === 0) return null;
  const lines = raw as Array<{ categoryKey: string; amountCents: number }>;
  const exact = lines.map((l) => (l.amountCents * newTotal) / oldTotal);
  const out = exact.map((x) => Math.trunc(x));
  let left = newTotal - out.reduce((a, x) => a + x, 0);
  const order = exact.map((x, i) => [Math.abs(x - Math.trunc(x)), i] as const).sort((a, b) => b[0] - a[0] || a[1] - b[1]);
  for (const [, i] of order) { if (left === 0) break; const step = Math.sign(left); out[i]! += step; left -= step; }
  return lines.map((l, i) => ({ categoryKey: l.categoryKey, amountCents: out[i]!, taxCents: 0 }));
}

const FEES_OFF = { ok: false as const, message: "Stripe's own fees aren't switched on yet." };

async function readFees(who: Owner, checked: OwnerFeeCheck | null, saved = ""): Promise<FeesResult> {
  const loaded = await loadStripeFees(await createClient(), who.studio);
  if (!loaded) return { ok: false, message: "Stripe's fees couldn't be read. Refresh Books." };
  revalidatePath("/financials/books");
  if (checked === null || (checked.ok && checked.complete)) return { ok: true, fees: loaded.book };
  if (checked.ok) return { ok: true, fees: loaded.book, message: `${saved}There is more to read from Stripe. Press Check Stripe now to go on.` };
  if (checked.failure === "fees_unfinished") return { ok: true, fees: loaded.book, message: saved + FEES_UNFINISHED };
  return { ok: true, fees: loaded.book, message: saved + (checked.failure === "no_account" ? "Connect Stripe in payment settings first. There are no fees to read yet." : "Stripe couldn't be read just now. Books shows what it read before. Try again later.") };
}

export async function setStripeFeesFromAction(from: string | null): Promise<FeesResult> {
  const signedIn = await getCurrentPractitionerWithStudio();
  if (signedIn.practitioner.role !== "owner") return REFUSED;
  if (!booksStripeFeesOn()) return FEES_OFF;
  const who = await studioBooks(signedIn);
  if (!who) return REFUSED;
  if (from !== null && (typeof from !== "string" || !realDate(from) || from < "2011-01-01" || !from.endsWith("-01") || from > who.today)) return { ok: false, message: "Choose a month up to this one." };
  const { error } = await (await createClient()).rpc("set_practice_stripe_fees_from", { p_studio_id: who.studio.id, p_from: from, p_currency: who.currency });
  if (error) return { ok: false, message: "The month couldn't be saved. Try again." };
  return readFees(who, from === null ? null : await checkFeesForOwner(who.studio, Date.now() + 25_000), "The month is saved. ");
}

export async function checkStripeFeesAction(): Promise<FeesResult> {
  const signedIn = await getCurrentPractitionerWithStudio();
  if (signedIn.practitioner.role !== "owner") return REFUSED;
  if (!booksStripeFeesOn()) return FEES_OFF;
  const who = await studioBooks(signedIn);
  if (!who) return REFUSED;
  return readFees(who, await checkFeesForOwner(who.studio, Date.now() + 25_000));
}

export async function answerFeeOverlapAction(ids: string[], answer: FeeOverlap): Promise<{ ok: true; updated: PracticeExpense[] } | { ok: false; message: string }> {
  const signedIn = await getCurrentPractitionerWithStudio();
  if (signedIn.practitioner.role !== "owner") return REFUSED;
  if (!booksStripeFeesOn()) return FEES_OFF;
  const who = await studioBooks(signedIn);
  if (!who) return REFUSED;
  if (!Array.isArray(ids) || ids.length === 0 || ids.length > 80 || !ids.every((x) => typeof x === "string" && UUID.test(x)) || (answer !== "same" && answer !== "separate")) return { ok: false, message: "That request wasn't valid. Refresh and try again." };
  const supabase = await createClient();
  const { data, error } = await supabase.from("practice_expenses").update({ stripe_fee_overlap: answer }).eq("studio_id", who.studio.id).in("id", ids).is("voided_at", null).select(expenseColumns());
  if (error || !data) return { ok: false, message: "The answer couldn't be saved. Try again." };
  revalidatePath("/financials/books");
  return { ok: true, updated: data.map((r) => expenseFromRow(r as never)) };
}
