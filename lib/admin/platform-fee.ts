import "server-only";
import { fetchAllRows } from "@/lib/export/paginate";
import type { createAdminClient } from "@/lib/supabase/admin-server";
import { platformFeeNotInstalled, platformFeeOn } from "@/lib/billing/platform-fee";
import type { ClientFee } from "@/lib/commercial/statement";

export type FeeExemptionEntry = { id: string; exempt: boolean; reason: string; actor: string; recordedAt: string };
export type FeeTotals = { currency: string; payments: number; feeCents: number; returnedCents: number; returnedForDisputesCents: number; uncheckedPayments: number; uncheckedFeeCents: number };
// Constraint: "not_charged" is a studio whose fee is on while Hone's own switch is off.
export type StudioFeeState = { kind: "not_set_up" } | { kind: "waiting" | "not_charged" | "on"; bps: number };
export type StudioPlatformFee =
  // Constraint: a failed read is never shown as "not exempt" or as zero.
  | { state: "not_installed" }
  | { state: "unreadable" }
  | { state: "ok"; exemption: FeeExemptionEntry | null; history: FeeExemptionEntry[]; fee: StudioFeeState; totals: FeeTotals[] };

export type ExemptStudio = { studioId: string; name: string; reason: string; actor: string; since: string };
export type ExemptStudios = { state: "not_installed" } | { state: "unreadable" } | { state: "ok"; studios: ExemptStudio[] };
type ExemptionRow = { id: string; exempt: boolean; reason: string; actor: string; recorded_at: string; studio_id: string; studios: { name: string } | null };

// Security: the caller has checked the platform admin.
export async function loadExemptStudios(admin: ReturnType<typeof createAdminClient>): Promise<ExemptStudios> {
  let missing = false;
  const { data } = await fetchAllRows<ExemptionRow>(async (from, to) => {
    const page = await admin.from("studio_platform_fee_exemptions").select<string, ExemptionRow>("id, exempt, reason, actor, recorded_at, studio_id, studios(name)").order("position").range(from, to);
    missing ||= platformFeeNotInstalled(page.error);
    return page;
  }, { rowKey: (row) => row.id });
  if (missing) return { state: "not_installed" };
  if (!data) return { state: "unreadable" };
  const newest = new Map(data.map((row) => [row.studio_id, row]));
  return {
    state: "ok",
    studios: [...newest.values()].filter((row) => row.exempt)
      .map((row) => ({ studioId: row.studio_id, name: row.studios?.name ?? "Name unknown", reason: row.reason, actor: row.actor, since: row.recorded_at }))
      .sort((a, b) => a.name.localeCompare(b.name)),
  };
}

// Security: the caller has checked the platform admin.
// Constraint: null means not readable. An offer keeps its words for good, so it is then not made.
export async function readStudioClientFee(admin: ReturnType<typeof createAdminClient>, studioId: string): Promise<ClientFee | null> {
  try {
    const [exemption, setting] = await Promise.all([
      admin.from("studio_platform_fee_exemptions").select("exempt").eq("studio_id", studioId).order("position", { ascending: false }).limit(1).maybeSingle(),
      admin.from("studio_platform_fee_settings").select("enabled").eq("studio_id", studioId).maybeSingle(),
    ]);
    if (platformFeeNotInstalled(exemption.error) || platformFeeNotInstalled(setting.error)) return "after_acceptance";
    if (exemption.error || setting.error) return null;
    if (exemption.data?.exempt === true) return "exempt";
    return setting.data?.enabled === true && platformFeeOn() ? "running" : "after_acceptance";
  } catch {
    return null;
  }
}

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
