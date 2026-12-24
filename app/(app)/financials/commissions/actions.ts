"use server";

import { revalidatePath } from "next/cache";

import { draftStatement, openBook, statementLines, type PaymentMethod } from "@/lib/commissions/book";
import { command, isUuid, ownerStudio, TRY_AGAIN, type Outcome } from "@/lib/commissions/commands";
import { parseMoney } from "@/lib/commissions/input";
import type { Currency } from "@/lib/commissions/money";
import { isDay } from "@/lib/commissions/periods";
import { loadSource } from "@/lib/commissions/server";
import { inferStripeLivemode } from "@/lib/stripe/server";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";
import { COMMISSIONS_PATH, PAID_BY_LABEL } from "@/lib/commissions/words";

const refresh = () => revalidatePath(COMMISSIONS_PATH, "layout");
const finish = (r: Outcome<{ row: Record<string, unknown> }>): Outcome => {
  if (!r.ok) return r;
  refresh();
  return { ok: true };
};

export type ContributionInput = {
  visit: string; expected_version: number; mode: "own_rates" | "pool"; pool_bps: number | null; split: "time" | "equal" | "custom"; reason: string | null;
  people: { who: string; minutes: number | null; share_bps: number | null }[];
};
export async function saveContributionsAction(items: ContributionInput[], request: string): Promise<Outcome> {
  const studio = await ownerStudio(await getCurrentPractitionerWithStudio());
  if ("error" in studio) return { ok: false, error: studio.error };
  if (!isUuid(request) || !Array.isArray(items) || items.length === 0) return { ok: false, error: TRY_AGAIN };
  for (const i of items) {
    if (!i || !Array.isArray(i.people) || i.people.some((p) => !p) || (i.reason !== null && typeof i.reason !== "string")) return { ok: false, error: TRY_AGAIN };
    if (i.people.length === 0) return { ok: false, error: "Choose who did the treatment." };
    if (i.mode === "pool" && (i.pool_bps === null || i.pool_bps < 0 || i.pool_bps > 10000)) return { ok: false, error: "The shared pool must be between 0% and 100%." };
    if (i.split === "custom" && i.people.reduce((n, p) => n + (p.share_bps ?? 0), 0) !== 10000) return { ok: false, error: "The shares must add up to exactly 100%." };
    if (i.split === "time" && i.people.length > 1 && i.people.some((p) => !p.minutes || p.minutes < 1 || p.minutes > 1440)) return { ok: false, error: "Enter each person's minutes." };
    if (i.expected_version > 0 && !i.reason?.trim()) return { ok: false, error: "Say why this is changing." };
  }
  return finish(await command((db) => db.rpc("save_visit_contributions", {
    p_studio_id: studio.id, p_items: items, p_request_id: request
  }), "saved"));
}

export type AdjustmentInput = { who: string; currency: Currency; kind: "bonus" | "correction"; amount: string; on: string; reason: string; reverses: string | null; request: string };
export async function addAdjustmentAction(input: AdjustmentInput): Promise<Outcome> {
  const studio = await ownerStudio(await getCurrentPractitionerWithStudio());
  if ("error" in studio) return { ok: false, error: studio.error };
  if (!isUuid(input.who) || !isUuid(input.request) || (input.reverses !== null && !isUuid(input.reverses))) return { ok: false, error: TRY_AGAIN };
  if (typeof input.amount !== "string" || typeof input.reason !== "string") return { ok: false, error: TRY_AGAIN };
  const cents = parseMoney(input.amount, input.kind === "correction" || input.reverses !== null);
  if (cents === null || cents === 0) return { ok: false, error: input.kind === "bonus" ? "Enter the bonus as an amount, like 50.00." : "Enter an amount, like 50.00, or -50.00 to take money back." };
  if (!isDay(input.on)) return { ok: false, error: "Enter the date." };
  if (!input.reason.trim()) return { ok: false, error: "Enter a reason. It shows on the statement." };
  return finish(await command((db) => db.rpc("add_commission_adjustment", {
    p_studio_id: studio.id, p_practitioner_id: input.who, p_currency: input.currency, p_kind: input.kind, p_amount_cents: cents, p_effective_on: input.on, p_reason: input.reason, p_reverses_id: input.reverses, p_request_id: input.request,
  }), "saved"));
}

export type FinalizeInput = { who: string; currency: Currency; start: string; end: string; fingerprint: string; due: number; request: string };
export async function finalizeStatementAction(input: FinalizeInput): Promise<Outcome<{ id: string }>> {
  const studio = await ownerStudio(await getCurrentPractitionerWithStudio());
  if ("error" in studio) return { ok: false, error: studio.error };
  if (!isUuid(input.who) || !isUuid(input.request) || !isDay(input.start) || !isDay(input.end)) return { ok: false, error: TRY_AGAIN };
  try {
    const source = await loadSource(studio.id);
    if (!source?.fingerprint) return { ok: false, error: TRY_AGAIN };
    const draft = draftStatement(source, openBook(source), input.who, input.currency, { start: input.start, end: input.end });
    // Constraint: only what the owner has just looked at can be made final.
    if (source.fingerprint !== input.fingerprint || draft.due !== input.due) return { ok: false, error: "Something changed since you opened this page. Refresh to see the new amounts, then finalize." };
    const r = await command((db) => db.rpc("finalize_commission_statement", {
    p_studio_id: studio.id, p_practitioner_id: input.who, p_currency: input.currency, p_period_start: draft.period.start, p_period_end: draft.period.end, p_livemode: inferStripeLivemode(),
      p_fingerprint: source.fingerprint, p_lines: statementLines(draft), p_request_id: input.request,
  }), "finalized");
    if (!r.ok) return r;
    refresh();
    return { ok: true, id: String(r.row.statement_id) };
  } catch {
    return { ok: false, error: TRY_AGAIN };
  }
}

export async function recordPaymentAction(statement: string, paidOn: string, method: PaymentMethod, request: string): Promise<Outcome> {
  const studio = await ownerStudio(await getCurrentPractitionerWithStudio());
  if ("error" in studio) return { ok: false, error: studio.error };
  if (!isUuid(statement) || !isUuid(request)) return { ok: false, error: TRY_AGAIN };
  if (!isDay(paidOn)) return { ok: false, error: "Enter the day you paid." };
  if (!(method in PAID_BY_LABEL)) return { ok: false, error: "Choose how you paid." };
  return finish(await command((db) => db.rpc("record_commission_payment", {
    p_studio_id: studio.id, p_statement_id: statement, p_paid_on: paidOn, p_method: method, p_request_id: request
  }), "recorded"));
}

export async function voidPaymentAction(payment: string, reason: string): Promise<Outcome> {
  const studio = await ownerStudio(await getCurrentPractitionerWithStudio());
  if ("error" in studio) return { ok: false, error: studio.error };
  if (!isUuid(payment)) return { ok: false, error: TRY_AGAIN };
  if (typeof reason !== "string" || !reason.trim()) return { ok: false, error: "Enter a reason." };
  return finish(await command((db) => db.rpc("void_commission_payment", {
    p_studio_id: studio.id, p_payment_id: payment, p_reason: reason
  }), "voided"));
}
