import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { CancellationOpeningPanel, CancellationOpeningUnavailable } from "@/components/waitlist/cancellation-opening";
import { FITS_SHOWN, OpeningReview } from "@/components/waitlist/opening-review";
import { buildCancellationOpening, type WaitlistPerson } from "@/lib/waitlist/cancellation-opening";
import { openingInviteDraft } from "@/lib/waitlist/cancellation-opening-draft";

const clock = { timeZone: "America/Toronto", format: "12h" } as const;
const freed = { appointmentId: "a1", practitionerId: "p1", practitionerName: "Ada Example", startsAt: "2027-01-05T19:00:00Z", endsAt: "2027-01-05T20:30:00Z" };
const person = (n: number, extra: Partial<WaitlistPerson> = {}): WaitlistPerson => ({
  entryId: `e${n}`, name: `Person ${n}`, joinedAt: new Date(Date.UTC(2026, 10, 1, 0, n)).toISOString(), status: "waiting", dayPreference: null, needsReview: false, ...extra,
});
const opening = (people: WaitlistPerson[], starts = [{ start: "2027-01-05T19:00:00Z", end: "2027-01-05T19:30:00Z" }]) =>
  buildCancellationOpening({ freed, timeZone: clock.timeZone, services: [{ id: "s1", name: "Consultation", modality: "consultation", minutes: 30, starts }], beyondRange: false, timeIsOpen: false, people });
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
const panel = (o: ReturnType<typeof opening>) => renderToStaticMarkup(createElement(CancellationOpeningPanel, { opening: o, clock }));
const review = (o: ReturnType<typeof opening>, blockedReason: string | null = null) =>
  renderToStaticMarkup(createElement(OpeningReview, {
    opening: o, clock, draft: openingInviteDraft(o, clock.timeZone, new Date("2027-01-01T12:00:00Z")), blocked: null, blockedReason,
    capabilities: { enforcesScope: true, canResend: false, canCancel: true, canReturnToWaitlist: false, canRemove: false },
  }));
const MIXED = [person(1), person(2), person(3, { dayPreference: "weekends" }), person(4, { status: "invited" })];

describe("the panel on a cancelled appointment", () => {
  it("shows the freed time, the counts, who is first, why others do not fit and one action", () => {
    const html = panel(opening(MIXED));
    const t = text(html);
    expect(t).toContain("2:00 PM to 3:30 PM · 1 h 30 min · Ada Example");
    expect(html.match(/<dd[^>]*>(\d+)</g)?.map((m) => m.replace(/\D+(\d+)<$/, "$1"))).toEqual(["3", "2", "1"]);
    expect(t).toContain("First in line: Person 1, Person 2");
    expect(t).toContain("Weekends only: 1 person");
    expect(t).toContain("Already invited: 1 person");
    expect(html.match(/href="\/waitlist\/opening\/a1"/g)).toHaveLength(1);
    expect(t).toContain("Review and invite");
    expect(html).not.toContain("<form");
  });
  it("offers no invite action when no one fits or nothing can start", () => {
    for (const o of [opening([person(1, { dayPreference: "weekends" })]), opening([person(1)], [])]) expect(panel(o)).not.toContain("Review and invite");
    expect(text(panel(opening([person(1)], [])))).toContain("No consultation can start in this time.");
  });
  it("says plainly that the waitlist is empty, and keeps returning clients separate", () => {
    const html = panel(opening([]));
    expect(text(html)).toContain("No one is on the new-client waitlist.");
    expect(html).not.toContain("opening-counts");
    expect(html).toContain('href="/calendar?view=day&amp;day=2027-01-05"');
  });
  it("a failed check shows no number", () => {
    const t = text(renderToStaticMarkup(createElement(CancellationOpeningUnavailable, { freed, clock, retryHref: "/calendar/a1" })));
    expect(t).toContain("The waitlist could not be checked.");
    expect(t).not.toMatch(/sent/i);
    expect(t).not.toMatch(/Waiting|Fit this time/);
  });
});

describe("someone whose invitation ended", () => {
  const ENDED = [person(1, { status: "invitation_ran_out" }), person(2, { status: "invitation_used" })];
  it("the panel says the invitation ran out and links to that person", () => {
    const html = panel(opening(ENDED));
    expect(text(html)).toContain("Invitation ran out: 1 person. Return them to the waitlist to invite them again.");
    expect(text(html)).toContain("Invitation used, no booking recorded: 1 person");
    expect(text(html)).not.toMatch(/Already invited|No one is on the new-client waitlist/);
    expect(html).toContain('href="/waitlist?section=invited#entry-e1"');
  });
  it("the panel links to the whole list when there are several", () => {
    expect(panel(opening([person(1, { status: "invitation_ran_out" }), person(2, { status: "invitation_ran_out" })]))).toContain('href="/waitlist?section=invited"');
  });
  it("the review page links to each person and does not call the waitlist empty", () => {
    const html = review(opening(ENDED));
    for (const id of ["e1", "e2"]) expect(html).toContain(`href="/waitlist?section=invited#entry-${id}"`);
    expect(text(html)).not.toContain("No one is on the new-client waitlist.");
  });
});

describe("the review page", () => {
  it("marks a start before the freed time and one that runs past it", () => {
    const at = (start: string, end: string) => ({ start: `2027-01-05T${start}:00Z`, end: `2027-01-05T${end}:00Z` });
    const html = review(opening([person(1)], [at("18:30", "19:30"), at("19:00", "20:00"), at("20:00", "21:00")]));
    expect(text(html)).toContain("Fits at 1:30 PM (starts earlier), 2:00 PM, 3:00 PM (ends later)");
  });
  it("explains a free time that online booking does not offer", () => {
    const o = buildCancellationOpening({ freed, timeZone: clock.timeZone, services: [{ id: "s1", name: "Consultation", modality: "consultation", minutes: 30, starts: [] }], beyondRange: false, timeIsOpen: true, people: [person(1)] });
    for (const html of [panel(o), review(o)]) {
      expect(text(html)).toContain("This time is free, but online booking does not offer a start here. You can book it from the calendar.");
      expect(text(html)).not.toMatch(/booked again|blocked|Does not fit/);
    }
  });
  it("fills in the existing composer for the freed day", () => {
    const html = review(opening(MIXED));
    expect(html.match(/data-testid="invite-composer"/g)).toHaveLength(2);
    expect(html).toContain('value="s1" selected=""');
    expect(html).toMatch(/name="window_days_custom"[^>]*value="5"/);
    expect(html).toMatch(/data-testid="composer-weekday-2"[^>]*checked=""/);
    expect(html.match(/data-testid="composer-weekday-\d"[^>]*checked=""/g)).toHaveLength(2);
    expect(text(html)).toContain("Fits at 2:00 PM");
    expect(text(html)).toContain("Weekends only: 1 person Person 3");
  });
  it("blocks sending while new-client booking is closed", () => {
    const html = review(opening([person(1)]), "Paused for now.");
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*data-testid="composer-send"/);
    expect(html).toContain("Paused for now.");
  });
  it("shows a long list from the front and says how many there are", () => {
    const html = review(opening(Array.from({ length: FITS_SHOWN + 5 }, (_, i) => person(i))));
    expect(html.match(/<li data-entry-id=/g)).toHaveLength(FITS_SHOWN);
    expect(text(html)).toContain(`First ${FITS_SHOWN} of ${FITS_SHOWN + 5}, longest wait first`);
  });
});
