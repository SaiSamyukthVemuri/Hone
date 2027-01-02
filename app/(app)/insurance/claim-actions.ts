"use server";

import { revalidatePath } from "next/cache";

import { command, insuranceStudio, refusal, type Outcome } from "@/lib/insurance/commands";
import { STEPS, type ClaimLine, type Step } from "@/lib/insurance/claims";
import { loadClaim, loadUnclaimed } from "@/lib/insurance/claims-server";
import { commandFor, packetOf, requestIdFor } from "@/lib/insurance/clearinghouse/apply";
import { simulatorOn } from "@/lib/insurance/clearinghouse/server";
import { simulatedClearinghouse } from "@/lib/insurance/clearinghouse/simulated";
import { isDay, isUuid } from "@/lib/insurance/input";
import { suggestedLines } from "@/lib/insurance/prepare";
import { loadSettings, loadVisits } from "@/lib/insurance/server";
import { todayInTz } from "@/lib/booking/tz";
import { addDays } from "@/lib/insurance/status";
import { SUBMIT_BY } from "@/lib/insurance/words";
import { inferStripeLivemode } from "@/lib/stripe/server";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";

const INVALID = { ok: false as const, error: refusal("invalid") };
function changed(...paths: string[]) {
  for (const p of ["/insurance/claims", "/insurance/month-end", ...paths]) revalidatePath(p);
  revalidatePath("/insurance/claims/[id]", "page");
  revalidatePath("/calendar/[id]", "page");
}
const whole = (v: unknown) => v === null || (typeof v === "number" && Number.isSafeInteger(v) && v >= 0 && v <= 99_999_999);

async function prepare(studioId: string, visit: { id: string; service_id: string | null; chart: { minutes: number } | null }, caseId: string, request: string) {
  const settings = await loadSettings(studioId);
  const lines = suggestedLines(settings?.codes ?? [], { serviceId: visit.service_id, minutes: visit.chart?.minutes ?? null });
  return command((db) => db.rpc("insurance_prepare_claim", { p_studio_id: studioId, p_appointment_id: visit.id, p_case_id: caseId, p_request_id: request, p_data: { lines } }));
}

export async function prepareClaimAction(input: { visit: string; day: string; caseId: string; request: string }): Promise<Outcome<{ claim: string }>> {
  const who = await getCurrentPractitionerWithStudio();
  if (who.practitioner.role !== "owner") return { ok: false, error: refusal("not_authorized") };
  const studio = await insuranceStudio(who, "owner");
  if ("error" in studio) return { ok: false, error: studio.error };
  if (!isUuid(input.visit) || !isUuid(input.caseId) || !isUuid(input.request) || !isDay(input.day)) return INVALID;
  const [visit] = await loadVisits(studio.id, { from: input.day, to: input.day, visit: input.visit });
  if (!visit) return { ok: false, error: refusal("not_found") };
  const r = await prepare(studio.id, visit, input.caseId, input.request);
  if (!r.ok) return r;
  changed();
  return { ok: true, claim: String(r.row.claim_id) };
}

const MOST = 100;
export async function prepareClaimsAction(input: { from: string; to: string; payer?: string | null; practitioner?: string | null }): Promise<Outcome<{ made: number; left: number }>> {
  const who = await getCurrentPractitionerWithStudio();
  if (who.practitioner.role !== "owner") return { ok: false, error: refusal("not_authorized") };
  const studio = await insuranceStudio(who, "owner");
  if ("error" in studio) return { ok: false, error: studio.error };
  if (!isDay(input.from) || !isDay(input.to) || input.to < input.from || addDays(input.from, 400) < input.to || ![input.payer, input.practitioner].every((x) => !x || isUuid(x))) return INVALID;
  const visits = await loadUnclaimed(studio.id, input);
  let made = 0;
  for (const v of visits.slice(0, MOST)) {
    const r = await prepare(studio.id, v, v.case!.id, crypto.randomUUID());
    if (!r.ok) return { ok: false, error: made > 0 ? `${made} prepared. ${r.error}` : r.error };
    made += 1;
  }
  changed();
  return { ok: true, made, left: Math.max(0, visits.length - MOST) };
}

