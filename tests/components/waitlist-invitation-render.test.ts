import { describe, expect, it } from "vitest";
import { createElement } from "react";
import type { OfferedSlot, OfferPresentation } from "@/lib/waitlist/invitation-offer";
const { renderToStaticMarkup } = await import("react-dom/server");
const { InvitationScreen } = await import(
  "@/app/features/waitlist-invitation/InvitationScreen"
);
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
const DISABLED_ATTR = /\sdisabled(=|\s|>)/;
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
type State = Parameters<typeof InvitationScreen>[0]["state"];
const closed = (reason: string) => ({ kind: "closed", reason, presentation: PRESENTATION }) as State;
const proof = (stage: Record<string, unknown>) =>
  ({ kind: "proof", presentation: PRESENTATION, windowDescription: WINDOW_DESCRIPTION, stage }) as State;
const SENT = { maskedContact: "s\u2022\u2022\u2022@example.com", expiresAt: "2026-09-07T13:00:00.000Z" };
const TWO_DAYS = {
  ...OFFER_STATE,
  days: [
    { date: "2026-09-07", dateLabel: "Mon, Sep 7", slots: [SLOT] as const },
    { date: "2026-09-09", dateLabel: "Wed, Sep 9", slots: [SLOT2] as const },
  ],
};
const NEEDS_PHONE = { ...OFFER_STATE, phoneRequired: true as const };
describe("each state says what it should and nothing it must not", () => {
  it.each([
    ["the offer, with its horizon, service, studio, slot and both actions in a single column", OFFER_STATE, [
      "Available consultation times", "Mondays, Wednesdays, Sep 7, 2026", "Consultation", "Willow Electrolysis",
      "30 minutes", "9:00 AM", "Book this time", "I can’t make any of these", "max-w-md",
    ], ["position", "queue", "waitlist #", "others", "ahead of you", "md:grid-cols-2", "Your phone number", 'type="tel"', "Nothing is open on:", 'data-testid="booking-notice"']],
    ["an empty window, which explains and offers a retry and a decline", { ...OFFER_STATE, days: [] }, ["Nothing is open", "Check again", "I can’t make any of these"], ["Book this time"]],
    ["expired", closed("expired"), ["has expired"], []],
    ["revoked, without blaming the recipient", closed("revoked"), ["no longer available"], []],
    ["admission_closed", closed("admission_closed"), [
      "isn’t taking new-client bookings right now", "contact the studio", "hasn’t been used",
    ], ["try again", "Available consultation times"]],
    ["admission_unreadable, asserting nothing about the studio being closed", closed("admission_unreadable"), [
      "This link can’t be used to book right now. Your invitation hasn’t been used. Please contact the studio.",
    ], ["isn’t taking", "closed", "try again"]],
    ["unsupported_offer, naming the service and making no withdrawal claim", closed("unsupported_offer"), [
      "can’t be booked online", "contact the studio", PRESENTATION.serviceName,
    ], ["withdrawn", "Check again", "Try again"]],
    ["loading, announced to assistive tech", { kind: "loading" }, ['aria-busy="true"', "Loading your invitation"], []],
    ["a retryable error, as an alert", { kind: "error", retryable: true }, ["Try again", 'role="alert"'], []],
    ["a terminal error", { kind: "error", retryable: false }, ["no longer valid"], ["Try again"]],
    ["declined, promising only what decline does", { kind: "declined" }, [
      "declined these times", "Nothing is booked.", "please contact the studio; they can put you back on the waiting list in your original place.",
    ], ["position", "still on the studio", "be in touch"]],
    ["possession: what was offered, no times, identity first", proof({ kind: "required" }), [
      "Consultation", "Available consultation times", "Mondays, Wednesdays", "Email me a code",
    ], ["9:00 AM", "Book this time"]],
    ["a sent code: contact MASKED, a text code field without autocorrect", proof({ kind: "sent", ...SENT }), [
      "@example.com", "one-time-code", 'inputMode="text"', 'autoCapitalize="none"', 'autoCorrect="off"',
    ], ["someone@example.com", 'inputMode="numeric"']],
    ["a wrong code, keeping the recipient on the code screen", proof({ kind: "failed", reason: "wrong_challenge", ...SENT }), [
      "didn\u2019t match", "Send a new code", "Confirm it\u2019s you",
    ], []],
    ["a terminal proof outcome", proof({ kind: "unavailable", retryable: false }), ["no longer available"], ["Confirm it\u2019s you", "Send a new code", "Try again"]],
    ["verifying: busy, code visible, offer shown, nothing interactive", proof({ kind: "verifying", ...SENT, submittedCode: "a1b2c3d4" }), [
      "Checking your code", 'aria-busy="true"', "a1b2c3d4", "Available consultation times", "Consultation",
    ], ["Email me a code", "Send a new code", "<button", "<input"]],
    ["a multi-day offer, each day a heading and each slot labelled", TWO_DAYS, [
      "Mon, Sep 7", "Wed, Sep 9", 'aria-label="Mon, Sep 7 at 9:00 AM"', 'aria-label="Wed, Sep 9 at 9:00 AM"',
    ], []],
    ["a phone asked for BEFORE the attempt", NEEDS_PHONE, ["Your phone number", "The studio needs a number to confirm this appointment.", 'type="tel"'], []],
    ["the UNKNOWN outcome, claiming neither outcome nor sending anyone to book again", closed("booking_outcome_unknown"), ["couldn’t confirm your booking", "Contact the studio", "check"], [
      "nothing is booked", "didn’t go through", "is already booked", "check your email for the confirmation",
      "book the time for you", "rebook", "try another time", "choose another time", "try again",
    ]],
    ["the days in the window with nothing open", { ...OFFER_STATE, noTimeDays: ["Tue, Sep 8", "Wed, Sep 9"] }, ["Nothing is open on: Tue, Sep 8, Wed, Sep 9."], []],
    ["when the invitation closes, apart from the days that may be chosen", { ...OFFER_STATE, inviteOpenUntil: "Thu, Sep 10 at 3:00 PM" }, [
      "Book by Thu, Sep 10 at 3:00 PM", "this invitation closes", "The days below are the days you can choose from.",
    ], []],
    ["a lost race, naming nobody", { ...OFFER_STATE, refusal: "slot_taken" }, ["That time was just taken. Please pick another time."], []],
    ["a cancellation notice the server supplied", { ...OFFER_STATE, bookingNotice: "NOTICE-TEXT" }, ["NOTICE-TEXT"], []],
  ] as Array<[string, unknown, string[], string[]]>)("%s", (_name, state, present, absent) => {
    const html = render(state as State);
    for (const text of present) expect(html).toContain(text);
    for (const text of absent) expect(html.toLowerCase(), `leaked: ${text}`).not.toContain(text.toLowerCase());
  });
  it("declining claims nobody was told", () => {
    expect(render({ kind: "declined" }).toLowerCase()).not.toMatch(/been (told|notified|informed)|let (them|the studio) know/);
  });
  it("the UNKNOWN outcome is NOT the same copy as consumed-without-booking", () => {
    expect(render(closed("booking_outcome_unknown"))).not.toBe(render(closed("consumed_without_booking")));
  });
});
describe("controls", () => {
  it.each([
    ["offer", OFFER_STATE],
    ["proof", proof({ kind: "required" })],
  ])("every %s control clears the 44px touch floor", (_name, state) => {
    const buttons = render(state as State).match(/<button[^>]*>/g) ?? [];
    expect(buttons.length).toBeGreaterThan(0);
    for (const b of buttons) expect(b, `control below the touch floor: ${b}`).toContain("min-h-[44px]");
  });
  it.each([
    "expired",
    "revoked",
    "already_redeemed",
    "consumed_without_booking",
    "booking_outcome_unknown",
    "unsupported_offer",
    "admission_closed",
    "admission_unreadable",
    "declined",
  ])("closed %s renders NO booking or decline control at all", (reason) => {
    const html = render(closed(reason));
    expect(html).not.toContain("Book this time");
    expect(html).not.toContain("I can’t make any of these");
    expect(html).not.toContain("<button");
  });
  it.each([
    ["no slot is chosen", OFFER_STATE, {}, true],
    ["a slot is selected", OFFER_STATE, { selectedSlotStart: SLOT.start }, false],
    ["a phone is required and none is typed", NEEDS_PHONE, { selectedSlotStart: SLOT.start, typedPhone: "" }, true],
    ["a phone is required and only blanks are typed", NEEDS_PHONE, { selectedSlotStart: SLOT.start, typedPhone: "   " }, true],
    ["a phone is required and one is typed", NEEDS_PHONE, { selectedSlotStart: SLOT.start, typedPhone: "416 555 0000" }, false],
    ["the entry HAS a stored number", OFFER_STATE, { selectedSlotStart: SLOT.start, typedPhone: "" }, false],
  ])("Book when %s: disabled=%s", (_name, state, over, disabled) => {
    const tag = buttonWithLabel(render(state, over), "Book this time");
    expect(tag, "no Book button found to check").not.toBe("");
    if (disabled) expect(tag).toMatch(DISABLED_ATTR);
    else expect(tag).not.toMatch(DISABLED_ATTR);
  });
  it("a selected slot is pressed", () => {
    expect(render(OFFER_STATE, { selectedSlotStart: SLOT.start })).toContain('aria-pressed="true"');
  });
  it.each([true, false])("every slot control is disabled exactly while a booking is pending (%s)", (pending) => {
    const html = render(TWO_DAYS, { selectedSlotStart: SLOT.start, pending });
    const buttons = html.match(/<button[^>]*aria-label="[^"]*at [^"]*"[^>]*>/g) ?? [];
    expect(buttons.length, "no slot buttons found to check").toBe(2);
    for (const b of buttons) {
      if (pending) expect(b, `slot stayed clickable: ${b}`).toMatch(DISABLED_ATTR);
      else expect(b, `slot disabled with nothing in flight: ${b}`).not.toMatch(DISABLED_ATTR);
    }
  });
});
describe("HON-7 offer: the invitation's own close", () => {
  it("the close time the server builds is stated in studio time, and the screen shows it verbatim", async () => {
    const { openUntil } = await import("@/lib/waitlist/invitation-offer");
    const built = openUntil("2026-09-10T19:00:00.000Z", "America/Toronto");
    expect(built.inviteOpenUntil).toBe("Thursday, September 10, 2026 at 3:00 PM EDT (America/Toronto)");
    expect(openUntil("not a date", "America/Toronto")).toEqual({});
    const html = render({ ...OFFER_STATE, ...built });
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
