"use server";

import { revalidatePath } from "next/cache";
import { loadSample } from "@/lib/admin/business/book-reads";
import { readStudioClientFee } from "@/lib/admin/platform-fee";
import { keepSampleState } from "@/lib/admin/sample-state";
import { isSampleStudio, sampleOfferForm } from "@/lib/admin/studio-page";
import { logAdminAction } from "@/lib/audit/admin-actions";
import { AGREEMENT_COLUMNS, agreementFromRow } from "@/lib/commercial/agreement";
import { CANNOT_PAY, isPaid, parseOffer, parseStudioForm, readForm, type FieldErrors, type Offer, type StudioForm } from "@/lib/commercial/offer";
import { cannotPay, commercialOperator, endingTarget, invitationMessage, ownersChoosePlans, runCommand, sendQueued, type Admin, type Operator } from "@/lib/commercial/server";
import { applyOfferPrice, type OfferPriceResult } from "@/lib/commercial/offer-price";
import { changesSubscriptions } from "@/lib/commercial/stripe-test-mode";
import { agreementTerms } from "@/lib/commercial/statement";
import type { InvitationMailResult } from "@/lib/email/send-studio-invitation";
import { STUDIO_ID_SHAPE } from "@/lib/studio/owned-studio";

export type ReviseOfferResult =
  | { status: "revised"; mail: InvitationMailResult | null }
  | { status: "invalid"; errors: FieldErrors }
  | { status: "needs_confirmation" | "checkout_open" | "changed" | "has_owner" | "failed" };
export type SendOfferResult = { status: "queued"; mail: InvitationMailResult | null } | { status: "changed" | "in_progress" | "needs_confirmation" | "checkout_open" | "cannot_pay" | "failed" };
export type CurrentOfferResult =
  | { status: "invalid"; errors: FieldErrors }
  | { status: "reason" | "offered" | "no_owner" | "closed" | "access_ending" | "running_subscription" | "other_plan" | "same" | "not_here" | "failed" };
export type WithdrawResult = { status: "withdrawn" | "not_open" | "changed" | "failed" };
export type ExtendResult = { status: "extended" | "changed" | "not_free_until" | "not_better" | "failed" } | { status: "invalid"; field: "until" | "reason"; message: string };

type StudioRow = { name: string; slug: string | null; timezone: string; address: string | null; owner_email: string };
async function readStudio(admin: Admin, studioId: string) {
  const [studio, account] = await Promise.all([
    admin.from("studios").select("name, slug, timezone, address, owner_email").eq("id", studioId).maybeSingle(),
    admin.from("hone_studio_accounts").select("owner_first_name, business_country, region").eq("studio_id", studioId).maybeSingle(),
  ]);
  if (studio.error || account.error || !studio.data || !account.data) return null;
  return { studio: studio.data as StudioRow, account: account.data as { owner_first_name: string; business_country: string; region: string } };
}
async function readAgreement(admin: Admin, studioId: string, id: string) {
  const { data, error } = await admin.from("hone_studio_agreements").select(AGREEMENT_COLUMNS).eq("studio_id", studioId).eq("id", id).maybeSingle();
  return error || !data ? null : agreementFromRow(data as unknown as Record<string, unknown>);
}
const done = (studioId: string) => {
  revalidatePath("/admin/onboarding");
  revalidatePath(`/admin/studios/${studioId}`);
};
const pick = <S extends string>(status: string, known: readonly S[]): S | "failed" => known.find((s) => s === status) ?? "failed";
const valid = (...ids: string[]) => ids.every((id) => STUDIO_ID_SHAPE.test(id));

export async function reviseOfferAction(input: { studioId: string; base: string; form: StudioForm; send: boolean; secondStudio: boolean }): Promise<ReviseOfferResult> {
  const operator = await commercialOperator("studio_agreement_revised", input.studioId);
  if (!valid(input.studioId, input.base)) return { status: "failed" };
  const [current, fee] = await Promise.all([readStudio(operator.admin, input.studioId), readStudioClientFee(operator.admin, input.studioId)]);
  if (!current || !fee) return { status: "failed" };
  const { studio, account } = current;
  const parsed = parseStudioForm({
    ...readForm(input.form), name: studio.name, slug: studio.slug ?? "", timezone: studio.timezone, address: studio.address ?? "",
    country: account.business_country, region: account.region,
  }, new Date());
  if (!parsed.ok) return { status: "invalid", errors: parsed.errors };
  const { details, offer } = parsed.value;
  if (await cannotPay(offer, details.owner_email)) return { status: "invalid", errors: { arrangement: CANNOT_PAY } };
  const terms = agreementTerms(offer, ownersChoosePlans(), "new", fee);
  const message = input.send === true
    ? invitationMessage({ studioId: input.studioId, studioName: studio.name, ownerFirstName: details.owner_first_name, ownerEmail: details.owner_email, statement: terms.statement })
    : null;
  const answer = await runCommand(operator, "revise_studio_offer", {
    p_studio: input.studioId, p_base: input.base, p_details: details, p_terms: terms, p_message: message, p_second_studio: input.secondStudio === true, p_reason: null,
  }, { action: "studio_agreement_revised", id: input.studioId });
  if (answer.status === "free_through_past") return { status: "invalid", errors: { freeThrough: "The last free day cannot be in the past." } };
  if (answer.status !== "revised") return { status: pick(answer.status, ["needs_confirmation", "checkout_open", "changed", "has_owner"]) };
  const mail = await sendQueued(operator.admin, answer.message_id);
  done(input.studioId);
  return { status: "revised", mail };
}