export type ClaimEdit = { lines: ClaimLine[]; charge: number | null; expected: number | null };
export async function editClaimAction(input: { id: string; revision: number; request: string; edit: ClaimEdit }): Promise<Outcome> {
  const who = await getCurrentPractitionerWithStudio();
  if (who.practitioner.role !== "owner") return { ok: false, error: refusal("not_authorized") };
  const studio = await insuranceStudio(who, "owner");
  if ("error" in studio) return { ok: false, error: studio.error };
  if (!isUuid(input.id) || !isUuid(input.request) || !whole(input.edit.charge) || !whole(input.edit.expected) || input.edit.charge === null) return INVALID;
  const lines = input.edit.lines.map((l) => Object.fromEntries(Object.entries(l).map(([k, v]) => [k, String(v).trim()]).filter(([, v]) => v !== ""))).filter((l) => Object.keys(l).length > 0);
  const r = await command((db) => db.rpc("insurance_claim_act", { p_studio_id: studio.id, p_claim_id: input.id, p_revision: input.revision, p_action: "edited", p_request_id: input.request, p_data: { lines, charge_minor: input.edit.charge, expected_minor: input.edit.expected } }));
  if (r.ok) changed();
  return r.ok ? { ok: true } : r;
}

export type StepInput = { id: string; revision: number; request: string; step: Step; reason?: string; on?: string; by?: string; reference?: string; share?: number | null };
export async function claimStepAction(input: StepInput): Promise<Outcome<{ claim: string }>> {
  const who = await getCurrentPractitionerWithStudio();
  if (who.practitioner.role !== "owner") return { ok: false, error: refusal("not_authorized") };
  const studio = await insuranceStudio(who, "owner");
  if ("error" in studio) return { ok: false, error: studio.error };
  if (!isUuid(input.id) || !isUuid(input.request) || !Object.values(STEPS).some((s) => s.includes(input.step)) || !whole(input.share ?? null)) return INVALID;
  if (input.step === "submitted" && (!isDay(input.on) || !input.by || !(input.by in SUBMIT_BY))) return INVALID;
  const data = { reason: input.reason, on: input.on, by: input.by, reference: input.reference?.slice(0, 120), ...(input.step === "client_share" ? { client_minor: input.share } : {}) };
  const r = await command((db) => db.rpc("insurance_claim_act", { p_studio_id: studio.id, p_claim_id: input.id, p_revision: input.revision, p_action: input.step, p_request_id: input.request, p_data: data }));
  if (!r.ok) return r;
  changed();
  return { ok: true, claim: String(r.row.claim_id) };
}

export type PaymentInput = { claim: string; id: string; on: string; reference: string; paid: number | null; writtenOff: number | null; share: number | null };
export async function recordInsurancePaymentAction(input: PaymentInput): Promise<Outcome<{ credit: number }>> {
  const who = await getCurrentPractitionerWithStudio();
  if (who.practitioner.role !== "owner") return { ok: false, error: refusal("not_authorized") };
  const studio = await insuranceStudio(who, "owner");
  if ("error" in studio) return { ok: false, error: studio.error };
  if (!isUuid(input.claim) || !isUuid(input.id) || !isDay(input.on) || ![input.paid, input.writtenOff, input.share].every(whole)) return INVALID;
  if (input.reference.trim() === "") return { ok: false, error: "Enter the payment or statement number, so the same payment is never recorded twice." };
  if ((input.paid ?? 0) + (input.writtenOff ?? 0) === 0) return { ok: false, error: "Enter what the insurer paid or what you're writing off. If they paid nothing, record the claim as denied." };
  const r = await command((db) => db.rpc("insurance_record_payment", {
    p_studio_id: studio.id, p_claim_id: input.claim, p_id: input.id, p_livemode: inferStripeLivemode(),
    p_data: { on: input.on, reference: input.reference.trim().slice(0, 120), paid_minor: input.paid ?? 0, written_off_minor: input.writtenOff ?? 0, ...(input.share === null ? {} : { client_minor: input.share }) },
  }));
  if (!r.ok) return r;
  changed("/dashboard");
  return { ok: true, credit: Number(r.row.credit ?? 0) };
}
export async function takeBackPaymentAction(id: string, reason: string): Promise<Outcome> {
  const who = await getCurrentPractitionerWithStudio();
  if (who.practitioner.role !== "owner") return { ok: false, error: refusal("not_authorized") };
  const studio = await insuranceStudio(who, "owner");
  if ("error" in studio) return { ok: false, error: studio.error };
  if (!isUuid(id)) return INVALID;
  const r = await command((db) => db.rpc("insurance_reverse_payment", { p_studio_id: studio.id, p_payment_id: id, p_reason: reason }));
  if (r.ok) changed("/dashboard");
  return r.ok ? { ok: true } : r;
}
export async function reviewCreditAction(id: string, note: string): Promise<Outcome> {
  const who = await getCurrentPractitionerWithStudio();
  if (who.practitioner.role !== "owner") return { ok: false, error: refusal("not_authorized") };
  const studio = await insuranceStudio(who, "owner");
  if ("error" in studio) return { ok: false, error: studio.error };
  if (!isUuid(id)) return INVALID;
  const r = await command((db) => db.rpc("insurance_review_credit", { p_studio_id: studio.id, p_payment_id: id, p_note: note }));
  if (r.ok) changed();
  return r.ok ? { ok: true } : r;
}

