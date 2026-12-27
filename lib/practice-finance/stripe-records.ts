import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import type Stripe from "stripe";

import { readWithPlatformFee } from "@/lib/billing/platform-fee";
import { addDays, localDateString, utcInstantFromLocal } from "@/lib/booking/tz";
import { readInChunks } from "@/lib/dashboard/in-chunks";
import { fetchAllRows } from "@/lib/export/paginate";
import { isE2eFakeStripeEnabled } from "@/lib/stripe/e2e-fake-guard";
import { inferStripeLivemode } from "@/lib/stripe/server";
import { readAccountBinding, requireStripeForStudio } from "@/lib/stripe/studio-platform";
import { createAdminClient } from "@/lib/supabase/admin-server";

import { buildStripeFeeBook, NO_STRIPE_FEES, NOT_READ, type CardPayment, type StripeFeeBook, type StripeRecord } from "./stripe-fees";

// Constraint: off unless exactly "on"; while off no new table or column is read and Stripe is never called.
export const booksStripeFeesOn = (env: Readonly<Record<string, string | undefined>> = process.env): boolean => env.HONE_BOOKS_STRIPE_FEES === "on";

type RecordRow = {
  id: string; type: string; category: string | null; source_id: string | null; payment_intent_id: string | null; charge_id: string | null;
  stripe_created_at: string; available_on: string | null; currency: string; exchange_rate: number | null;
  amount_cents: number; fee_cents: number; net_cents: number; stripe_fee_cents: number; fee_tax_cents: number; application_fee_cents: number; other_fee_cents: number;
};

const idOf = (v: unknown): string | null => (typeof v === "string" ? v : v && typeof v === "object" && typeof (v as { id?: unknown }).id === "string" ? (v as { id: string }).id : null);
const iso = (seconds: number) => new Date(seconds * 1000).toISOString();

// Security: Stripe's source object can hold a client's name and email. Only ids and amounts leave this function.
export function recordFromTransaction(t: Stripe.BalanceTransaction): RecordRow {
  const source = (t.source && typeof t.source === "object" ? t.source : {}) as { charge?: unknown; payment_intent?: unknown };
  const sourceId = idOf(t.source);
  const part = (...types: string[]) => t.fee_details.filter((d) => types.includes(d.type)).reduce((n, d) => n + d.amount, 0);
  const stripeFee = part("stripe_fee", "payment_method_passthrough_fee");
  const tax = part("tax");
  const application = part("application_fee");
  return {
    id: t.id, type: t.type, category: t.reporting_category || null, source_id: sourceId,
    payment_intent_id: idOf(source.payment_intent), charge_id: idOf(source.charge) ?? (sourceId && /^(ch|py)_/.test(sourceId) ? sourceId : null),
    stripe_created_at: iso(t.created), available_on: t.available_on ? iso(t.available_on) : null, currency: t.currency.toLowerCase(), exchange_rate: t.exchange_rate ?? null,
    amount_cents: t.amount, fee_cents: t.fee, net_cents: t.net, stripe_fee_cents: stripeFee, fee_tax_cents: tax, application_fee_cents: application,
    other_fee_cents: t.fee - stripeFee - tax - application,
  };
}

export type ReadRange = { readonly readFrom: string | null; readonly readThrough: string | null };
type Save = { records: readonly RecordRow[]; range: { from: string; through: string } | null; failure: ReadFailure | null };
type ReadFailure = "stripe_unavailable" | "stripe_refused" | "too_many_records";
type ListParams = { limit: number; starting_after?: string; created: { gte?: number; lte?: number }; expand: string[] };
export type StripeReader = {
  list(params: ListParams): Promise<{ data: Stripe.BalanceTransaction[]; has_more: boolean }>;
  save(s: Save): Promise<{ ok: true; changed: number } | { ok: false }>;
};

export type SyncResult = { readonly ok: boolean; readonly complete: boolean; readonly changed: number; readonly failure: ReadFailure | "not_saved" | null };

const OVERLAP_MS = 7 * 86_400_000;
const seconds = (isoText: string) => Math.floor(Date.parse(isoText) / 1000);

