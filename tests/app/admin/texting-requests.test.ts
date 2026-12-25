// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

type Rpc = { data: unknown; error: unknown };
const S = vi.hoisted(() => ({
  user: null as null | { id: string; email: string | null },
  states: {} as Record<string, Rpc>,
  decision: { data: "approved", error: null } as Rpc,
  decided: [] as Record<string, unknown>[],
  identities: { data: [] as unknown[] | null, error: null as unknown },
  studios: { data: [] as unknown[] | null, error: null as unknown },
  audit: [] as Record<string, unknown>[],
  notices: [] as Record<string, unknown>[],
  sender: { ok: true } as object,
  pause: "not_paused",
}));
const SHARED = vi.hoisted(() => ({ takes: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/sms/shared-number-account", async (load) => ({ ...(await load<object>()), sharedNumberTakesStudios: SHARED.takes }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => { throw new Error(`REDIRECT ${url}`); },
  notFound: () => { throw new Error("NOT_FOUND"); },
}));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ auth: { getUser: async () => ({ data: { user: S.user }, error: null }) } }) }));
vi.mock("@/lib/admin", () => ({ isAdmin: (u: { email?: string | null } | null) => u?.email === "op@example.invalid" }));
vi.mock("@/lib/audit/admin-actions", () => ({ logAdminAction: async (e: Record<string, unknown>) => void S.audit.push(e) }));
vi.mock("@/lib/notifications/practitioner-notifications", () => ({ recordPractitionerNotificationAndWait: async (n: Record<string, unknown>) => void S.notices.push(n) }));
vi.mock("@/lib/sms/studio-sender", () => ({ resolveStudioSmsSender: async () => S.sender }));
vi.mock("@/lib/sms/studio-pause", () => ({ readStudioSmsPauseState: async () => S.pause }));
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({
    rpc: async (fn: string, args: Record<string, unknown>) => {
      if (fn === "studio_sms_shared_number_state") return S.states[args.p_studio_id as string] ?? { data: { state: "not_requested" }, error: null };
      if (fn !== "decide_studio_sms_shared_number") throw new Error(`unexpected ${fn}`);
      S.decided.push(args);
      return S.decision;
    },
    from: (table: string) => {
      const chain = { select: () => chain, order: () => chain, limit: async () => S.identities, in: async () => S.studios };
      if (table !== "studio_sms_identities" && table !== "studios") throw new Error(`unexpected ${table}`);
      return chain;
    },
  }),
}));
import { decideTextingRequestAction } from "@/app/admin/texting-requests/actions";
import TextingRequestsPage from "@/app/admin/texting-requests/page";

const OPERATOR = { id: "11111111-1111-4111-8111-111111111111", email: "op@example.invalid" };
const STUDIO = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const LATER = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const REQUEST = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const LATER_REQUEST = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const waiting = (request_id: string, requested_at = "2026-12-20T00:00:00Z"): Rpc => ({ data: { state: "awaiting_approval", request_id, requested_at }, error: null });
const absent = (fn: string): Rpc => ({ data: null, error: { code: "PGRST202", message: `Could not find the function public.${fn}(p) in the schema cache`, hint: null } });
const identity = (studio_id: string, sms_display_name: string) => ({ studio_id, sms_display_name, sms_help_contact: "help@maple.example" });

const answer = async (fields: Record<string, string>) => {
  const form = new FormData();
  for (const [k, v] of Object.entries({ studioId: STUDIO, requestId: REQUEST, ...fields })) form.set(k, v);
  const error = await decideTextingRequestAction(form).then(() => null, (e: Error) => e);
  return /result=(\w+)$/.exec(error?.message ?? "")?.[1] ?? error?.message;
};
const page = async (result?: string) => new DOMParser().parseFromString(renderToStaticMarkup(await TextingRequestsPage({ searchParams: Promise.resolve({ result }) })), "text/html").body;

beforeEach(() => {
  S.user = OPERATOR;
  S.states = { [STUDIO]: waiting(REQUEST) };
  S.decision = { data: "approved", error: null };
  S.decided = [];
  S.identities = { data: [identity(STUDIO, "Maple")], error: null };
  S.studios = { data: [{ id: STUDIO, name: "Maple Studio" }, { id: LATER, name: "Cedar Studio" }], error: null };
  S.audit = [];
  S.notices = [];
  S.sender = { ok: true };
  S.pause = "not_paused";
  SHARED.takes.mockReturnValue(true);
});

