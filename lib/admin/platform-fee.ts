import "server-only";
import type { createAdminClient } from "@/lib/supabase/admin-server";
import { platformFeeNotInstalled, platformFeeOn } from "@/lib/billing/platform-fee";

export type FeeExemptionEntry = { id: string; exempt: boolean; reason: string; actor: string; recordedAt: string };
export type FeeTotals = { currency: string; payments: number; feeCents: number; returnedCents: number; returnedForDisputesCents: number; uncheckedPayments: number; uncheckedFeeCents: number };
// Constraint: "not_charged" is a studio whose fee is on while Hone's own switch is off.
export type StudioFeeState = { kind: "not_set_up" } | { kind: "waiting" | "not_charged" | "on"; bps: number };
export type StudioPlatformFee =
  // Constraint: a failed read is never shown as "not exempt" or as zero.
  | { state: "not_installed" }
  | { state: "unreadable" }
  | { state: "ok"; exemption: FeeExemptionEntry | null; history: FeeExemptionEntry[]; fee: StudioFeeState; totals: FeeTotals[] };

// Security: the caller has checked the platform admin. Totals only, never a client's payment.
export async function loadStudioPlatformFee(admin: ReturnType<typeof createAdminClient>, studioId: string): Promise<StudioPlatformFee> {
  try {
    const [entries, setting, totals] = await Promise.all([
      admin.from("studio_platform_fee_exemptions").select("id, exempt, reason, actor, recorded_at").eq("studio_id", studioId).order("position", { ascending: false }),
      admin.from("studio_platform_fee_settings").select("enabled, fee_bps").eq("studio_id", studioId).maybeSingle(),
      admin.rpc("platform_fee_totals", { p_studio_id: studioId }),
    ]);
    if ([entries, setting, totals].some((read) => platformFeeNotInstalled(read.error))) return { state: "not_installed" };
    if (entries.error || setting.error || totals.error || !entries.data || !totals.data) return { state: "unreadable" };
    const history = entries.data.map((e) => ({ id: String(e.id), exempt: e.exempt === true, reason: String(e.reason), actor: String(e.actor), recordedAt: String(e.recorded_at) }));
    return {
      state: "ok",
      exemption: history[0]?.exempt ? history[0] : null,
      history,
      fee: !setting.data ? { kind: "not_set_up" } : { kind: setting.data.enabled !== true ? "waiting" : platformFeeOn() ? "on" : "not_charged", bps: Number(setting.data.fee_bps) },
      totals: (totals.data as Array<Record<string, unknown>>).map((t) => ({
        currency: String(t.currency), payments: Number(t.payments), feeCents: Number(t.fee_cents), returnedCents: Number(t.returned_cents), returnedForDisputesCents: Number(t.returned_for_disputes_cents),
        uncheckedPayments: Number(t.unchecked_payments), uncheckedFeeCents: Number(t.unchecked_fee_cents),
      })),
    };
  } catch {
    return { state: "unreadable" };
  }
}
