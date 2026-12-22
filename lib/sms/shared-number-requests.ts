import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { readSharedNumberRequest } from "./shared-number-setup";
import { listStudioSmsIdentities } from "./sms-identity";

const STUDIOS_MAX = 300;
const READS_AT_ONCE = 10;

export type WaitingSharedNumberRequest = {
  requestId: string;
  studioId: string;
  studioName: string;
  textName: string;
  supportContact: string;
  requestedAt: string;
};

export type WaitingSharedNumberRequests =
  | { kind: "not_available" }
  | { kind: "failed" }
  | { kind: "ok"; requests: WaitingSharedNumberRequest[]; unreadable: number; truncated: boolean };

// Constraint: 0576 lists nothing, so the waiting requests are found from the texting details every request writes.
export async function listWaitingSharedNumberRequests(admin: SupabaseClient): Promise<WaitingSharedNumberRequests> {
  try {
    const found = await listStudioSmsIdentities(admin, STUDIOS_MAX + 1);
    if (!found) return { kind: "failed" };
    const identities = found.slice(0, STUDIOS_MAX);
    const waiting: Omit<WaitingSharedNumberRequest, "studioName">[] = [];
    let unreadable = 0;
    for (let i = 0; i < identities.length; i += READS_AT_ONCE) {
      const batch = identities.slice(i, i + READS_AT_ONCE);
      const records = await Promise.all(batch.map((identity) => readSharedNumberRequest(admin, identity.studioId)));
      for (const [j, { state, requestId }] of records.entries()) {
        if (state.kind === "not_available") return { kind: "not_available" };
        if (state.kind === "unreadable") unreadable += 1;
        if (state.kind !== "awaiting_approval" || !requestId) continue;
        const { studioId, displayName, helpContact } = batch[j]!;
        waiting.push({ requestId, studioId, textName: displayName, supportContact: helpContact, requestedAt: state.requestedAt });
      }
    }
    const names = new Map<string, string>();
    if (waiting.length > 0) {
      const studios = await admin.from("studios").select("id, name").in("id", waiting.map((r) => r.studioId));
      if (studios.error || !Array.isArray(studios.data)) return { kind: "failed" };
      for (const studio of studios.data as { id: string; name: string }[]) names.set(studio.id, studio.name);
    }
    const requests = waiting
      .map((r) => ({ ...r, studioName: names.get(r.studioId) ?? "Unnamed studio" }))
      .sort((a, b) => a.requestedAt.localeCompare(b.requestedAt));
    return { kind: "ok", requests, unreadable, truncated: found.length > STUDIOS_MAX };
  } catch {
    return { kind: "failed" };
  }
}