describe("answering a request", () => {
  it("approve: the command gets the signed-in operator, the answer is audited, and the owner has the ready notice", async () => {
    expect(await answer({ decision: "approved", reason: "ignored", decidedBy: "attacker" })).toBe("approved");
    expect(S.decided).toEqual([{ p_request_id: REQUEST, p_decision: "approved", p_decided_by: `admin:${OPERATOR.id}`, p_reason: null }]);
    expect(S.audit).toEqual([expect.objectContaining({ actorUserId: OPERATOR.id, studioId: STUDIO, targetId: REQUEST, action: "sms_shared_number_decided", outcome: "succeeded", metadata: { decision: "approved", result: "approved" } })]);
    expect(S.notices).toEqual([expect.objectContaining({ studioId: STUDIO, eventType: "texting_ready", dedupeKey: `texting_ready:${REQUEST}`, practitionerId: null })]);
  });
  it("decline: the reason reaches the command and the owner is told texting needs changes", async () => {
    S.decision = { data: "declined", error: null };
    expect(await answer({ decision: "declined", reason: "  Add your studio's name.  " })).toBe("declined");
    expect(S.decided[0]).toMatchObject({ p_decision: "declined", p_reason: "Add your studio's name." });
    expect(S.notices).toEqual([expect.objectContaining({ studioId: STUDIO, eventType: "texting_needs_changes", dedupeKey: `texting_needs_changes:${REQUEST}` })]);
  });
  it.each(["", "no", "x".repeat(201), "two\nlines"])("a decline with the reason %j is refused before the command", async (reason) => {
    expect(await answer({ decision: "declined", reason })).toBe("invalid_input");
    expect(S.decided).toEqual([]);
  });
  it("the same answer twice tells the owner under the same key, so a lost first notice still arrives", async () => {
    S.decision = { data: "unchanged", error: null };
    expect(await answer({ decision: "approved" })).toBe("approved");
    expect(S.notices.map((n) => n.dedupeKey)).toEqual([`texting_ready:${REQUEST}`]);
  });
  it.each<[string, Rpc, string]>([
    ["already answered the other way", { data: "already_decided", error: null }, "already_decided"],
    ["not Canadian", { data: "not_canadian", error: null }, "not_canadian"],
    ["the command is absent", absent("decide_studio_sms_shared_number"), "not_available"],
    ["the write failed", { data: null, error: { code: "08006" } }, "failed"],
    ["an answer nobody gave", { data: "declined", error: null }, "failed"],
  ])("%s: said on the page, audited as failed, and no notice", async (_name, decision, code) => {
    S.decision = decision;
    expect(await answer({ decision: "approved" })).toBe(code);
    expect(S.audit.map((a) => a.outcome)).toEqual(["failed"]);
    expect(S.notices).toEqual([]);
  });
  it.each<[string, () => void, string]>([
    ["another studio's request", () => { S.states[STUDIO] = waiting(LATER_REQUEST); }, "changed"],
    ["no request", () => { S.states = {}; }, "changed"],
    ["the state command absent", () => { S.states[STUDIO] = absent("studio_sms_shared_number_state"); }, "not_available"],
    ["an unreadable state", () => { S.states[STUDIO] = { data: null, error: { code: "08006" } }; }, "not_read"],
    ["a paused studio", () => { S.pause = "paused"; }, "paused"],
    ["an unknown pause", () => { S.pause = "unknown"; }, "paused"],
  ])("%s: nothing is decided", async (_name, arrange, code) => {
    arrange();
    expect(await answer({ decision: "approved" })).toBe(code);
    expect(S.decided).toEqual([]);
  });
  it("a paused studio can still be declined", async () => {
    S.pause = "paused";
    S.decision = { data: "declined", error: null };
    expect(await answer({ decision: "declined", reason: "Fix the name." })).toBe("declined");
  });
  it("an approval the shared number can't serve yet says the owner was not told", async () => {
    S.sender = { ok: false, reason: "no_active_sender" };
    expect(await answer({ decision: "approved" })).toBe("approved_not_sending");
    expect(S.notices).toEqual([]);
  });
  it.each([["a studio member", { id: "22222222-2222-4222-8222-222222222222", email: "owner@example.invalid" }], ["nobody signed in", null]])("%s is refused and logged as blocked", async (_name, user) => {
    S.user = user;
    expect(await answer({ decision: "approved" })).toBe("Not authorized.");
    expect(S.decided).toEqual([]);
    expect(S.audit.map((a) => a.outcome)).toEqual(["blocked"]);
  });
});

