export type SimulatedTextKind = "confirmation" | "reminder_24h" | "reminder_2h";
export type SimulatedDelivery = "delivered" | "undelivered" | "carrier_blocked";
export type SimulatorResult = { ok: boolean; message: string; body?: string; messageSid?: string; consentPath?: string };

export const SIMULATED_TEXT_LABELS: Record<SimulatedTextKind, string> = {
  confirmation: "Booking confirmation",
  reminder_24h: "24-hour reminder",
  reminder_2h: "2-hour reminder",
};

const SKIPPED: Record<string, string> = {
  studio_toggle_off: "This text is turned off. Turn it on under Studio > Text-message preferences.",
  client_no_consent: "This client has not agreed to texts.",
  needs_renewed_consent: "This client needs to agree to the current wording.",
  needs_fresh_consent: "This client needs to agree to the current wording.",
  stopped: "This client replied STOP.",
  phone_opted_out: "This client replied STOP.",
  client_opted_out: "This client has turned texts off.",
  destination_blocked: "A carrier blocked this number, so Hone no longer texts it from this sender.",
  not_claimed: "This text was already sent for this appointment.",
  already_delivered: "This text was already sent for this appointment.",
  no_approved_sender: "This studio has no approved number yet.",
};

export function simulatedSkipMessage(reason: string): string {
  return `Not sent. ${SKIPPED[reason] ?? `Reason: ${reason.replace(/_/g, " ")}.`}`;
}

export function twimlReply(twiml: string): string | null {
  const text = /<Message>([\s\S]*?)<\/Message>/.exec(twiml)?.[1];
  return text === undefined ? null : text.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
}