export async function makeListAction(input: { id: string; claims: string[]; from: string; to: string; payer: string }): Promise<Outcome> {
  const who = await getCurrentPractitionerWithStudio();
  if (who.practitioner.role !== "owner") return { ok: false, error: refusal("not_authorized") };
  const studio = await insuranceStudio(who, "owner");
  if ("error" in studio) return { ok: false, error: studio.error };
  if (!isUuid(input.id) || input.claims.length === 0 || input.claims.length > 1000 || !input.claims.every(isUuid) || !isDay(input.from) || !isDay(input.to) || (input.payer !== "" && !isUuid(input.payer))) return INVALID;
  const r = await command((db) => db.rpc("insurance_make_batch", { p_studio_id: studio.id, p_id: input.id, p_claims: input.claims, p_data: { from: input.from, to: input.to, payer_id: input.payer } }));
  if (r.ok) changed();
  return r.ok ? { ok: true } : r;
}
export async function listSentAction(input: { id: string; request: string; on: string; by: string; reference: string }): Promise<Outcome> {
  const who = await getCurrentPractitionerWithStudio();
  if (who.practitioner.role !== "owner") return { ok: false, error: refusal("not_authorized") };
  const studio = await insuranceStudio(who, "owner");
  if ("error" in studio) return { ok: false, error: studio.error };
  if (!isUuid(input.id) || !isUuid(input.request) || !isDay(input.on) || !(input.by in SUBMIT_BY)) return INVALID;
  const r = await command((db) => db.rpc("insurance_batch_sent", { p_studio_id: studio.id, p_id: input.id, p_request_id: input.request, p_data: { on: input.on, by: input.by, reference: input.reference.slice(0, 120) } }));
  if (r.ok) changed();
  return r.ok ? { ok: true } : r;
}

// Constraint: test studios only. It uses the commands a person uses, and marks each step as a test.
export async function playInsurerAction(claim: string): Promise<Outcome<{ steps: number }>> {
  const who = await getCurrentPractitionerWithStudio();
  if (who.practitioner.role !== "owner") return { ok: false, error: refusal("not_authorized") };
  const studio = await insuranceStudio(who, "owner");
  if ("error" in studio) return { ok: false, error: studio.error };
  if (!simulatorOn()) return { ok: false, error: refusal("not_available") };
  const service = simulatedClearinghouse, page = isUuid(claim) ? await loadClaim(studio.id, claim) : null;
  if (!page) return INVALID;
  const packet = packetOf(page.claim, requestIdFor(service.name, `${claim}:send`));
  let revision = page.claim.revision, steps = 0;
  const run = async (c: { name: string; args: Record<string, unknown> }) => command((db) => db.rpc(c.name as never, { ...c.args, ...("p_revision" in c.args ? { p_revision: revision } : {}) } as never));
  if (page.claim.status === "ready") {
    const sent = await service.submitClaim(packet);
    if (sent.kind !== "accepted") return { ok: false, error: sent.kind === "refused" ? sent.reason : "The test insurer didn't answer. Nothing was changed. Please try again." };
    const r = await run({ name: "insurance_claim_act", args: { p_studio_id: studio.id, p_claim_id: claim, p_revision: revision, p_action: "submitted", p_request_id: packet.requestId, p_data: { on: todayInTz(who.studio.timezone), by: "other", reference: sent.reference, simulated: true } } });
    if (!r.ok) return r;
    changed();
    return { ok: true, steps: 1 };
  }
  for (const e of await service.eventsFor(claim, packet)) {
    const next = commandFor(service.name, studio.id, { ...page.claim, revision }, e, { simulated: true, livemode: false });
    if ("refused" in next) return { ok: false, error: next.refused };
    if (e.type === "pending" && page.claim.status !== "submitted") continue;
    const r = await run(next);
    if (!r.ok) return r;
    steps += 1;
    revision = (await loadClaim(studio.id, claim))?.claim.revision ?? revision;
  }
  changed("/dashboard");
  return steps === 0 ? { ok: false, error: "The test insurer has no answer. Use one of the SIM member numbers." } : { ok: true, steps };
}
