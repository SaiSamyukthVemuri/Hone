import { describe, expect, it } from "vitest";
import { createElement } from "react";
import type { OfferedSlot, OfferPresentation } from "@/lib/waitlist/invitation-offer";

// WAIT-03 B3 — what the recipient's screen actually RENDERS.
//
// Run through react-dom/server, the house pattern, because the properties that
// matter here are about markup a phone receives: that a dead end offers no
// booking control at all, that touch targets clear the floor, and that no
// queue position or other prospect ever appears.

const { renderToStaticMarkup } = await import("react-dom/server");
const { InvitationScreen } = await import(
  "@/app/features/waitlist-invitation/InvitationScreen"
);

// The screen never sees a weekday index: it renders the description the state
// layer already resolved through B2's scope module. That is why this file
// passes `windowDescription` as a string and holds no weekday numbers at all.
const PRESENTATION: OfferPresentation = {
  studioName: "Willow Electrolysis",
  serviceName: "Consultation",
  serviceDurationMinutes: 30,
  studioTimezone: "America/Toronto",
};

const WINDOW_DESCRIPTION = "Mondays, Wednesdays, Sep 7, 2026 – Sep 11, 2026";

const SLOT2: OfferedSlot = {
  start: "2026-09-09T13:00:00.000Z",
  end: "2026-09-09T13:30:00.000Z",
  startLabel: "9:00 AM",
};

const SLOT: OfferedSlot = {
  start: "2026-09-07T13:00:00.000Z",
  end: "2026-09-07T13:30:00.000Z",
  startLabel: "9:00 AM",
};

const OFFER_STATE = {
  kind: "offer" as const,
  presentation: PRESENTATION,
  days: [{ date: "2026-09-07", dateLabel: "Mon, Sep 7", slots: [SLOT] as const }],
  windowDescription: WINDOW_DESCRIPTION,
};

const noop = () => {};

/**
 * MATCH THE ATTRIBUTE, NOT THE CLASS.
 *
 * Every control here carries `disabled:opacity-60` in its class list, so
 * `toContain("disabled")` passes whether or not the control is actually
 * disabled. One assertion in this file was written that way and would have held
 * with its `disabled={…}` prop removed; rather than fix that one, the matcher
 * is shared so the next one cannot be written loosely either.
 */
const DISABLED_ATTR = /\sdisabled(=|\s|>)/;

/** The rendered tag for a button whose visible label matches. */
function buttonWithLabel(html: string, label: string): string {
  const tags = html.match(/<button[^>]*>/g) ?? [];
  const idx = html.indexOf(label);
  const found = tags.filter((t) => {
    const at = html.indexOf(t);
    return at < idx && html.indexOf("</button>", at) > idx;
  });
  return found[found.length - 1] ?? "";
}

function render(state: Parameters<typeof InvitationScreen>[0]["state"], over = {}) {
  return renderToStaticMarkup(
    createElement(InvitationScreen, {
      state,
      selectedSlotStart: null,
      onSelectSlot: noop,
      onBook: noop,
      onDecline: noop,
      onRetry: noop,
      onRequestCode: noop,
      onSubmitCode: noop,
      ...over,
    }),
  );
}

describe("the offer screen", () => {
  const html = render({ kind: "offer", presentation: PRESENTATION, days: [{ date: "2026-09-07", dateLabel: "Mon, Sep 7", slots: [SLOT] as const }], windowDescription: WINDOW_DESCRIPTION });

  it("every control clears the 44px touch floor", () => {
    const buttons = html.match(/<button[^>]*>/g) ?? [];
    expect(buttons.length).toBeGreaterThan(0);
    for (const b of buttons) expect(b, `control below the touch floor: ${b}`).toContain("min-h-[44px]");
  });

  it("book is DISABLED until a time is chosen", () => {
    const tag = buttonWithLabel(html, "Book this time");
    expect(tag, "no Book button found to check").not.toBe("");
    expect(tag, `Book was enabled with no slot chosen: ${tag}`).toMatch(DISABLED_ATTR);
  });

  it("book becomes ENABLED once a slot is selected", () => {
    // The pair is the point: neither state alone proves the button changes.
    const chosen = render(OFFER_STATE, { selectedSlotStart: SLOT.start });
    const tag = buttonWithLabel(chosen, "Book this time");
    expect(tag).not.toBe("");
    expect(tag, `Book stayed disabled with a slot chosen: ${tag}`).not.toMatch(DISABLED_ATTR);
    expect(chosen).toContain('aria-pressed="true"');
  });

  it("NEVER shows a queue position or another prospect", () => {
    for (const forbidden of ["position", "queue", "waitlist #", "others", "ahead of you"]) {
      expect(html.toLowerCase(), `leaked: ${forbidden}`).not.toContain(forbidden);
    }
  });

});

