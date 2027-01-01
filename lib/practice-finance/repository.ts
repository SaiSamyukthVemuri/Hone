import "server-only";

import { fetchAllRows, type PageFactory } from "@/lib/export/paginate";
import type { SupabaseClient } from "@supabase/supabase-js";

import { addDays, localDateString } from "@/lib/booking/tz";
import { loadStatementView } from "@/lib/finance/statement-read";
import { shiftYearMonth, yearMonthOf } from "@/lib/finance/statement-period";
import { createClient } from "@/lib/supabase/server";
import type { Studio } from "@/lib/types/database";

import { EMPTY_PLAN, type BudgetPlan } from "./budgets";
import { DEFAULT_CATEGORIES, type CategorySet, type ExpenseCategory } from "./categories";
import type { ImportBatch, InboxReceipt, PracticeFinanceData } from "./data";
import { canRecoverTax, registrationAt, type TaxPolicy, type RegistrationPeriod, type ExpenseDraft, type ExpenseLine, type PracticeExpense } from "./expense";
import type { ExternalIncome } from "./income";
import type { ActivityBook, AppointmentFact, EntryMode } from "./profitability";
import { hasUnpostedExpenses, planRecurring, type RecurringExpense } from "./recurring";
import { revenueMonthFromStatement, unavailableMonth, type RevenueBook, type RevenueEntry, type RevenueMonth } from "./revenue";
import { booksStripeFeesOn, loadStripeFees } from "./stripe-records";
import { taxEvidenceByVisit, type VisitTaxEvidence } from "./tax";
import { readInChunks } from "@/lib/dashboard/in-chunks";

// Security: every query is scoped to the server-resolved studio, and RLS is owner-only.
export type Who = { readonly practitioner: { readonly id: string; readonly role: string }; readonly studio: Pick<Studio, "id" | "timezone" | "name"> };

export const EXPENSE_COLUMNS = "id, studio_id, incurred_on, vendor, category_key, total_cents, tax_cents, tax_recoverable, business_use_percent, currency, original_currency, original_amount_cents, payment_method, notes, description, lines, import_batch_id, receipt_reference, receipt_id, recurring_template_id, voided_at, created_at, practice_expense_receipts(sha256)";
export const expenseColumns = () => (booksStripeFeesOn() ? `${EXPENSE_COLUMNS}, stripe_fee_overlap` : EXPENSE_COLUMNS) as typeof EXPENSE_COLUMNS;

type ExpenseRow = {
  id: string; studio_id: string; incurred_on: string; vendor: string | null; category_key: string;
  total_cents: number | string; tax_cents: number | string; tax_recoverable: boolean; business_use_percent: number;
  currency: string; original_currency?: string | null; original_amount_cents?: number | string | null; payment_method: string; notes: string | null; receipt_id: string | null;
  description: string | null; lines: unknown; import_batch_id: string | null; receipt_reference: string | null;
  recurring_template_id: string | null; voided_at: string | null; created_at: string;
  practice_expense_receipts: { sha256: string } | { sha256: string }[] | null;
  stripe_fee_overlap?: string | null;
};

function int(v: number | string): number {
  const n = typeof v === "string" ? Number(v) : v;
  if (!Number.isSafeInteger(n)) throw new Error("practice_expenses: amount is not a whole number of cents");
  return n;
}

type ImportExpenseRow = Pick<ExpenseRow, "id" | "incurred_on" | "vendor" | "category_key" | "total_cents" | "tax_cents" | "original_amount_cents" | "receipt_reference" | "voided_at" | "practice_expense_receipts">;

function expenseFields(r: ImportExpenseRow) {
  const receipt = Array.isArray(r.practice_expense_receipts) ? r.practice_expense_receipts[0] : r.practice_expense_receipts;
  return {
    id: r.id, incurredOn: r.incurred_on, vendor: r.vendor, categoryKey: r.category_key,
    totalCents: int(r.total_cents), taxCents: int(r.tax_cents),
    originalAmountCents: r.original_amount_cents == null ? null : int(r.original_amount_cents),
    receiptSha256: receipt?.sha256 ?? null, voidedAt: r.voided_at, receiptReference: r.receipt_reference ?? null,
  };
}

