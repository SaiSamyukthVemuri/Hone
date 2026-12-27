import { track } from "@vercel/analytics";
import { browserMayRun } from "@/lib/tracking-consent/browser-choice";

// Constraint: Vercel keeps early events in a queue and would send them after a later yes, so ask first.
export function trackPublicEvent(name: string): void {
  if (browserMayRun("analytics")) track(name);
}