// Constraint: the range moves only over stored records, so a payment outside it stays "not read yet".
export async function syncStripeRecords(reader: StripeReader, input: { range: ReadRange; wantedFrom: string; now: Date; maxPages?: number; deadline?: number }): Promise<SyncResult> {
  const now = input.now.toISOString();
  let pagesLeft = input.maxPages ?? 60;
  let changed = 0;
  const outOfTime = () => pagesLeft <= 0 || (input.deadline !== undefined && Date.now() >= input.deadline);
  const stop = async (failure: ReadFailure): Promise<SyncResult> => {
    await reader.save({ records: [], range: null, failure });
    return { ok: false, complete: false, changed, failure };
  };
  const page = async (created: ListParams["created"], after?: string) => {
    pagesLeft -= 1;
    return reader.list({ limit: 100, created, expand: ["data.source"], ...(after ? { starting_after: after } : {}) });
  };
  try {
    const { readFrom, readThrough } = input.range;
    if (readFrom && readThrough) {
      const since = { gte: seconds(new Date(Math.max(Date.parse(readThrough) - OVERLAP_MS, Date.parse(readFrom))).toISOString()) };
      for (let after: string | undefined; ; ) {
        if (outOfTime()) return await stop("too_many_records");
        const got = await page(since, after);
        const last = !got.has_more || got.data.length === 0;
        const saved = await reader.save({ records: got.data.map(recordFromTransaction), range: last ? { from: readThrough, through: now } : null, failure: null });
        if (!saved.ok) return { ok: false, complete: false, changed, failure: "not_saved" };
        changed += saved.changed;
        if (last) break;
        after = got.data[got.data.length - 1]!.id;
      }
    }
    const before = readFrom ?? now;
    const older = { gte: seconds(input.wantedFrom), lte: seconds(before) };
    for (let after: string | undefined; !readFrom || seconds(readFrom) > older.gte; ) {
      if (outOfTime()) return { ok: true, complete: false, changed, failure: null };
      const got = await page(older, after);
      const oldest = got.data[got.data.length - 1];
      const last = !got.has_more || !oldest;
      // Constraint: the next page can hold more of the oldest second, so only the seconds after it are claimed.
      const reached = last ? input.wantedFrom : iso(Math.min(oldest.created + 1, seconds(before)));
      const saved = await reader.save({ records: got.data.map(recordFromTransaction), range: { from: reached, through: readFrom ? reached : now }, failure: null });
      if (!saved.ok) return { ok: false, complete: false, changed, failure: "not_saved" };
      changed += saved.changed;
      if (last) break;
      after = oldest.id;
    }
    return { ok: true, complete: true, changed, failure: null };
  } catch (error) {
    const status = (error as { statusCode?: unknown } | null)?.statusCode;
    return stop(typeof status === "number" && status >= 400 && status < 500 && status !== 429 ? "stripe_refused" : "stripe_unavailable");
  }
}

type Db = SupabaseClient;
type StudioRef = { readonly id: string; readonly timezone: string };
export type DatedPayment = CardPayment & { readonly paidAt: string };

type AttemptRow = { id: string; appointment_id: string | null; session_id: string | null; stripe_payment_intent_id: string | null; stripe_charge_id: string | null; amount_cents: number; created_at: string; platform_fee_cents?: number | null; platform_fee_checked_at?: string | null };