export function expenseFromRow(r: ExpenseRow): PracticeExpense {
  const receipt = Array.isArray(r.practice_expense_receipts) ? r.practice_expense_receipts[0] : r.practice_expense_receipts;
  return {
    id: r.id, studioId: r.studio_id, incurredOn: r.incurred_on, vendor: r.vendor, categoryKey: r.category_key,
    totalCents: int(r.total_cents), taxCents: int(r.tax_cents), taxRecoverable: r.tax_recoverable,
    businessUsePercent: r.business_use_percent, currency: r.currency,
    originalCurrency: r.original_currency ?? null, originalAmountCents: r.original_amount_cents === null || r.original_amount_cents === undefined ? null : int(r.original_amount_cents),
    paymentMethod: r.payment_method as PracticeExpense["paymentMethod"], notes: r.notes, receiptId: r.receipt_id,
    receiptSha256: receipt?.sha256 ?? null, recurringTemplateId: r.recurring_template_id, voidedAt: r.voided_at, createdAt: r.created_at,
    description: r.description ?? null, lines: linesFrom(r.lines, int(r.total_cents)), importBatchId: r.import_batch_id ?? null, receiptReference: r.receipt_reference ?? null,
    ...(r.stripe_fee_overlap === "same" || r.stripe_fee_overlap === "separate" ? { stripeFeeOverlap: r.stripe_fee_overlap } : {}),
  };
}

// Constraint: stored split lines are trusted only when they still add up to the expense total.
export function linesFrom(raw: unknown, totalCents: number): ExpenseLine[] | null {
  if (!Array.isArray(raw) || raw.length < 2) return null;
  const lines: ExpenseLine[] = [];
  for (const l of raw as Array<Record<string, unknown>>) {
    if (typeof l?.categoryKey !== "string" || !Number.isSafeInteger(l.amountCents) || !Number.isSafeInteger(l.taxCents)) return null;
    lines.push({ categoryKey: l.categoryKey, amountCents: l.amountCents as number, taxCents: l.taxCents as number });
  }
  return lines.reduce((a, l) => a + l.amountCents, 0) === totalCents ? lines : null;
}

function rowFromDraft(d: ExpenseDraft) {
  return {
    incurred_on: d.incurredOn, vendor: d.vendor, category_key: d.categoryKey, total_cents: d.totalCents,
    tax_cents: d.taxCents, tax_recoverable: d.taxRecoverable, business_use_percent: d.businessUsePercent,
    currency: d.currency, original_currency: d.originalCurrency ?? null, original_amount_cents: d.originalAmountCents ?? null,
    payment_method: d.paymentMethod, notes: d.notes, receipt_id: d.receiptId,
    description: d.description ?? null, lines: d.lines ?? null, receipt_reference: d.receiptReference ?? null,
  };
}

// Constraint: Overlap REST pages to detect shifted boundaries before reporting financial totals.
function bookRows<T extends { id: string }>(page: PageFactory<T>, maxPages = 100) {
  return fetchAllRows(page, { rowKey: row => row.id, pageSize: 500, maxPages });
}

// Constraint: a missing response cannot establish that the ledger contains no duplicates.
function importRows<T extends { id: string }>(page: PageFactory<T>) {
  return bookRows<T>(async (from, to) => {
    const { data, error } = await page(from, to);
    if (error || !Array.isArray(data)) return { data: null, error: { message: "Import history unavailable." } };
    return { data, error: null };
  });
}

function expensePages<Columns extends string>(supabase: SupabaseClient, studioId: string, fromLocal: string, toLocal: string, columns: Columns) {
  return (from: number, to: number) => supabase.from("practice_expenses").select(columns)
    .eq("studio_id", studioId).gte("incurred_on", fromLocal).lte("incurred_on", toLocal)
    .order("incurred_on").order("id").range(from, to);
}

export async function readExpenses(supabase: SupabaseClient, studioId: string, fromLocal: string, toLocal: string): Promise<PracticeExpense[] | null> {
  const { data, error } = await bookRows<ExpenseRow>(expensePages(supabase, studioId, fromLocal, toLocal, expenseColumns()));
  return error ? null : (data ?? []).map(expenseFromRow);
}

