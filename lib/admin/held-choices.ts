export const HELD_CHOICES = {
  link: { label: "Link it to a studio", hint: "The plan then pays for that studio." },
  new: { label: "Open a new studio", hint: "The buyer becomes its owner. Choose this only if they asked for one." },
  release: { label: "Close it, the money was given back", hint: "First cancel the subscription and refund every payment in Stripe. Hone checks both and refunds nothing itself." },
} as const;
export type HeldChoice = keyof typeof HELD_CHOICES;
export const isHeldChoice = (value: unknown): value is HeldChoice => typeof value === "string" && Object.hasOwn(HELD_CHOICES, value);
export const HELD_REASON_MAX = 200;

export type HeldAnswer =
  | { status: "linked" | "opened" | "released" | "recorded"; recorded: boolean }
  | { status: "refused" | "gone" | "not_found_at_stripe" | "already_canceled" | "still_running" | "not_given_back" | "unread" | "no_key" | "invalid" };

const SAID: Record<HeldAnswer["status"], string> = {
  linked: "Linked. The plan now pays for this studio.",
  opened: "A new studio is open for the buyer.",
  released: "Closed. It opened no studio.",
  recorded: "Recorded.",
  refused: "Hone refused this and changed nothing. The studio may already have a plan, or its team, country or owner does not fit this payment.",
  gone: "This payment is no longer on hold. Reload the page.",
  not_found_at_stripe: "Stripe does not show one matching subscription for this payment. Nothing was changed.",
  already_canceled: "This subscription is already canceled in Stripe. Refund every payment there, then close it here.",
  still_running: "The subscription still runs in Stripe. Cancel it there first. Nothing was changed.",
  not_given_back: "Stripe does not show every payment as refunded in full. Nothing was changed.",
  unread: "Hone or Stripe did not answer. Reload the page to see if it is still on hold.",
  no_key: "Hone has no Stripe key for its subscriptions here, so this cannot be settled.",
  invalid: "Choose what to do and write down why, in 200 characters at most.",
};
export const needsRecording = (answer: HeldAnswer) => "recorded" in answer && !answer.recorded;
export function heldAnswerText(answer: HeldAnswer): string {
  if (!needsRecording(answer)) return SAID[answer.status];
  const rest = "Hone could not record yet if the subscription was canceled in Stripe. Try that part again.";
  return answer.status === "recorded" ? rest : `${SAID[answer.status]} ${rest}`;
}
