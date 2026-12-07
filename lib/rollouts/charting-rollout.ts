import "server-only";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { recordOpsAlert } from "@/lib/ops/alerts";

export const CHARTING_ROLLOUT_KEY = "charting_new_view_xcell";
export type RolloutRead = "on" | "off" | "error";

type Rpc = (fn: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: { message?: string } | null }>;
export type RolloutDeps = { rpc?: Rpc; alert?: (message: string) => void; now?: () => number };

const ALERT_EVERY_MS = 5 * 60 * 1000;
let lastAlertAt = 0;

function defaultAlert(message: string): void {
  void recordOpsAlert({ severity: "warning", event: "platform_rollout_read_failed", message, safeDetails: { rollout: CHARTING_ROLLOUT_KEY } }).catch(() => undefined);
}

export async function readChartingRollout(studioId: string | null | undefined, deps: RolloutDeps = {}): Promise<RolloutRead> {
  if (typeof studioId !== "string" || studioId.length === 0) return "off";
  const now = deps.now ?? Date.now;
  const alert = deps.alert ?? defaultAlert;
  try {
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-assertion -- the structural client cast keeps tsc from TS2589 (instantiation excessively deep)
    const rpc: Rpc = deps.rpc ?? ((fn, args) => createAdminClient().rpc(fn, args) as unknown as ReturnType<Rpc>);
    const { data, error } = await rpc("platform_rollout_enabled_for", { p_key: CHARTING_ROLLOUT_KEY, p_studio: studioId });
    if (error || typeof data !== "boolean") throw new Error(error?.message ? "rollout read failed" : "rollout read returned an unexpected value");
    return data ? "on" : "off";
  } catch {
    const t = now();
    if (t - lastAlertAt >= ALERT_EVERY_MS) {
      lastAlertAt = t;
      alert("The platform rollout could not be read; New view and the xCell offer are hidden until it can.");
    }
    return "error";
  }
}

export async function chartingRolloutFor(studioId: string | null | undefined, deps: RolloutDeps = {}): Promise<boolean> {
  return (await readChartingRollout(studioId, deps)) === "on";
}

export function resetRolloutAlertWindowForTests(): void {
  lastAlertAt = 0;
}

export function xcellRouteDecision(o: { existingBlockUsesXcellPur: boolean; rollout: RolloutRead }): "offer" | "hide" | "refuse" {
  if (o.existingBlockUsesXcellPur) return "offer";
  if (o.rollout === "on") return "offer";
  if (o.rollout === "off") return "hide";
  return "refuse";
}

export const ROLLOUT_UNAVAILABLE_MESSAGE = "We could not check whether this is available right now. Please try again in a moment.";