export async function readImportExpenses(supabase: SupabaseClient, studioId: string, start: string, end: string) {
  const columns = "id, incurred_on, vendor, category_key, total_cents, tax_cents, original_amount_cents, receipt_reference, voided_at, practice_expense_receipts(sha256)";
  const { data, error } = await importRows<ImportExpenseRow>(expensePages(supabase, studioId, start, end, columns));
  return error || !data ? null : data.map(expenseFields);
}

export async function readRecurring(supabase: SupabaseClient, studioId: string): Promise<RecurringExpense[] | null> {
  const { data, error } = await bookRows((from, to) => supabase.from("practice_recurring_expenses").select("*").eq("studio_id", studioId).order("created_at").order("id").range(from, to));
  if (error) return null;
  return (data ?? []).map((r: Record<string, unknown>) => ({
    id: r.id as string, studioId: r.studio_id as string, frequency: r.frequency as string, nextDate: (r.next_date as string | null) ?? null,
    anchorDay: (r.anchor_day as number | null) ?? null, endDate: (r.end_date as string | null) ?? null,
    firstReceiptId: (r.first_receipt_id as string | null) ?? null,
    occurrences: r.occurrences as number, paused: r.paused as boolean,
    template: {
      vendor: (r.vendor as string | null) ?? null, categoryKey: r.category_key as string, totalCents: int(r.total_cents as number),
      taxCents: int(r.tax_cents as number), taxRecoverable: r.tax_recoverable as boolean, businessUsePercent: r.business_use_percent as number,
      currency: r.currency as string, paymentMethod: r.payment_method as PracticeExpense["paymentMethod"], notes: (r.notes as string | null) ?? null,
    },
  }));
}

export async function materializeRecurring(supabase: SupabaseClient, who: Who, todayLocal: string, currency: string, policy: TaxPolicy, onlyId?: string): Promise<{ created: number }> {
  const templates = await readRecurring(supabase, who.studio.id);
  if (!templates) return { created: 0 };
  let created = 0;
  for (const t of templates) {
    if (onlyId && onlyId !== t.id) continue;
    if (currency && t.template.currency.toUpperCase() !== currency.toUpperCase()) continue;
    const plan = planRecurring(t, todayLocal);
    for (const due of plan.due) {
      const { error } = await supabase.from("practice_expenses").insert({
        ...rowFromDraft({ ...due.draft, taxRecoverable: due.draft.taxRecoverable && canRecoverTax(policy, due.draft.incurredOn) }), studio_id: who.studio.id, client_request_id: crypto.randomUUID(),
        recurring_template_id: t.id, recurring_date: due.draft.incurredOn, created_by: who.practitioner.id,
      });
      if (!error) created += 1;
      else if (error.code !== "23505") return { created };
    }
    if (plan.due.length > 0) {
      await supabase.from("practice_recurring_expenses").update({ next_date: plan.nextDate, occurrences: plan.occurrences, paused: plan.finished })
        .eq("studio_id", who.studio.id).eq("id", t.id).eq("occurrences", t.occurrences);
    }
  }
  return { created };
}

export async function insertExpense(supabase: SupabaseClient, who: Who, draft: ExpenseDraft, clientRequestId: string, importBatchId: string | null = null) {
  const { data, error } = await supabase.from("practice_expenses")
    .insert({ ...rowFromDraft(draft), studio_id: who.studio.id, client_request_id: clientRequestId, created_by: who.practitioner.id, import_batch_id: importBatchId })
    .select(expenseColumns()).single();
  if (error?.code === "23505") {
    const again = await supabase.from("practice_expenses").select(expenseColumns()).eq("studio_id", who.studio.id).eq("client_request_id", clientRequestId).single();
    return again.error ? null : expenseFromRow(again.data as unknown as ExpenseRow);
  }
  return error ? null : expenseFromRow(data as unknown as ExpenseRow);
}

export async function updateExpense(supabase: SupabaseClient, who: Who, id: string, draft: ExpenseDraft) {
  const { data, error } = await supabase.from("practice_expenses").update(rowFromDraft(draft))
    .eq("studio_id", who.studio.id).eq("id", id).is("voided_at", null).select(expenseColumns()).single();
  return error ? null : expenseFromRow(data as unknown as ExpenseRow);
}