// A STOP to the older account's number reaches every studio on it, so a further studio would stop another studio's texts.
describe("while the only shared number is on the older account, as it is today", () => {
  beforeEach(async () => {
    const real = await vi.importActual<typeof import("@/lib/sms/shared-number-account")>("@/lib/sms/shared-number-account");
    expect(real.SHARED_NUMBER_ACCOUNT.owner).toBe("legacy");
    SHARED.takes.mockImplementation(real.sharedNumberTakesStudios);
  });
  it("an approval is refused before the command, audited as failed, and tells nobody", async () => {
    expect(await answer({ decision: "approved" })).toBe("no_shared_number");
    expect(S.decided).toEqual([]);
    expect(S.audit).toEqual([expect.objectContaining({ outcome: "failed", metadata: { decision: "approved", result: "no_shared_number" } })]);
    expect(S.notices).toEqual([]);
    expect((await page("no_shared_number")).querySelector('[data-testid="texting-request-notice"]')!.textContent).toMatch(/^Not approved\..*Nothing changed\.$/);
  });
  it("a request can be declined, and its owner is not asked to correct anything", async () => {
    S.decision = { data: "declined", error: null };
    expect(await answer({ decision: "declined", reason: "Not available yet." })).toBe("declined_closed");
    expect(S.decided).toHaveLength(1);
    expect(S.notices).toEqual([]);
  });
  it("the page offers only Decline and says why", async () => {
    const body = await page();
    expect([...body.querySelectorAll("button")].map((b) => b.textContent)).toEqual(["Decline"]);
    expect(body.textContent).toContain("There is no shared number for further Canadian studios yet");
  });
});

describe("the list", () => {
  it("shows only waiting requests, oldest first, with what Hone decides on and no client data", async () => {
    S.identities.data = [identity(STUDIO, "Maple"), identity("eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee", "Birch"), identity(LATER, "Cedar")];
    S.states = { [STUDIO]: waiting(REQUEST, "2026-12-21T00:00:00Z"), [LATER]: waiting(LATER_REQUEST, "2026-12-20T00:00:00Z") };
    const cards = [...(await page()).querySelectorAll('[data-testid="texting-request"]')];
    expect(cards.map((c) => c.querySelector("h3")!.textContent)).toEqual(["Cedar Studio", "Maple Studio"]);
    expect([...cards[1]!.querySelectorAll("dt")].map((d) => d.textContent)).toEqual(["Name in texts", "Support contact", "Requested"]);
    expect(cards[1]!.textContent).toContain("help@maple.example");
    expect([...cards[1]!.querySelectorAll("button")].map((b) => b.textContent)).toEqual(["Approve", "Decline"]);
    expect(cards[1]!.querySelector("form")!.textContent).toBe("The studio can text from the shared number as soon as you approve.Approve");
    for (const form of cards[1]!.querySelectorAll("form")) expect(form.querySelector<HTMLInputElement>('input[name="requestId"]')!.value).toBe(REQUEST);
    expect(cards[1]!.querySelector<HTMLInputElement>('input[name="reason"]')!.required).toBe(true);
  });
  it.each<[string, () => void, RegExp]>([
    ["nothing waiting", () => { S.states = {}; }, /No requests are waiting\./],
    ["before the migration", () => { S.states[STUDIO] = absent("studio_sms_shared_number_state"); }, /Not available yet \(migration pending\)\./],
    ["a failed read", () => { S.identities = { data: null, error: { code: "08006" } }; }, /couldn't be read/],
    ["one studio unreadable", () => { S.states[STUDIO] = { data: null, error: { code: "08006" } }; }, /may be missing a request/],
  ])("%s: says so and offers no answer", async (_name, arrange, line) => {
    arrange();
    const body = await page();
    expect(body.textContent).toMatch(line);
    expect(body.querySelector("button")).toBeNull();
  });
  it("shows a fixed line for a known result and nothing for made-up text", async () => {
    expect((await page("declined")).querySelector('[data-testid="texting-request-notice"]')!.textContent).toBe("Declined. The owner has a notice and sees your reason.");
    for (const made of ["constructor", "<b>x</b>"]) expect((await page(made)).querySelector('[data-testid="texting-request-notice"]')).toBeNull();
  });
  it("the section below the requests is new on each answer, so the page never waits on the old one", async () => {
    const records = async () => ((await TextingRequestsPage({ searchParams: Promise.resolve({}) })).props as { records: { key: string | null } }).records.key;
    const first = await records();
    expect(first).toBeTruthy();
    expect(await records()).not.toBe(first);
  });
  it("refuses anyone who is not a platform admin before it reads", async () => {
    S.user = { id: "22222222-2222-4222-8222-222222222222", email: "owner@example.invalid" };
    await expect(page()).rejects.toThrow("NOT_FOUND");
  });
});
