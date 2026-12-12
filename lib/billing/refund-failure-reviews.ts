import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { readInChunks } from "@/lib/dashboard/in-chunks";
import { formatStudioDate } from "@/lib/clients/last-visit";
import type { RefundReviewMark } from "@/lib/billing/visit-payments-core";

type MarkRow = { refund_id: string; appointment_id: string; reviewed_by_name: string | null; reviewed_at: string; studio_time_zone: string };

export async function readRefundFailureReviews(
  supabase: SupabaseClient,
  studioId: string,
  appointmentIds: readonly string[],
): Promise<{ ok: true; byRefund: Map<string, RefundReviewMark> } | { ok: false }> {
  const byRefund = new Map<string, RefundReviewMark>();
  if (appointmentIds.length === 0) return { ok: true, byRefund };
  const read = await readInChunks<MarkRow>(appointmentIds, (chunk) =>
    supabase.rpc("get_payment_refund_failure_reviews", { p_studio_id: studioId, p_appointment_ids: chunk }));
  if (!read.ok) return { ok: false };
  for (const m of read.rows) {
    if (typeof m.refund_id !== "string" || typeof m.reviewed_at !== "string") return { ok: false };
    const on = formatStudioDate(m.reviewed_at, m.studio_time_zone);
    if (!on) return { ok: false };
    byRefund.set(m.refund_id, { by: m.reviewed_by_name?.trim() || "a team member", on });
  }
  return { ok: true, byRefund };
}