export async function voidExpense(supabase: SupabaseClient, who: Who, id: string) {
  const { error } = await supabase.from("practice_expenses").update({ voided_at: new Date().toISOString(), voided_by: who.practitioner.id })
    .eq("studio_id", who.studio.id).eq("id", id).is("voided_at", null);
  return !error;
}

export async function readTaxEvidence(supabase: SupabaseClient, studioId: string, appointmentIds: readonly string[]): Promise<Map<string, VisitTaxEvidence> | null> {
  if (appointmentIds.length === 0) return new Map();
  const sessions = await readInChunks<{ id: string; appointment_id: string | null }>(appointmentIds, (chunk) =>
    supabase.from("sessions").select("id, appointment_id").eq("studio_id", studioId).in("appointment_id", chunk));
  if (!sessions.ok) return null;
  const sessionToAppt = new Map<string, string>();
  for (const r of sessions.rows) if (r.appointment_id) sessionToAppt.set(r.id, r.appointment_id);
  type Charge = { id: string; appointment_id: string | null; session_id: string | null; charge_reason: string | null; status: string | null; stripe_livemode: boolean | null; amount_cents: number | null; tax_settings_id: string | null; tax_cents: number | null };
  const chargeCols = "id, appointment_id, session_id, charge_reason, status, stripe_livemode, amount_cents, tax_settings_id, tax_cents";
  const [byAppt, bySession, settlements, externals, refunds] = await Promise.all([
    readInChunks<Charge>(appointmentIds, (chunk) => supabase.from("payment_charge_attempts").select(chargeCols).eq("studio_id", studioId).in("appointment_id", chunk)),
    sessionToAppt.size === 0 ? Promise.resolve({ ok: true as const, rows: [] as Charge[] }) : readInChunks<Charge>([...sessionToAppt.keys()], (chunk) => supabase.from("payment_charge_attempts").select(chargeCols).eq("studio_id", studioId).in("session_id", chunk)),
    readInChunks<{ appointment_id: string; method: string; amount_cents: number | null; tax_settings_id: string | null; tax_cents: number | null }>(appointmentIds, (chunk) =>
      supabase.from("appointment_settlements").select("appointment_id, method, amount_cents, tax_settings_id, tax_cents").eq("studio_id", studioId).is("superseded_at", null).in("appointment_id", chunk)),
    readInChunks<{ appointment_id: string; state: string; amount_cents: number | null }>(appointmentIds, (chunk) =>
      supabase.from("visit_external_payments").select("appointment_id, state, amount_cents").eq("studio_id", studioId).in("appointment_id", chunk)),
    readInChunks<{ appointment_id: string | null; attempt_id: string | null; status: string; legacy: boolean; amount_cents: number | null; reversed_tax_cents: number | null }>(appointmentIds, (chunk) =>
      supabase.from("payment_refunds").select("appointment_id, attempt_id, status, legacy, amount_cents, reversed_tax_cents").eq("studio_id", studioId).in("appointment_id", chunk)),
  ]);
  if (!byAppt.ok || !bySession.ok || !settlements.ok || !externals.ok || !refunds.ok) return null;
  const charges = [...new Map([...byAppt.rows, ...bySession.rows].map((c) => [c.id, c] as const)).values()].flatMap((c) => {
    const appointmentId = c.appointment_id ?? (c.session_id ? sessionToAppt.get(c.session_id) ?? null : null);
    return appointmentId ? [{ appointmentId, status: c.status, livemode: c.stripe_livemode, amountCents: c.amount_cents, taxSettingsId: c.tax_settings_id, taxCents: c.tax_cents }] : [];
  });
  const feeCharges = new Set([...byAppt.rows, ...bySession.rows].filter((c) => c.charge_reason === "no_show_fee" || c.charge_reason === "late_cancellation_fee").map((c) => c.id));
  return taxEvidenceByVisit({
    charges,
    settlements: settlements.rows.map((r) => ({ appointmentId: r.appointment_id, method: r.method, amountCents: r.amount_cents, taxSettingsId: r.tax_settings_id, taxCents: r.tax_cents })),
    externalPayments: externals.rows.map((r) => ({ appointmentId: r.appointment_id, state: r.state, amountCents: r.amount_cents })),
    refunds: refunds.rows.map((r) => ({ appointmentId: r.appointment_id, status: r.status, legacy: r.legacy, amountCents: r.amount_cents, reversedTaxCents: r.reversed_tax_cents, ofFee: r.attempt_id !== null && feeCharges.has(r.attempt_id) })),
  });
}

