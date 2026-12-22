import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { readOwnSenderReading } from "./sender-approval-read";
import { readOwnStudioSmsSender } from "./sender-status";
import { readSharedNumberSetup, type SharedNumberState } from "./shared-number-setup";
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

function currentDelivery(): TextingDelivery {
  if (outboundSmsDeliveryAuthorized()) return "live";
  return outboundSmsFence().allowed ? "not_connected" : "held_on_this_site";
}

// Constraint: the text sender's rule: Canada only; Hone's list approves on its own.
async function sharedNumberState(admin: SupabaseClient, studioId: string, country: TextingFacts["country"]): Promise<SharedNumberState> {
  if (country === "read_failed") return { kind: "unreadable" };
  if (country !== "CA") return { kind: "not_requested" };
  return studioMaySendSms(studioId) ? { kind: "approved" } : readSharedNumberSetup(admin, studioId);
}

const UNREADABLE: Omit<TextingFacts, "switches"> = {
  country: "read_failed",
  sender: "unreadable",
  approval: "unknown",
  carrierReason: null,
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
    const country = await readStudioSmsCountry(admin, studio.id);
    const [shared, read, resolution, pause] = await Promise.all([
      sharedNumberState(admin, studio.id, country),
      readOwnStudioSmsSender(session, studio.id),
      resolveStudioSmsSender(admin, studio.id),
      readStudioSmsPauseState(admin, studio.id),
    ]);
    const row = read.ok ? read.sender : null;
    const held = row && (row.status === "active" || row.status === "awaiting_verification") ? row.phone_number : null;
    const reading = await readOwnSenderReading(admin, studio.id, held);
    return {
      country,
      sender: read.ok ? (row ? { status: row.status, phoneNumber: row.phone_number } : null) : "unreadable",
      approval: reading.approval,
      carrierReason: reading.reason,
      shared,
      route: routeOf(resolution),
      pause,
      delivery: currentDelivery(),
      switches: studio,
    };
  } catch {
    return { ...UNREADABLE, switches: studio };
  }
}
