import { replayPair } from "../../helpers/replay";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Args = Record<string, unknown>;
const h = vi.hoisted(() => ({
  user: null as { id: string; email: string } | null,
  calls: [] as { fn: string; args: Record<string, unknown> }[],
  answers: {} as Record<string, unknown>,
  owner: { email: "owner@resend.dev", email_confirmed_at: "2026-01-01T00:00:00Z" as string | null },
  log: vi.fn<(...args: unknown[]) => Promise<undefined>>(async () => undefined),
  send: vi.fn<(...args: unknown[]) => Promise<{ data: { id: string }; error: null }>>(async () => ({ data: { id: "re_1" }, error: null })),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ notFound: () => { throw new Error("NOT_FOUND"); } }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ auth: { getUser: async () => ({ data: { user: h.user }, error: null }) } }) }));
vi.mock("@/lib/admin", () => ({ isAdmin: (u: { email: string } | null) => u?.email === "operator@example.test" }));
vi.mock("@/lib/audit/admin-actions", () => ({ logAdminAction: h.log }));
vi.mock("@/lib/app-origin", () => ({ getRequiredAppOrigin: () => "https://twin.example.test" }));
vi.mock("@/lib/email/client", () => ({ FROM_ADDRESS: "Hone <hello@example.test>", getResendTransport: () => ({ emails: { send: h.send } }) }));
vi.mock("@/lib/subscriptions/plans", async (actual) => ({ ...(await actual<object>()), checkoutAllowedFor: (_env: unknown, email: string) => email.endsWith("@resend.dev") }));
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({
    auth: { admin: { getUserById: async () => ({ data: { user: h.owner }, error: null }) } },
    from: (table: string) => {
      const b: Args = {};
      for (const key of ["select", "eq", "not"]) b[key] = () => b;
      b.order = async () => ({ data: [{ user_id: "u1", email: "owner@resend.dev" }], error: null });
      b.maybeSingle = async () => ({ data: table === "studios" ? { name: "Example Studio", timezone: "America/Vancouver", owner_email: "Owner@resend.dev" } : { last_day: "2027-04-30" }, error: null });
      return b;
    },
    rpc: async (fn: string, args: Args) => {
      h.calls.push({ fn, args });
      if (h.calls.filter(call => call.fn === fn).length > 1 && h.answers[fn] && (h.answers[fn] as Args).status === "queued") {
        return { data: { status: fn === "start_access_ending" ? "already_ending" : "changed" }, error: null };
      }
      if (h.answers[fn] !== undefined) return { data: h.answers[fn], error: null };
      if (fn === "claim_studio_message") return { data: { id: args.p_message, lease: "l1", payload: h.calls[0].args.p_message }, error: null };
      return { data: fn === "finish_studio_message" ? args.p_outcome : null, error: null };
    },
  }),
}));

import { keepAccessAction, resendAccessEndingAction, startAccessEndingAction } from "@/app/admin/studios/[id]/access-ending-actions";
import { buildAccessEndingEmail } from "@/lib/email/templates/access-ending";

const ID = "11111111-1111-4111-8111-111111111111", ENDING = "22222222-2222-4222-8222-222222222222", MSG = "33333333-3333-4333-8333-333333333333";
const start = (over: Args = {}) => startAccessEndingAction({ studioId: ID, ownerEmail: "owner@resend.dev", lastDay: "2027-04-30", reason: "The pilot is over", name: "Example Studio", ...over });
const again = () => resendAccessEndingAction({ studioId: ID, endingId: ENDING, messageId: MSG, lastDay: "2027-04-30" });

beforeEach(() => {
  vi.useFakeTimers({ now: new Date("2027-01-10T06:30:00Z"), toFake: ["Date"] });
  h.user = { id: "operator-1", email: "operator@example.test" };
  h.calls = [];
  h.owner = { email: "owner@resend.dev", email_confirmed_at: "2026-01-01T00:00:00Z" };
  h.answers = { start_access_ending: { status: "queued", ending_id: ENDING, message_id: MSG } };
  vi.clearAllMocks();
});
afterEach(() => { vi.useRealTimers(); });

