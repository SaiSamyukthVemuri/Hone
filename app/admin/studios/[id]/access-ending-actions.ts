"use server";

import { revalidatePath } from "next/cache";
import { getRequiredAppOrigin } from "@/lib/app-origin";
import { earliestLastDay } from "@/lib/commercial/access-ending";
import { commercialOperator, endingTarget, runCommand, sendQueued, type Operator } from "@/lib/commercial/server";
import { studioMessagePayload, type InvitationMailResult } from "@/lib/email/send-studio-invitation";
import { buildAccessEndingEmail } from "@/lib/email/templates/access-ending";
import { STUDIO_ID_SHAPE } from "@/lib/studio/owned-studio";
import { checkoutAllowedFor } from "@/lib/subscriptions/plans";

type Refused = "pays" | "not_complimentary" | "already_ending" | "too_soon" | "not_owner" | "changed" | "already_sent" | "too_late" | "in_progress" | "plans_closed" | "failed";
export type EndingResult = { status: "queued"; mail: InvitationMailResult | null } | { status: Refused } | { status: "invalid"; field: "lastDay" | "reason" | "name"; message: string };

const REFUSED: Refused[] = ["pays", "not_complimentary", "already_ending", "too_soon", "not_owner", "changed", "already_sent", "too_late", "in_progress"];
const refused = (status: string): Refused => REFUSED.find((known) => known === status) ?? "failed";
const reasonOf = (value: unknown) => {
  const reason = typeof value === "string" ? value.trim() : "";
  return reason.length >= 1 && reason.length <= 500 ? reason : null;
};
const WHY = { status: "invalid", field: "reason", message: "Write down why, in 500 characters at most." } as const;
const done = (studioId: string) => { revalidatePath(`/admin/studios/${studioId}`); revalidatePath("/admin"); };

const notice = (to: string, params: { studioId: string; studioName: string; lastDay: string }) =>
  studioMessagePayload(to, buildAccessEndingEmail({ ...params, origin: getRequiredAppOrigin() }));

// Constraint: no notice before owners can choose a plan here, because the notice tells them to.
async function readTarget(operator: Operator, studioId: string, shownEmail: string | null) {
  const target = await endingTarget(operator.admin, studioId).catch(() => null);
  if (!target) return { refused: "failed" } as const;
  if (shownEmail !== null && target.ownerEmail.toLowerCase() !== shownEmail.toLowerCase()) return { refused: "changed" } as const;
  return checkoutAllowedFor(process.env, target.ownerEmail) ? { target } : ({ refused: "plans_closed" } as const);
}

export async function startAccessEndingAction(input: { studioId: string; ownerEmail: string; lastDay: string; reason: string; name: string }): Promise<EndingResult> {
  const operator = await commercialOperator("studio_access_ending_started", input.studioId);
  if (!STUDIO_ID_SHAPE.test(input.studioId)) return { status: "failed" };
  const read = await readTarget(operator, input.studioId, String(input.ownerEmail));
  if (!read.target) return { status: read.refused };
  const { studioName, timezone, ownerEmail } = read.target;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.lastDay) || input.lastDay < earliestLastDay(new Date(), timezone)) {
    return { status: "invalid", field: "lastDay", message: "The owner gets at least 90 days. Choose a later day." };
  }
  const reason = reasonOf(input.reason);
  if (!reason) return WHY;
  if (String(input.name).trim() !== studioName.trim()) return { status: "invalid", field: "name", message: "Type the name exactly as it is written." };
  const answer = await runCommand(operator, "start_access_ending", {
    p_studio: input.studioId, p_last_day: input.lastDay, p_message: notice(ownerEmail, { studioId: input.studioId, studioName, lastDay: input.lastDay }), p_reason: reason,
  }, { action: "studio_access_ending_started", id: input.studioId });
  if (answer.status !== "queued") return { status: refused(answer.status) };
  const mail = await sendQueued(operator.admin, answer.message_id);
  done(input.studioId);
  return { status: "queued", mail };
}

export async function resendAccessEndingAction(input: { studioId: string; endingId: string; messageId: string; lastDay: string }): Promise<EndingResult> {
  const operator = await commercialOperator("studio_access_ending_resent", input.studioId);
  if (![input.studioId, input.endingId, input.messageId].every((id) => STUDIO_ID_SHAPE.test(id))) return { status: "failed" };
  const read = await readTarget(operator, input.studioId, null);
  if (!read.target) return { status: read.refused };
  const { data: ending, error } = await operator.admin.from("hone_access_endings").select("last_day").eq("id", input.endingId).eq("studio_id", input.studioId).maybeSingle();
  if (error || !ending) return { status: "failed" };
  if (ending.last_day !== input.lastDay) return { status: "changed" };
  const { studioName, ownerEmail } = read.target;
  const answer = await runCommand(operator, "resend_access_ending", {
    p_ending: input.endingId, p_after_message: input.messageId, p_message: notice(ownerEmail, { studioId: input.studioId, studioName, lastDay: input.lastDay }),
  }, { action: "studio_access_ending_resent", id: input.studioId });
  if (answer.status !== "queued") return { status: refused(answer.status) };
  const mail = await sendQueued(operator.admin, answer.message_id);
  done(input.studioId);
  return { status: "queued", mail };
}

export async function keepAccessAction(input: { studioId: string; endingId: string; reason: string }): Promise<{ status: "withdrawn" | "changed" | "failed" } | { status: "invalid"; message: string }> {
  const operator = await commercialOperator("studio_access_ending_withdrawn", input.studioId);
  if (![input.studioId, input.endingId].every((id) => STUDIO_ID_SHAPE.test(id))) return { status: "failed" };
  const reason = reasonOf(input.reason);
  if (!reason) return { status: "invalid", message: WHY.message };
  const answer = await runCommand(operator, "withdraw_access_ending", { p_ending: input.endingId, p_reason: reason }, { action: "studio_access_ending_withdrawn", id: input.studioId });
  done(input.studioId);
  return { status: answer.status === "withdrawn" || answer.status === "changed" ? answer.status : "failed" };
}
