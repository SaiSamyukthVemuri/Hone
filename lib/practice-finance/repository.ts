import "server-only";


import type { SupabaseClient } from "@supabase/supabase-js";

import { addDays, localDateString } from "@/lib/booking/tz";
import { loadStatementView } from "@/lib/finance/statement-read";
import { shiftYearMonth, yearMonthOf } from "@/lib/finance/statement-period";
import { createClient } from "@/lib/supabase/server";
import type { Studio } from "@/lib/types/database";

import type { PracticeFinanceData } from "./data";
import type { ExpenseDraft, PracticeExpense } from "./expense";
import { planRecurring, type RecurringExpense } from "./recurring";
import { revenueMonthFromStatement, unavailableMonth, type RevenueBook, type RevenueEntry, type RevenueMonth } from "./revenue";
import { taxEvidenceByVisit, type VisitTaxEvidence } from "./tax";
import { readInChunks } from "@/lib/dashboard/in-chunks";

// Security: every query is scoped to the server-resolved studio, and RLS is owner-only.
export type Who = { readonly practitioner: { readonly id: string; readonly role: string }; readonly studio: Pick<Studio, "id" | "timezone" | "name"> };

const EXPENSE_COLUMNS = "id, studio_id, incurred_on, vendor, category_key, total_cents, tax_cents, tax_recoverable, business_use_percent, currency, payment_method, notes, receipt_id, recurring_template_id, voided_at, created_at, practice_expense_receipts(sha256)";

type ExpenseRow = {
  id: string; studio_id: string; incurred_on: string; vendor: string | null; category_key: string;
  total_cents: number | string; tax_cents: number | string; tax_recoverable: boolean; business_use_percent: number;
  currency: string; payment_method: string; notes: string | null; receipt_id: string | null;
  recurring_template_id: string | null; voided_at: string | null; created_at: string;
  practice_expense_receipts: { sha256: string } | { sha256: string }[] | null;
};

function int(v: number | string): number {
  const n = typeof v === "string" ? Number(v) : v;
  if (!Number.isSafeInteger(n)) throw new Error("practice_expenses: amount is not a whole number of cents");
  return n;
}

export function expenseFromRow(r: ExpenseRow): PracticeExpense {
  const receipt = Array.isArray(r.practice_expense_receipts) ? r.practice_expense_receipts[0] : r.practice_expense_receipts;
  return {
    id: r.id, studioId: r.studio_id, incurredOn: r.incurred_on, vendor: r.vendor, categoryKey: r.category_key,
    totalCents: int(r.total_cents), taxCents: int(r.tax_cents), taxRecoverable: r.tax_recoverable,
    businessUsePercent: r.business_use_percent, currency: r.currency,
    paymentMethod: r.payment_method as PracticeExpense["paymentMethod"], notes: r.notes, receiptId: r.receipt_id,
    receiptSha256: receipt?.sha256 ?? null, recurringTemplateId: r.recurring_template_id, voidedAt: r.voided_at, createdAt: r.created_at,
  };
}

function rowFromDraft(d: ExpenseDraft) {
  return {
    incurred_on: d.incurredOn, vendor: d.vendor, category_key: d.categoryKey, total_cents: d.totalCents,
    tax_cents: d.taxCents, tax_recoverable: d.taxRecoverable, business_use_percent: d.businessUsePercent,
    currency: d.currency, payment_method: d.paymentMethod, notes: d.notes, receipt_id: d.receiptId,
  };
}

export async function readExpenses(supabase: SupabaseClient, studioId: string, fromLocal: string, toLocal: string): Promise<PracticeExpense[] | null> {
  const out: PracticeExpense[] = [];
  for (let page = 0; page < 50; page += 1) {
    const { data, error } = await supabase.from("practice_expenses").select(EXPENSE_COLUMNS)
      .eq("studio_id", studioId).gte("incurred_on", fromLocal).lte("incurred_on", toLocal)
      .order("incurred_on").order("id").range(page * 1000, page * 1000 + 999);
    if (error) return null;
    const rows = (data ?? []) as unknown as ExpenseRow[];
    out.push(...rows.map(expenseFromRow));
    if (rows.length < 1000) return out;
  }
  return null;
}