export async function readRevenueBook(who: Who, currency: string, months: readonly string[], supabase: SupabaseClient): Promise<RevenueBook> {
  const one = async (month: string) => {
    const view = await loadStatementView(who.practitioner, who.studio, month, currency, supabase);
    if (view.access !== "granted" || !view.ok) return { month: unavailableMonth(month), entries: [] as RevenueEntry[] };
    const tax = await readTaxEvidence(supabase, who.studio.id, view.statement.visits.map((v) => v.appointmentId));
    const visitMinutes: Record<string, number | null> = {};
    for (const [id, info] of Object.entries(view.visitInfo)) visitMinutes[id] = info.minutes;
    return revenueMonthFromStatement({ month, statement: view.statement, timezone: who.studio.timezone, practitionerNames: view.practitionerNames, visitMinutes, taxEvidence: tax });
  };
  const out: RevenueMonth[] = [];
  const entries: RevenueEntry[] = [];
  for (let i = 0; i < months.length; i += 4) {
    for (const r of await Promise.all(months.slice(i, i + 4).map(one))) { out.push(r.month); entries.push(...r.entries); }
  }
  return { months: out, entries };
}

const KINDS: readonly ExpenseCategory["kind"][] = ["operating", "equipment", "deposit", "income"];

export async function readCategories(supabase: SupabaseClient, studioId: string): Promise<CategorySet | null> {
  const stored = new Map<string, Record<string, unknown>>();
  let expected: number | null = null;
  do {
    const { data, count, error } = await supabase.from("practice_expense_categories")
      .select("key, label, kind, consumable, sort_order, archived_at, merged_into, revision", { count: "exact" })
      .eq("studio_id", studioId).order("key").range(stored.size, stored.size + 499);
    if (error || !data || count == null || (expected !== null && expected !== count)) return null;
    expected = count;
    if (!data.length && stored.size < count) return null;
    for (const row of data) {
      if (stored.has(row.key) || !row.revision) return null;
      stored.set(row.key, row);
    }
    if (stored.size > count) return null;
  } while (stored.size < expected);
  const out: Array<{ category: ExpenseCategory; order: number }> = [];
  DEFAULT_CATEGORIES.forEach((d, i) => {
    const r = stored.get(d.key);
    out.push({ category: r ? { ...d, revision: r.revision as string, label: r.label as string, consumable: r.consumable as boolean, archived: r.archived_at !== null, mergedInto: (r.merged_into as string | null) ?? null } : d, order: r ? r.sort_order as number : 1000 + i });
  });
  for (const [key, r] of stored) {
    if (DEFAULT_CATEGORIES.some((d) => d.key === key) || !KINDS.includes(r.kind as ExpenseCategory["kind"])) continue;
    out.push({ category: { key, revision: r.revision as string, label: r.label as string, kind: r.kind as ExpenseCategory["kind"], consumable: r.consumable as boolean, builtIn: false, archived: r.archived_at !== null, mergedInto: (r.merged_into as string | null) ?? null }, order: r.sort_order as number });
  }
  return out.sort((a, b) => a.order - b.order).map(({ category }) => category);
}

function incomePages<Columns extends string>(supabase: SupabaseClient, studioId: string, fromLocal: string, toLocal: string, columns: Columns) {
  return (from: number, to: number) => supabase.from("practice_external_income").select(columns)
    .eq("studio_id", studioId).gte("received_on", fromLocal).lte("received_on", toLocal)
    .order("received_on").order("id").range(from, to);
}

type ImportIncomeRow = Pick<ImportExpenseRow, "id" | "category_key" | "tax_cents" | "original_amount_cents" | "voided_at"> & {
  received_on: string; amount_cents: number | string;
};

function incomeFields(r: ImportIncomeRow) {
  return {
    id: r.id, receivedOn: r.received_on, categoryKey: r.category_key,
    amountCents: int(r.amount_cents), taxCents: int(r.tax_cents),
    originalAmountCents: r.original_amount_cents == null ? null : int(r.original_amount_cents),
    voidedAt: r.voided_at ?? null,
  };
}

