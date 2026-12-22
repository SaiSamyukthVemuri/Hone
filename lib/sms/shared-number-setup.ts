import type { SupabaseClient } from "@supabase/supabase-js";

export const SHARED_NUMBER_CONSENT_WORDING = {
  sharedNumber:
    "My studio's texts leave from Hone's shared Canadian number, which other studios also use, and each text names my studio. They go to Canadian mobile numbers only. When a client replies STOP, texts from every studio on this number stop for that client. Hone reviews my request before any text is sent, and sends no test text.",
  clientsOptIn:
    "My studio is the sender of these texts. Hone sends them only to clients who agreed to them with my studio (on my booking form, on my waitlist form, or in a record I make of consent given outside Hone), only for appointments and waitlist, and never marketing. Hone stops them when a client replies STOP.",
} as const;

export type SharedNumberState =
  | { kind: "not_requested" }
  | { kind: "awaiting_approval"; requestedAt: string }
  | { kind: "declined"; reason: string | null }
  | { kind: "approved" }
  | { kind: "unreadable" };

export async function readSharedNumberSetup(_admin: SupabaseClient, _studioId: string): Promise<SharedNumberState> {
  return { kind: "unreadable" };
}