export async function sendOfferAction(input: { studioId: string; agreementId: string; after: string | null; secondStudio: boolean }): Promise<SendOfferResult> {
  const operator = await commercialOperator("studio_invitation_queued", input.studioId);
  if (!valid(input.studioId, input.agreementId, ...(input.after === null ? [] : [input.after]))) return { status: "failed" };
  const [current, agreement] = await Promise.all([readStudio(operator.admin, input.studioId), readAgreement(operator.admin, input.studioId, input.agreementId)]);
  if (!current || !agreement) return { status: "failed" };
  if (await cannotPay(agreement, current.studio.owner_email)) return { status: "cannot_pay" };
  const answer = await runCommand(operator, "send_studio_offer", {
    p_studio: input.studioId, p_agreement: input.agreementId, p_after_message: input.after, p_second_studio: input.secondStudio === true,
    p_message: invitationMessage({ studioId: input.studioId, studioName: current.studio.name, ownerFirstName: current.account.owner_first_name, ownerEmail: current.studio.owner_email.trim().toLowerCase(), statement: agreement.statement }),
  }, { action: "studio_invitation_queued", id: input.studioId });
  if (answer.status !== "queued") return { status: pick(answer.status, ["changed", "in_progress", "needs_confirmation", "checkout_open"]) };
  const mail = await sendQueued(operator.admin, answer.message_id);
  done(input.studioId);
  return { status: "queued", mail };
}

export async function withdrawInvitationAction(studioId: string, agreementId: string): Promise<WithdrawResult> {
  const operator = await commercialOperator("studio_invitation_withdrawn", studioId);
  if (!valid(studioId, agreementId)) return { status: "failed" };
  const answer = await runCommand(operator, "withdraw_studio_invitation", { p_studio: studioId, p_agreement: agreementId }, { action: "studio_invitation_withdrawn", id: studioId });
  done(studioId);
  return { status: pick(answer.status, ["withdrawn", "not_open", "changed"]) };
}

async function offerToSample(operator: Operator, studioId: string, form: StudioForm, reason: string): Promise<CurrentOfferResult> {
  const sample = await loadSample();
  const own = sample && sampleOfferForm(sample, studioId);
  if (!own) return { status: "failed" };
  if (sample.states[studioId]?.closure) return { status: "closed" };
  const parsed = parseOffer(readForm(form), "America/Toronto", new Date());
  if (!parsed.ok) return { status: "invalid", errors: parsed.errors };
  if (own.subscriber && !isPaid(parsed.offer.arrangement)) return { status: "running_subscription" };
  if (own.subscriber && parsed.offer.plan !== own.form.plan) return { status: "other_plan" };
  const kept = await keepSampleState(operator, sample, studioId, "studio_offer_made", { offer: { ...parsed.offer, reason, at: new Date().toISOString(), by: operator.email } });
  done(studioId);
  return { status: kept ? "offered" : "failed" };
}

