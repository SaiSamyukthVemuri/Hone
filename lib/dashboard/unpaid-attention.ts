import "server-only";

import { createClient } from "@/lib/supabase/server";
import { inferStripeLivemode } from "@/lib/stripe/server";
import { todayInTz } from "@/lib/booking/tz";
import { clientDisplayName } from "@/lib/clients/identity";
import { resolveAuthoritativeSessionPaymentAmount } from "@/lib/billing/session-payment-amount";
import { getStudioPaymentJurisdiction } from "@/lib/billing/payment-jurisdiction-server";
import { amountUnavailableReason, outstandingForAppointment, type AmountUnavailableReason } from "@/lib/billing/outstanding-balance";
import { partPaid, type PartPaid } from "@/lib/billing/part-paid";
import { readRecordedTaxLines, taxOnRecordedFee, type RecordedTax, type RecordedTaxLine } from "@/lib/billing/tax/recorded-sale-tax";
import type { UnpaidVisit } from "./needs-attention-model";
import { readInChunks } from "./in-chunks";
import { readOtherMoneyForms } from "./other-money-forms";
import { billedOutstanding, billedPartPaid, billedUnconfirmedCents } from "@/lib/billing/visit-payments-core";
import { isExternallyCollected } from "@/lib/billing/settlement-types";
import { readBilledVisits } from "@/lib/billing/billed-visits";
import { clientParts, type ClientPart } from "@/lib/insurance/client-part";

export const UNPAID_DEFAULT_WINDOW_DAYS = 90;
export const UNPAID_ROW_CAP = 200;

export type UnpaidAttention = Omit<UnpaidVisit, "balance"> & {
  balance: { kind: "owed"; outstandingCents: number; currency: string } | { kind: "unavailable" };
};

export type UnpaidLoad =
  | { ok: true; items: Array<UnpaidAttention & { partPaid: PartPaid | null; secondPaymentBlocked: boolean }>; notReturned: number; windowDays: number | null; unlisted: number }
  | { ok: false };

export type FinishedVisitRow = {
  id: string;
  client_id: string | null;
  service_id: string | null;
  duration_minutes: number | null;
  ends_at: string;
  status: string | null;
  clients: { name: string | null; preferred_name: string | null } | { name: string | null; preferred_name: string | null }[] | null;
};

export const FINISHED_VISIT_SELECT = "id, client_id, service_id, duration_minutes, ends_at, status, clients(name, preferred_name)";

export type FinishedVisitOutcome = {
  visit: FinishedVisitRow;
  clientId: string;
  clientName: string;
  balance: { kind: "owed"; outstandingCents: number; currency: string } | { kind: "unverifiable"; reason: AmountUnavailableReason };
  atCurrentPrice: boolean;
  tax: RecordedTax | null;
  settledCents: number;
  partPaid: PartPaid | null;
  unconfirmedCents: number;
  secondPaymentBlocked: boolean;
};

export async function loadUnpaidAttention(opts: {
  studioId: string;
  studioTimezone: string;
  viewerIsOwner: boolean;
  now: Date;
  windowDays: number | null;
  practitionerId?: string | null;
  appointmentId?: string;
}): Promise<UnpaidLoad> {
  if (!opts.viewerIsOwner) return { ok: false };
  const { studioId } = opts;
  const supabase = await createClient();
  const nowIso = opts.now.toISOString();

  let q = supabase
    .from("appointments")
    .select(FINISHED_VISIT_SELECT)
    .eq("studio_id", studioId)
    .eq("status", "completed")
    .lte("ends_at", nowIso)
    .order("ends_at", { ascending: false })
    .limit(UNPAID_ROW_CAP * 3);
  if (opts.practitionerId) q = q.eq("practitioner_id", opts.practitionerId);
  if (opts.appointmentId) q = q.eq("id", opts.appointmentId);
  if (opts.windowDays !== null) {
    q = q.gte("ends_at", new Date(opts.now.getTime() - opts.windowDays * 86_400_000).toISOString());
  }
  const { data: apptData, error: apptError } = await q;
  if (apptError) return { ok: false };
  const appts = (apptData ?? []) as unknown as FinishedVisitRow[];
  if (appts.length === 0) return { ok: true, items: [], notReturned: 0, windowDays: opts.windowDays, unlisted: 0 };
  const evaluated = await evaluateFinishedVisits(supabase, { studioId, studioTimezone: opts.studioTimezone, nowIso }, appts);
  if (!evaluated.ok) return { ok: false };

  const items: Extract<UnpaidLoad, { ok: true }>["items"] = [];
  let seen = 0;
  let unlisted = 0;
  for (const o of evaluated.outcomes) {
    if (o.balance.kind === "unverifiable") {
      unlisted += 1;
      continue;
    }
    seen += 1;
    if (items.length >= UNPAID_ROW_CAP) continue;
    items.push({
      appointmentId: o.visit.id,
      clientId: o.clientId,
      clientName: o.clientName,
      endsAt: o.visit.ends_at,
      balance: o.balance,
      partPaid: o.partPaid,
      secondPaymentBlocked: o.secondPaymentBlocked,
    });
  }
  const examinedCapped = appts.length >= UNPAID_ROW_CAP * 3;
  return { ok: true, items, notReturned: Math.max(0, seen - items.length) + (examinedCapped ? 1 : 0), windowDays: opts.windowDays, unlisted };
}

