import { describe, expect, it } from "vitest";
import { studioLifecycle, type LifecycleInput } from "@/lib/admin/lifecycle";
import { freeAccessNote } from "@/lib/admin/studio-page";

const NOW = Date.parse("2026-12-24T12:00:00Z");
const inDays = (n: number) => new Date(NOW + n * 86_400_000).toISOString();
const facts = (newWorkStopsAt: string | null = null) => ({ lastActivityAt: null, newWorkStopsAt });
const state = (over: Partial<LifecycleInput> = {}) => studioLifecycle({ ownerJoined: true, invited: false, kind: "none", facts: facts(), subscription: null, ...over }, NOW);

describe("studioLifecycle", () => {
  it.each<[string, Partial<LifecycleInput>, string, string | null]>([
    ["nobody was invited yet", { ownerJoined: false }, "created", null],
    ["the invitation is open", { ownerJoined: false, invited: true }, "invited", null],
    ["the owner works", {}, "active", null],
    ["a late payment is not an end", { kind: "paid", facts: facts(inDays(4)), subscription: { status: "past_due", cancelAt: null, decides: true } }, "active", null],
    ["an unpaid renewal stopped new work, and paying brings it back", { kind: "paid", facts: facts(inDays(-2)), subscription: { status: "paused", cancelAt: null, decides: true } }, "paused", inDays(-2)],
    ["the subscription is set to end", { kind: "paid", subscription: { status: "canceling", cancelAt: inDays(9), decides: true } }, "ending", inDays(9)],
    ["free access has a planned end", { kind: "ending", facts: facts(inDays(80)) }, "ending", inDays(80)],
    ["free time runs out soon", { kind: "free_until", facts: facts(inDays(14)) }, "ending", inDays(14)],
    ["free time runs out later", { kind: "free_until", facts: facts(inDays(15)) }, "active", null],
    ["new work is already refused", { kind: "canceled", facts: facts(inDays(-1)) }, "ended", inDays(-1)],
    ["Hone suspended it, whatever else is unread", { closed: { kind: "suspended", at: inDays(-3) }, facts: null }, "suspended", inDays(-3)],
    ["Hone archived it", { closed: { kind: "archived", at: inDays(-3) } }, "archived", inDays(-3)],
    ["whether Hone closed it is unread", { closed: "unknown" }, "unknown", null],
    ["the lock is unread", { facts: null }, "unknown", null],
    ["the subscription is unread", { subscription: "unknown" }, "unknown", null],
    ["the agreement is unread", { kind: "unreadable" }, "unknown", null],
  ])("%s", (_name, over, key, stopsAt) => expect(state(over)).toEqual({ key, stopsAt }));
});

it("names the end of free access, and never takes the day of a suspension for it", () => {
  expect(["ending", "ended", "suspended", "archived"].map((key) => freeAccessNote({ key: key as "ending", stopsAt: "2026-12-25T15:00:00Z" })))
    .toEqual(["Free access ends Dec 25", "Free access ended Dec 25", "Nothing to renew", "Nothing to renew"]);
  expect(freeAccessNote({ key: "active", stopsAt: null })).toBe("Nothing to renew");
});