export async function readImportIncome(supabase: SupabaseClient, studioId: string, start: string, end: string) {
  const columns = "id, received_on, category_key, amount_cents, tax_cents, original_amount_cents, voided_at";
  const { data, error } = await importRows<ImportIncomeRow>(incomePages(supabase, studioId, start, end, columns));
  return error || !data ? null : data.map(incomeFields);
}

export async function readIncome(supabase: SupabaseClient, studioId: string, fromLocal: string, toLocal = "9999-12-31"): Promise<ExternalIncome[] | null> {
  const columns = "id, received_on, category_key, amount_cents, tax_cents, currency, original_currency, original_amount_cents, description, import_batch_id, voided_at";
  const { data, error } = await bookRows(incomePages(supabase, studioId, fromLocal, toLocal, columns));
  if (error) return null;
  return (data ?? []).map((r: Record<string, unknown>) => ({ id: r.id as string, receivedOn: r.received_on as string, categoryKey: r.category_key as string, amountCents: int(r.amount_cents as number), taxCents: int(r.tax_cents as number), currency: r.currency as string, originalCurrency: (r.original_currency as string | null) ?? null, originalAmountCents: r.original_amount_cents === null || r.original_amount_cents === undefined ? null : int(r.original_amount_cents as number), description: (r.description as string | null) ?? null, importBatchId: (r.import_batch_id as string | null) ?? null, voidedAt: (r.voided_at as string | null) ?? null }));
}

export async function readBudgets(supabase: SupabaseClient, studioId: string): Promise<BudgetPlan | null> {
  const [b, s] = await Promise.all([
    fetchAllRows((from, to) => supabase.from("practice_budgets").select("category_key, monthly_cents")
      .eq("studio_id", studioId).order("category_key").range(from, to),
    { rowKey: row => row.category_key, pageSize: 500, maxPages: 100 }),
    supabase.from("practice_finance_settings").select("revenue_target_monthly_cents, budget_currency").eq("studio_id", studioId).maybeSingle(),
  ]);
  if (b.error || s.error) return null;
  return { monthly: (b.data ?? []).map((r: Record<string, unknown>) => ({ categoryKey: r.category_key as string, cents: int(r.monthly_cents as number) })), revenueTargetMonthlyCents: (s.data?.revenue_target_monthly_cents as number | null | undefined) ?? null, currency: (s.data?.budget_currency as string | null | undefined) ?? null };
}

const MODES = new Set<EntryMode>(["thermo", "blend", "galv"]);

