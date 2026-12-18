import { describe, expect, it } from "vitest";
import { buildIcs, buildIcsFeed } from "@/lib/booking/ical";
import { buildPostcareEmail, type PostcareEmailInputs } from "@/lib/email/templates/postcare";
import { sameOriginDestination } from "@/lib/auth/post-sign-in";

const start = new Date("2026-12-08T15:00:00Z");
const end = new Date("2026-12-08T16:00:00Z");

function unfoldedLines(ics: string): string[] {
  return ics.split("\r\n").filter((line) => line.length > 0);
}

describe("ics output: user text cannot add a line or a property", () => {
  const hostile = "Jane\rX-INJECTED:1\r\nATTACH:https://evil.example/x";

  it("keeps a carriage return in a text value inside its own line", () => {
    const ics = buildIcs({ uid: "u1", start, end, summary: hostile, description: hostile, location: hostile });
    const lines = unfoldedLines(ics);
    expect(lines.some((line) => line.startsWith("X-INJECTED"))).toBe(false);
    expect(lines.some((line) => line.startsWith("ATTACH"))).toBe(false);
    expect(ics.replace(/\r\n/g, "")).not.toMatch(/[\r\n]/);
  });

  it("keeps the feed's text values inside their own lines too", () => {
    const ics = buildIcsFeed([{ uid: "u2", start, end, summary: hostile, description: hostile, location: hostile }]);
    expect(unfoldedLines(ics).some((line) => line.startsWith("X-INJECTED"))).toBe(false);
    expect(ics.replace(/\r\n/g, "")).not.toMatch(/[\r\n]/);
  });

  it("quotes a CN so a colon in a name cannot replace the attendee address", () => {
    const ics = buildIcs({
      uid: "u3",
      start,
      end,
      summary: "Visit",
      attendeeName: 'Jane"x:mailto:attacker@evil.example',
      attendeeEmail: "client@example.test",
      organizerName: "Studio;ROLE=CHAIR",
      organizerEmail: "owner@example.test",
    });
    const attendee = unfoldedLines(ics).find((line) => line.startsWith("ATTENDEE"))!;
    const organizer = unfoldedLines(ics).find((line) => line.startsWith("ORGANIZER"))!;
    expect(attendee).toMatch(/^ATTENDEE;CN="[^"]*";RSVP=FALSE;PARTSTAT=ACCEPTED:mailto:client@example\.test$/);
    expect(organizer).toMatch(/^ORGANIZER;CN="[^"]*":mailto:owner@example\.test$/);
  });
});

describe("postcare review link: only a web link is rendered", () => {
  const base: PostcareEmailInputs = {
    bookingReference: "K3M9QX",
    clientName: "Synthetic Client",
    studioName: "Studio Synthetica",
    studioEmail: null,
    practitionerName: null,
    serviceName: null,
    startsAt: null,
    timezone: "America/Toronto",
    aftercareText: null,
    warningSignsText: null,
    productRecommendationsText: null,
    reviewUrl: null,
  };

  it.each(["javascript:alert(1)", "data:text/html,hi", " javascript:alert(1)", "mailto:x@example.test"])(
    "omits the review prompt for %s",
    (reviewUrl) => {
      const email = buildPostcareEmail({ ...base, reviewUrl });
      expect(email.html).not.toContain("Leave a review");
      expect(email.text).not.toContain(reviewUrl);
    },
  );

  it.each(["https://reviews.example/s", "http://reviews.example/s"])("still renders the review link %s", (reviewUrl) => {
    const email = buildPostcareEmail({ ...base, reviewUrl });
    expect(email.html).toContain(`<a href="${reviewUrl}">Leave a review</a>`);
    expect(email.text).toContain(reviewUrl);
  });
});

describe("sign-in destination never becomes a protocol-relative path", () => {
  const origin = "http://hone.invalid";
  it.each(["/.//evil.example/x", "//evil.example/x", "/\\/evil.example"])("falls back to the dashboard for %s", (dest) => {
    const target = sameOriginDestination(dest, origin);
    expect(target.pathname.startsWith("//")).toBe(false);
    expect(`${target.pathname}${target.search}${target.hash}`).toBe("/dashboard");
  });

  it("keeps an ordinary in-app destination", () => {
    const target = sameOriginDestination("/clients/abc?tab=notes", origin);
    expect(`${target.pathname}${target.search}`).toBe("/clients/abc?tab=notes");
  });
});