describe("terminal states offer nothing to press", () => {
  for (const reason of [
    "expired",
    "revoked",
    "already_redeemed",
    "consumed_without_booking",
    "booking_outcome_unknown",
    "unsupported_offer",
    "admission_closed",
    "admission_unreadable",
    "declined",
  ] as const) {
    it(`${reason} renders NO booking or decline control at all`, () => {
      const html = render({ kind: "closed", reason, presentation: PRESENTATION });
      // Not a disabled button: a greyed control invites tapping and explains
      // nothing. There is simply no control.
      expect(html).not.toContain("Book this time");
      expect(html).not.toContain("I can’t make any of these");
      expect(html).not.toContain("<button");
    });
  }

  describe("admission_closed", () => {
    const html = render({ kind: "closed", reason: "admission_closed", presentation: PRESENTATION });
    it("shows no times and does not say 'try again'", () => {
      expect(html.toLowerCase()).not.toContain("try again");
      expect(html).not.toContain("Available consultation times");
    });
  });

  describe("admission_unreadable", () => {
    const html = render({ kind: "closed", reason: "admission_unreadable", presentation: PRESENTATION });
    it("uses the exact wording and asserts nothing about the studio being closed", () => {
      expect(html).toContain("This link can’t be used to book right now. Your invitation hasn’t been used. Please contact the studio.");
      expect(html.toLowerCase()).not.toContain("isn’t taking");
      expect(html.toLowerCase()).not.toContain("closed");
      expect(html.toLowerCase()).not.toContain("try again");
    });
  });

  // P2-A. An offer naming a service the booking path cannot accept.
  describe("unsupported_offer", () => {
    const html = render({
      kind: "closed",
      reason: "unsupported_offer",
      presentation: PRESENTATION,
    });

    it("still names the service the recipient was actually offered", () => {
      // No substitution: they see what the invitation said, not a service
      // silently swapped in behind it.
      expect(html).toContain(PRESENTATION.serviceName);
    });
  });
});

describe("loading, error and declined", () => {

  it("declining says what happened, with no queue detail", () => {
    const html = render({ kind: "declined" });
    expect(html).toContain("declined these times");
    expect(html.toLowerCase()).not.toContain("position");
  });
});

describe("possession shows the offer and no times", () => {
  const html = render({
    kind: "proof",
    presentation: PRESENTATION,
    windowDescription: WINDOW_DESCRIPTION,
    stage: { kind: "required" },
  });

  it("every proof control clears the touch floor", () => {
    const buttons = html.match(/<button[^>]*>/g) ?? [];
    expect(buttons.length).toBeGreaterThan(0);
    for (const b of buttons) expect(b).toContain("min-h-[44px]");
  });
});

describe("the proof code field accepts the credential B1.5c mints", () => {
  const html = render({
    kind: "proof",
    presentation: PRESENTATION,
    windowDescription: WINDOW_DESCRIPTION,
    stage: {
      kind: "sent",
      maskedContact: "s\u2022\u2022\u2022@example.com",
      expiresAt: "2026-09-07T13:00:00.000Z",
    },
  });

  it("does NOT ask for a digits-only keyboard", () => {
    // The challenge is ^[a-f0-9]{64}$ -- nearly every one contains a-f.
    expect(html).not.toContain('inputMode="numeric"');
    expect(html).toContain('inputMode="text"');
  });

});

