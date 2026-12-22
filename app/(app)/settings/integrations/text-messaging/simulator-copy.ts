export type SimulatedTextKind = "confirmation" | "reminder_24h" | "reminder_2h";
export type SimulatedDelivery = "delivered" | "undelivered" | "carrier_blocked";
export type SimulatorResult = { ok: boolean; message: string; body?: string; note?: string; receipt?: string; consentPath?: string };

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
  destination_blocked: "Hone does not text this client from this number: a carrier blocked it, or it is a US number and the studio texts from a Canadian one.",
  not_claimed: "This text was already sent for this appointment, or it has used its three attempts.",
  already_delivered: "This text was already sent for this appointment.",
  no_approved_sender: "This studio has no approved number yet.",
  waitlist_texts_off: "Waitlist texts are turned off. Turn them on in your waitlist settings.",
  waitlist_no_consent: "This person did not agree to texts.",
  quiet_hours: "Waitlist texts go between 8 am and 9 pm studio time.",
  reminder_choice_off: "This client turned this reminder text off.",
};

export const SIMULATOR_CANCELLATION_NOTE =
  "Hone never texts about a cancellation, or when you move an appointment; those go by email. A client who moves their own appointment gets a new booking confirmation.";

export const SIMULATED_REGISTRATION_COPY = {
  Draft: { tone: "working", label: "Setup in progress", instruction: "Submit the simulated registration below to continue.", headline: "Registration not submitted yet", detail: "The number is connected. It can send texts once its registration is approved." },
  "Needs changes": { tone: "attention", label: "Rejected", instruction: "Resubmit the simulated registration below.", headline: "The simulated carrier rejected this registration", detail: "The number is still connected. It can send texts once its registration is approved." },
} as const;

export function simulatedSkipMessage(reason: string): string {
  return `Not sent. ${SKIPPED[reason] ?? `Reason: ${reason.replace(/_/g, " ")}.`}`;
}

export function twimlReply(twiml: string): string | null {
  const text = /<Message>([\s\S]*?)<\/Message>/.exec(twiml)?.[1];
  return text === undefined ? null : text.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
}