describe("ending complimentary access", () => {
  it.each([["start", () => start()], ["send again", again], ["keep", () => keepAccessAction({ studioId: ID, endingId: ENDING, reason: "x" })]] as const)("%s: only an operator, and a refused try is recorded", async (_name, run) => {
    for (const user of [{ id: "owner-1", email: "owner@resend.dev" }, null]) {
      h.user = user;
      await expect(run()).rejects.toThrow("Not authorized.");
    }
    expect(h.calls).toEqual([]);
    expect(h.log.mock.calls.map(([entry]) => (entry as Args).outcome)).toEqual(["blocked", "blocked"]);
  });

  it("sends exactly the previewed notice, once, to the owner's sign-in address", async () => {
    expect(await start()).toEqual({ status: "queued", mail: "sent" });
    const preview = buildAccessEndingEmail({ studioId: ID, studioName: "Example Studio", lastDay: "2027-04-30", origin: "https://twin.example.test" });
    expect(h.send).toHaveBeenCalledTimes(1);
    expect(h.send.mock.calls[0][0]).toMatchObject({ to: "owner@resend.dev", subject: preview.subject, html: preview.html, text: preview.text });
    expect(h.calls[0].args).toMatchObject({ p_studio: ID, p_last_day: "2027-04-30", p_reason: "The pilot is over", p_actor: "operator-1" });
  });

  it("stops before the database when an answer is missing, too early or for another studio", async () => {
    expect(await start({ lastDay: "2027-04-09" })).toMatchObject({ status: "invalid", field: "lastDay" });
    expect(await start({ lastDay: "soon" })).toMatchObject({ status: "invalid", field: "lastDay" });
    expect(await start({ reason: "  " })).toMatchObject({ status: "invalid", field: "reason" });
    expect(await start({ name: "Another studio" })).toMatchObject({ status: "invalid", field: "name" });
    expect(await start({ ownerEmail: "earlier@resend.dev" })).toEqual({ status: "changed" });
    expect(h.calls).toEqual([]);
    expect(h.send).not.toHaveBeenCalled();
  });

  it("sends no notice while that owner cannot choose a plan here", async () => {
    h.owner = { ...h.owner, email: "owner@example.test" };
    expect(await start({ ownerEmail: "owner@example.test" })).toEqual({ status: "plans_closed" });
    expect(await again()).toEqual({ status: "plans_closed" });
    h.owner = { email: "owner@resend.dev", email_confirmed_at: null };
    expect(await start()).toEqual({ status: "failed" });
    expect(h.calls).toEqual([]);
  });

  it("passes the database's refusals on and sends nothing then", async () => {
    for (const status of ["pays", "not_complimentary", "already_ending", "too_soon", "not_owner"]) {
      h.answers.start_access_ending = { status };
      expect(await start()).toEqual({ status });
    }
    expect(h.send).not.toHaveBeenCalled();
  });

  it("sends again for the message on the screen, and keeps access with a reason", async () => {
    h.answers.resend_access_ending = { status: "queued", message_id: MSG };
    expect(await again()).toMatchObject({ status: "queued" });
    expect(h.calls[0]).toMatchObject({ fn: "resend_access_ending", args: { p_ending: ENDING, p_after_message: MSG } });
    h.answers.withdraw_access_ending = "withdrawn";
    expect(await keepAccessAction({ studioId: ID, endingId: ENDING, reason: " " })).toMatchObject({ status: "invalid" });
    expect(await keepAccessAction({ studioId: ID, endingId: ENDING, reason: "Agreed" })).toEqual({ status: "withdrawn" });
    expect(h.send).toHaveBeenCalledTimes(1);
  });
});

it.each([
  [6720, "start_access_ending", () => start(), "already_ending"],
  [6721, "resend_access_ending", again, "changed"],
] as const)("[seed %i] %s dispatches the winning notice only", async (_seed, fn, run, refusal) => {
  h.answers[fn] = { status: "queued", message_id: MSG };
  const outcomes = await replayPair(run);
  expect(outcomes.filter(result => result.status === "queued")).toHaveLength(1);
  expect(outcomes.map(result => result.status)).toContain(refusal);
  expect(h.send).toHaveBeenCalledTimes(1);
  expect(h.calls.filter(call => call.fn === "finish_studio_message")).toHaveLength(1);
});
