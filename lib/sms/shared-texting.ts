import type { SupabaseClient } from "@supabase/supabase-js";
import { SMS_TERMS_UPDATED } from "./setup-consent";
import { rpcAcrossStackSignatures } from "./stack-objects";

const STATES = ["on", "off", "no_plan", "not_open", "paused", "studio_closed", "own_number", "not_canadian"] as const;
export type SharedTextingState = (typeof STATES)[number] | "not_available" | "unreadable";
// byItself: the rule in 0663 may let this studio text; the studio on Hone's list is never one of them.
export type SharedTexting = { state: SharedTextingState; byItself: boolean };

const known = <T extends string>(values: ReadonlyArray<T>, data: unknown): T | null => values.find((value) => value === data) ?? null;

// Security: the one rule for texting from the shared number, asked of the database for each text and never stored.
export async function readSharedTexting(admin: SupabaseClient, studioId: string): Promise<SharedTexting> {
  const read = await rpcAcrossStackSignatures(admin, "shared_texting_state", [{ p_studio_id: studioId }]);
  if (!read.ok) return { state: read.notApplied ? "not_available" : "unreadable", byItself: false };
  const row = Array.isArray(read.data) ? (read.data[0] as { state?: unknown; by_itself?: unknown } | undefined) : undefined;
  const state = known(STATES, row?.state);
  return state && typeof row?.by_itself === "boolean" ? { state, byItself: row.by_itself } : { state: "unreadable", byItself: false };
}

// Constraint: the owner's record is this exact wording, so any change here needs a new version.
export const TURN_ON_TEXTS = {
  version: "shared_texting_agreement_v1",
  lines: [
    "Clients who agreed to texts get booking confirmations and 24-hour reminders. Everyone else keeps getting email.",
    "Texts come from a Canadian number that Hone shares between studios. Each text names your studio.",
    "If a client replies STOP, texts from every studio on this number stop for them.",
  ],
  agreement: `By turning on texts you accept the SMS Terms, last updated ${SMS_TERMS_UPDATED}. You only text clients who agreed, and never for marketing.`,
} as const;

const TURN_ON_RESULTS = ["turned_on", "not_owner", "invalid_input", ...STATES] as const;
export type TurnOnResult = (typeof TURN_ON_RESULTS)[number] | "failed";

export async function turnOnSharedTexting(admin: SupabaseClient, input: { studioId: string; ownerUserId: string }): Promise<TurnOnResult> {
  try {
    const { data, error } = await admin.rpc("turn_on_shared_texting", {
      p_studio_id: input.studioId,
      p_owner_user_id: input.ownerUserId,
      p_version: TURN_ON_TEXTS.version,
      p_words: [...TURN_ON_TEXTS.lines, TURN_ON_TEXTS.agreement].join(" "),
    });
    return error ? "failed" : (known(TURN_ON_RESULTS, data) ?? "failed");
  } catch {
    return "failed";
  }
}
