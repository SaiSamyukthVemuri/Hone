"use server";

import { revalidatePath } from "next/cache";

import type { Done, ImportInput, SaveExpenseResult, SaveRecurringInput, UploadReceiptResult } from "@/components/practice-finance/api";
import type { BudgetPlan } from "@/lib/practice-finance/budgets";
import { categorySetProblem, isCategoryKey, type CategorySet } from "@/lib/practice-finance/categories";
import type { ImportBatch } from "@/lib/practice-finance/data";
import { validateIncome, type ExternalIncome, type ExternalIncomeInput } from "@/lib/practice-finance/income";
import { getStudioPaymentJurisdiction } from "@/lib/billing/payment-jurisdiction-server";
import { localDateString } from "@/lib/booking/tz";
import { validateExpense, type ExpenseFormInput, type PracticeExpense } from "@/lib/practice-finance/expense";
import { checkReceiptUpload, disabledReceiptReader, receiptStorageKey, sha256Hex } from "@/lib/practice-finance/receipt-capture";
import { recurringFrequencyValid, type RecurringExpense } from "@/lib/practice-finance/recurring";
import { insertExpense, materializeRecurring, readCategories, readExpenses, updateExpense, voidExpense } from "@/lib/practice-finance/repository";
import { createClient } from "@/lib/supabase/server";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const REFUSED = { ok: false as const, message: "Only the studio owner can change the books." };

