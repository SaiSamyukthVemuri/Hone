import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { CANADIAN_ENROLLMENT, CANADIAN_OPENING } from "./canadian-enrollment-copy";
import type { SharedTextingState, TurnOnResult } from "./shared-texting";
import { sharedSenderPermission } from "./studio-allowlist";

type Mode = "legacy" | "controlled" | "general";
export type CanadianEnrollment = { mode: Mode; state: SharedTextingState; revision: string };
type ExpectedSwitches = Record<"confirmation" | "day" | "hours" | "waitlist", boolean>;
export type CanadianEnrollmentInput = {
  studioId: string;
  ownerUserId: string;
  revision: string;
  version: string;
  settings: ExpectedSwitches;
};

const uuid = (value: unknown): value is string =>
  typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value);
const states = ["on", "off", "no_plan", "not_open", "paused", "studio_closed", "own_number", "not_canadian"] as const;
const outcomes = [...states, "turned_on", "not_owner", "invalid_input", "changed"] as const;

function canUseMeteredRoute(studioId: string): boolean {
  if (!uuid(studioId)) return false;
  const listed = sharedSenderPermission(studioId);
  return listed === "not_listed" || listed === "unset";
}

// Security: a failed read cannot select the original enrollment flow.
export async function readCanadianEnrollment(admin: SupabaseClient, studioId: string): Promise<CanadianEnrollment | null> {
  if (!canUseMeteredRoute(studioId)) return null;
  try {
    const { data, error } = await admin.rpc("canadian_enrollment_state", { p_studio_id: studioId });
    if (error !== null || !data || typeof data !== "object" || Array.isArray(data)) return null;
    const { mode, revision } = data;
    if (data.studio_id !== studioId || !uuid(revision)) return null;
    if (mode !== "legacy" && mode !== "controlled" && mode !== "general") return null;
    const state = states.find((value) => value === data.state);
    return state ? { mode, revision, state } : null;
  } catch {
    return null;
  }
}

// Security: the action supplies the current owner's IDs after comparing them to the bound offer.
export async function enrollCanadianTexting(
  admin: SupabaseClient,
  input: CanadianEnrollmentInput,
): Promise<TurnOnResult | "changed"> {
  if (!canUseMeteredRoute(input.studioId) || !uuid(input.ownerUserId) || !uuid(input.revision)) return "invalid_input";
  const terms = [CANADIAN_ENROLLMENT, CANADIAN_OPENING].find(({ version }) => version === input.version);
  if (!terms) return "changed";
  const settings = input.settings;
  if (!settings || Object.keys(settings).length !== 4 ||
      ![settings.confirmation, settings.day, settings.hours, settings.waitlist].every(value => typeof value === "boolean")) return "invalid_input";
  try {
    const { data, error } = await admin.rpc("enroll_canadian_texting", {
      p_studio_id: input.studioId,
      p_owner_user_id: input.ownerUserId,
      p_expected_revision: input.revision,
      p_expected_settings: settings,
      p_version: terms.version,
      p_words: [...terms.lines, terms.agreement].join(" "),
    });
    if (error !== null) return "failed";
    return outcomes.find((value) => value === data) ?? "failed";
  } catch {
    return "failed";
  }
}
