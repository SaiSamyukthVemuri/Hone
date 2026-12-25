import { describe, expect, it } from "vitest";
import { standingAt, studiosAt, usersOf, type Book, type BookStudio, type Ground, type Person, type SubscriptionChange } from "@/lib/admin/business/definitions";
import { endOfDay, readFilters } from "@/lib/admin/business/period";
import { buildSample, SAMPLE_NOW } from "@/lib/admin/business/sample";
import { kindOf, STUDIO_KINDS, studioUse } from "@/lib/admin/business/studio-use";

const NOW = Date.parse(SAMPLE_NOW);
const ago = (days: number) => new Date(NOW - days * 86_400_000).toISOString();
const studio = (ground: Ground, over: Partial<BookStudio> = {}): BookStudio => ({ id: "s", name: "s", access: "none", ground, grandfathered: false, trialUntil: null, country: null, region: null, createdAt: ago(200), renewsAt: null, subscription: null, ...over });
const change = (over: Partial<SubscriptionChange> = {}): SubscriptionChange => ({ studioId: "s", at: ago(100), state: "active", plan: "solo", monthlyCents: 4900, currency: "USD", endsAt: null, ...over });
const used = { count: 2, active: 1 };
const quiet = { count: 2, active: 0 };

describe("one group for each studio", () => {
  it.each([
    ["a running subscription", "paid", change(), used, "paid", null],
    ["a subscription in Canadian dollars", "paid", change({ currency: "CAD" }), used, "paid", null],
    ["a planned end", "paid", change({ endsAt: ago(-9) }), used, "paid", "Ending"],
    ["a payment that failed six days ago", "past_due", change({ state: "past_due", at: ago(6) }), used, "paid", "Payment failed"],
    ["a payment that failed eight days ago", "unpaid", change({ state: "past_due", at: ago(8) }), used, "other", "Payment more than 7 days late"],
    ["a studio that pays and is not used", "paid", change(), quiet, "paid", null],
    ["a subscription at no price", "paid", change({ monthlyCents: 0 }), used, "complimentary", null],
    ["paused billing", "paid", change({ state: "paused" }), used, "other", "Billing paused"],
    ["free access", "free", null, used, "complimentary", null],
    ["free access after a subscription", "free", change({ state: "ended" }), used, "complimentary", null],
    ["free access that nobody uses", "free", null, quiet, "inactive", "Not used in 30 days"],
    ["no subscription and no agreement", "none", null, used, "legacy", null],
    ["an old studio that nobody uses", "none", null, quiet, "inactive", "Not used in 30 days"],
    ["a studio that nobody joined", "none", null, { count: 0, active: 0 }, "inactive", "Nobody has a place"],
    ["a suspended studio that still pays", "suspended", change(), used, "inactive", "Suspended"],
    ["an archived studio", "archived", null, used, "inactive", "Archived"],
    ["Hone's own studio", "internal", change(), used, "other", "Hone's own"],
    ["a first payment to come", "waiting", null, used, "other", "Waiting for payment"],
    ["free access that ended", "ended", null, used, "other", "Free access ended"],
    ["a canceled subscription", "canceled", change({ state: "ended" }), used, "other", "Canceled"],
    ["a purchase without a record of payment", "paid", null, used, "other", "No payment on record"],
    ["an agreement that could not be read", "unknown", null, used, "other", "Could not be read"],
    ["a suspension that could not be read", "closure_unread", change(), used, "other", "Could not be read"],
    ["people that could not be read", "none", null, null, "other", "Could not be read"],
  ] as const)("%s", (_name, ground, last, people, kind, note) => expect(kindOf(studio(ground), last, people, NOW)).toEqual({ kind, note }));
});

describe("Studio users counts every studio", () => {
  const person = (studioId: string, role: Person["role"], at: string | null = ago(1)): Person => ({ key: studioId + role, studioId, role, joinedAt: ago(100), lastUsedAt: at });
  const period = readFilters({}, new Date(SAMPLE_NOW)).period;
  const before = endOfDay(period.to);
  const book = (over: Partial<Book>): Book => ({ now: SAMPLE_NOW, mode: "live", entries: [], changes: [], studios: [], people: [], costs: [], compared: { state: "never", at: null, coversFrom: null }, unread: [], ...over });

  it("with people of studios without an agreement, before any comparison with Stripe, and nobody of a closed one", () => {
    const b = book({
      studios: [studio("none", { id: "old" }), studio("suspended", { id: "shut" }), studio("waiting", { id: "new" }), studio("none", { id: "later", createdAt: ago(-30) })],
      people: [person("old", "owner"), person("old", "practitioner"), person("old", "receptionist", null), person("shut", "owner"), person("new", "owner"), person("later", "owner")],
    });
    const here = studiosAt(b, before);
    expect(usersOf(b, here)).toEqual({ total: 4, active: 3, roles: { owner: 2, practitioner: 1, receptionist: 1 } });
    const list = studioUse(b, here, standingAt(b, before), period);
    expect(list.map((s) => [s.studio.id, s.kind, s.roles.owner])).toEqual([["old", "legacy", 1], ["shut", "inactive", 0], ["new", "other", 1]]);
  });
  it("names no group when the subscriptions could not be read", () => {
    const b = book({ studios: [studio("none")], people: [person("s", "owner")], unread: ["subscriptions"] });
    expect(studioUse(b, b.studios, standingAt(b, before), period)[0]).toMatchObject({ kind: "other", note: "Could not be read" });
  });
  it("and the groups of the sample add up to all of its studios", () => {
    const sample = buildSample().book;
    const list = studioUse(sample, studiosAt(sample, before), standingAt(sample, before), period);
    const counts = Object.keys(STUDIO_KINDS).map((kind) => list.filter((s) => s.kind === kind).length);
    expect(list).toHaveLength(sample.studios.length);
    expect(counts.reduce((a, b) => a + b)).toBe(sample.studios.length);
    expect(list.every((s) => s.groups.filter((g) => g in STUDIO_KINDS).length === 1)).toBe(true);
    expect(counts).toEqual([62, 16, 0, 6, 5]);
  });
});
