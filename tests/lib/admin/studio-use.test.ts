import { describe, expect, it } from "vitest";
import { standingAt, studiosAt, usersOf, type Book, type BookStudio, type Ground, type Person, type SubscriptionChange } from "@/lib/admin/business/definitions";
import { endOfDay, readFilters } from "@/lib/admin/business/period";
import { buildSample, SAMPLE_NOW } from "@/lib/admin/business/sample";
import { kindOf, STUDIO_KINDS, peopleByKind, studioUse } from "@/lib/admin/business/studio-use";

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

  it("with people of studios without an agreement, before any comparison with Stripe, and the people of a closed one", () => {
    const b = book({
      studios: [studio("none", { id: "old" }), studio("suspended", { id: "shut" }), studio("waiting", { id: "new" }), studio("none", { id: "later", createdAt: ago(-30) })],
      people: [person("old", "owner"), person("old", "practitioner"), person("old", "receptionist", null), person("shut", "owner"), person("new", "owner"), person("later", "owner")],
    });
    const here = studiosAt(b, before);
    expect(usersOf(b, here)).toEqual({ total: 5, active: 3, roles: { owner: 3, practitioner: 1, receptionist: 1 } });
    const list = studioUse(b, here, standingAt(b, before), period);
    expect(list.map((s) => [s.studio.id, s.kind, s.roles.owner])).toEqual([["old", "legacy", 1], ["shut", "inactive", 1], ["new", "other", 1]]);
    expect(peopleByKind(b, list)).toEqual({ paid: 0, complimentary: 0, legacy: 3, inactive: 1, other: 1 });
  });
  it("a suspended studio used yesterday keeps its people and its last day, and adds nobody to the active ones", () => {
    const b = book({ studios: [studio("suspended")], people: [person("s", "owner"), person("s", "receptionist")] });
    expect(studioUse(b, b.studios, standingAt(b, before), period)[0]).toMatchObject({ kind: "inactive", note: "Suspended", groups: ["all", "inactive"], roles: { owner: 1, practitioner: 0, receptionist: 1 }, active: 0, lastUsedAt: ago(1) });
    expect(usersOf(b, b.studios)).toEqual({ total: 2, active: 0, roles: { owner: 1, practitioner: 0, receptionist: 1 } });
  });
  it("someone in a suspended and an open studio counts once, as active, and not as Inactive", () => {
    const b = book({ studios: [studio("suspended", { id: "shut" }), studio("none", { id: "open" })], people: [{ ...person("shut", "owner"), key: "x" }, { ...person("open", "practitioner"), key: "x" }] });
    expect(usersOf(b, b.studios)).toEqual({ total: 1, active: 1, roles: { owner: 1, practitioner: 0, receptionist: 0 } });
    expect(peopleByKind(b, studioUse(b, b.studios, standingAt(b, before), period))).toEqual({ paid: 0, complimentary: 0, legacy: 1, inactive: 0, other: 0 });
  });
  it("a last day that could not be read is said, never shown as not yet used", () => {
    const b = book({ studios: [studio("suspended")], people: [person("s", "owner"), { ...person("s", "receptionist", null), lastUsedUnread: true }] });
    expect(studioUse(b, b.studios, standingAt(b, before), period)[0]).toMatchObject({ lastUsedAt: null, lastUsedUnread: true });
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
    expect(Object.values(peopleByKind(sample, list)!).reduce((a, b) => a + b)).toBe(usersOf(sample, sample.studios)!.total);
  });
});
