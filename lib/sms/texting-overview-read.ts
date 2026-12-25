import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { readSimulatedRegistration } from "./kappa-carrier-review";
import { isSyntheticSender, onSyntheticKappa } from "./kappa-simulation";
import { readOwnSenderReading } from "./sender-approval-read";
import { isTollFreeNumber, readOwnStudioSmsSender, type SenderApproval } from "./sender-status";
import { readSharedTexting, type SharedTextingState } from "./shared-texting";
import { studioMaySendSms } from "./studio-allowlist";
import { readStudioSmsCountry } from "./studio-country";
import { readStudioSmsPauseState } from "./studio-pause";
import { resolveSenderWithinLimits, type SenderNow } from "./texting-limits";
import type { TextingDelivery, TextingFacts, TextingRoute } from "./texting-overview";
import { outboundSmsDeliveryAuthorized, outboundSmsFence } from "./twilio";
import { LEGACY_ACCOUNT, type TwilioAccount } from "./twilio-account";

function routeOf(resolution: SenderNow): TextingRoute {
  if (!resolution.ok) return { kind: resolution.reason === "no_active_sender" ? "none" : "unreadable" };
  return { kind: resolution.source === "studio" ? "own" : "shared", phone: resolution.senderE164 };
}

function deliveryFor(route: TextingRoute, account: TwilioAccount): TextingDelivery {
  if (outboundSmsDeliveryAuthorized(process.env, account)) return "live";
  if (onSyntheticKappa() && "phone" in route && isSyntheticSender(route.phone)) return "practice";
  return outboundSmsFence().allowed ? "not_connected" : "held_on_this_site";
}

const SIMULATED_APPROVAL = { Draft: "not_filed", "Needs changes": "needs_changes" } as const;

async function simulatedLocalApproval(admin: SupabaseClient, studioId: string, phone: string, recorded: SenderApproval): Promise<SenderApproval> {
  if (recorded === "approved" || recorded === "paused" || recorded === "unknown") return recorded;
  const registration = await readSimulatedRegistration(admin, studioId, phone);
  return registration === "Draft" || registration === "Needs changes" ? SIMULATED_APPROVAL[registration] : recorded;
}

// Constraint: the text sender's rule: Canada only; Hone's list approves on its own except on Kappa.
async function sharedNumberState(admin: SupabaseClient, studioId: string, country: TextingFacts["country"]): Promise<SharedTextingState> {
  if (country === "read_failed") return "unreadable";
  if (country !== "CA") return "not_canadian";
  return studioMaySendSms(studioId) && !onSyntheticKappa() ? "on" : (await readSharedTexting(admin, studioId)).state;
}

// Constraint: off is an existing Canadian studio whose owner decides; the listed studio never sees it.
export async function ownerCanTurnOnTexts(admin: SupabaseClient, studioId: string): Promise<boolean> {
  return (await sharedNumberState(admin, studioId, await readStudioSmsCountry(admin, studioId))) === "off";
}

const UNREADABLE: Omit<TextingFacts, "switches"> = {
  country: "read_failed",
  sender: "unreadable",
  approval: "unknown",
  carrierReason: null,
  shared: "unreadable",
  route: { kind: "unreadable" },
  pause: "unknown",
  limit: null,
  delivery: "not_connected",
};

export async function readTextingFacts(input: {
  session: SupabaseClient;
  admin: SupabaseClient;
  studio: { id: string } & TextingFacts["switches"];
}): Promise<TextingFacts> {
  const { session, admin, studio } = input;
  try {
    const country = await readStudioSmsCountry(admin, studio.id);
    const [shared, read, resolution, pause] = await Promise.all([
      sharedNumberState(admin, studio.id, country),
      readOwnStudioSmsSender(session, studio.id),
      resolveSenderWithinLimits(admin, studio.id),
      readStudioSmsPauseState(admin, studio.id),
    ]);
    const row = read.ok ? read.sender : null;
    const held = row && (row.status === "active" || row.status === "awaiting_verification") ? row.phone_number : null;
    const reading = await readOwnSenderReading(admin, studio.id, held);
    const simulatedLocal = onSyntheticKappa() && row?.status === "active" && isSyntheticSender(held) && !isTollFreeNumber(held);
    const route = routeOf(resolution);
    return {
      country,
      sender: read.ok ? (row ? { status: row.status, phoneNumber: row.phone_number } : null) : "unreadable",
      approval: simulatedLocal ? await simulatedLocalApproval(admin, studio.id, held, reading.approval) : reading.approval,
      carrierReason: reading.reason,
      shared,
      route,
      pause,
      limit: "limit" in resolution ? resolution.limit : null,
      delivery: deliveryFor(route, resolution.ok ? resolution.account : LEGACY_ACCOUNT),
      switches: studio,
    };
  } catch {
    return { ...UNREADABLE, switches: studio };
  }
}