describe("declining promises only what decline does", () => {
  it("does not claim continued list membership or future contact", () => {
    const html = render({ kind: "declined" });
    // Decline releases the entry; only a practitioner-authorised requeue puts
    // it back. Promising automatic follow-up would be untrue.
    expect(html.toLowerCase()).not.toContain("still on the studio");
    expect(html.toLowerCase()).not.toContain("be in touch");
    expect(html).toContain("Nothing is booked.");
    expect(html).toContain("please contact the studio; they can put you back on the waiting list in your original place.");
    expect(html.toLowerCase()).not.toMatch(/been (told|notified|informed)|let (them|the studio) know/);
  });
});

// ---------------------------------------------------------------------------
// REVIEW P2 — `verifying` had no branch, so it fell through to "start over".
// A recipient who had just submitted saw "Email me a code" again, enabled, and
// pressing it minted a fresh challenge that destroyed the verification in
// flight (`begin_` overwrites the challenge hash in place).
// ---------------------------------------------------------------------------
describe("verifying is busy and non-interactive", () => {
  const html = render({
    kind: "proof",
    presentation: PRESENTATION,
    windowDescription: WINDOW_DESCRIPTION,
    stage: {
      kind: "verifying",
      maskedContact: "s\u2022\u2022\u2022@example.com",
      expiresAt: "2026-09-07T13:00:00.000Z",
      submittedCode: "a1b2c3d4",
    },
  });

  it("offers NO way to request a new code while a check is running", () => {
    // The defect: a new challenge here invalidates the verification in flight.
    expect(html).not.toContain("Email me a code");
    expect(html).not.toContain("Send a new code");
  });

});

// ---------------------------------------------------------------------------
// REVIEW P2 — a booking in flight must not have its slot changed underneath it.
// Book and Decline were disabled while `pending`; the times were not.
// ---------------------------------------------------------------------------
describe("slot selection freezes while a booking is pending", () => {
  const offerState = {
    kind: "offer" as const,
    presentation: PRESENTATION,
    days: [
      { date: "2026-09-07", dateLabel: "Mon, Sep 7", slots: [SLOT] as const },
      { date: "2026-09-09", dateLabel: "Wed, Sep 9", slots: [SLOT2] as const },
    ],
    windowDescription: WINDOW_DESCRIPTION,
  };

  // MATCH THE ATTRIBUTE, NOT THE CLASS. The button carries
  // `disabled:opacity-60` in its class list, so a substring check for
  // "disabled" passes whether or not the control is actually disabled -- the
  // pending assertion below would have held with `disabled={pending}` removed.
  const DISABLED_ATTR = /\sdisabled(=|\s|>)/;

  function slotButtons(html: string): string[] {
    return html.match(/<button[^>]*aria-label="[^"]*at [^"]*"[^>]*>/g) ?? [];
  }

  it("every slot control is disabled while pending", () => {
    const buttons = slotButtons(render(offerState, { selectedSlotStart: SLOT.start, pending: true }));
    expect(buttons.length, "no slot buttons found to check").toBe(2);
    for (const b of buttons) expect(b, `slot stayed clickable: ${b}`).toMatch(DISABLED_ATTR);
  });

  it("slots stay clickable when nothing is in flight", () => {
    const buttons = slotButtons(render(offerState, { selectedSlotStart: SLOT.start, pending: false }));
    expect(buttons.length).toBe(2);
    for (const b of buttons) expect(b, `slot disabled with nothing in flight: ${b}`).not.toMatch(DISABLED_ATTR);
  });
});

// ===========================================================================
// THE PHONE FIELD — shown only where the studio has no number
// ===========================================================================
//
// Joining a waitlist makes a phone optional; booking requires one. Without this
// field an entry that joined without a number reached a Book button that could
// only ever answer "Please enter a phone number", with nowhere to enter it.