// Constraint: the dashboard and the outstanding list must read every balance through this one evaluator.
export async function evaluateFinishedVisits(
  supabase: Awaited<ReturnType<typeof createClient>>,
  opts: { studioId: string; studioTimezone: string; nowIso: string },
  appts: ReadonlyArray<FinishedVisitRow>,
): Promise<{ ok: false } | { ok: true; outcomes: FinishedVisitOutcome[] }> {
  const { studioId, nowIso } = opts;
  if (appts.length === 0) return { ok: true, outcomes: [] };
  const ids = appts.map((a) => a.id);
  const livemode = inferStripeLivemode();

  const sessions = await readInChunks<{ id: string; appointment_id: string | null; deleted_at: string | null; price_paid_cents: number | null }>(ids, (chunk) =>
    supabase.from("sessions").select("id, appointment_id, deleted_at, price_paid_cents").eq("studio_id", studioId).in("appointment_id", chunk),
  );
  if (!sessions.ok) return { ok: false };
  const sessionToAppt = new Map<string, { appt: string; deleted: boolean }>();
  const unproven = new Map<string, Set<string>>();
  const flag = (appt: string, form: string) => (unproven.get(appt) ?? unproven.set(appt, new Set()).get(appt)!).add(form);
  for (const s of sessions.rows) {
    if (!s.appointment_id) continue;
    sessionToAppt.set(s.id, { appt: s.appointment_id, deleted: Boolean(s.deleted_at) });
    if (!s.deleted_at && typeof s.price_paid_cents === "number" && s.price_paid_cents > 0) flag(s.appointment_id, "session_price_recorded");
  }

  type Card = {
    status: string | null;
    amountCents: number | null;
    refundStatus: string | null;
    refundAmountCents: number | null;
    providerRefundStatus: string | null;
    currency: string | null;
  };
  const cardsByAppt = new Map<string, Card[]>();
  if (sessionToAppt.size > 0) {
    const attempts = await readInChunks<{
      id: string;
      created_at: string;
      session_id: string;
      status: string | null;
      amount_cents: number | null;
      refund_status: string | null;
      refund_amount_cents: number | null;
      stripe_refund_status: string | null;
      currency: string | null;
    }>([...sessionToAppt.keys()], (chunk) =>
      supabase
        .from("payment_charge_attempts")
        .select("id, created_at, session_id, status, amount_cents, refund_status, refund_amount_cents, stripe_refund_status, currency")
        .eq("studio_id", studioId)
        .eq("charge_reason", "session_payment")
        .eq("stripe_livemode", livemode)
        .in("session_id", chunk),
    );
    if (!attempts.ok) return { ok: false };
    const ordered = [...attempts.rows].sort((x, y) => (x.created_at ?? "").localeCompare(y.created_at ?? "") || (x.id ?? "").localeCompare(y.id ?? ""));
    for (const a of ordered) {
      const owner = sessionToAppt.get(a.session_id);
      if (!owner) continue;
      if (owner.deleted) {
        if (a.status === "succeeded" || a.status === "pending_stripe") flag(owner.appt, "deleted_session_charge");
        continue;
      }
      const bucket = cardsByAppt.get(owner.appt) ?? [];
      bucket.push({
        status: a.status,
        amountCents: a.amount_cents,
        refundStatus: a.refund_status,
        refundAmountCents: a.refund_amount_cents,
        providerRefundStatus: a.stripe_refund_status,
        currency: a.currency,
      });
      cardsByAppt.set(owner.appt, bucket);
    }
  }

  const settleRead = await readInChunks<{ id: string; appointment_id: string; method: string; amount_cents: number; quoted_amount_cents: number | null; currency: string | null; tax_settings_id: string | null; tax_cents: number | null }>(ids, (chunk) =>
    supabase.from("appointment_settlements").select("id, appointment_id, method, amount_cents, quoted_amount_cents, currency, tax_settings_id, tax_cents").eq("studio_id", studioId).is("superseded_at", null).in("appointment_id", chunk),
  );
  if (!settleRead.ok) return { ok: false };
  const taxedIds = settleRead.rows.filter((r) => r.tax_settings_id != null).map((r) => r.id);
  const taxLines = await readRecordedTaxLines(supabase, studioId, "settlement", taxedIds);
  if (!taxLines.ok) return { ok: false };
  const settlements = new Map<string, Array<{ method: never; amountCents: number; currency: string | null; taxCents: number | null; taxLines: RecordedTaxLine[] }>>();
  const settledQuote = new Map<string, number>();
  for (const r of settleRead.rows) {
    if (typeof r.quoted_amount_cents === "number" && r.quoted_amount_cents >= 0) settledQuote.set(r.appointment_id, r.quoted_amount_cents);
    const b = settlements.get(r.appointment_id) ?? [];
    b.push({ method: r.method as never, amountCents: r.amount_cents, currency: r.currency, taxCents: r.tax_cents ?? null, taxLines: taxLines.bySale.get(r.id) ?? [] });
    settlements.set(r.appointment_id, b);
  }

  const billedLoad = await readBilledVisits(supabase, studioId, ids);
  if (!billedLoad.ok) return { ok: false };
  const billed = billedLoad.billed;

  const serviceIds = [...new Set(appts.map((a) => a.service_id).filter(Boolean))] as string[];
  const clientIds = [...new Set(appts.map((a) => a.client_id).filter(Boolean))] as string[];
  const [svc, pricing] = await Promise.all([
    readInChunks<{ id: string; name: string; price_cents: number | null }>(serviceIds, (chunk) =>
      supabase.from("services").select("id, name, price_cents").eq("studio_id", studioId).in("id", chunk),
    ),
    readInChunks<{ client_id: string; service_name: string; price_cents: number; notes: string | null; effective_from: string }>(clientIds, (chunk) =>
      supabase.from("client_pricing").select("client_id, service_name, price_cents, notes, effective_from").eq("studio_id", studioId).in("client_id", chunk),
    ),
  ]);
  if (!svc.ok || !pricing.ok) return { ok: false };
  const serviceById = new Map<string, { name: string; price_cents: number | null }>();
  if (svc.ok) for (const r of svc.rows) serviceById.set(r.id, { name: r.name, price_cents: r.price_cents });
  const pricingByClient = new Map<string, Array<{ service_name: string; price_cents: number; notes: string | null; effective_from: string }>>();
  if (pricing.ok) {
    for (const r of pricing.rows) {
      const b = pricingByClient.get(r.client_id) ?? [];
      b.push({ service_name: r.service_name, price_cents: r.price_cents, notes: r.notes, effective_from: r.effective_from });
      pricingByClient.set(r.client_id, b);
    }
  }

  const jurisdiction = await getStudioPaymentJurisdiction(studioId);
  if (!jurisdiction.ok) return { ok: false };
  const studioCurrency = jurisdiction.jurisdiction.currency;
  const today = todayInTz(opts.studioTimezone);

  const evaluate = (a: FinishedVisitRow) => {
    const bill = billed.get(a.id);
    if (bill && a.status === "completed" && Date.parse(a.ends_at) <= Date.parse(nowIso)) {
      const unprovenForms = [...(unproven.get(a.id) ?? [])].filter((f) => !(bill.cards && f === "deleted_session_charge"));
      if (unprovenForms.length > 0) return { kind: "amount_unavailable" as const, reason: "payment_unresolved" as const };
      const owed = billedOutstanding(bill, bill.cards ?? cardsByAppt.get(a.id) ?? []);
      return owed.kind === "amount_unavailable" ? { ...owed, reason: "payment_unresolved" as const } : owed;
    }
    let quoteCents: number | null = null;
    const recorded = settledQuote.get(a.id);
    if (recorded !== undefined) {
      quoteCents = recorded;
    } else {
      const s = a.service_id ? serviceById.get(a.service_id) : null;
      const r = resolveAuthoritativeSessionPaymentAmount({
        service: s ? { name: s.name, price_cents: s.price_cents } : null,
        appointmentDurationMinutes: a.duration_minutes ?? null,
        customPricing: a.client_id ? (pricingByClient.get(a.client_id) ?? []) : [],
        today,
      });
      quoteCents = r.kind === "resolved" ? r.amountCents : r.kind === "free" ? 0 : null;
    }
    const input = {
      status: a.status,
      endsAt: a.ends_at,
      now: nowIso,
      quoteCents,
      quoteIsCurrentPrice: recorded === undefined,
      studioCurrency,
      cards: cardsByAppt.get(a.id) ?? [],
      settlements: settlements.get(a.id) ?? [],
      unprovenMoney: [...(unproven.get(a.id) ?? [])],
    };
    const owed = outstandingForAppointment(input);
    return owed.kind === "amount_unavailable" ? { ...owed, reason: amountUnavailableReason(input) } : owed;
  };

  const owedIds = appts.filter((a) => evaluate(a).kind === "owed").map((a) => a.id);
  let parts: ReadonlyMap<string, ClientPart> = new Map();
  if (owedIds.length > 0) {
    const [other, insurer] = await Promise.all([readOtherMoneyForms(supabase, studioId, owedIds, livemode), clientParts(supabase, studioId, owedIds)]);
    if (!other.ok || !insurer) return { ok: false };
    parts = insurer;
    for (const [appt, forms] of other.forms) for (const f of forms) flag(appt, f);
  }

  const outcomes: FinishedVisitOutcome[] = [];
  for (const a of appts) {
    // Constraint: an amount an insurer has yet to answer for is never put to the client.
    const part = parts.get(a.id);
    if (part === "waiting" || part === 0) continue;
    const result = evaluate(a);
    if (result.kind === "paid" || result.kind === "not_applicable") continue;
    const cards = cardsByAppt.get(a.id) ?? [];
    const firstCharged = cards.find((c) => c.status === "succeeded");
    if (!billed.has(a.id) && firstCharged && firstCharged.refundStatus !== "succeeded") continue;
    const cardHoldsMoney = cards.some((c) => c.status === "succeeded" && (c.refundAmountCents ?? 0) < (c.amountCents ?? 0));
    const c = Array.isArray(a.clients) ? a.clients[0] : a.clients;
    const quote = result.kind === "owed" ? result.quoteCents : 0;
    const bill = billed.get(a.id);
    const recorded = bill ? (bill.tax ?? null) : ((settlements.get(a.id) ?? []).map((s) => taxOnRecordedFee(quote, s))[0] ?? null);
    const tax = recorded && recorded.taxCents > 0 ? recorded : null;
    const totalCents = tax ? tax.subtotalCents + tax.taxCents : quote;
    const outstanding = result.kind === "owed" ? result.outstandingCents : 0;
    const owedCents = Math.min(outstanding, part ?? outstanding);
    const insurerCents = outstanding - owedCents;
    outcomes.push({
      visit: a,
      clientId: a.client_id ?? `appointment:${a.id}`,
      clientName: c ? clientDisplayName({ name: c.name, preferred_name: c.preferred_name } as never) || "Client" : "Client deleted",
      balance:
        result.kind === "owed"
          ? { kind: "owed", outstandingCents: owedCents, currency: result.currency.toLowerCase() }
          : { kind: "unverifiable", reason: result.reason },
      atCurrentPrice: !billed.has(a.id) && !settledQuote.has(a.id),
      // Constraint: an insurer's part is neither paid nor owed by the client, so no tax breakdown can add up.
      tax: insurerCents > 0 ? null : tax,
      settledCents: result.kind === "owed" ? totalCents - result.outstandingCents : 0,
      partPaid: result.kind !== "owed" ? null : bill ? billedPartPaid(bill, owedCents, insurerCents) : partPaid({ totalCents, owedCents, insurerCents }),
      unconfirmedCents: bill ? billedUnconfirmedCents(bill) : 0,
      // Constraint: a balance gets its own bill (0622) unless the visit also holds card money outside a bill.
      secondPaymentBlocked: !bill && cardHoldsMoney && (settlements.get(a.id) ?? []).some((s) => isExternallyCollected(s.method)),
    });
  }
  return { ok: true, outcomes };
}
