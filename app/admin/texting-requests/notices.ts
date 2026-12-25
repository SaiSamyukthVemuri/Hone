export const DECISION_NOTICES = {
  approved: { ok: true, text: "Approved. The studio can text from the shared number, and its owner has a notice." },
  approved_not_sending: { ok: false, text: "Approved, but the studio can't text yet and its owner was not told. Check the shared number's settings." },
  declined: { ok: true, text: "Declined. The owner has a notice and sees your reason." },
  declined_closed: { ok: true, text: "Declined. The owner gets no message, because texts aren't available for further Canadian studios yet." },
  already_decided: { ok: false, text: "This request was already answered the other way. Nothing changed." },
  changed: { ok: false, text: "This request changed. Check the list and try again." },
  not_found: { ok: false, text: "This request no longer exists. Nothing changed." },
  not_canadian: { ok: false, text: "The studio's country isn't Canada, so it can't use the shared number. Nothing changed." },
  paused: { ok: false, text: "Not approved. Texting is paused for this studio, or the pause couldn't be checked. Unpause it, then approve." },
  no_shared_number: { ok: false, text: "Not approved. The only shared number belongs to a studio that already texts, and a STOP from another studio's client would stop its texts too. Nothing changed." },
  invalid_input: { ok: false, text: "Write a reason of 3 to 200 characters on one line. Nothing changed." },
  not_available: { ok: false, text: "Shared number requests aren't available yet (migration pending)." },
  not_read: { ok: false, text: "The request couldn't be read. Nothing changed. Try again." },
  failed: { ok: false, text: "The answer may not have been saved. Check the list before you try again." },
} as const;

export type DecisionNotice = keyof typeof DECISION_NOTICES;

export const decisionNotice = (code: string | undefined) => (code && Object.hasOwn(DECISION_NOTICES, code) ? DECISION_NOTICES[code as DecisionNotice] : null);
