import { after } from "next/server";
import "server-only";

import { createClient } from "@/lib/supabase/server";
import type { StoredDismissal } from "./attention-dismissal";

export type DismissalRead = { ok: true; rows: StoredDismissal[]; capped: boolean } | { ok: false };

export async function loadMyDismissals(studioId: string): Promise<DismissalRead> {
  try {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("list_dismissed_attention", { p_studio: studioId });
    if (error || typeof data !== "object" || data === null || (data as { ok?: unknown }).ok !== true) return { ok: false };
    const raw = (data as { rows?: unknown; capped?: unknown }).rows;
    if (!Array.isArray(raw)) return { ok: false };
    const rows: StoredDismissal[] = [];
    for (const r of raw) {
      const o = r as { item_key?: unknown; instance_token?: unknown; event_seq?: unknown };
      if (typeof o?.item_key === "string" && typeof o?.instance_token === "string") {
        rows.push({ itemKey: o.item_key, instanceToken: o.instance_token, ...(typeof o.event_seq === "number" && Number.isSafeInteger(o.event_seq) ? { eventSeq: o.event_seq } : {}) });
      }
    }
    return { ok: true, rows, capped: (data as { capped?: unknown }).capped === true };
  } catch {
    return { ok: false };
  }
}

export async function restoreResolvedDismissals(
  studioId: string,
  itemKeys: ReadonlyArray<string>,
  observed: ReadonlyArray<StoredDismissal>,
): Promise<void> {
  const calls = itemKeys.flatMap((k) => {
    const seq = observed.find((d) => d.itemKey === k)?.eventSeq;
    return typeof seq === "number" ? [{ p_studio: studioId, p_item_key: k, p_observed_seq: seq }] : [];
  });
  if (calls.length === 0) return;
  try {
    const supabase = await createClient();
    after(async () => {
      try {
        await Promise.all(calls.map((args) => supabase.rpc("restore_attention_item_if_latest", args)));
      } catch {
        // intentionally silent: nothing to report to the owner, and no raw error leaves this function
      }
    });
  } catch {
    // intentionally silent: the dismissal simply stays until the next load
  }
}