// Constraint: the studio keeps what it has until its own owner accepts the new offer in Hone.
export async function offerToCurrentOwnerAction(input: { studioId: string; form: StudioForm; reason: string }): Promise<CurrentOfferResult> {
  const operator = await commercialOperator("studio_offer_made", input.studioId);
  const reason = typeof input.reason === "string" ? input.reason.trim() : "";
  if (reason.length < 1 || reason.length > 500) return { status: "reason" };
  if (isSampleStudio(input.studioId)) return offerToSample(operator, input.studioId, input.form, reason);
  if (!valid(input.studioId)) return { status: "failed" };
  const [owner, subscriptions, fee] = await Promise.all([
    endingTarget(operator.admin, input.studioId).catch(() => "unread" as const),
    operator.admin.rpc("hone_studio_subscriptions", { p_studio: input.studioId }),
    readStudioClientFee(operator.admin, input.studioId),
  ]);
  if (owner === "unread" || subscriptions.error || !fee) return { status: "failed" };
  if (!owner) return { status: "no_owner" };
  const parsed = parseOffer(readForm(input.form), owner.timezone, new Date());
  if (!parsed.ok) return { status: "invalid", errors: parsed.errors };
  const runs = ((subscriptions.data ?? []) as { canceled_at: string | null }[]).some((row) => !row.canceled_at);
  if (runs && isPaid(parsed.offer.arrangement) && !changesSubscriptions()) return { status: "not_here" };
  if (!runs && (await cannotPay(parsed.offer, owner.ownerEmail))) return { status: "invalid", errors: { arrangement: CANNOT_PAY } };
  const answer = await runCommand(operator, "offer_to_current_owner", {
    p_studio: input.studioId, p_terms: agreementTerms(parsed.offer, ownersChoosePlans(), runs ? "subscriber" : "current", fee), p_reason: reason,
  }, { action: "studio_offer_made", id: input.studioId });
  done(input.studioId);
  if (answer.status === "free_through_past") return { status: "invalid", errors: { freeThrough: "The last free day cannot be in the past." } };
  return { status: pick(answer.status, ["offered", "no_owner", "closed", "access_ending", "running_subscription", "other_plan", "same"]) };
}

export async function withdrawCurrentOfferAction(studioId: string, agreementId: string): Promise<{ status: "withdrawn" | "changed" | "failed" }> {
  const operator = await commercialOperator("studio_offer_withdrawn", studioId);
  if (isSampleStudio(studioId)) {
    const sample = await loadSample();
    if (!sample?.states[studioId]?.offer) return { status: "changed" };
    const kept = await keepSampleState(operator, sample, studioId, "studio_offer_withdrawn", { offer: null });
    done(studioId);
    return { status: kept ? "withdrawn" : "failed" };
  }
  if (!valid(studioId, agreementId)) return { status: "failed" };
  const answer = await runCommand(operator, "withdraw_current_offer", { p_studio: studioId, p_agreement: agreementId }, { action: "studio_offer_withdrawn", id: studioId });
  done(studioId);
  return { status: pick(answer.status, ["withdrawn", "changed"]) };
}

export async function retryOfferPriceAction(studioId: string): Promise<{ status: OfferPriceResult }> {
  const operator = await commercialOperator("studio_offer_price_retried", studioId);
  if (!valid(studioId)) return { status: "unsure" };
  const status = await applyOfferPrice(operator.admin, studioId);
  await logAdminAction({ actorUserId: operator.id, actorEmail: operator.email, action: "studio_offer_price_retried", targetType: "studio", targetId: studioId, outcome: status === "applied" ? "succeeded" : "failed" });
  done(studioId);
  return { status };
}

// Constraint: free time only ever gets longer here.
export async function extendFreeAccessAction(input: { studioId: string; base: string; until: string | null; reason: string }): Promise<ExtendResult> {
  const operator = await commercialOperator("studio_free_access_extended", input.studioId);
  if (!valid(input.studioId, input.base)) return { status: "failed" };
  const reason = typeof input.reason === "string" ? input.reason.trim() : "";
  if (reason.length < 1 || reason.length > 500) return { status: "invalid", field: "reason", message: "Write down why, in 500 characters at most." };
  const [base, fee] = await Promise.all([readAgreement(operator.admin, input.studioId, input.base), readStudioClientFee(operator.admin, input.studioId)]);
  if (!base || !fee) return { status: "failed" };
  if (input.until !== null && !(/^\d{4}-\d{2}-\d{2}$/.test(input.until) && base.freeThrough !== null && input.until > base.freeThrough)) {
    return { status: "invalid", field: "until", message: "Choose a day after the current last free day." };
  }
  const offer: Offer = {
    plan: base.plan, practitioners: base.practitioners, receptionists: base.receptionists,
    arrangement: input.until === null ? "complimentary" : "free_until", freeThrough: input.until,
  };
  const answer = await runCommand(operator, "extend_free_access", { p_studio: input.studioId, p_base: input.base, p_terms: agreementTerms(offer, ownersChoosePlans(), "new", fee), p_reason: reason }, { action: "studio_free_access_extended", id: input.studioId });
  done(input.studioId);
  if (answer.status === "free_through_past") return { status: "invalid", field: "until", message: "The last free day cannot be in the past." };
  return { status: pick(answer.status, ["extended", "changed", "not_free_until", "not_better"]) };
}
