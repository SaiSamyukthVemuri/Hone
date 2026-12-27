"use server";

import { revalidatePath } from "next/cache";
import { feeNoticePayloads, loadFeeNotice, type FeeNoticeStop } from "@/lib/admin/platform-fee-notice";
import { logAdminAction } from "@/lib/audit/admin-actions";
import { PLATFORM_FEE_BPS } from "@/lib/billing/platform-fee";
import { PLATFORM_FEE_WORDING_VERSION } from "@/lib/billing/platform-fee-copy";
import { commercialOperator, runCommand } from "@/lib/commercial/server";
import { currentWrongPlace, readNoticeDelivery, sendQueuedNotices, type SendTally } from "@/lib/email/studio-notices";
import { STUDIO_ID_SHAPE } from "@/lib/studio/owned-studio";

const SENT = "platform_fee_notice_sent";
const RECORDED = "platform_fee_notice_recorded";

export type FeeNoticeSendResult =
  | { status: "done"; tally: SendTally }
  | { status: "stopped"; stop: FeeNoticeStop }
  | { status: "name" | "changed" | "not_needed" | "nothing_new" | "failed" };
export type FeeNoticeRecordResult = { status: "recorded" | "already_told" | "not_all" | "bounced" | "waiting" | "unread" | "wrong_place" | "failed" };

export async function sendPlatformFeeNoticeAction(input: { studioId: string; owners: string; earliestDay: string; name: string }): Promise<FeeNoticeSendResult> {
  const operator = await commercialOperator(SENT, input.studioId);
  if (!STUDIO_ID_SHAPE.test(input.studioId)) return { status: "failed" };
  const read = await loadFeeNotice(operator.admin, input.studioId);
  if (read.state !== "ok") return { status: read.state === "not_needed" ? "not_needed" : "failed" };
  const { notice } = read;
  if (notice.stop) return { status: "stopped", stop: notice.stop };
  if (notice.toldOn) return { status: "not_needed" };
  if (input.owners !== notice.owners.join(", ") || input.earliestDay !== notice.earliestDay) return { status: "changed" };
  if (String(input.name).trim() !== notice.studioName.trim()) return { status: "name" };
  const answer = await runCommand(operator, "queue_platform_fee_notice", {
    p_studio: input.studioId, p_fee_bps: PLATFORM_FEE_BPS, p_wording: PLATFORM_FEE_WORDING_VERSION, p_messages: feeNoticePayloads(notice),
  }, { action: SENT, id: input.studioId });
  if (answer.status === "changed") return { status: "changed" };
  if (["not_needed", "already_on", "already_told", "refused_exempt"].includes(answer.status)) return { status: "not_needed" };
  if (answer.status !== "queued" || !Array.isArray(answer.messages)) return { status: "failed" };
  const open = (answer.messages as { id: string; state: string }[]).filter((m) => m.state === "pending");
  if (open.length === 0) return { status: "nothing_new" };
  const tally = await sendQueuedNotices(operator.admin, open.map((m) => m.id));
  await logAdminAction({ actorUserId: operator.id, actorEmail: operator.email, action: SENT, targetType: "studio", targetId: input.studioId, outcome: tally.sent === open.length ? "succeeded" : "failed", metadata: { wording: PLATFORM_FEE_WORDING_VERSION, ...tally } });
  revalidatePath(`/admin/studios/${input.studioId}`);
  return { status: "done", tally };
}

// Constraint: only a delivered email counts as told, read from the provider or seen there by an operator.
export async function recordPlatformFeeNoticeAction(input: { studioId: string; lookedUp?: boolean }): Promise<FeeNoticeRecordResult> {
  const operator = await commercialOperator(RECORDED, input.studioId);
  if (!STUDIO_ID_SHAPE.test(input.studioId)) return { status: "failed" };
  if (currentWrongPlace()) return { status: "wrong_place" };
  const read = await loadFeeNotice(operator.admin, input.studioId);
  if (read.state !== "ok") return { status: "failed" };
  const sent = read.notice.messages.filter((m) => m.state === "sent" && read.notice.owners.includes(m.recipient.toLowerCase())).map((m) => ({ id: m.id, provider_id: m.providerId }));
  const { bounced, waiting, unread } = await readNoticeDelivery(operator.admin, sent);
  revalidatePath(`/admin/studios/${input.studioId}`);
  if (bounced > 0) return { status: "bounced" };
  if (waiting > 0) return { status: "waiting" };
  const lookedUp = unread > 0 && input.lookedUp === true;
  if (unread > 0 && !lookedUp) return { status: "unread" };
  const answer = await runCommand(operator, "record_platform_fee_notice", { p_studio: input.studioId, p_looked_up: lookedUp }, { action: RECORDED, id: input.studioId });
  return { status: answer.status === "recorded" || answer.status === "already_told" || answer.status === "not_all" ? answer.status : "failed" };
}
