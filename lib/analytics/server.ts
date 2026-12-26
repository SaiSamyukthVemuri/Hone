import { randomUUID } from "node:crypto";
import { after } from "next/server";
import { getPostHogClient } from "@/lib/posthog-server";
import { currentRequestMayRun } from "@/lib/tracking-consent/server";
const PROPERTY_SHAPES: Readonly<Record<string, (value: unknown) => boolean>> = {
  is_new_session: (v) => typeof v === "boolean",
};
const ALLOWED_EVENT_PROPERTIES = new Set(Object.keys(PROPERTY_SHAPES));

const SUPPORTED_SERVER_EVENTS: ReadonlySet<string> = new Set([
  "appointment_booked",
  "client_created",
  "onboarding_wizard_completed",
  "onboarding_wizard_started",
  "payment_charge_executed",
  "payment_refunded",
  "session_started",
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

// Security: a count only. It needs the yes in the acting staff member's own request, and names nobody.
export function captureServerEvent(event: string, given?: ServerEventProperties): void {
  if (!SUPPORTED_SERVER_EVENTS.has(event)) {
    warnNameOnly({ event: "analytics_event_name_rejected" });
    return;
  }
  const properties = allowlistProperties(given, event);
  if (properties === null) return;
  const allowed = currentRequestMayRun("analytics");
  schedule(async () => {
    if (!(await allowed)) return;
    // Security: a new random id each time and no person profile, so two events cannot be linked.
    await boundedDispatch(event, (client) =>
      client.capture({ distinctId: randomUUID(), event, properties: { ...properties, $process_person_profile: false } }),
    );
  });
}
