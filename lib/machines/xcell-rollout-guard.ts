import { readChartingRollout, ROLLOUT_UNAVAILABLE_MESSAGE, xcellRouteDecision } from "@/lib/rollouts/charting-rollout";
import { XCELL_PUR_PROFILE_ID } from "@/lib/machines/xcell-pur";
import type { MachineDb } from "@/lib/machines/machine-queries";

export const XCELL_ROLLOUT_OFF_MESSAGE = "That machine is not available for new treatment setups right now. Choose another machine. Nothing was saved.";
export const ROLLOUT_UNAVAILABLE_MESSAGE_SAVE = `${ROLLOUT_UNAVAILABLE_MESSAGE} Nothing was saved.`;
export const XCELL_ROLLOUT_OFF_MESSAGE_UNCERTAIN = "That machine is not available for new treatment setups right now. Choose another machine. This attempt saved nothing. If you tried before, reload the chart to check it.";
export const ROLLOUT_UNAVAILABLE_MESSAGE_UNCERTAIN = `${ROLLOUT_UNAVAILABLE_MESSAGE} This attempt saved nothing. If you tried before, reload the chart to check it.`;

export const XCELL_RECEIPT_UNKNOWN_MESSAGE = "We could not check whether an earlier attempt saved. Reload the chart to check it.";

export type XcellRolloutGuard = { ok: true } | { ok: false; error: string; reason: "off" | "unavailable" | "receipt" };

export type ReceiptLookup = () => Promise<"found" | "none" | "unknown">;

export async function guardXcellRollout(
  db: MachineDb,
  where: {
    studioId: string;
    unitProfileId: string | null;
    deviceId: string | null;
    blockId?: string | null;
    sessionId?: string | null;
    receipt?: ReceiptLookup;
    receiptUnreadable?: boolean;
  },
): Promise<XcellRolloutGuard> {
  if (where.deviceId === null || where.unitProfileId !== XCELL_PUR_PROFILE_ID) return { ok: true };
  const existing = where.blockId && where.sessionId ? await blockStoresUnit(db, where.blockId, where.sessionId, where.deviceId) : false;
  if (!existing && where.receipt) {
    const r = await where.receipt();
    if (r === "found") return { ok: true };
    if (r === "unknown") return { ok: false, error: XCELL_RECEIPT_UNKNOWN_MESSAGE, reason: "receipt" };
  }
  const rollout = existing ? "on" : await readChartingRollout(where.studioId);
  const decision = xcellRouteDecision({ existingBlockUsesXcellPur: existing, rollout });
  if (decision === "offer") return { ok: true };
  if (decision === "hide") return { ok: false, error: where.receiptUnreadable ? XCELL_ROLLOUT_OFF_MESSAGE_UNCERTAIN : XCELL_ROLLOUT_OFF_MESSAGE, reason: "off" };
  return { ok: false, error: where.receiptUnreadable ? ROLLOUT_UNAVAILABLE_MESSAGE_UNCERTAIN : ROLLOUT_UNAVAILABLE_MESSAGE_SAVE, reason: "unavailable" };
}

async function blockStoresUnit(db: MachineDb, blockId: string, sessionId: string, deviceId: string): Promise<boolean> {
  try {
    const blk = await db.from("session_blocks").select("studio_machine_id").eq("id", blockId).eq("session_id", sessionId).limit(1);
    if (blk.error || !Array.isArray(blk.data) || blk.data.length !== 1) return false;
    const unit = (blk.data[0] as { studio_machine_id?: unknown }).studio_machine_id;
    return typeof unit === "string" && unit.trim() === deviceId;
  } catch {
    return false;
  }
}

export function submissionReceiptLookup(exists: () => Promise<boolean | null>): ReceiptLookup {
  return async () => {
    try {
      const r = await exists();
      return r === null ? "unknown" : r ? "found" : "none";
    } catch {
      return "unknown";
    }
  };
}

export function createReceiptLookup(db: MachineDb, sessionId: string, key: string | null): ReceiptLookup {
  return async () => {
    if (key === null) return "none";
    try {
      const { data, error } = await db.from("treatment_area_create_claims").select("block_id").eq("session_id", sessionId).eq("idempotency_key", key).limit(1);
      if (error || !Array.isArray(data)) return "unknown";
      return data.length > 0 ? "found" : "none";
    } catch {
      return "unknown";
    }
  };
}