async function studioBooks(who: Awaited<ReturnType<typeof getCurrentPractitionerWithStudio>>) {
  const j = await getStudioPaymentJurisdiction(who.studio.id);
  if (!j.ok) return null;
  return { ...who, currency: j.jurisdiction.currency.toUpperCase(), today: localDateString(new Date(), who.studio.timezone) };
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
  const v = validateExpense(input.form, who.currency, who.today, set);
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

export async function importExpensesAction(forms: ExpenseFormInput[]): Promise<{ ok: true; created: PracticeExpense[] } | { ok: false; message: string }> {
  const signedIn = await getCurrentPractitionerWithStudio();
  if (signedIn.practitioner.role !== "owner") return REFUSED;
  const who = await studioBooks(signedIn);
  if (!who) return REFUSED;
  if (!Array.isArray(forms) || forms.length === 0 || forms.length > 2000) return { ok: false, message: "Import between 1 and 2,000 rows at a time." };
  const drafts = [];
  for (const [i, f] of forms.entries()) {
    const v = validateExpense({ ...f, receiptId: null, receiptSha256: null }, who.currency, who.today);
    if (!v.ok) return { ok: false, message: `Row ${i + 2}: ${Object.values(v.errors)[0]}` };
    drafts.push(v.draft);
  }
  const supabase = await createClient();
  const created: PracticeExpense[] = [];
  for (const d of drafts) {
    const e = await insertExpense(supabase, who, d, crypto.randomUUID());
    if (!e) return { ok: false, message: `Imported ${created.length} before an error. The rest weren't saved.` };
    created.push(e);
  }
  revalidatePath("/financials/books");
  return { ok: true, created };
}

export async function saveRecurringAction(input: SaveRecurringInput): Promise<{ ok: true; recurring: RecurringExpense; created: PracticeExpense[] } | { ok: false; message: string }> {
  const signedIn = await getCurrentPractitionerWithStudio();
  if (signedIn.practitioner.role !== "owner") return REFUSED;
  const who = await studioBooks(signedIn);
  if (!who) return REFUSED;
  if (!recurringFrequencyValid(input.frequency)) return { ok: false, message: "Choose how often it repeats." };
  const v = validateExpense(input.form, who.currency, who.today);
  if (!v.ok) return { ok: false, message: Object.values(v.errors)[0] ?? "Check the expense." };
  if (v.draft.lines) return { ok: false, message: "A repeating expense can't be split. Save it with one category." };
  const d = v.draft;
  const supabase = await createClient();
  const { data, error } = await supabase.from("practice_recurring_expenses").insert({
    studio_id: who.studio.id, frequency: input.frequency, next_date: input.firstDate, anchor_day: Number(input.firstDate.slice(8, 10)),
    end_date: input.endDate, vendor: d.vendor, category_key: d.categoryKey, total_cents: d.totalCents, tax_cents: d.taxCents,
    tax_recoverable: d.taxRecoverable, business_use_percent: d.businessUsePercent, currency: d.currency, payment_method: d.paymentMethod,
    notes: d.notes, created_by: who.practitioner.id,
  }).select("id").single();
  if (error || !data) return { ok: false, message: "The repeating expense couldn't be saved. Try again." };
  await materializeRecurring(supabase, who, who.today);
  const all = (await readExpenses(supabase, who.studio.id, input.firstDate, who.today)) ?? [];
  revalidatePath("/financials/books");
  return {
    ok: true,
    recurring: { id: data.id as string, studioId: who.studio.id, frequency: input.frequency, nextDate: null, anchorDay: null, endDate: input.endDate, occurrences: 0, paused: false, template: d },
    created: all.filter((e) => e.recurringTemplateId === data.id),
  };
}

export async function uploadReceiptAction(fd: FormData): Promise<Exclude<UploadReceiptResult, { previewUrl: unknown }> | (Omit<Extract<UploadReceiptResult, { ok: true }>, "previewUrl">)> {
  const signedIn = await getCurrentPractitionerWithStudio();
  if (signedIn.practitioner.role !== "owner") return REFUSED;
  const who = await studioBooks(signedIn);
  if (!who) return REFUSED;
  const file = fd.get("file");
  if (!(file instanceof File)) return { ok: false, message: "Choose a photo or PDF." };
  const bytes = new Uint8Array(await file.arrayBuffer());
  const check = checkReceiptUpload(bytes, file.name);
  if (!check.ok) return { ok: false, message: check.reason === "too_large" ? "That file is over 10 MB." : "Use a photo (JPEG, PNG, HEIC) or a PDF." };
  const id = crypto.randomUUID();
  const sha256 = await sha256Hex(bytes);
  const supabase = await createClient();
  const path = receiptStorageKey(who.studio.id, id, check.extension);
  const up = await supabase.storage.from("practice-receipts").upload(path, bytes, { contentType: check.mediaType, upsert: false });
  if (up.error) return { ok: false, message: "The receipt couldn't be saved. Try again." };
  const { error } = await supabase.from("practice_expense_receipts").insert({ id, studio_id: who.studio.id, storage_path: path, media_type: check.mediaType, byte_size: bytes.byteLength, sha256, original_name: check.fileName, uploaded_by: who.practitioner.id });
  if (error) return { ok: false, message: "The receipt couldn't be saved. Try again." };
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
  const { data, error } = await supabase.from("practice_expenses").update({ category_key: categoryKey }).eq("studio_id", who.studio.id).in("id", ids).is("voided_at", null).is("lines", null).select("id");
  if (error) return { ok: false, message: "The expenses couldn't be updated. Try again." };
  await audit(supabase, who, "expense", null, "bulk_categorize", { ids: (data ?? []).map((r: { id: string }) => r.id), categoryKey });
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
  const rows = next.map((c, i) => ({ studio_id: who.studio.id, key: c.key, label: c.label, kind: c.kind, consumable: c.consumable, sort_order: i, archived_at: c.archived ? (prev.find((p) => p.key === c.key)?.archived ? undefined : now) : null, merged_into: c.mergedInto }));
  const { error } = await supabase.from("practice_expense_categories").upsert(rows.map((r) => (r.archived_at === undefined ? (({ archived_at: _a, ...rest }) => rest)(r) : r)), { onConflict: "studio_id,key" });
  if (error) return { ok: false, message: "Categories couldn't be saved. Try again." };
  await audit(supabase, who, "category", null, "save", { keys: next.map((c) => c.key) });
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
  if (!set || !plan.monthly.every((b) => set.some((c) => c.key === b.categoryKey))) return { ok: false, message: "A budget names a category that doesn't exist." };
  const del = await supabase.from("practice_budgets").delete().eq("studio_id", who.studio.id);
  if (del.error) return { ok: false, message: "Budgets couldn't be saved. Try again." };
  if (plan.monthly.length) {
    const ins = await supabase.from("practice_budgets").insert(plan.monthly.map((b) => ({ studio_id: who.studio.id, category_key: b.categoryKey, monthly_cents: b.cents })));
    if (ins.error) return { ok: false, message: "Budgets couldn't be saved. Try again." };
  }
  const st = await supabase.from("practice_finance_settings").upsert({ studio_id: who.studio.id, revenue_target_monthly_cents: plan.revenueTargetMonthlyCents }, { onConflict: "studio_id" });
  if (st.error) return { ok: false, message: "The revenue target couldn't be saved. Try again." };
  await audit(supabase, who, "budget", null, "save", { monthly: plan.monthly, revenueTargetMonthlyCents: plan.revenueTargetMonthlyCents });
  revalidatePath("/financials/books");
  return { ok: true };
}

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
  const v = validateIncome(input.form, who.currency, who.today, from);
  if (!v.ok) return { ok: false, errors: v.errors };
  const row = { studio_id: who.studio.id, client_request_id: input.clientRequestId, received_on: v.draft.receivedOn, category_key: v.draft.categoryKey, amount_cents: v.draft.amountCents, tax_cents: v.draft.taxCents, currency: v.draft.currency, description: v.draft.description, created_by: who.practitioner.id };
  const cols = "id, received_on, category_key, amount_cents, tax_cents, currency, description, import_batch_id, voided_at";
  let { data, error } = await supabase.from("practice_external_income").insert(row).select(cols).single();
  if (error?.code === "23505") ({ data, error } = await supabase.from("practice_external_income").select(cols).eq("studio_id", who.studio.id).eq("client_request_id", input.clientRequestId).single());
  if (error || !data) return { ok: false, message: "The income couldn't be saved. Try again." };
  revalidatePath("/financials/books");
  return { ok: true, income: { id: data.id as string, receivedOn: data.received_on as string, categoryKey: data.category_key as string, amountCents: data.amount_cents as number, taxCents: data.tax_cents as number, currency: data.currency as string, description: (data.description as string | null) ?? null, importBatchId: (data.import_batch_id as string | null) ?? null, voidedAt: null } };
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

export async function importBatchAction(input: ImportInput): Promise<{ ok: true; batch: ImportBatch; expenses: PracticeExpense[]; income: ExternalIncome[] } | { ok: false; message: string }> {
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
    const v = validateExpense({ ...f, receiptId: null, receiptSha256: null }, who.currency, who.today, set);
    if (!v.ok) return { ok: false, message: `Expense ${i + 1}: ${Object.values(v.errors)[0]}` };
    drafts.push(v.draft);
  }
  const incomes = [];
  for (const [i, f] of input.income.entries()) {
    const v = validateIncome(f, who.currency, who.today, from);
    if (!v.ok) return { ok: false, message: `Income ${i + 1}: ${Object.values(v.errors)[0]}` };
    incomes.push(v.draft);
  }
  const source = String(input.source ?? "").slice(0, 120) || "CSV import";
  let batch = await supabase.from("practice_import_batches").insert({ id: input.clientRequestId, studio_id: who.studio.id, source, expense_count: drafts.length, income_count: incomes.length, created_by: who.practitioner.id }).select("id, created_at, source, expense_count, income_count, reversed_at").single();
  if (batch.error?.code === "23505") batch = await supabase.from("practice_import_batches").select("id, created_at, source, expense_count, income_count, reversed_at").eq("studio_id", who.studio.id).eq("id", input.clientRequestId).single();
  if (batch.error || !batch.data) return { ok: false, message: "The import couldn't start. Try again." };
  if (batch.data.reversed_at) return { ok: false, message: "This import was already undone." };
  const created: PracticeExpense[] = [];
  for (const [i, d] of drafts.entries()) {
    const e = await insertExpense(supabase, who, d, await requestUuid(`${input.clientRequestId}:e:${i}`), input.clientRequestId);
    if (!e) return { ok: false, message: `Imported ${created.length} expenses before an error. Run the same import again to finish; rows already saved won't be repeated.` };
    created.push(e);
  }
  const cols = "id, received_on, category_key, amount_cents, tax_cents, currency, description, import_batch_id, voided_at";
  const createdIncome: ExternalIncome[] = [];
  for (const [i, d] of incomes.entries()) {
    const crid = await requestUuid(`${input.clientRequestId}:i:${i}`);
    let r = await supabase.from("practice_external_income").insert({ studio_id: who.studio.id, client_request_id: crid, import_batch_id: input.clientRequestId, received_on: d.receivedOn, category_key: d.categoryKey, amount_cents: d.amountCents, tax_cents: d.taxCents, currency: d.currency, description: d.description, created_by: who.practitioner.id }).select(cols).single();
    if (r.error?.code === "23505") r = await supabase.from("practice_external_income").select(cols).eq("studio_id", who.studio.id).eq("client_request_id", crid).single();
    if (r.error || !r.data) return { ok: false, message: `Imported ${created.length} expenses and ${createdIncome.length} income rows before an error. Run the same import again to finish.` };
    createdIncome.push({ id: r.data.id as string, receivedOn: r.data.received_on as string, categoryKey: r.data.category_key as string, amountCents: r.data.amount_cents as number, taxCents: r.data.tax_cents as number, currency: r.data.currency as string, description: (r.data.description as string | null) ?? null, importBatchId: input.clientRequestId, voidedAt: null });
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
  const [e, i] = await Promise.all([
    supabase.from("practice_expenses").update({ voided_at: now, voided_by: who.practitioner.id }).eq("studio_id", who.studio.id).eq("import_batch_id", batchId).is("voided_at", null),
    supabase.from("practice_external_income").update({ voided_at: now, voided_by: who.practitioner.id }).eq("studio_id", who.studio.id).eq("import_batch_id", batchId).is("voided_at", null),
  ]);
  if (e.error || i.error) return { ok: false, message: "The import couldn't be fully undone. Try again; nothing is undone twice." };
  const b = await supabase.from("practice_import_batches").update({ reversed_at: now, reversed_by: who.practitioner.id }).eq("studio_id", who.studio.id).eq("id", batchId).is("reversed_at", null);
  if (b.error) return { ok: false, message: "The rows were removed, but the import couldn't be marked as undone. Try again." };
  await audit(supabase, who, "import_batch", batchId, "reverse", {});
  revalidatePath("/financials/books");
  return { ok: true };
}