// Security: appointment notes and cancellation reasons are never selected; only times, status and modes.
export async function readActivity(supabase: SupabaseClient, studioId: string, timezone: string, fromLocal: string, practitionerNames: Record<string, string>): Promise<ActivityBook> {
  const unavailable = { status: "unavailable" as const, reason: "Appointments couldn't be read just now." };
  const { data, error } = await bookRows((from, to) => supabase.from("appointments").select("id, status, practitioner_id, starts_at, ends_at, created_at, cancelled_at").eq("studio_id", studioId).gte("starts_at", `${addDays(fromLocal, -1)}T00:00:00Z`).order("starts_at").order("id").range(from, to), 21);
  if (error) return unavailable;
  const appts = (data ?? []) as Array<{ id: string; status: string; practitioner_id: string | null; starts_at: string; ends_at: string; created_at: string; cancelled_at: string | null }>;
  if (appts.length > 10_000) return { status: "unavailable", reason: "There are too many appointments in this range to analyse here." };
  const ids = appts.map((a) => a.id);
  const sessions = await readInChunks<{ id: string; appointment_id: string | null }>(ids, (chunk) => supabase.from("sessions").select("id, appointment_id").eq("studio_id", studioId).is("deleted_at", null).in("appointment_id", chunk));
  if (!sessions.ok) return unavailable;
  const sToA = new Map(sessions.rows.flatMap((r) => (r.appointment_id ? [[r.id, r.appointment_id] as const] : [])));
  const entries = await readInChunks<{ session_id: string; mode: string | null; apilus_modality: string | null }>([...sToA.keys()], (chunk) => supabase.from("electrolysis_entries").select("session_id, mode, apilus_modality").is("deleted_at", null).in("session_id", chunk));
  const fees = await readInChunks<{ appointment_id: string | null; amount_cents: number | null; status: string | null; stripe_livemode: boolean | null; charge_reason: string }>(ids, (chunk) => supabase.from("payment_charge_attempts").select("appointment_id, amount_cents, status, stripe_livemode, charge_reason").eq("studio_id", studioId).in("charge_reason", ["late_cancellation_fee", "no_show_fee"]).in("appointment_id", chunk));
  if (!entries.ok || !fees.ok) return unavailable;
  const treatments = new Map<string, Array<{ mode: EntryMode; modality: string | null }>>();
  for (const e of entries.rows) {
    const a = sToA.get(e.session_id);
    const mode = (e.mode ?? "").trim() as EntryMode;
    if (!a || !MODES.has(mode)) continue;
    treatments.set(a, [...(treatments.get(a) ?? []), { mode, modality: e.apilus_modality }]);
  }
  const feeBy = new Map<string, number>();
  for (const f of fees.rows) if (f.appointment_id && f.status === "succeeded" && f.stripe_livemode !== false && Number.isSafeInteger(f.amount_cents)) feeBy.set(f.appointment_id, (feeBy.get(f.appointment_id) ?? 0) + (f.amount_cents as number));
  const appointments: AppointmentFact[] = appts.map((a) => ({
    id: a.id, localDate: localDateString(new Date(a.starts_at), timezone), status: (["completed", "cancelled", "no_show"].includes(a.status) ? a.status : "confirmed") as AppointmentFact["status"],
    practitionerId: a.practitioner_id, practitioner: a.practitioner_id ? practitionerNames[a.practitioner_id] ?? "Practitioner" : "Unassigned", startsAt: a.starts_at, endsAt: a.ends_at, createdAt: a.created_at, cancelledAt: a.cancelled_at,
    treatments: treatments.get(a.id) ?? [], feeChargedCents: feeBy.get(a.id) ?? 0,
  }));
  return { status: "available", appointments };
}

export async function readInbox(supabase: SupabaseClient, studioId: string): Promise<InboxReceipt[] | null> {
  const [receipts, used, reserved] = await Promise.all([
    bookRows((from, to) => supabase.from("practice_expense_receipts").select("id, uploaded_at, media_type, byte_size, discarded_at").eq("studio_id", studioId).is("discarded_at", null).order("uploaded_at", { ascending: false }).order("id").range(from, to)),
    bookRows((from, to) => supabase.from("practice_expenses").select("id, receipt_id").eq("studio_id", studioId).not("receipt_id", "is", null).order("id").range(from, to)),
    bookRows((from, to) => supabase.from("practice_recurring_expenses").select("id, first_receipt_id").eq("studio_id", studioId).not("first_receipt_id", "is", null).order("id").range(from, to)),
  ]);
  if (receipts.error || used.error || reserved.error) return null;
  const attached = new Set((used.data ?? []).map((r: { receipt_id: string | null }) => r.receipt_id));
  for (const row of reserved.data ?? []) attached.add(row.first_receipt_id);
  return (receipts.data ?? []).filter((r: { id: string }) => !attached.has(r.id)).map((r: Record<string, unknown>) => ({ id: r.id as string, uploadedAt: r.uploaded_at as string, contentType: r.media_type as string, byteSize: r.byte_size as number }));
}

export async function readImportBatches(supabase: SupabaseClient, studioId: string): Promise<ImportBatch[] | null> {
  const { data, error } = await supabase.from("practice_import_batches").select("id, created_at, source, expense_count, income_count, reversed_at").eq("studio_id", studioId).order("created_at", { ascending: false }).limit(50);
  if (error) return null;
  return (data ?? []).map((r: Record<string, unknown>) => ({ id: r.id as string, createdAt: r.created_at as string, source: r.source as string, expenseCount: r.expense_count as number, incomeCount: r.income_count as number, reversedAt: (r.reversed_at as string | null) ?? null }));
}