async function readRecurring(supabase: SupabaseClient, studioId: string): Promise<RecurringExpense[] | null> {
  const { data, error } = await supabase.from("practice_recurring_expenses").select("*").eq("studio_id", studioId).order("created_at");
  if (error) return null;
  return (data ?? []).map((r: Record<string, unknown>) => ({
    id: r.id as string, studioId: r.studio_id as string, frequency: r.frequency as string, nextDate: (r.next_date as string | null) ?? null,
    anchorDay: (r.anchor_day as number | null) ?? null, endDate: (r.end_date as string | null) ?? null,
    occurrences: r.occurrences as number, paused: r.paused as boolean,
    template: {
      vendor: (r.vendor as string | null) ?? null, categoryKey: r.category_key as string, totalCents: int(r.total_cents as number),
      taxCents: int(r.tax_cents as number), taxRecoverable: r.tax_recoverable as boolean, businessUsePercent: r.business_use_percent as number,
      currency: r.currency as string, paymentMethod: r.payment_method as PracticeExpense["paymentMethod"], notes: (r.notes as string | null) ?? null,
    },
  }));
}

export async function materializeRecurring(supabase: SupabaseClient, who: Who, todayLocal: string): Promise<{ created: number }> {
  const templates = await readRecurring(supabase, who.studio.id);
  if (!templates) return { created: 0 };
  let created = 0;
  for (const t of templates) {
    const plan = planRecurring(t, todayLocal);
    for (const due of plan.due) {
      const { error } = await supabase.from("practice_expenses").insert({
        ...rowFromDraft(due.draft), studio_id: who.studio.id, client_request_id: crypto.randomUUID(),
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

export async function insertExpense(supabase: SupabaseClient, who: Who, draft: ExpenseDraft, clientRequestId: string) {
  const { data, error } = await supabase.from("practice_expenses")
    .insert({ ...rowFromDraft(draft), studio_id: who.studio.id, client_request_id: clientRequestId, created_by: who.practitioner.id })
    .select(EXPENSE_COLUMNS).single();
  if (error?.code === "23505") {
    const again = await supabase.from("practice_expenses").select(EXPENSE_COLUMNS).eq("studio_id", who.studio.id).eq("client_request_id", clientRequestId).single();
    return again.error ? null : expenseFromRow(again.data as unknown as ExpenseRow);
  }
  return error ? null : expenseFromRow(data as unknown as ExpenseRow);
}

export async function updateExpense(supabase: SupabaseClient, who: Who, id: string, draft: ExpenseDraft) {
  const { data, error } = await supabase.from("practice_expenses").update(rowFromDraft(draft))
    .eq("studio_id", who.studio.id).eq("id", id).is("voided_at", null).select(EXPENSE_COLUMNS).single();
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
  type Charge = { id: string; appointment_id: string | null; session_id: string | null; status: string | null; stripe_livemode: boolean | null; amount_cents: number | null; tax_settings_id: string | null; tax_cents: number | null };
  const chargeCols = "id, appointment_id, session_id, status, stripe_livemode, amount_cents, tax_settings_id, tax_cents";
  const [byAppt, bySession, settlements, externals, refunds] = await Promise.all([
    readInChunks<Charge>(appointmentIds, (chunk) => supabase.from("payment_charge_attempts").select(chargeCols).eq("studio_id", studioId).in("appointment_id", chunk)),
    sessionToAppt.size === 0 ? Promise.resolve({ ok: true as const, rows: [] as Charge[] }) : readInChunks<Charge>([...sessionToAppt.keys()], (chunk) => supabase.from("payment_charge_attempts").select(chargeCols).eq("studio_id", studioId).in("session_id", chunk)),
    readInChunks<{ appointment_id: string; method: string; amount_cents: number | null; tax_settings_id: string | null; tax_cents: number | null }>(appointmentIds, (chunk) =>
      supabase.from("appointment_settlements").select("appointment_id, method, amount_cents, tax_settings_id, tax_cents").eq("studio_id", studioId).is("superseded_at", null).in("appointment_id", chunk)),
    readInChunks<{ appointment_id: string; state: string; amount_cents: number | null }>(appointmentIds, (chunk) =>
      supabase.from("visit_external_payments").select("appointment_id, state, amount_cents").eq("studio_id", studioId).in("appointment_id", chunk)),
    readInChunks<{ appointment_id: string | null; status: string; legacy: boolean; amount_cents: number | null; reversed_tax_cents: number | null }>(appointmentIds, (chunk) =>
      supabase.from("payment_refunds").select("appointment_id, status, legacy, amount_cents, reversed_tax_cents").eq("studio_id", studioId).in("appointment_id", chunk)),
  ]);
  if (!byAppt.ok || !bySession.ok || !settlements.ok || !externals.ok || !refunds.ok) return null;
  const charges = [...new Map([...byAppt.rows, ...bySession.rows].map((c) => [c.id, c] as const)).values()].flatMap((c) => {
    const appointmentId = c.appointment_id ?? (c.session_id ? sessionToAppt.get(c.session_id) ?? null : null);
    return appointmentId ? [{ appointmentId, status: c.status, livemode: c.stripe_livemode, amountCents: c.amount_cents, taxSettingsId: c.tax_settings_id, taxCents: c.tax_cents }] : [];
  });
  return taxEvidenceByVisit({
    charges,
    settlements: settlements.rows.map((r) => ({ appointmentId: r.appointment_id, method: r.method, amountCents: r.amount_cents, taxSettingsId: r.tax_settings_id, taxCents: r.tax_cents })),
    externalPayments: externals.rows.map((r) => ({ appointmentId: r.appointment_id, state: r.state, amountCents: r.amount_cents })),
    refunds: refunds.rows.map((r) => ({ appointmentId: r.appointment_id, status: r.status, legacy: r.legacy, amountCents: r.amount_cents, reversedTaxCents: r.reversed_tax_cents })),
  });
}

export async function readRevenueBook(who: Who, currency: string, months: readonly string[], supabase: SupabaseClient): Promise<RevenueBook> {
  const out: RevenueMonth[] = [];
  const entries: RevenueEntry[] = [];
  for (const month of months) {
    const view = await loadStatementView(who.practitioner, who.studio, month, currency, supabase);
    if (view.access !== "granted" || !view.ok) { out.push(unavailableMonth(month)); continue; }
    const tax = await readTaxEvidence(supabase, who.studio.id, view.statement.visits.map((v) => v.appointmentId));
    const visitMinutes: Record<string, number | null> = {};
    for (const [id, info] of Object.entries(view.visitInfo)) visitMinutes[id] = info.minutes;
    const r = revenueMonthFromStatement({ month, statement: view.statement, timezone: who.studio.timezone, practitionerNames: view.practitionerNames, visitMinutes, taxEvidence: tax });
    out.push(r.month);
    entries.push(...r.entries);
  }
  return { months: out, entries };
}

export async function loadPracticeFinance(
  who: Who,
  jurisdiction: { country: "CA" | "US"; currency: string },
  monthsBack = 12,
  supabaseClient?: SupabaseClient,
): Promise<{ access: "refused" } | { access: "granted"; ok: false } | { access: "granted"; ok: true; data: PracticeFinanceData }> {
  if (who.practitioner.role !== "owner") return { access: "refused" };
  const supabase = supabaseClient ?? (await createClient());
  const todayLocal = localDateString(new Date(), who.studio.timezone);
  await materializeRecurring(supabase, who, todayLocal);
  const thisMonth = yearMonthOf(todayLocal);
  const months = Array.from({ length: monthsBack }, (_, i) => shiftYearMonth(thisMonth, i - monthsBack + 1));
  const fromLocal = `${months[0]}-01`;
  const currency = jurisdiction.currency.toUpperCase();
  const [expenses, recurring, revenue, team] = await Promise.all([
    readExpenses(supabase, who.studio.id, fromLocal, addDays(todayLocal, 0)),
    readRecurring(supabase, who.studio.id),
    readRevenueBook(who, jurisdiction.currency, months, supabase),
    supabase.from("practitioners").select("id", { count: "exact", head: true }).eq("studio_id", who.studio.id).eq("active", true),
  ]);
  if (!expenses || !recurring) return { access: "granted", ok: false };
  return {
    access: "granted",
    ok: true,
    data: {
      studio: { name: who.studio.name, currency, country: jurisdiction.country, timezone: who.studio.timezone, taxLabel: jurisdiction.country === "CA" ? "GST/HST" : "Sales tax", practitionerCount: team.count ?? 1 },
      todayLocal, expenses, recurring, revenue, months, receiptReadingEnabled: false,
      outstandingHref: null,
    },
  };
}
