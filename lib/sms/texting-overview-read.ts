import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { readSimulatedRegistration } from "./kappa-carrier-review";
import { isSyntheticSender, onSyntheticKappa } from "./kappa-simulation";
import { readOwnSenderReading } from "./sender-approval-read";
import { pickerProviderKind } from "./sender-picker";
import { isTollFreeNumber, readOwnStudioSmsSender, type SenderApproval } from "./sender-status";
import { readSharedNumberSetup } from "./shared-number-setup";
import { studioMaySendSms } from "./studio-allowlist";
import { readStudioSmsCountry } from "./studio-country";
import { readStudioSmsPauseState } from "./studio-pause";
import { resolveStudioSmsSender, type StudioSenderResolution } from "./studio-sender";
import type { TextingDelivery, TextingFacts, TextingRoute } from "./texting-overview";
import { outboundSmsDeliveryAuthorized, outboundSmsFence } from "./twilio";

function routeOf(resolution: StudioSenderResolution): TextingRoute {
  if (!resolution.ok) return { kind: resolution.reason === "no_active_sender" ? "none" : "unreadable" };
  return { kind: resolution.source === "studio" ? "own" : "shared", phone: resolution.senderE164 };
}

function deliveryFor(route: TextingRoute): TextingDelivery {
  if (outboundSmsDeliveryAuthorized()) return "live";
  if (onSyntheticKappa() && "phone" in route && isSyntheticSender(route.phone)) return "practice";
  return outboundSmsFence().allowed ? "not_connected" : "held_on_this_site";
}

const SIMULATED_APPROVAL = { Draft: "not_filed", "Needs changes": "needs_changes" } as const;

async function simulatedLocalApproval(admin: SupabaseClient, studioId: string, phone: string, recorded: SenderApproval): Promise<SenderApproval> {
  if (recorded === "approved" || recorded === "paused" || recorded === "unknown") return recorded;
  const registration = await readSimulatedRegistration(admin, studioId, phone);
  return registration === "Draft" || registration === "Needs changes" ? SIMULATED_APPROVAL[registration] : recorded;
}

const UNREADABLE: Omit<TextingFacts, "switches"> = {
  country: "read_failed",
  sender: "unreadable",
  approval: "unknown",
  registrationForm: false,
  shared: { kind: "unreadable" },
  route: { kind: "unreadable" },
  pause: "unknown",
  delivery: "not_connected",
};

export async function readTextingFacts(input: {
  session: SupabaseClient;
  admin: SupabaseClient;
  studio: { id: string } & TextingFacts["switches"];
}): Promise<TextingFacts> {
  const { session, admin, studio } = input;
  try {
    const [shared, read, resolution, pause, country] = await Promise.all([
      // Constraint: Hone's list approves on its own; a request on a listed studio never lowers it.
      studioMaySendSms(studio.id) ? { kind: "approved" as const } : readSharedNumberSetup(admin, studio.id),
      readOwnStudioSmsSender(session, studio.id),
      resolveStudioSmsSender(admin, studio.id),
      readStudioSmsPauseState(admin, studio.id),
      readStudioSmsCountry(admin, studio.id),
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
      registrationForm: simulatedLocal || (isTollFreeNumber(held) && pickerProviderKind(process.env) !== null),
      shared,
      route,
      pause,
      delivery: deliveryFor(route),
      switches: studio,
    };
  } catch {
    return { ...UNREADABLE, switches: studio };
  }
}