export async function readTaxPeriods(supabase: SupabaseClient, studioId: string, timezone: string): Promise<RegistrationPeriod[] | null> {
  const { data, error, count } = await supabase.from("studio_tax_settings")
    .select("effective_from,created_at,registration_number,version", { count: "exact" })
    .eq("studio_id", studioId).order("version", { ascending: false });
  if (error || !data || count !== data.length) return null;
  return data.map((row) => ({
    starts: row.effective_from ?? localDateString(new Date(row.created_at), timezone),
    registered: typeof row.registration_number === "string" && row.registration_number.trim() ? true : null,
  }));
}

export async function loadPracticeFinance(
  who: Who,
  jurisdiction: { country: "CA" | "US"; currency: string },
  monthsBack = 12,
  supabaseClient?: SupabaseClient,
): Promise<{ access: "refused" } | { access: "granted"; ok: false; recurringIncomplete?: boolean } | { access: "granted"; ok: true; data: PracticeFinanceData }> {
  if (who.practitioner.role !== "owner") return { access: "refused" };
  const supabase = supabaseClient ?? (await createClient());
  const todayLocal = localDateString(new Date(), who.studio.timezone);
  const taxPeriods = await readTaxPeriods(supabase, who.studio.id, who.studio.timezone);
  if (!taxPeriods) return { access: "granted", ok: false };
  const registered = registrationAt(taxPeriods, todayLocal);
  await materializeRecurring(supabase, who, todayLocal, jurisdiction.currency, { country: jurisdiction.country, registered, periods: taxPeriods });
  const thisMonth = yearMonthOf(todayLocal);
  const span = Math.max(monthsBack, 24);
  const allMonths = Array.from({ length: span }, (_, i) => shiftYearMonth(thisMonth, i - span + 1));
  const months = allMonths.slice(-monthsBack);
  const fromLocal = `${allMonths[0]}-01`;
  const currency = jurisdiction.currency.toUpperCase();
  const recurring = await readRecurring(supabase, who.studio.id);
  if (!recurring || hasUnpostedExpenses(recurring, todayLocal, currency)) {
    return { access: "granted", ok: false, recurringIncomplete: true };
  }
  const [expenses, revenue, team, categories, income, budgets, inbox, batches, studioRow, fees] = await Promise.all([
    readExpenses(supabase, who.studio.id, fromLocal, addDays(todayLocal, 0)),
    readRevenueBook(who, jurisdiction.currency, allMonths, supabase),
    supabase.from("practitioners").select("id, display_name, active").eq("studio_id", who.studio.id).limit(200),
    readCategories(supabase, who.studio.id),
    readIncome(supabase, who.studio.id, fromLocal),
    readBudgets(supabase, who.studio.id),
    readInbox(supabase, who.studio.id),
    readImportBatches(supabase, who.studio.id),
    supabase.from("studios").select("created_at").eq("id", who.studio.id).maybeSingle(),
    booksStripeFeesOn() ? loadStripeFees(supabase, who.studio) : Promise.resolve(undefined),
  ]);
  if (fees === null || !expenses || !categories || !income || !budgets || !inbox || !batches || team.error || studioRow.error) return { access: "granted", ok: false };
  const names = Object.fromEntries((team.data ?? []).map((p: { id: string; display_name: string | null }) => [p.id, p.display_name ?? "Practitioner"]));
  const activity = await readActivity(supabase, who.studio.id, who.studio.timezone, fromLocal, names);
  const created = studioRow.data?.created_at as string | undefined;
  return {
    access: "granted",
    ok: true,
    data: {
      studio: { name: who.studio.name, currency, country: jurisdiction.country, timezone: who.studio.timezone, taxLabel: jurisdiction.country === "CA" ? "GST/HST" : "Sales tax", taxRegistered: registered, taxPeriods, practitionerCount: Math.max(1, (team.data ?? []).filter((p: { active: boolean }) => p.active).length) },
      todayLocal, expenses, recurring, revenue, months, receiptReadingEnabled: false,
      outstandingHref: null,
      categories, income, budgets: budgets ?? EMPTY_PLAN, activity, inbox, importBatches: batches,
      honeRevenueFrom: created ? localDateString(new Date(created), who.studio.timezone) : null,
      stripeFees: fees?.book ?? null,
    },
  };
}
