import { NO_CARD_ON_FILE_REASON } from "@/lib/billing/session-payment-types";

const STRIPE_SETUP = "Card payments are not set up. Finish Stripe setup in Settings.";
const AUTH_OUT_OF_DATE = "The client's card authorization is out of date. Ask them to sign the new one in their portal.";

const PLAIN: ReadonlyArray<[RegExp, (status: string) => string]> = [
  [/^Session is not linked to a confirmed appointment/, () => "This chart is not linked to an appointment. Check out from the appointment on the Dashboard or Calendar."],
  [/^Appointment is not completed \(current status: ([^)]*)\)/, (status) =>
    status === "confirmed" ? "The visit is not finished yet. Use Checkout to finish it and take payment."
      : status === "cancelled" ? "This appointment was cancelled, so there is nothing to check out."
      : status === "no_show" ? "This appointment was marked no-show, so there is nothing to check out."
      : "This appointment cannot be checked out. Open it from the Calendar to check its status."],
  [/^Session has not started yet/, () => "This visit has not started yet. Checkout opens once it starts."],
  [/^Card authorization is not signed/, () => "The client has not signed the card authorization. Ask them to sign it in their portal."],
  [/^Card authorization on file is out of date/, () => AUTH_OUT_OF_DATE],
  [/^Client must re-sign the current card authorization/, () => AUTH_OUT_OF_DATE],
  [/^Card authorization template is not configured/, () => "Card payments need a card authorization form. Set one up in Settings."],
  [/^Studio payment settings are not configured/, () => STRIPE_SETUP],
  [/^Studio is missing a Stripe connected account/, () => STRIPE_SETUP],
  [/^A session payment attempt is already prepared/, () => "A card charge is already waiting for this visit. Confirm or cancel it below."],
];

export function plainCardBlock(reasons: readonly string[]): string[] {
  const lines = reasons.map((reason) => {
    if (reason === NO_CARD_ON_FILE_REASON) return "This client has no saved card. Take cash or e-transfer, or ask them to add a card in their portal.";
    for (const [pattern, plain] of PLAIN) {
      const match = pattern.exec(reason);
      if (match) return plain(match[1] ?? "");
    }
    return reason;
  });
  return [...new Set(lines)];
}
