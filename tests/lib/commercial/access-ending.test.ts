import { describe, expect, it } from "vitest";
import { studioClass, type MessageState } from "@/lib/commercial/agreement";
import { earliestLastDay, endingNotice, endingState } from "@/lib/commercial/access-ending";
import { buildAccessEndingEmail } from "@/lib/email/templates/access-ending";

const ending = { lastDay: "2027-04-30", endsAt: "2027-05-01T07:00:00Z" };
const at = (iso: string) => Date.parse(iso);
const state = (message: MessageState, settledAt: string | null, now: string) => endingState(ending, { state: message, settledAt }, at(now));

describe("when complimentary access ends", () => {
  it("the first day an operator can choose is 91 days away in the studio's own calendar", () => {
    expect(earliestLastDay(new Date("2027-01-10T06:30:00Z"), "America/Vancouver")).toBe("2027-04-10");
    expect(earliestLastDay(new Date("2027-01-10T06:30:00Z"), "America/Toronto")).toBe("2027-04-11");
  });

  it("only a notice that was sent 90 days before counts", () => {
    expect(state("sent", "2027-01-20T10:00:00Z", "2027-02-01T00:00:00Z")).toBe("announced");
    expect(state("sent", "2027-01-20T10:00:00Z", "2027-05-01T07:00:00Z")).toBe("ended");
    expect(state("sent", "2027-01-31T07:00:01Z", "2027-05-02T00:00:00Z")).toBe("too_late");
    for (const lost of ["failed", "bounced", "uncertain"] as const) {
      expect(state(lost, "2027-01-20T10:00:00Z", "2027-01-20T10:01:00Z")).toBe("not_sent");
      expect(state(lost, "2027-01-20T10:00:00Z", "2027-05-02T00:00:00Z")).toBe("too_late");
    }
    expect(state("pending", null, "2027-01-20T10:00:00Z")).toBe("sending");
    expect(endingState(ending, null, at("2027-01-20T10:00:00Z"))).toBe("not_sent");
  });

  it("the owner reads the day, and after it what is paused", () => {
    expect(endingNotice(ending, at("2027-02-01T00:00:00Z"))).toBe("Your complimentary access to Hone ends on April 30, 2027.");
    expect(endingNotice(ending, at("2027-05-01T07:00:00Z"))).toContain("are paused");
  });

  it("the studio list says so, and a paid plan wins", () => {
    const base = { paidPlan: null, inForce: null, open: null };
    expect(studioClass({ ...base, ending: { lastDay: "2027-04-30", state: "announced" } }).label).toBe("Complimentary through April 30, 2027");
    expect(studioClass({ ...base, ending: { lastDay: "2027-04-30", state: "ended" } }).label).toBe("Complimentary access ended");
    expect(studioClass({ ...base, ending: { lastDay: "2027-04-30", state: "not_sent" } }).key).toBe("none");
    expect(studioClass({ ...base, paidPlan: "solo", ending: { lastDay: "2027-04-30", state: "ended" } }).key).toBe("paid");
  });
});

describe("the notice", () => {
  const email = buildAccessEndingEmail({ studioId: "11111111-1111-4111-8111-111111111111", studioName: "Example <Studio>", lastDay: "2027-04-30", origin: "https://twin.example.test/" });
  it("says the day, what stops, what stays, that nothing is charged by itself, and both plans with their price before tax", () => {
    expect(email.subject).toBe("Your complimentary access to Hone is ending");
    for (const part of ["April 30, 2027", "New bookings and new charts stop", "view and edit your records", "data export", "booked before then", "We do not charge you", "does not move to a paid plan by itself",
      "Solo: $49 USD per month, before tax. 1 practitioner, no receptionists.", "Studio: $99 USD per month, before tax. Up to 3 practitioners, 1 receptionist.", "renews each month until you cancel", "hello@hone.care"]) {
      expect(email.text).toContain(part);
    }
  });
  it("links to the plans of that studio, and the studio's name cannot become markup", () => {
    expect(email.link).toMatch(/^https:\/\/twin\.example\.test\/open-studio.*11111111-1111-4111-8111-111111111111/);
    expect(email.html).toContain("Example &lt;Studio&gt;");
    expect(email.html).not.toContain("<Studio>");
    expect(email.text + email.html).not.toMatch(/[–—]/);
  });
});