describe("the phone the booking engine requires", () => {
  const needsPhone = { ...OFFER_STATE, phoneRequired: true as const };

  it("is asked for BEFORE the attempt, not after a refusal", () => {
    const html = render(needsPhone);
    expect(html).toContain("Your phone number");
    expect(html).toContain("The studio needs a number to confirm this appointment.");
    expect(html).toContain('type="tel"');
  });

  it("GATES the Book control until a number is typed", () => {
    // An enabled button that cannot succeed is the defect being removed.
    const empty = render(needsPhone, { selectedSlotStart: SLOT.start, typedPhone: "" });
    expect(buttonWithLabel(empty, "Book this time")).toMatch(DISABLED_ATTR);

    const blank = render(needsPhone, { selectedSlotStart: SLOT.start, typedPhone: "   " });
    expect(buttonWithLabel(blank, "Book this time")).toMatch(DISABLED_ATTR);
  });

  it("RELEASES the Book control once one is", () => {
    // Non-vacuity for the gate: it is the phone doing this, not the slot.
    const typed = render(needsPhone, {
      selectedSlotStart: SLOT.start,
      typedPhone: "416 555 0000",
    });
    expect(buttonWithLabel(typed, "Book this time")).not.toMatch(DISABLED_ATTR);
  });

  it("does not gate an entry that HAS a stored number", () => {
    const html = render(OFFER_STATE, { selectedSlotStart: SLOT.start, typedPhone: "" });
    expect(buttonWithLabel(html, "Book this time")).not.toMatch(DISABLED_ATTR);
  });
});

// ---------------------------------------------------------------------------

describe("the UNKNOWN-outcome terminal state claims neither outcome", () => {
  const html = () =>
    render({ kind: "closed", reason: "booking_outcome_unknown", presentation: PRESENTATION });

  it("is covered by the closed-reason union and its copy table", () => {
    // D — EXHAUSTIVENESS. `CLOSED_COPY` is a Record over the union, so deleting
    // this entry fails the build; rendering it here proves the entry is real
    // rather than a placeholder the screen never reaches.
    const out = html();
    expect(out).toContain("couldn’t confirm your booking");
    expect(out.length).toBeGreaterThan(40);
  });

  it("does NOT say an appointment exists, and does NOT say none does", () => {
    const out = html().toLowerCase();
    // The two lies this state exists to avoid.
    expect(out).not.toContain("nothing is booked");
    expect(out).not.toContain("didn’t go through");
    expect(out).not.toContain("is already booked");
    expect(out).not.toContain("check your email for the confirmation");
  });

  it("does not send the recipient to book again", () => {
    const out = html().toLowerCase();
    for (const forbidden of [
      "book the time for you",
      "rebook",
      "try another time",
      "choose another time",
      "try again",
    ]) {
      expect(out, `must not say "${forbidden}"`).not.toContain(forbidden);
    }
    // It says the one safe next step.
    expect(out).toContain("contact the studio");
    expect(out).toContain("check");
  });

  it("is NOT the same copy as consumed-without-booking", () => {
    // Sharing copy would re-assert "nothing is booked" under a new name.
    const consumed = render({
      kind: "closed",
      reason: "consumed_without_booking",
      presentation: PRESENTATION,
    });
    expect(html()).not.toBe(consumed);
  });
});

describe("HON-7 offer: the whole window and the invitation's own close", () => {
  const base = {
    kind: "offer" as const,
    presentation: PRESENTATION,
    days: [{ date: "2026-09-07", dateLabel: "Mon, Sep 7", slots: [SLOT] as const }],
    windowDescription: WINDOW_DESCRIPTION,
  };

  it("the close time the server builds is stated in studio time, and the screen shows it verbatim", async () => {
    const { openUntil } = await import("@/lib/waitlist/invitation-offer");
    const built = openUntil("2026-09-10T19:00:00.000Z", "America/Toronto");
    expect(built.inviteOpenUntil).toBe("Thursday, September 10, 2026 at 3:00 PM EDT (America/Toronto)");
    expect(openUntil("not a date", "America/Toronto")).toEqual({});
    const html = render({ ...base, ...built });
    expect(html).toContain("Book by Thursday, September 10, 2026 at 3:00 PM EDT (America/Toronto)");
  });

  it.each([
    ["already_used", "This invitation has already been used. Check your confirmation email or contact the studio."],
    ["used_contact_studio", "This invitation has already been used. Please contact the studio about this invitation."],
  ])("the %s closure says the invitation was used and nothing about an appointment", (reason, sentence) => {
    const html = render({ kind: "closed", reason, presentation: null } as never);
    expect(html).toContain(sentence);
    expect(html).not.toMatch(/You’re booked|appointment|rebook|book again/i);
  });

});
