import "server-only";
import { recordPractitionerNotificationAndWait } from "@/lib/notifications/practitioner-notifications";
import { onSyntheticKappa, simulateTexts, textSimulationActive } from "./kappa-simulation";
import { displayTextNumber, TEXTING_HREF } from "./texting-overview";
import type { SendSmsResult } from "./twilio";

// Constraint: on the test site a client phone that ends like this gets no text, which shows a carrier that fails.
export const FAILING_PRACTICE_PHONE = /0199$/;

// Security: only the test site practices. Everywhere else this is the send itself, unchanged.
export async function sendOrPractice(studioId: string, to: string, send: () => Promise<SendSmsResult>): Promise<SendSmsResult> {
  if (!onSyntheticKappa() || textSimulationActive()) return send();
  const { outcome, texts } = await simulateTexts(FAILING_PRACTICE_PHONE.test(to) ? "unreachable" : "accepts", send);
  for (const text of texts) {
    await recordPractitionerNotificationAndWait({
      studioId, practitionerId: null, eventType: "texting_update", title: `Practice text to ${displayTextNumber(text.to)}`, body: text.body,
      appointmentId: null, clientId: null, href: TEXTING_HREF, dedupeKey: `texting_update:practice:${text.messageSid}`,
    });
  }
  return outcome;
}
