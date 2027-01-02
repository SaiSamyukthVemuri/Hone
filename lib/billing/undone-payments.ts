import "server-only";
import { createClient } from "@/lib/supabase/server";
import { isSettlementMethod } from "@/lib/billing/settlement-types";
import type { UndonePayments } from "@/lib/billing/settlement-types";

// Constraint: before migration 0744 these columns do not exist, so nothing was undone.
const NOT_APPLIED_YET = new Set(["42703", "PGRST200", "PGRST204"]);

export async function getUndonePayments(
  studioId: string,
  appointmentId: string,
  viewerIsOwner: boolean,
): Promise<UndonePayments> {
  if (!viewerIsOwner) return { ok: true, records: [] };
  try {
    const { data, error } = await (await createClient())
      .from("appointment_settlements")
      .select("id, method, amount_cents, recorded_at, superseded_at, retire_reason, undone_by:practitioners!appointment_settlements_retired_by_same_studio_fk(display_name)")
      .eq("studio_id", studioId)
      .eq("appointment_id", appointmentId)
      .not("retired_by_practitioner_id", "is", null)
      .order("superseded_at", { ascending: false });
    if (error) return NOT_APPLIED_YET.has(error.code) ? { ok: true, records: [] } : { ok: false };
    return {
      ok: true,
      records: (data ?? []).flatMap((row) => {
        if (!isSettlementMethod(row.method)) return [];
        const by = (Array.isArray(row.undone_by) ? row.undone_by[0] : row.undone_by) as { display_name?: string | null } | null;
        return [{
          id: row.id as string,
          method: row.method,
          amountCents: row.amount_cents as number,
          recordedAt: row.recorded_at as string,
          undoneAt: row.superseded_at as string,
          undoneBy: by?.display_name ?? null,
          reason: row.retire_reason as string,
        }];
      }),
    };
  } catch {
    return { ok: false };
  }
}
