import { beforeEach, describe, expect, it, vi } from "vitest";

type Args = Record<string, unknown>;
type Mail = { to: string; subject: string; text: string; html: string };
const h = vi.hoisted(() => ({ origin: "", to: "", lanes: [] as unknown[], queued: [] as Record<string, unknown>[], sent: [] as { to: string; subject: string; text: string; html: string }[], answer: null as null | Record<string, unknown>, finished: [] as unknown[], subs: [] as unknown[] | null, pause: null as null | { state: string }, pauseError: null as unknown }));
vi.mock("@/lib/admin/console-reads", () => ({ readSubscriptions: async () => h.subs }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/app-origin", () => ({ getRequiredAppOrigin: () => h.origin }));
vi.mock("@/lib/email/client", () => ({ FROM_ADDRESS: "Hone <hello@example.test>", getResendTransport: (lane?: string) => { h.lanes.push(lane); return { emails: { send: async (mail: Mail) => { h.sent.push(mail); return { data: { id: "re_1" }, error: null }; } } }; } }));
vi.mock("@/lib/commercial/server", () => ({ runCommand: async (_o: unknown, _name: string, args: Args) => { h.queued.push(args); return h.answer ?? { status: "queued", message_id: "m1" }; } }));

import { readAccessBilling, tellOwner } from "@/lib/commercial/access-notice";
import { buildStudioAccessEmail } from "@/lib/email/templates/studio-access";

const chain = { select: () => chain, eq: () => chain, in: () => chain, maybeSingle: async () => ({ data: h.pause, error: h.pauseError }) };
const operator = { id: "op", email: "op@example.test", admin: { from: () => chain, rpc: async (fn: string, args: Args) => {
  if (fn === "claim_studio_message") return { data: { id: "m1", lease: "l1", payload: { ...(h.queued[0]!.p_message as object), to: h.to } }, error: null };
  h.finished.push(args.p_outcome);
  return { data: args.p_outcome, error: null };
} } } as unknown as Parameters<typeof tellOwner>[0];
const tell = (over: object = {}) => tellOwner(operator, { kind: "access_suspended", closure: "c1", studioId: "11111111-1111-4111-8111-111111111111", studioName: "Example <Studio>", ...over });
beforeEach(() => {
  Object.assign(h, { origin: "https://twin.example.test", to: "owner@example.test", lanes: [], queued: [], sent: [], answer: null, finished: [], subs: [], pause: null, pauseError: null });
  vi.unstubAllEnvs();
  vi.stubEnv("HONE_BILLING_TEST_RECIPIENT", "");
});

describe("the owner's email about access", () => {
  it("off the live site an owner who is not the test inbox gets nothing", async () => {
    expect(await tell()).toBe("No email went to the owner, so write to them yourself.");
    expect([h.sent, h.finished]).toEqual([[], ["failed"]]);
  });
  it("off the live site the approved inbox gets one that says [Test]", async () => {
    h.to = "delivered@resend.dev";
    expect(await tell()).toBe("The owner got an email about it.");
    expect(h.sent.map((m) => [m.to, m.subject])).toEqual([["delivered@resend.dev", "[Test] Your Hone access is suspended"]]);
    expect(h.lanes).toContain("subscription");
  });
  it("on the live site it has no mark", async () => {
    h.origin = "https://hone.care";
    await tell({ kind: "access_reopened" });
    expect(h.sent.map((m) => m.subject)).toEqual(["Your Hone access is back"]);
  });
  it.each([["already", "already"], ["no_owner", "No owner has joined"], ["changed", "write to them yourself"], ["failed", "write to them yourself"]])("%s sends nothing and says so", async (status, part) => {
    h.answer = { status };
    expect(await tell()).toContain(part);
    expect(h.sent).toEqual([]);
  });
});

describe("what is true about billing when it is written", () => {
  const sub = (over: object = {}) => ({ canceledAt: null, cancelAt: null, unpaidSince: null, writtenOff: false, pending: null, ...over });
  const later = "2036-01-15T12:00:00Z";
  it.each([
    ["no subscription", [], null, { state: "none", endsAt: null, owes: false }],
    ["an ended one", [sub({ canceledAt: "2026-01-01T00:00:00Z", unpaidSince: "2026-01-01T00:00:00Z" })], null, { state: "none", endsAt: null, owes: false }],
    ["a running one", [sub()], null, { state: "runs", endsAt: null, owes: false }],
    ["one set to end", [sub({ cancelAt: later })], null, { state: "runs", endsAt: later, owes: false }],
    ["one whose end is asked for and not confirmed", [sub({ pending: "cancel" })], null, { state: "unknown", endsAt: null, owes: false }],
    ["one whose last day has passed", [sub({ cancelAt: "2020-01-01T00:00:00Z" })], null, { state: "unknown", endsAt: null, owes: false }],
    ["a paused one with an unpaid invoice", [sub({ unpaidSince: "2026-12-01T00:00:00Z" })], { state: "paused" }, { state: "paused", endsAt: null, owes: true }],
    ["a written-off invoice", [sub({ unpaidSince: "2026-12-01T00:00:00Z", writtenOff: true })], { state: "paused" }, { state: "paused", endsAt: null, owes: false }],
    ["a pause Stripe did not confirm", [sub()], { state: "asked" }, { state: "unknown", endsAt: null, owes: false }],
    ["a read that failed", null, null, { state: "unknown", endsAt: null, owes: false }],
  ])("%s", async (_case, subs, pause, said) => {
    Object.assign(h, { subs, pause });
    expect(await readAccessBilling(operator.admin, "s")).toEqual(said);
  });
  it("a pause that could not be read is not called running", async () => {
    Object.assign(h, { subs: [sub()], pauseError: { code: "57014" } });
    expect((await readAccessBilling(operator.admin, "s")).state).toBe("unknown");
  });
  it("the email that is queued says it", async () => {
    Object.assign(h, { subs: [sub({ cancelAt: later })] });
    await tell();
    expect((h.queued[0]!.p_message as { text: string }).text).toContain("It ends on January 15, 2036.");
  });
});

describe("what it says", () => {
  const billed = (state: "none" | "paused" | "runs" | "unknown", over: object = {}) => ({ state, endsAt: null, owes: false, ...over });
  const build = (over: object = {}) => buildStudioAccessEmail({ kind: "access_suspended", studioId: "11111111-1111-4111-8111-111111111111", studioName: "Example <Studio>", billing: billed("none"), origin: "https://hone.care/", ...over });
  it("a suspension names what stays, what stops and whom to write to", () => {
    const { text, html } = build();
    for (const part of ["Example <Studio>", "We delete nothing", "New online bookings and appointment reminders", "We do not write to your clients", "hello@hone.care"]) expect(text).toContain(part);
    expect(html).toContain("Example &lt;Studio&gt;");
    expect(html).toContain('href="mailto:hello@hone.care"');
    expect(text).not.toContain("Subscription:");
  });
  it("claims a pause only when billing is paused", () => {
    expect(build({ billing: billed("paused") }).text).toContain("We make no new charges until we resume it.");
    expect(build({ billing: billed("runs") }).text).toContain("it renews as usual");
    expect(build({ billing: billed("unknown") }).text).not.toMatch(/paused|renews/);
    expect(build({ kind: "access_reopened", billing: billed("unknown") }).text).not.toContain("Subscription:");
  });
  it("a subscription that ends never reads as renewing, and an unpaid invoice stays owed", () => {
    const ends = build({ billing: billed("runs", { endsAt: "2036-01-15T12:00:00Z" }) }).text;
    expect(ends).toContain("Your subscription is not paused. It ends on January 15, 2036.");
    expect(ends).not.toContain("renews");
    for (const kind of ["access_suspended", "access_reopened"]) {
      const { text } = build({ kind, billing: billed("paused", { owes: true }) });
      expect(text).toContain("You have an unpaid invoice. It is still owed, and we can still collect it.");
      expect(text).not.toMatch(/charge nothing|nothing is charged/i);
    }
    expect(build({ billing: billed("paused") }).text).not.toContain("unpaid");
  });
  it("the way back opens this studio, and no text has a long dash", () => {
    const back = build({ kind: "access_reopened", billing: billed("paused") });
    expect(back.text).toContain("still paused");
    expect(back.text).toMatch(/Open Hone: https:\/\/hone\.care\/\S*11111111-1111-4111-8111-111111111111/);
    for (const { text } of [back, build()]) expect(text).not.toMatch(/[–—]/);
  });
});
