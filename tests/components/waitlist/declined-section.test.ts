import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { DeclinedSection } from "@/components/waitlist/declined-section";
import type { DeclinedPerson } from "@/lib/waitlist/decline-visibility";
import type { FollowUpList, FollowUpRow } from "@/lib/waitlist/followups-owner";

const person = (over: Partial<DeclinedPerson> = {}): DeclinedPerson => ({ entryId: "e1", invitationId: "i1", declinedAt: "2026-08-21T10:00:00Z", name: "Alex Rivers", entryStatus: "waiting", ...over });
const fu = (over: Partial<FollowUpRow> = {}): FollowUpRow => ({
  followupId: "f1", kind: "decline", invitationId: "i1", entryId: "e1", clientName: "Alex Rivers", openedAt: "2026-08-21T10:00:00Z", status: "open",
  whyNotWork: "Mornings are hard", betterTimes: "Weekday evenings", answersErasedAt: null, submittedAt: "2026-08-21T10:00:00Z", closedAt: null, eraseBy: null, ...over,
});
const render = (over: Partial<Parameters<typeof DeclinedSection>[0]> = {}) =>
  renderToStaticMarkup(
    createElement(DeclinedSection, {
      people: [person()], total: 1, timeZone: "America/Toronto", answersOn: true,
      followUps: { kind: "ok", rows: [fu()] } as FollowUpList,
      entryPages: new Map([["e1", 1]]), pageWindow: { page: 1, pageCount: 1, from: 0, to: 1 }, contacts: new Map([["e1", { kind: "entry" as const, email: "alex@example.invalid", phone: "+14165550100" }]]),
      entryFactsUnreadable: false, linkableStatuses: new Set(["waiting", "invited", "released"]), backHref: "/waitlist", ...over,
    }),
  );

describe("DeclinedSection", () => {
  it("shows the name, when they declined, their own answers, the entry link and a closed contact disclosure", () => {
    const html = render();
    expect(html).toContain("Alex Rivers");
    expect(html).toContain("Declined Aug 21, 2026, 6:00 AM EDT");
    expect(html).toContain("Mornings are hard");
    expect(html).toContain("Weekday evenings");
    expect(html).toContain('href="/waitlist?section=waiting#entry-e1"');
    expect(html).toMatch(/<details[^>]*data-testid="declined-contact"/);
    expect(html).not.toMatch(/<details[^>]*open/);
  });
  it("the people's own words are text, never markup", () => {
    const html = render({ followUps: { kind: "ok", rows: [fu({ whyNotWork: "<b>x</b><script>alert(1)</script>" })] } });
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;");
  });
  it("unreadable decline records say so and never 'nobody declined'", () => {
    const html = render({ people: [], total: null });
    expect(html).toContain("declined-unknown");
    expect(html).not.toContain("Nobody has declined");
  });
  it("a page shows its own window of the total with previous and next links that carry a page number only", () => {
    const many = Array.from({ length: 10 }, (_, i) => person({ entryId: `e${i}`, invitationId: `i${i}`, name: `P${i}` }));
    const at = (page: number, pageCount: number, from: number, to: number) => render({ people: many, total: 110, contacts: null, followUps: null, answersOn: false, pageWindow: { page, pageCount, from, to } });
    const first = at(1, 3, 0, 50);
    expect(first).toContain("Showing 1–50 of 110, newest first. Page 1 of 3.");
    expect(first).not.toContain("declined-prev");
    expect(first).toContain('href="/waitlist?view=declined&amp;dpage=2"');
    const mid = at(2, 3, 50, 100);
    expect(mid).toContain("Showing 51–100 of 110");
    expect(mid).toContain('href="/waitlist?view=declined"'); // previous of page 2 is page 1, with no page number
    expect(mid).toContain('href="/waitlist?view=declined&amp;dpage=3"');
    const last = at(3, 3, 100, 110);
    expect(last).toContain("Showing 101–110 of 110");
    expect(last).not.toContain("declined-next");
    for (const html of [first, mid, last]) for (const m of html.matchAll(/data-testid="declined-(?:prev|next)"/g)) expect(m[0]).toBeTruthy();
    expect(last).not.toMatch(/href="[^"]*(P\d|alex|%40)/);
  });
  it("a page holds at most 50 rows even if handed more", () => {
    const many = Array.from({ length: 60 }, (_, i) => person({ entryId: `e${i}`, invitationId: `i${i}`, name: `P${i}` }));
    expect((render({ people: many, total: 60, contacts: null, followUps: null, answersOn: false, pageWindow: { page: 1, pageCount: 2, from: 0, to: 50 } }).match(/data-testid="declined-row"/g) ?? []).length).toBe(50);
  });
});
