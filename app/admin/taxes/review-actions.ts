"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requirePlatformAdmin } from "@/lib/auth/require-platform-admin";
import { logAdminAction } from "@/lib/audit/admin-actions";
import { isDay } from "@/lib/admin/business/period";
import { placeName } from "@/lib/admin/business/places";
import { loadTaxReviews } from "@/lib/admin/business/tax-review-reads";
import { INVOICE_OUTCOMES, type InvoiceOutcome, type InvoiceReview, type RegistrationReview } from "@/lib/admin/business/tax-reviews";
import { dbErrorCode } from "@/lib/logging/error-class";
import { taxPlace } from "@/lib/subscriptions/tax-places";
import { createAdminClient } from "@/lib/supabase/admin-server";

export type ReviewState = { ok: boolean; message: string; field?: string } | null;
const NOT_SAVED = "This could not be saved. Nothing changed. Try again.";
const text = (form: FormData, name: string) => String(form.get(name) ?? "").trim();
const wrong = (message: string, field?: string): ReviewState => ({ ok: false, message, field });

type Kept = { kind: "invoice_review" | "registration_review"; id: string; body: Record<string, unknown> };
async function keepInSample(kept: Kept): Promise<unknown> {
  const { data, error } = await createAdminClient().rpc("keep_hone_sample_review", { p_kind: kept.kind, p_id: kept.id, p_body: kept.body });
  return error ?? (data === true ? null : { code: "sample_not_loaded" });
}

export async function reviewInvoiceAction(_before: ReviewState, form: FormData): Promise<ReviewState> {
  const user = await requirePlatformAdmin();
  const invoice = text(form, "invoice");
  const outcome = text(form, "outcome");
  const note = text(form, "note") || null;
  if (!Object.hasOwn(INVOICE_OUTCOMES, outcome)) return wrong("Choose what you found.", "outcome");
  if (note && note.length > 500) return wrong("Keep the note under 500 characters.", "note");
  if (outcome === "needs_correction" && !note) return wrong("Write down what must be corrected.", "note");
  const { invoices, sample } = await loadTaxReviews();
  const known = invoices?.find((i) => i.invoice === invoice);
  if (!invoices) return wrong(NOT_SAVED);
  if (!known) return wrong("This invoice is no longer in the list. Load the page again.");
  if (known.review?.outcome === outcome && known.review.note === note) return { ok: true, message: "Already saved." };
  const review: InvoiceReview = { outcome: outcome as InvoiceOutcome, note, at: new Date().toISOString() };
  const admin = createAdminClient();
  const failed = sample ? await keepInSample({ kind: "invoice_review", id: invoice, body: { invoice, ...review } })
    : (await admin.from("hone_invoice_tax_reviews").insert({ invoice_id: invoice, outcome, note, actor_user_id: user.id })).error;
  await logAdminAction({ actorUserId: user.id, actorEmail: user.email, targetType: "hone_invoice", targetId: invoice, action: "invoice_tax_reviewed", outcome: failed ? "failed" : "succeeded", metadata: failed ? { code: dbErrorCode(failed), sample } : { result: outcome, sample } });
  if (failed) return wrong(NOT_SAVED);
  revalidatePath("/admin/taxes", "layout");
  return { ok: true, message: `Saved: ${INVOICE_OUTCOMES[outcome as InvoiceOutcome].toLowerCase()}.` };
}

const FIELDS = [
  ["entity", "Write the legal name that sells Hone there.", 200], ["type", "Write the kind of registration.", 80], ["number", "Write the registration number.", 80], ["confirmedWith", "Write who confirmed this, for example your accountant.", 200],
] as const;
export async function reviewRegistrationAction(_before: ReviewState, form: FormData): Promise<ReviewState> {
  const user = await requirePlatformAdmin();
  const place = taxPlace(text(form, "place"));
  if (!place) return wrong("Choose a place.", "place");
  for (const [field, message, most] of FIELDS) {
    const value = text(form, field);
    if (!value) return wrong(message, field);
    if (value.length > most) return wrong(`Keep this under ${most} characters.`, field);
  }
  const effectiveOn = text(form, "effectiveOn");
  if (!isDay(effectiveOn)) return wrong("Choose the day the registration starts.", "effectiveOn");
  if (form.get("confirmed") !== "yes") return wrong("Tick the box when the details are confirmed.", "confirmed");
  const { registrations, sample } = await loadTaxReviews();
  if (!registrations) return wrong(NOT_SAVED);
  const review: RegistrationReview = { place: place.key, entity: text(form, "entity"), type: text(form, "type"), number: text(form, "number"), confirmedWith: text(form, "confirmedWith"), effectiveOn, at: new Date().toISOString() };
  const known = registrations.find((r) => r.place === place.key);
  const same = known && (["entity", "type", "number", "confirmedWith", "effectiveOn"] as const).every((key) => known[key] === review[key]);
  if (!same) {
    const admin = createAdminClient();
    const failed = sample ? await keepInSample({ kind: "registration_review", id: place.key, body: review }) : (await admin.from("hone_tax_registration_reviews").insert({
      country: place.country, region: place.region, selling_entity: review.entity, registration_type: review.type, registration_number: review.number, effective_on: effectiveOn, confirmed_with: review.confirmedWith, actor_user_id: user.id,
    })).error;
    // Security: the registration number stays out of the audit log.
    await logAdminAction({ actorUserId: user.id, actorEmail: user.email, targetType: "tax_place", targetId: place.key, action: "tax_registration_reviewed", outcome: failed ? "failed" : "succeeded", metadata: failed ? { code: dbErrorCode(failed), sample } : { place: placeName(place.key), effective_on: effectiveOn, sample } });
    if (failed) return wrong(NOT_SAVED);
  }
  revalidatePath("/admin/taxes", "layout");
  redirect("/admin/taxes?registration=" + place.key);
}
