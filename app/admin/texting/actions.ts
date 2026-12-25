"use server";

import { revalidatePath } from "next/cache";
import { logAdminAction } from "@/lib/audit/admin-actions";
import { signedInRecently } from "@/lib/auth/recent-sign-in";
import { commercialOperator } from "@/lib/commercial/server";
import { studioMaySendSms } from "@/lib/sms/studio-allowlist";
import { STUDIO_ID_SHAPE } from "@/lib/studio/owned-studio";

export type TextingAnswer = { ok: boolean; message: string } | null;

const PAGE = "/admin/texting";
const FAILED = "This did not work and nothing changed. Try again.";
const no = (message: string): TextingAnswer => ({ ok: false, message });
const text = (form: FormData, name: string) => String(form.get(name) ?? "").trim();

// Constraint: the database refuses when the number of studios is another one than the owner saw.
export async function switchCanadaAction(_before: TextingAnswer, form: FormData): Promise<TextingAnswer> {
  const operator = await commercialOperator("shared_texting_switched", null, "shared_texting");
  const open = text(form, "open") === "yes";
  const expected = Number(text(form, "studios"));
  if (text(form, "studios") === "" || !Number.isInteger(expected) || expected < 0) return no(FAILED);
  // Security: opening needs a fresh sign-in; stopping never waits for one.
  if (open && !(await signedInRecently())) return no("Confirm that it is you. Sign out, sign in again and come back within 15 minutes.");
  const { data, error } = await operator.admin.rpc("set_shared_texting_open", { p_open: open, p_expected_studios: expected, p_changed_by: `admin:${operator.id}` });
  const row = (Array.isArray(data) ? data[0] : null) as { result?: unknown; studios?: unknown } | null;
  const result = error ? "failed" : row?.result;
  const done = result === (open ? "opened" : "closed");
  await logAdminAction({
    actorUserId: operator.id, actorEmail: operator.email, action: "shared_texting_switched", targetType: "shared_texting", targetId: null,
    outcome: done || result === "unchanged" ? "succeeded" : "failed", metadata: { open, expected, result: String(result), studios: Number(row?.studios ?? -1) },
  });
  revalidatePath(PAGE);
  if (done) return { ok: true, message: open ? "Texting is open for Canada." : "Texts from the shared number have stopped. Emails go on." };
  if (result === "unchanged") return { ok: true, message: open ? "It was open already." : "It was closed already." };
  if (result === "count_changed") return no("The number of studios changed since you opened the page. Look at it once more, then decide.");
  return no(FAILED);
}

const PAUSED: Record<string, TextingAnswer> = {
  paused: { ok: true, message: "Texts are paused. Emails go on." },
  resumed: { ok: true, message: "The studio can text again." },
  already_paused: { ok: true, message: "Texts were paused already." },
  already_resumed: { ok: true, message: "The studio could text already." },
};

export async function pauseStudioTextsAction(_before: TextingAnswer, form: FormData): Promise<TextingAnswer> {
  const studioId = text(form, "studio");
  const operator = await commercialOperator("studio_texts_paused", studioId || null);
  if (!STUDIO_ID_SHAPE.test(studioId)) return no(FAILED);
  // Constraint: the studio on Hone's list is only ever paused with the runbook, never by a click here.
  if (studioMaySendSms(studioId)) return no("This studio's texts are paused with the runbook only. Nothing changed.");
  const reason = text(form, "reason");
  if (reason.length < 3 || reason.length > 500) return no("Write down why, in 3 to 500 characters.");
  const pause = text(form, "pause") === "yes";
  const { data, error } = await operator.admin.rpc("set_studio_sms_pause", { p_studio_id: studioId, p_pause: pause, p_actor: `admin:${operator.id}`, p_reason: reason });
  const answer = error || typeof data !== "string" ? null : (PAUSED[data] ?? null);
  await logAdminAction({
    actorUserId: operator.id, actorEmail: operator.email, action: "studio_texts_paused", targetType: "studio", targetId: studioId, studioId,
    outcome: answer ? "succeeded" : "failed", metadata: { pause, result: error ? "failed" : String(data) },
  });
  revalidatePath(PAGE);
  return answer ?? no(FAILED);
}
