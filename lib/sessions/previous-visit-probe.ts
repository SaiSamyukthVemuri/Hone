import { findProbeOptionByKey } from "@/lib/probes";
import { isCurrentStock, matchesNonCurrentProbeLot, type ProbeLotOption } from "@/lib/record-keeping/probe-lot-inventory";
import type { PointOfCareBlock } from "./point-of-care-memory";

export type PreviousVisitProbe = {
  key: string;
  label: string;
  lot: string;
  inventoryId: string | null;
};

// The prior visit loader supplies blocks in treatment order. Use the last
// recorded probe and its own lot snapshot, including its original provenance.
export function previousVisitProbe(
  blocks: readonly PointOfCareBlock[],
  inventory: readonly ProbeLotOption[],
): PreviousVisitProbe | null {
  const source = [...blocks].reverse().find(b => b.probe_key || b.probe_label || b.probe_type || b.probe_lot_number);
  const probe = findProbeOptionByKey(source?.probe_key);
  const lot = source?.probe_lot_number?.trim();
  if (!probe || !lot || !source?.probe_lot_confirmed) return null;

  const inventoryId = source.probe_inventory_item_id ?? null;
  if (!inventoryId && matchesNonCurrentProbeLot(inventory, probe.key, lot)) return null;
  if (inventoryId && !inventory.some(item =>
    item.id === inventoryId && item.probeKey === probe.key && item.lotNumber === lot && isCurrentStock(item),
  )) return null;

  return { key: probe.key, label: probe.displayLabel, lot, inventoryId };
}
