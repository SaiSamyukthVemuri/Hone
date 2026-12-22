import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { readSharedNumberRequest } from "./shared-number-setup";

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

type Identity = { studio_id: string; sms_display_name: string; sms_help_contact: string };

// Constraint: 0576 lists nothing, so the waiting requests are found from the texting details every request writes.
export async function listWaitingSharedNumberRequests(admin: SupabaseClient): Promise<WaitingSharedNumberRequests> {
  try {
    const { data, error } = await admin
      .from("studio_sms_identities")
      .select("studio_id, sms_display_name, sms_help_contact")
      .order("sms_help_contact_confirmed_at", { ascending: false })
      .limit(STUDIOS_MAX + 1);
    if (error || !Array.isArray(data)) return { kind: "failed" };
    const identities = (data as Identity[]).slice(0, STUDIOS_MAX);
    const waiting: Omit<WaitingSharedNumberRequest, "studioName">[] = [];
    let unreadable = 0;
    for (let i = 0; i < identities.length; i += READS_AT_ONCE) {
      const batch = identities.slice(i, i + READS_AT_ONCE);
      const records = await Promise.all(batch.map((identity) => readSharedNumberRequest(admin, identity.studio_id)));
      for (const [j, { state, requestId }] of records.entries()) {
        if (state.kind === "not_available") return { kind: "not_available" };
        if (state.kind === "unreadable") unreadable += 1;
        if (state.kind !== "awaiting_approval" || !requestId) continue;
        const { studio_id, sms_display_name, sms_help_contact } = batch[j]!;
        waiting.push({ requestId, studioId: studio_id, textName: sms_display_name, supportContact: sms_help_contact, requestedAt: state.requestedAt });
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
    return { kind: "ok", requests, unreadable, truncated: data.length > STUDIOS_MAX };
  } catch {
    return { kind: "failed" };
  }
}