// Constraint: dated by visit exactly as Statements dates the revenue; a visit can be paid up to a year ahead.
async function readCardPayments(db: Db, studio: StudioRef, livemode: boolean, from: string): Promise<DatedPayment[] | null> {
  const attempts = await fetchAllRows<AttemptRow>((a, b) => readWithPlatformFee("id, appointment_id, session_id, stripe_payment_intent_id, stripe_charge_id, amount_cents, created_at", "platform_fee_cents, platform_fee_checked_at", (columns) => db.from("payment_charge_attempts").select<string, AttemptRow>(columns)
    .eq("studio_id", studio.id).eq("status", "succeeded").eq("stripe_livemode", livemode).gte("created_at", `${addDays(from, -366)}T00:00:00Z`)
    .order("created_at").order("id").range(a, b)), { rowKey: (r) => r.id, pageSize: 500, maxPages: 100 });
  if (attempts.error) return null;
  const rows = attempts.data ?? [];
  const sessionIds = [...new Set(rows.flatMap((r) => (!r.appointment_id && r.session_id ? [r.session_id] : [])))];
  const sessions = await readInChunks<{ id: string; appointment_id: string | null }>(sessionIds, (chunk) => db.from("sessions").select("id, appointment_id").eq("studio_id", studio.id).in("id", chunk));
  if (!sessions.ok) return null;
  const bySession = new Map(sessions.rows.map((s) => [s.id, s.appointment_id]));
  const visitOf = (r: AttemptRow) => r.appointment_id ?? (r.session_id ? bySession.get(r.session_id) ?? null : null);
  const visitIds = [...new Set(rows.flatMap((r) => visitOf(r) ?? []))];
  const visits = await readInChunks<{ id: string; starts_at: string }>(visitIds, (chunk) => db.from("appointments").select("id, starts_at").eq("studio_id", studio.id).in("id", chunk));
  if (!visits.ok) return null;
  const startOf = new Map(visits.rows.map((v) => [v.id, v.starts_at]));
  return rows.flatMap((r) => {
    const starts = startOf.get(visitOf(r) ?? "");
    return starts ? [{ id: r.id, visitDate: localDateString(new Date(starts), studio.timezone), paymentIntentId: r.stripe_payment_intent_id, chargeId: r.stripe_charge_id, amountCents: Number(r.amount_cents), honeFeeUnchecked: typeof r.platform_fee_cents === "number" && !r.platform_fee_checked_at, paidAt: r.created_at }] : [];
  });
}

export function wantedFrom(from: string, timezone: string, payments: readonly DatedPayment[]): string {
  const start = utcInstantFromLocal(from, "00:00", timezone).toISOString();
  const paid = payments.filter((p) => p.visitDate >= from).map((p) => Date.parse(p.paidAt) - 60_000);
  return new Date(Math.min(Date.parse(start), ...paid)).toISOString();
}

async function readStart(db: Db, studioId: string): Promise<{ ok: true; from: string | null } | { ok: false }> {
  const { data, error } = await db.from("practice_finance_settings").select("stripe_fees_from").eq("studio_id", studioId).maybeSingle();
  return error ? { ok: false } : { ok: true, from: (data?.stripe_fees_from as string | null | undefined) ?? null };
}

const RECORD_COLUMNS = "id, type, category, source_id, payment_intent_id, charge_id, stripe_created_at, currency, amount_cents, stripe_fee_cents, fee_tax_cents, application_fee_cents, other_fee_cents";

export type LoadedFees = { readonly book: StripeFeeBook; readonly payments: readonly DatedPayment[] };

// Constraint: null when something couldn't be read, so no fee is shown; test-mode money never counts.
export async function loadStripeFees(db: Db, studio: StudioRef, livemode = true): Promise<LoadedFees | null> {
  const start = await readStart(db, studio.id);
  if (!start.ok) return null;
  const testMode = !inferStripeLivemode();
  if (start.from === null) return { book: { ...NO_STRIPE_FEES, testMode }, payments: [] };
  const from = start.from;
  const payments = await readCardPayments(db, studio, livemode, from);
  if (!payments) return null;
  const since = wantedFrom(from, studio.timezone, payments);
  const [records, reads] = await Promise.all([
    fetchAllRows<Omit<RecordRow, "available_on" | "exchange_rate" | "fee_cents" | "net_cents">>((a, b) => db.from("practice_stripe_records").select(RECORD_COLUMNS)
      .eq("studio_id", studio.id).eq("livemode", livemode).gte("stripe_created_at", since).order("stripe_created_at").order("id").range(a, b), { rowKey: (r) => r.id, pageSize: 500, maxPages: 200 }),
    db.from("practice_stripe_reads").select("read_from, read_through, checked_at, failure").eq("studio_id", studio.id).eq("livemode", livemode),
  ]);
  if (records.error || reads.error) return null;
  const newest = ((reads.data ?? []) as Array<{ read_from: string | null; read_through: string | null; checked_at: string | null; failure: string | null }>)
    .sort((a, b) => (Date.parse(b.read_through ?? "") || 0) - (Date.parse(a.read_through ?? "") || 0))[0];
  const localDate = (t: string) => localDateString(new Date(t), studio.timezone);
  const mapped: StripeRecord[] = (records.data ?? []).map((r) => ({
    id: r.id, type: r.type, category: r.category, sourceId: r.source_id, paymentIntentId: r.payment_intent_id, chargeId: r.charge_id, createdAt: r.stripe_created_at, currency: r.currency,
    amountCents: Number(r.amount_cents), stripeFeeCents: Number(r.stripe_fee_cents), feeTaxCents: Number(r.fee_tax_cents), applicationFeeCents: Number(r.application_fee_cents), otherFeeCents: Number(r.other_fee_cents),
  }));
  const read = newest ? {
    checkedAt: newest.checked_at, through: newest.read_through ? localDate(newest.read_through) : null,
    complete: newest.read_from !== null && seconds(newest.read_from) <= seconds(since), failed: newest.failure !== null,
  } : NOT_READ;
  return { book: { ...buildStripeFeeBook({ from, read, records: mapped, payments, localDate }), testMode }, payments };
}

