import { after } from "next/server";
import { getPostHogClient } from "@/lib/posthog-server";
import { KNOWN_MODALITIES } from "@/lib/types/database";
import { isSetupStepKey, SETUP_STEP_KEYS } from "@/lib/onboarding/setup-guide";
import {
  resolveDistinctId,
  validateRole,
  type AnalyticsActor,
} from "@/lib/analytics/ids";

const UUID_VALUE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PROPERTY_SHAPES: Readonly<Record<string, (value: unknown) => boolean>> = {
  studio_id: (v) => typeof v === "string" && UUID_VALUE.test(v),
  modality: (v) => typeof v === "string" && KNOWN_MODALITIES.some((m) => m.value === v),
  is_new_session: (v) => typeof v === "boolean",
  source: (v) => v === "practitioner_ui" || v === "public_booking",
  provider: (v) => v === "magic_link",
  livemode: (v) => typeof v === "boolean",
  setup_step: (v) => isSetupStepKey(v),
  setup_steps_done: (v) => Number.isInteger(v) && Number(v) >= 0 && Number(v) <= SETUP_STEP_KEYS.length,
};
const ALLOWED_EVENT_PROPERTIES = new Set(Object.keys(PROPERTY_SHAPES));

const SUPPORTED_SERVER_EVENTS: ReadonlySet<string> = new Set([
  "appointment_booked",
  "card_on_file_saved",
  "client_created",
  "onboarding_wizard_completed",
  "onboarding_wizard_started",
  "payment_charge_executed",
  "payment_refunded",
  "public_appointment_booked",
  "session_started",
  "setup_guide_completed",
  "setup_step_opened",
  "stripe_account_connected",
  "studio_created",
  "user_signed_in",
]);

const DISPATCH_TIMEOUT_MS = 2000;

type ServerEventProperties = Record<
  string,
  string | number | boolean | null | undefined
>;

function warnNameOnly(fields: Record<string, string | undefined>): void {
  console.warn(JSON.stringify(fields));
}

function allowlistProperties(
  properties: ServerEventProperties | undefined,
  event: string,
): Record<string, string | number | boolean | null> | null {
  const out: Record<string, string | number | boolean | null> = {};
  for (const [key, value] of Object.entries(properties ?? {})) {
    if (value === undefined) continue;
    if (ALLOWED_EVENT_PROPERTIES.has(key)) {
      if (!PROPERTY_SHAPES[key]!(value)) {
        warnNameOnly({ event: "analytics_property_value_rejected", analyticsEvent: event, property: key });
        return null;
      }
      out[key] = value;
    } else {
      warnNameOnly({
        event: "analytics_property_dropped",
        analyticsEvent: event,
        property: key,
      });
    }
  }
  return out;
}

async function boundedDispatch(
  label: string,
  send: (client: ReturnType<typeof getPostHogClient>) => void,
): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const client = getPostHogClient();
    send(client);
    await Promise.race([
      client.flush().catch((err: unknown) => {
        warnNameOnly({
          event: "analytics_dispatch_failed",
          analyticsEvent: label,
          reason: err instanceof Error ? err.name : "unknown",
        });
      }),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, DISPATCH_TIMEOUT_MS);
      }),
    ]);
  } catch (err) {
    warnNameOnly({
      event: "analytics_dispatch_failed",
      analyticsEvent: label,
      reason: err instanceof Error ? err.name : "unknown",
    });
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function schedule(work: () => Promise<void>): void {
  const task = new Promise<void>((resolve) => setTimeout(resolve, 0))
    .then(work)
    .catch(() => {
    });
  try {
    after(task);
  } catch {
  }
}

export function captureServerEvent(args: {
  actor: AnalyticsActor;
  event: string;
  properties?: ServerEventProperties;
}): void {
  if (!SUPPORTED_SERVER_EVENTS.has(args.event)) {
    warnNameOnly({ event: "analytics_event_name_rejected" });
    return;
  }
  const properties = allowlistProperties(args.properties, args.event);
  if (properties === null) return;
  schedule(async () => {
    const distinctId = resolveDistinctId(args.actor);
    if (distinctId === null) {
      warnNameOnly({
        event: "analytics_actor_rejected",
        actorKind: args.actor.kind,
        analyticsEvent: args.event,
      });
      return;
    }
    await boundedDispatch(args.event, (client) =>
      client.capture({ distinctId, event: args.event, properties }),
    );
  });
}

export function identifyServerUser(args: { id: string; role?: string }): void {
  schedule(async () => {
    const distinctId = resolveDistinctId({ kind: "user", id: args.id });
    if (distinctId === null) {
      warnNameOnly({
        event: "analytics_actor_rejected",
        actorKind: "user",
        analyticsEvent: "$identify",
      });
      return;
    }
    const role = validateRole(args.role);
    await boundedDispatch("$identify", (client) =>
      client.identify({
        distinctId,
        ...(role ? { properties: { role } } : {}),
      }),
    );
  });
}
