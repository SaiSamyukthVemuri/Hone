import "server-only";

import { createClient } from "@/lib/supabase/server";
import { clientDisplayName } from "@/lib/clients/identity";
import type { ReversalAttention } from "./needs-attention-model";
import { readInChunks } from "./in-chunks";

export const REVERSAL_ROW_CAP = 200;

export type ReversalLoad = { ok: true; items: ReversalAttention[] } | { ok: false };

type ClientName = { name: string | null; preferred_name: string | null };

// Security: owner only; an undecided returned amount is never shown to staff or the client.
export async function loadReversalAttention(opts: { studioId: string; viewerIsOwner: boolean }): Promise<ReversalLoad> {
  if (!opts.viewerIsOwner) return { ok: false };
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("payment_refunds")
    .select("id, appointment_id, amount_cents, currency, requested_at")
    .eq("studio_id", opts.studioId)
    .eq("kind", "payment_reversal")
    .eq("status", "succeeded")
    .eq("legacy", false)
    .eq("reversal_decision", "payer_unknown")
    .order("requested_at", { ascending: false })
    .limit(REVERSAL_ROW_CAP + 1);
  if (error) return { ok: false };
  const rows = (data ?? []) as { id: string; appointment_id: string; amount_cents: number; currency: string; requested_at: string }[];
  if (rows.length > REVERSAL_ROW_CAP) return { ok: false };
  if (rows.length === 0) return { ok: true, items: [] };
  const appts = await readInChunks<{ id: string; client_id: string | null; clients: ClientName | ClientName[] | null }>(
    [...new Set(rows.map((r) => r.appointment_id))],
    (chunk) => supabase.from("appointments").select("id, client_id, clients(name, preferred_name)").eq("studio_id", opts.studioId).in("id", chunk),
  );
  if (!appts.ok) return { ok: false };
  const byId = new Map(appts.rows.map((a) => [a.id, a]));
  return {
    ok: true,
    items: rows.map((r) => {
      const a = byId.get(r.appointment_id);
      const c = Array.isArray(a?.clients) ? a.clients[0] : a?.clients;
      return {
        refundId: r.id,
        appointmentId: r.appointment_id,
        clientId: a?.client_id ?? `appointment:${r.appointment_id}`,
        clientName: c ? clientDisplayName(c as never) || "Client" : "Client deleted",
        at: r.requested_at,
        amountCents: r.amount_cents,
        currency: r.currency,
      };
    }),
  };
}
