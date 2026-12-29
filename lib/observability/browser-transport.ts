import type { makeFetchTransport } from "@sentry/nextjs";
import { isClientPage } from "@/lib/analytics/client-pages";
import { browserMayRun } from "@/lib/tracking-consent/browser-choice";

type Transport = ReturnType<typeof makeFetchTransport>;
type Envelope = Parameters<Transport["send"]>[0];

const ERRORS = ["event"];
const WITH_YES = [...ERRORS, "transaction", "span"];

// Security: asked when a record leaves, so a speed sample begun during a yes stops with a withdrawn one.
// Constraint: the library's visit records ("session") are on neither list, so they never leave.
export function sendAllowedOnly(transport: Transport): Transport {
  return {
    ...transport,
    send(envelope) {
      const allowed = browserMayRun("analytics") && !isClientPage(window.location.pathname) ? WITH_YES : ERRORS;
      const [headers, items] = envelope as [unknown, [{ type: string }, unknown][]];
      const kept = items.filter(([item]) => allowed.includes(item.type));
      return kept.length > 0 ? transport.send([headers, kept] as unknown as Envelope) : Promise.resolve({});
    },
  };
}
