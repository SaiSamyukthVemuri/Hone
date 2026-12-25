"use server";

import { revalidatePath } from "next/cache";
import { captureServerEvent } from "@/lib/analytics/server";
import { CANNOT_PAY, parseStudioForm, readForm, type FieldErrors, type StudioForm } from "@/lib/commercial/offer";
import { cannotPay, commercialOperator, invitationMessage, ownersChoosePlans, runCommand, sendQueued } from "@/lib/commercial/server";
import { agreementTerms } from "@/lib/commercial/statement";
import type { InvitationMailResult } from "@/lib/email/send-studio-invitation";
import { STUDIO_ID_SHAPE } from "@/lib/studio/owned-studio";

export type SaveDraftResult = { status: "saved"; revision: number } | { status: "changed" | "created" | "discarded" | "missing" | "failed" };
export type CreateStudioResult =
  | { status: "created"; studioId: string; mail: InvitationMailResult | null }
  | { status: "already_created"; studioId: string }
  | { status: "invalid"; errors: FieldErrors; revision?: number }
  | { status: "needs_confirmation" | "checkout_open"; revision: number }
  | { status: "changed" | "discarded" | "failed" };

const revisionOf = (value: unknown) => (typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : -1);

export async function saveStudioDraftAction(draftId: string, revision: number, form: StudioForm): Promise<SaveDraftResult> {
  const operator = await commercialOperator("studio_draft_saved", null);
  if (!STUDIO_ID_SHAPE.test(draftId)) return { status: "failed" };
  const answer = await runCommand(operator, "save_studio_draft", { p_draft: draftId, p_revision: revisionOf(revision), p_form: readForm(form) }, { action: "studio_draft_saved", id: draftId });
  revalidatePath("/admin/onboarding");
  if (answer.status === "saved") return { status: "saved", revision: Number(answer.revision) };
  return { status: (["changed", "created", "discarded", "missing"] as const).find((s) => s === answer.status) ?? "failed" };
}

export async function discardStudioDraftAction(draftId: string): Promise<{ status: "discarded" | "not_open" | "failed" }> {
  const operator = await commercialOperator("studio_draft_discarded", null);
  if (!STUDIO_ID_SHAPE.test(draftId)) return { status: "failed" };
  const answer = await runCommand(operator, "discard_studio_draft", { p_draft: draftId }, { action: "studio_draft_discarded", id: draftId });
  revalidatePath("/admin/onboarding");
  return { status: answer.status === "discarded" || answer.status === "not_open" ? answer.status : "failed" };
}

// Constraint: the draft id is the studio id, so a second click or tab reaches the same studio.
export async function createStudioAction(input: { draftId: string; revision: number; form: StudioForm; send: boolean; secondStudio: boolean }): Promise<CreateStudioResult> {
  const operator = await commercialOperator("studio_created", null);
  if (!STUDIO_ID_SHAPE.test(input.draftId)) return { status: "failed" };
  const form = readForm(input.form);
  const parsed = parseStudioForm(form, new Date());
  if (!parsed.ok) return { status: "invalid", errors: parsed.errors };
  const { details, offer } = parsed.value;
  if (await cannotPay(offer, details.owner_email)) return { status: "invalid", errors: { arrangement: CANNOT_PAY } };
  const terms = agreementTerms(offer, ownersChoosePlans());
  const message = input.send === true
    ? invitationMessage({ studioId: input.draftId, studioName: details.name, ownerFirstName: details.owner_first_name, ownerEmail: details.owner_email, statement: terms.statement })
    : null;
  const answer = await runCommand(operator, "create_studio_from_draft", {
    p_draft: input.draftId, p_revision: revisionOf(input.revision), p_studio: input.draftId, p_form: form, p_details: details, p_terms: terms,
    p_message: message, p_second_studio: input.secondStudio === true,
  }, { action: "studio_created", id: input.draftId });
  switch (answer.status) {
    case "created": {
      const mail = await sendQueued(operator.admin, answer.message_id);
      captureServerEvent({ actor: { kind: "studio", id: input.draftId }, event: "studio_created", properties: { studio_id: input.draftId } });
      revalidatePath("/admin", "layout");
      return { status: "created", studioId: input.draftId, mail };
    }
    case "already_created": return { status: "already_created", studioId: String(answer.studio_id) };
    case "needs_confirmation":
    case "checkout_open": return { status: answer.status, revision: Number(answer.revision) };
    case "slug_taken": return { status: "invalid", errors: { slug: "Another studio uses this booking link." }, revision: Number(answer.revision) };
    case "free_through_past": return { status: "invalid", errors: { freeThrough: "The last free day cannot be in the past." } };
    case "changed":
    case "discarded": return { status: answer.status };
    default: return { status: "failed" };
  }
}
