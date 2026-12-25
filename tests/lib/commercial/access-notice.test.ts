import { beforeEach, describe, expect, it, vi } from "vitest";

type Args = Record<string, unknown>;
type Mail = { to: string; subject: string; text: string; html: string };
const h = vi.hoisted(() => ({ origin: "", to: "", lanes: [] as unknown[], queued: [] as Record<string, unknown>[], sent: [] as { to: string; subject: string; text: string; html: string }[], answer: null as null | Record<string, unknown>, finished: [] as unknown[] }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/app-origin", () => ({ getRequiredAppOrigin: () => h.origin }));
vi.mock("@/lib/email/client", () => ({ FROM_ADDRESS: "Hone <hello@example.test>", getResendTransport: (lane?: string) => { h.lanes.push(lane); return { emails: { send: async (mail: Mail) => { h.sent.push(mail); return { data: { id: "re_1" }, error: null }; } } }; } }));
vi.mock("@/lib/commercial/server", () => ({ runCommand: async (_o: unknown, _name: string, args: Args) => { h.queued.push(args); return h.answer ?? { status: "queued", message_id: "m1" }; } }));

import { tellOwner } from "@/lib/commercial/access-notice";
import { buildStudioAccessEmail } from "@/lib/email/templates/studio-access";

const operator = { id: "op", email: "op@example.test", admin: { rpc: async (fn: string, args: Args) => {
  if (fn === "claim_studio_message") return { data: { id: "m1", lease: "l1", payload: { ...(h.queued[0]!.p_message as object), to: h.to } }, error: null };
  h.finished.push(args.p_outcome);
  return { data: args.p_outcome, error: null };
} } } as unknown as Parameters<typeof tellOwner>[0];
const tell = (over: object = {}) => tellOwner(operator, { kind: "access_suspended", closure: "c1", studioId: "11111111-1111-4111-8111-111111111111", studioName: "Example <Studio>", billing: "none", ...over });
beforeEach(() => {
  Object.assign(h, { origin: "https://twin.example.test", to: "owner@example.test", lanes: [], queued: [], sent: [], answer: null, finished: [] });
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

describe("what it says", () => {
  const build = (over: object = {}) => buildStudioAccessEmail({ kind: "access_suspended", studioId: "11111111-1111-4111-8111-111111111111", studioName: "Example <Studio>", billing: "none", origin: "https://hone.care/", ...over });
  it("a suspension names what stays, what stops and whom to write to", () => {
    const { text, html } = build();
    for (const part of ["Example <Studio>", "We delete nothing", "New online bookings and appointment reminders", "We do not write to your clients", "hello@hone.care"]) expect(text).toContain(part);
    expect(html).toContain("Example &lt;Studio&gt;");
    expect(html).toContain('href="mailto:hello@hone.care"');
    expect(text).not.toContain("Subscription:");
  });
  it("claims a pause only when billing is paused", () => {
    expect(build({ billing: "paused" }).text).toContain("We charge nothing until we resume it.");
    expect(build({ billing: "runs" }).text).toContain("it renews as usual");
    expect(build({ billing: "unknown" }).text).not.toMatch(/paused|renews/);
    expect(build({ kind: "access_reopened", billing: "unknown" }).text).not.toContain("Subscription:");
  });
  it("the way back opens this studio, and no text has a long dash", () => {
    const back = build({ kind: "access_reopened", billing: "paused" });
    expect(back.text).toContain("still paused");
    expect(back.text).toMatch(/Open Hone: https:\/\/hone\.care\/\S*11111111-1111-4111-8111-111111111111/);
    for (const { text } of [back, build()]) expect(text).not.toMatch(/[–—]/);
  });
});