export type CheckResult = SyncResult | { readonly ok: false; readonly complete: false; readonly changed: 0; readonly failure: "not_started" | "no_account" | "read_failed" | "stripe_unavailable" };

// Security: the caller is the proved owner or the scheduler; the database refuses another studio's account.
export async function checkStripeForStudio(studio: StudioRef, opts: { maxPages?: number; deadline?: number; now?: Date } = {}): Promise<CheckResult> {
  const no = (failure: Extract<CheckResult, { changed: 0 }>["failure"]) => ({ ok: false, complete: false, changed: 0, failure }) as CheckResult;
  if (!booksStripeFeesOn()) return no("not_started");
  const db = createAdminClient();
  const livemode = inferStripeLivemode();
  const start = await readStart(db, studio.id);
  if (!start.ok) return no("read_failed");
  if (start.from === null) return no("not_started");
  const binding = await readAccountBinding(studio.id, livemode);
  if (binding === "read_failed") return no("read_failed");
  if (!binding.bound) return no("no_account");
  const account = binding.accountId;
  const save: StripeReader["save"] = async ({ records, range, failure }) => {
    const { data, error } = await db.rpc("record_practice_stripe_records", {
      p_studio_id: studio.id, p_stripe_account_id: account, p_livemode: livemode, p_records: records,
      p_read_from: range?.from ?? null, p_read_through: range?.through ?? null, p_failure: failure,
    });
    const row = (Array.isArray(data) ? data[0] : null) as { out_result?: string; out_changed?: number } | null;
    return error || row?.out_result !== "ok" ? { ok: false } : { ok: true, changed: Number(row.out_changed ?? 0) };
  };
  const failed = async (failure: "read_failed" | "stripe_unavailable") => { await save({ records: [], range: null, failure: "stripe_unavailable" }); return no(failure); };
  try {
    const [payments, state] = await Promise.all([
      readCardPayments(db, studio, livemode, start.from),
      db.from("practice_stripe_reads").select("read_from, read_through").eq("studio_id", studio.id).eq("stripe_account_id", account).eq("livemode", livemode).maybeSingle(),
    ]);
    if (!payments || state.error) return await failed("read_failed");
    if (isE2eFakeStripeEnabled(process.env)) return no("stripe_unavailable");
    const stripe = await requireStripeForStudio(studio.id, "existing_account", { accountId: account, livemode }).catch(() => null);
    if (!stripe) return await failed("stripe_unavailable");
    return await syncStripeRecords({
      list: async (params) => {
        const page = await stripe.balanceTransactions.list(params, { stripeAccount: account, timeout: 15_000, maxNetworkRetries: 1 });
        return { data: page.data, has_more: page.has_more };
      },
      save,
    }, { range: { readFrom: (state.data?.read_from as string | null) ?? null, readThrough: (state.data?.read_through as string | null) ?? null }, wantedFrom: wantedFrom(start.from, studio.timezone, payments), now: opts.now ?? new Date(), maxPages: opts.maxPages, deadline: opts.deadline });
  } catch {
    return failed("read_failed");
  }
}
