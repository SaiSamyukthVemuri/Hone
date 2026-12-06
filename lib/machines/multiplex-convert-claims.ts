// Reads the conversions recorded for one visit: the create claim the keyed create wrote maps `mpx-convert-<old id>[-gN]` to the MultiPlex area it made. The table is
// readable by studio members only (0223); nothing here writes. A FAILED read says so (`ok: false`): the banner then shows nothing, never a look-alike guess.
import { convertClaimGeneration, convertClaimOldId, type ConvertClaim } from "./multiplex-convert";

type ClaimDb = {
  from(table: "treatment_area_create_claims"): {
    select(cols: string): { eq(col: string, v: string): { like(col: string, v: string): PromiseLike<{ data: unknown; error: unknown }> } };
  };
};

export async function readConvertClaims(db: unknown, sessionId: string): Promise<{ ok: boolean; claims: ConvertClaim[] }> {
  try {
    const { data, error } = await (db as ClaimDb).from("treatment_area_create_claims").select("idempotency_key, block_id").eq("session_id", sessionId).like("idempotency_key", "mpx-convert-%");
    if (error || !Array.isArray(data)) return { ok: false, claims: [] };
    const out: ConvertClaim[] = [];
    for (const r of data as Array<{ idempotency_key: string; block_id: string }>) {
      const oldId = convertClaimOldId(r.idempotency_key);
      if (oldId && r.block_id) out.push({ oldId, newId: r.block_id, generation: convertClaimGeneration(r.idempotency_key) });
    }
    return { ok: true, claims: out };
  } catch {
    return { ok: false, claims: [] };
  }
}
